/**
 * 线边库对账：结存（LineStockItem） vs 流水净额（InventoryTransaction）。
 *
 * 默认只打印差异；`--fix` 会按「结存为实盘」补记盘盈/盘亏流水（reason=ADJUST_IN/ADJUST_OUT，
 * sourceDocType=COUNT），使「结存 = Σ流水」成立，便于核对与追溯。
 * 注意：对账粒度是（库区 × 零件编码）；同一零件多批次时按合计比较，批次级差异需人工核对。
 * 流水必须取全量（不能只取最近 N 条），否则历史流水超出窗口后会误报差异并写错调整账。
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/reconcile-inventory.ts          # 只报告
 *   pnpm exec tsx src/scripts/reconcile-inventory.ts --fix    # 补记调整流水
 */
import * as repo from '../eadaf/repositories.js';
import type { InventoryTransaction, LineStock, LineStockItem } from '@fmms/shared';

interface Row {
  stock: LineStock;
  partCode: string;
  partName?: string;
  itemQty: number;
  txNet: number;
  diff: number;
}

function txNetByKey(txs: InventoryTransaction[]): Map<string, { net: number; name?: string }> {
  const map = new Map<string, { net: number; name?: string }>();
  const add = (stockId: string | undefined, partCode: string, qty: number, name?: string) => {
    if (!stockId) return;
    const key = `${stockId}|${partCode}`;
    const cur = map.get(key) ?? { net: 0 };
    cur.net += qty;
    if (!cur.name && name) cur.name = name;
    map.set(key, cur);
  };
  for (const tx of txs) {
    const type = tx.transaction_type;
    if (type === 'stock_in') add(tx.stock_id, tx.part_code, tx.quantity, tx.part_name);
    else if (type === 'stock_out') add(tx.stock_id, tx.part_code, -tx.quantity, tx.part_name);
    else if (type === 'transfer' && tx.target_stock_id) {
      add(tx.stock_id, tx.part_code, -tx.quantity, tx.part_name);
      add(tx.target_stock_id, tx.part_code, tx.quantity, tx.part_name);
    }
    // transfer 无 targetStockId：视作库内调整，不计净额
  }
  return map;
}

async function buildReport(): Promise<{ rows: Row[]; stocks: LineStock[]; items: LineStockItem[] }> {
  const [stocks, items, txs] = await Promise.all([
    repo.lineStockRepo.list(),
    repo.lineStockItemRepo.listAll(),
    repo.inventoryTxRepo.listAll(),
  ]);
  const net = txNetByKey(txs);
  const keys = new Set<string>();
  for (const item of items.items) keys.add(`${item.stock_id}|${item.part_code}`);
  for (const key of net.keys()) {
    const stockId = key.split('|')[0];
    if (stocks.items.some((s) => s.id === stockId)) keys.add(key);
  }
  const rows: Row[] = [];
  for (const key of keys) {
    const [stockId, partCode] = key.split('|');
    const stock = stocks.items.find((s) => s.id === stockId);
    if (!stock) continue;
    const itemQty = items.items
      .filter((i) => i.stock_id === stockId && i.part_code === partCode)
      .reduce((n, i) => n + (i.quantity ?? 0), 0);
    const tx = net.get(key);
    const txNet = tx?.net ?? 0;
    if (itemQty === 0 && txNet === 0) continue;
    rows.push({
      stock,
      partCode,
      partName: items.items.find((i) => i.stock_id === stockId && i.part_code === partCode)?.part_name ?? tx?.name,
      itemQty,
      txNet,
      diff: itemQty - txNet,
    });
  }
  return { rows, stocks: stocks.items, items: items.items };
}

async function main(): Promise<void> {
  const fix = process.argv.includes('--fix');
  const { rows } = await buildReport();
  const mismatched = rows.filter((r) => r.diff !== 0);
  console.log(`对账：共 ${rows.length} 个（库区×零件），差异 ${mismatched.length} 个。\n`);
  for (const r of rows) {
    const flag = r.diff === 0 ? '✓' : '✗';
    console.log(
      `${flag} ${r.stock.stock_code} ${r.stock.stock_name} | ${r.partCode} ${r.partName ?? ''} | 结存 ${r.itemQty} / 流水净 ${r.txNet} / 差 ${r.diff}`,
    );
  }
  if (mismatched.length === 0) {
    console.log('\n账实一致。');
    return;
  }
  if (!fix) {
    console.log('\n有差异；加 --fix 会按结存补记盘盈/盘亏流水（reason=ADJUST_IN/ADJUST_OUT）。');
    return;
  }
  const stamp = Date.now();
  let index = 0;
  for (const row of mismatched) {
    index += 1;
    const action = row.diff > 0 ? 'ADJUST_IN' : 'ADJUST_OUT';
    const label = row.diff > 0 ? '盘盈/账面修正入库' : '盘亏/账面修正出库';
    await repo.inventoryTxRepo.create({
      transaction_no: `RC-${stamp}-${String(index).padStart(2, '0')}`,
      stock_id: row.stock.id,
      part_code: row.partCode,
      part_name: row.partName,
      transaction_type: row.diff > 0 ? 'stock_in' : 'stock_out',
      quantity: Math.abs(row.diff),
      unit: undefined,
      operator_name: '系统对账',
      transaction_time: new Date().toISOString(),
      reason: action,
      source_doc_type: 'COUNT',
      remark: `${label}：结存 ${row.itemQty} / 流水净 ${row.txNet}`,
    });
    console.log(`  ↪ ${row.stock.stock_code} ${row.partCode} 补记 ${action} ${Math.abs(row.diff)}`);
  }
  const after = await buildReport();
  const left = after.rows.filter((r) => r.diff !== 0);
  console.log(`\n补记 ${mismatched.length} 条，剩余差异 ${left.length} 个。`);
  if (left.length > 0) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(`\n对账失败: ${(e as Error).message}`);
  process.exit(1);
});
