/**
 * 线边库改版后的真机验证（直连 EADAF，带清理）。
 *
 * 覆盖三条业务链 + 校验：
 *   A 零件暂存：入库 → 重复入库拦截 → 移库到报废 → 报废出库 → 强制/原因 → 操作后清理
 *   B 合格件：立库交接（生成 AGV 任务 + 交接单号）
 *   C 委外件：入待委外缓存 → 发运 → 返回验收，以及业务类型不匹配拦截
 * 会在真实工卡上临时建 3 个零件（VERIFY-*），finally 里全部删除。
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/verify-inventory.ts
 */
import assert from 'node:assert/strict';
import * as repo from '../eadaf/repositories.js';
import {
  InventoryError,
  buildOverview,
  handoverToWarehouse,
  recordMovement,
  type MovementResult,
} from '../services/inventory.js';

const ts = Date.now();
const codes = {
  staging: `VERIFY-STAGING-${ts}`,
  warehouse: `VERIFY-WH-${ts}`,
  outsource: `VERIFY-OS-${ts}`,
  force: `VERIFY-FORCE-${ts}`,
};

const createdTxIds: string[] = [];
const createdTaskIds: string[] = [];
const createdPartIds: string[] = [];

async function createPart(cardId: string, partCode: string, disposal?: 'qualified' | 'outsource') {
  const part = await repo.workCardPartRepo.create({
    work_card_id: cardId,
    part_code: partCode,
    part_name: `${partCode}（自动验证）`,
    quantity: 2,
    barcode: `BAR-${partCode}`,
    status: 'pending',
    disposal_result: disposal,
  });
  assert.ok(part?.id, `创建验证零件失败: ${partCode}`);
  createdPartIds.push(part.id as string);
  return part.id as string;
}

async function track(promise: Promise<MovementResult>): Promise<MovementResult> {
  const result = await promise;
  if (result.transaction?.id) createdTxIds.push(result.transaction.id);
  return result;
}

async function readPart(cardId: string, partId: string) {
  const parts = await repo.workCardPartRepo.listByCard(cardId);
  return parts.items.find((p) => p.id === partId);
}

async function main(): Promise<void> {
  const cards = await repo.workCardRepo.list({ stationType: 'receive_send' });
  const card = cards.items.find((c) => c.id && c.status !== 'cancelled');
  assert.ok(card?.id, '没有可用于验证的收发工卡');
  const cardId = card.id as string;
  console.log(`验证工卡: ${card.card_code ?? cardId}`);

  const stagingPartId = await createPart(cardId, codes.staging);
  const warehousePartId = await createPart(cardId, codes.warehouse, 'qualified');
  const outsourcePartId = await createPart(cardId, codes.outsource, 'outsource');
  const forcePartId = await createPart(cardId, codes.force);
  const actor = { id: 'verify', name: '自动验证' };
  console.log(
    `验证零件: staging=${stagingPartId} warehouse=${warehousePartId} outsource=${outsourcePartId} force=${forcePartId}`,
  );

  try {
    // ---------- A 零件暂存链 ----------
    const inbound = await track(
      recordMovement({ cardId, partId: stagingPartId, action: 'STAGING_IN' }, actor),
    );
    assert.equal(inbound.transaction.quantity, 2);
    assert.equal(inbound.transaction.reason, 'STAGING_IN');
    assert.equal(inbound.transaction.work_card_part_id, stagingPartId);
    let part = await readPart(cardId, stagingPartId);
    assert.equal(part?.logistics_status, 'IN_STOCK');
    assert.ok(part?.stock_item_id, '零件应指向库存明细');
    console.log('✓ A1 入库：流水带工卡零件/动作，零件状态 IN_STOCK');

    await assert.rejects(
      recordMovement({ cardId, partId: stagingPartId, action: 'STAGING_IN' }, actor),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_DUPLICATE',
    );
    console.log('✓ A2 重复入库被拦截');

    const moved = await track(
      recordMovement({ cardId, partId: stagingPartId, action: 'TRANSFER', targetStockType: 'scrap' }, actor),
    );
    assert.equal(moved.transaction.transaction_type, 'transfer');
    assert.ok(moved.transaction.target_stock_id, '移库应写目标库');
    console.log('✓ A3 移库：transfer + targetStockId');

    await track(recordMovement({ cardId, partId: stagingPartId, action: 'SCRAP_OUT', note: '验证出库' }, actor));
    part = await readPart(cardId, stagingPartId);
    assert.equal(part?.logistics_status, 'SCRAPPED_OUT');
    console.log('✓ A4 报废出库：状态 SCRAPPED_OUT');

    // A5：已出库后不能直接重新入库；force 只能放宽“处置类型不匹配”，且必须填原因
    await assert.rejects(
      recordMovement({ cardId, partId: stagingPartId, action: 'SCRAP_IN' }, actor),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_BIZ_MISMATCH',
    );
    await assert.rejects(
      recordMovement({ cardId, partId: forcePartId, action: 'SCRAP_IN' }, actor),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_BIZ_MISMATCH',
    );
    await assert.rejects(
      recordMovement({ cardId, partId: forcePartId, action: 'SCRAP_IN', force: true }, actor),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_NOTE_REQUIRED',
    );
    await assert.rejects(
      recordMovement(
        { cardId, partId: stagingPartId, action: 'SCRAP_IN', force: true, note: '验证已出库后强制入库' },
        actor,
      ),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_ALREADY_OUTBOUND',
    );
    await assert.rejects(
      recordMovement(
        { cardId, partId: forcePartId, action: 'SCRAP_OUT', force: true, note: '验证非入库动作不可强制' },
        actor,
      ),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_FORCE_NOT_ALLOWED',
    );
    const forced = await track(
      recordMovement(
        { cardId, partId: forcePartId, action: 'SCRAP_IN', force: true, note: '验证强制入库' },
        actor,
      ),
    );
    assert.equal(forced.transaction.reason, 'SCRAP_IN');
    assert.match(forced.transaction.remark ?? '', /验证强制入库/);
    console.log('✓ A5 已出库不可再入库 / 强制仅放宽处置类型且必须有原因 / 非入库动作不可强制');

    // ---------- B 合格件立库交接 ----------
    const handover = await handoverToWarehouse(
      { cardId, partIds: [warehousePartId], stationCode: 'OP04', note: '验证立库交接' },
      actor,
    );
    if (handover.task.id) createdTaskIds.push(handover.task.id);
    for (const m of handover.movements) if (m.transaction.id) createdTxIds.push(m.transaction.id);
    assert.equal(handover.movements.length, 1);
    assert.equal(handover.movements[0].transaction.source_doc_type, 'HANDOVER');
    assert.equal(handover.movements[0].transaction.source_doc_no, handover.task.taskNo);
    console.log(`✓ B1 立库交接：AGV ${handover.task.taskNo}，流水带交接单号`);

    // ---------- C 委外链 ----------
    await assert.rejects(
      recordMovement({ cardId, partId: outsourcePartId, action: 'STAGING_IN' }, actor),
      (e: unknown) => e instanceof InventoryError && e.code === 'INVENTORY_BIZ_MISMATCH',
    );
    await track(recordMovement({ cardId, partId: outsourcePartId, action: 'OUTSOURCE_CACHE_IN' }, actor));
    await track(recordMovement({ cardId, partId: outsourcePartId, action: 'OUTSOURCE_SHIP', note: '验证发运' }, actor));
    part = await readPart(cardId, outsourcePartId);
    assert.equal(part?.logistics_status, 'OUTSOURCED');
    await track(recordMovement({ cardId, partId: outsourcePartId, action: 'OUTSOURCE_RETURN', note: '验证返回' }, actor));
    part = await readPart(cardId, outsourcePartId);
    assert.equal(part?.logistics_status, 'RETURNED');
    assert.ok(part?.stock_item_id, '返回后应重新指向暂存库明细');
    console.log('✓ C1 委外链：入缓存 → 发运 → 返回验收，状态独立落库');

    // ---------- 总览 ----------
    const overview = await buildOverview(cardId);
    const staging = overview.parts.find((p) => p.id === stagingPartId);
    const outsource = overview.parts.find((p) => p.id === outsourcePartId);
    assert.equal(staging?.last_action, 'SCRAP_OUT');
    const forcedPart = overview.parts.find((p) => p.id === forcePartId);
    assert.equal(forcedPart?.last_action, 'SCRAP_IN');
    assert.equal(outsource?.last_action, 'OUTSOURCE_RETURN');
    assert.equal(outsource?.in_stock, true);
    assert.equal(outsource?.stock_type, 'staging');
    assert.ok(overview.transactions.some((t) => t.work_card_part_id === stagingPartId));
    assert.ok(overview.stocks.length >= 3);
    console.log(
      `✓ D1 总览：库区 ${overview.stocks.length}，结存 ${overview.stock_items.length}，本卡流水 ${overview.transactions.length}`,
    );

    console.log('\n全部通过。');
  } finally {
    for (const id of createdTxIds) {
      await repo.inventoryTxRepo.remove(id).catch((e: Error) => console.warn(`清理流水失败 ${id}: ${e.message}`));
    }
    const stocks = await repo.lineStockRepo.list();
    for (const stock of stocks.items) {
      if (!stock.id) continue;
      const lots = await repo.lineStockItemRepo.listByStock(stock.id);
      for (const lot of lots.items) {
        if (lot.source_part_id && createdPartIds.includes(lot.source_part_id)) {
          await repo.lineStockItemRepo
            .remove(lot.id as string)
            .catch((e: Error) => console.warn(`清理结存失败: ${e.message}`));
        }
      }
    }
    for (const id of createdTaskIds) {
      await repo.agvTaskRepo.remove(id).catch(() => undefined);
    }
    const { eadafClient } = await import('../eadaf/EADAFClient.js');
    const { EADAF_ROUTES } = await import('@fmms/shared');
    // C2：发运/返回会回写或自动创建委外单，验证后一并清掉
    const os = await repo.outsourceRepo.list({ workCardId: cardId }).catch(() => ({ items: [] }));
    for (const o of os.items) {
      if (o.id && o.part_code && Object.values(codes).includes(o.part_code)) {
        await eadafClient.deleteOne(EADAF_ROUTES.outsourceOrder, o.id).catch(() => undefined);
      }
    }
    for (const id of createdPartIds) {
      await eadafClient.deleteOne(EADAF_ROUTES.workCardPart, id).catch((e: Error) => {
        console.warn(`清理验证零件失败（请手工删除 ${id}）: ${e.message}`);
      });
    }
    console.log('清理完成。');
  }
}

main().catch((e: unknown) => {
  console.error(`\n验证失败: ${(e as Error).message}`);
  process.exit(1);
});
