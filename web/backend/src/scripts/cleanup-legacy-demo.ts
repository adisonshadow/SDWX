/**
 * 清理「旧演示数据」：FMMS 域的旧架构数据（当前系统已不读写）。
 *
 * 背景：web/IPS 都已切到 `IPS/**` 实体；`fmms/**` 只剩 2026-11-21 之前的演示数据，
 * 字段/枚举与现系统不一致（如 lowercase 状态、字符串假 id），按决策直接删除。
 *
 * 安全措施：
 *  - 默认 dry-run，只统计不删除；
 *  - `--apply` 前把每条记录完整 dump 到 `web/backend/data/legacy-demo-backup-<时间>.json`；
 *  - 不碰任何 `IPS/**` 数据；结束前顺带检查 IPS 关键外键（只报告，不删除）。
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/cleanup-legacy-demo.ts
 *   pnpm exec tsx src/scripts/cleanup-legacy-demo.ts --apply
 */
import fs from 'node:fs';
import path from 'node:path';
import * as repo from '../eadaf/repositories.js';
import { eadafClient } from '../eadaf/EADAFClient.js';

/** 旧 FMMS 域实体（没有 FK 约束，按父 → 子顺序删除，便于日志阅读） */
const LEGACY_ENTITIES: Array<{ path: string; label: string }> = [
  { path: 'fmms/logistics/InventoryTransaction', label: '旧·出入库流水' },
  { path: 'fmms/logistics/LineStockItem', label: '旧·线边库明细' },
  { path: 'fmms/logistics/LineStock', label: '旧·线边库' },
  { path: 'fmms/quality/InspectionRecord', label: '旧·检验记录' },
  { path: 'fmms/service/AgvTask', label: '旧·AGV 任务' },
  { path: 'fmms/service/OutsourceOrder', label: '旧·委外单' },
  { path: 'fmms/production/Bop', label: '旧·修理记录' },
  { path: 'fmms/production/WorkStep', label: '旧·工步（FMMS 域）' },
  { path: 'fmms/production/WorkCardPart', label: '旧·工卡零件' },
  { path: 'fmms/production/WorkCard', label: '旧·工卡' },
  { path: 'fmms/tooling/Workstation', label: '旧·工位（FMMS 域）' },
];

async function countAndDump(): Promise<{ dump: Record<string, Array<Record<string, unknown>>>; total: number }> {
  const dump: Record<string, Array<Record<string, unknown>>> = {};
  let total = 0;
  for (const entity of LEGACY_ENTITIES) {
    try {
      const res = await eadafClient.findAll<Record<string, unknown>>(entity.path);
      dump[entity.path] = res.items;
      total += res.items.length;
      console.log(`  ${entity.label}: ${res.items.length}`);
    } catch (e) {
      console.log(`  ${entity.label}: 读取失败（跳过）— ${(e as Error).message}`);
    }
  }
  return { dump, total };
}

async function checkIpsOrphans(): Promise<number> {
  const [ps, steps, items, records, cards, ops, parts] = await Promise.all([
    eadafClient.findAll<{ id?: string }>('IPS/process/ProcessStep'),
    eadafClient.findAll<{ id?: string }>('IPS/production/StepInstance'),
    eadafClient.findAll<{ id?: string }>('IPS/inspection/InspectionItem'),
    eadafClient.findAll<{ id?: string }>('IPS/inspection/InspectionRecord'),
    eadafClient.findAll<{ id?: string }>('IPS/production/WorkCard'),
    eadafClient.findAll<{ id?: string }>('IPS/production/OperationInstance'),
    repo.workCardPartRepo.listAll(),
  ]);
  const ids = (rows: Array<{ id?: string }>) => new Set(rows.map((r) => String(r.id)));
  const psIds = ids(ps.items);
  const stepIds = ids(steps.items);
  const itemIds = ids(items.items);
  const cardIds = ids(cards.items);
  const opIds = ids(ops.items);
  const bad = (
    rows: Array<Record<string, unknown>>,
    pick: (r: Record<string, unknown>) => unknown,
    valid: Set<string>,
  ) =>
    rows.filter((r) => {
      const v = pick(r);
      return v && !valid.has(String(v));
    }).length;
  const orphanCount =
    bad(items.items as Array<Record<string, unknown>>, (r) => r.processStepId, psIds) +
    bad(records.items as Array<Record<string, unknown>>, (r) => r.stepInstanceId, stepIds) +
    bad(records.items as Array<Record<string, unknown>>, (r) => r.workCardId, cardIds) +
    bad(records.items as Array<Record<string, unknown>>, (r) => r.inspectionItemId, itemIds) +
    bad(steps.items as Array<Record<string, unknown>>, (r) => r.operationInstanceId, opIds) +
    bad(parts.items as unknown as Array<Record<string, unknown>>, (r) => r.workCardId, cardIds);
  console.log(`\nIPS 外键检查：${orphanCount === 0 ? '无孤儿记录' : `发现 ${orphanCount} 条孤儿记录（本脚本不删，需人工确认）`}`);
  return orphanCount;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  console.log(`旧演示数据清理（FMMS 域；模式：${apply ? 'APPLY 删除' : 'DRY-RUN 只统计'}）`);
  const { dump, total } = await countAndDump();
  console.log(`合计 ${total} 条`);
  await checkIpsOrphans();

  if (!apply) {
    console.log('\nDRY-RUN 结束；加 --apply 执行删除（会先备份）。');
    return;
  }
  if (total === 0) {
    console.log('没有需要删除的旧数据。');
    return;
  }
  const dir = path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  const backup = path.join(dir, `legacy-demo-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, JSON.stringify(dump, null, 2), 'utf8');
  console.log(`\n已备份到 ${backup}`);

  let deleted = 0;
  for (const entity of LEGACY_ENTITIES) {
    const rows = dump[entity.path] ?? [];
    if (rows.length === 0) continue;
    let n = 0;
    for (const row of rows) {
      if (!row.id) continue;
      await eadafClient.deleteOne(entity.path, String(row.id));
      n += 1;
    }
    deleted += n;
    console.log(`  删除 ${entity.label}: ${n}`);
  }
  console.log(`\n完成：删除 ${deleted} 条旧数据；备份保留在 ${backup}`);
}

main().catch((e: unknown) => {
  console.error(`失败: ${(e as Error).message}`);
  process.exit(1);
});
