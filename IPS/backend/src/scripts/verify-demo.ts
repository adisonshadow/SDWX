/**
 * Demo 数据校验 — 直接读 EADAF，检查数量、引用完整性与页面硬条件。
 *
 * 用法：pnpm --filter @ips/backend run demo:verify
 * 退出码 0 = 全部通过；非 0 = 有问题（同时打印明细）。
 */
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { eadafClient } from '../eadaf/EADAFClient.js';

type Row = Record<string, unknown>;

const R = EADAF_ROUTES;

async function listAll(routePath: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let skip = 0; skip < 5000; skip += 100) {
    const res = await eadafClient.find<Row>(routePath, { limit: 100, skip });
    out.push(...res.items);
    if (res.items.length < 100) break;
  }
  return out;
}

const ROUTES: Record<string, string> = {
  workstation: R.workstation,
  order: R.workshopOrder,
  bopInstance: R.bopInstance,
  opInstance: R.operationInstance,
  stepInstance: R.stepInstance,
  card: R.workCard,
  part: R.workCardPart,
  task: R.workCardTask,
  slot: R.workCardPlanSlot,
  edge: R.workCardEdge,
  kit: R.workCardKitRequirement,
  outsourcing: R.workCardOutsourcing,
  scrap: R.scrapRecord,
  wbs: R.wbsNode,
  item: R.inspectionItem,
  record: R.inspectionRecord,
  tool: R.measurementEquipment,
  stock: R.lineStock,
  stockItem: R.lineStockItem,
  tray: R.trayTemplate,
  traySlot: R.traySlot,
  call: R.notificationLog,
  callType: R.callType,
  agv: R.agvTask,
  alert: R.alertRecord,
  median: R.workHourMedian,
  capacity: R.workstationCapacity,
  planSlot: R.workCardPlanSlot,
};

const text = (v: unknown) => (v == null ? '' : String(v));
const ids = (rows: Row[]) => new Set(rows.map((r) => text(r.id)).filter(Boolean));

async function main(): Promise<void> {
  await eadafClient.getToken();
  const data: Record<string, Row[]> = {};
  for (const [key, route] of Object.entries(ROUTES)) data[key] = await listAll(route);

  const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
  console.log('实体计数:', JSON.stringify(counts, null, 1));

  let failed = 0;
  const check = (name: string, ok: boolean, detail = '') => {
    console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failed += 1;
  };

  const wsIds = ids(data.workstation);
  const orderIds = ids(data.order);
  const bopInstIds = ids(data.bopInstance);
  const opInstIds = ids(data.opInstance);
  const stepInstIds = ids(data.stepInstance);
  const cardIds = ids(data.card);
  const wbsIds = ids(data.wbs);
  const itemIds = ids(data.item);
  const taskIds = ids(data.task);
  const stockIds = ids(data.stock);
  const trayIds = ids(data.tray);
  const callTypeCodes = new Set(data.callType.map((c) => text(c.typeCode)));

  console.log('\n[引用完整性]');
  check('工位 ≥ 10', data.workstation.length >= 10, `${data.workstation.length}`);
  check('工卡.workstationId 有效', data.card.every((c) => !c.workstationId || wsIds.has(text(c.workstationId))));
  check('工卡.workshopOrderId 有效', data.card.every((c) => orderIds.has(text(c.workshopOrderId))));
  check('工卡.operationInstanceId 有效', data.card.every((c) => opInstIds.has(text(c.operationInstanceId))));
  check('工卡.bopInstanceId 有效', data.card.every((c) => !c.bopInstanceId || bopInstIds.has(text(c.bopInstanceId))));
  const cardWbsMissing = data.card.filter((c) => !c.wbsNodeId || !wbsIds.has(text(c.wbsNodeId)));
  check('工卡.wbsNodeId 有效', cardWbsMissing.length === 0, `${cardWbsMissing.length} 条无效`);
  check('工卡任务.workCardId 有效', data.task.every((t) => cardIds.has(text(t.workCardId))));
  check('计划时段.workCardId 有效', data.slot.every((s) => cardIds.has(text(s.workCardId))));
  check('计划时段.workstationId 有效', data.slot.every((s) => !s.workstationId || wsIds.has(text(s.workstationId))));
  check(
    '工卡边两端有效',
    data.edge.every((e) => cardIds.has(text(e.fromWorkCardId)) && cardIds.has(text(e.toWorkCardId))),
  );
  check(
    '齐套/委外/报废.workCardId 有效',
    [...data.kit, ...data.outsourcing, ...data.scrap].every((r) => cardIds.has(text(r.workCardId))),
  );
  check('工卡零件.workCardId 有效', data.part.every((p) => cardIds.has(text(p.workCardId))));
  check('工步实例.operationInstanceId 有效', data.stepInstance.every((s) => opInstIds.has(text(s.operationInstanceId))));
  check(
    '检验记录.工步/检验项有效',
    data.record.every((r) => stepInstIds.has(text(r.stepInstanceId)) && itemIds.has(text(r.inspectionItemId))),
  );
  const orphanWbs = data.wbs.filter((w) => w.parentId && !wbsIds.has(text(w.parentId)));
  check('WBS.parentId 有效', orphanWbs.length === 0, `${orphanWbs.length} 条悬空`);
  const taskWbsMissing = data.wbs.filter((w) => w.nodeType === 'TASK' && (!w.workCardTaskId || !taskIds.has(text(w.workCardTaskId))));
  check('WBS.workCardTaskId 回填', taskWbsMissing.length === 0, `${taskWbsMissing.length} 条缺失`);
  check('库存项.stockId 有效', data.stockItem.every((i) => stockIds.has(text(i.stockId))));
  check('形迹盘槽位.templateId 有效', data.traySlot.every((s) => trayIds.has(text(s.templateId))));
  check('呼叫.callType 命中类型表', data.call.every((c) => callTypeCodes.has(text(c.callType))));
  check('呼叫.workstationId 有效', data.call.some((c) => wsIds.has(text(c.workstationId))));

  console.log('\n[页面硬条件]');
  const types = ['sorting', 'inspection_small', 'inspection_large', 'repair', 'receive_send'];
  check('5 类工位齐全', types.every((t) => data.workstation.some((w) => w.stationType === t)));
  check(
    '每类工位有工卡',
    types.every((t) => data.card.some((c) => c.stationType === t)),
    types.map((t) => `${t}=${data.card.filter((c) => c.stationType === t).length}`).join(' '),
  );
  const statuses = ['PENDING_EFFECTIVE', 'PENDING_ACCEPT', 'PENDING_REPAIR', 'REPAIRING', 'KIT_SUSPENDED', 'LOAD_SUSPENDED', 'REPAIR_DONE', 'CANCELLED'];
  check(
    '工卡 8 状态齐全',
    statuses.every((s) => data.card.some((c) => c.status === s)),
    statuses.map((s) => `${s}=${data.card.filter((c) => c.status === s).length}`).join(' '),
  );
  const publishedTrays = data.tray.filter((t) => t.status === 'published');
  check('存在已发布形迹盘', publishedTrays.length > 0);
  const trayOk = publishedTrays.every((t) =>
    data.traySlot
      .filter((s) => s.templateId === t.id)
      .some((s) => s.required === true && (() => {
        try {
          const z = JSON.parse(text(s.hotZone) || '{}') as { w?: number };
          return Number(z.w) > 0;
        } catch {
          return false;
        }
      })()),
  );
  check('已发布形迹盘有 required 槽位且热区合法', trayOk);
  const partCodes = new Set(data.part.map((p) => text(p.partCode)));
  const itemPartCodes = data.item.map((i) => text(i.partCode)).filter(Boolean);
  check('检验项.partCode 命中工卡零件', itemPartCodes.some((code) => partCodes.has(code)), `${itemPartCodes.length} 个 partCode`);
  check('存在不合格检验记录', data.record.some((r) => r.result === 'FAIL' || r.result === 'unqualified'));
  check('存在带照片检验记录', data.record.some((r) => r.photoObjectId));
  check('三库均有库存物料', data.stock.every((s) => data.stockItem.some((i) => i.stockId === s.id)));
  check(
    '预警已解决/未解决并存',
    data.alert.some((a) => a.is_resolved === false) && data.alert.some((a) => a.is_resolved === true),
  );
  check('量具状态 ≥ 2 种', new Set(data.tool.map((t) => t.status)).size >= 2, [...new Set(data.tool.map((t) => t.status))].join(','));
  check('工位产能覆盖全部工位', data.workstation.every((w) => data.capacity.some((c) => c.workstationId === w.id)));
  check('工时中位数 ≥ 10', data.median.length >= 10);
  check('委外状态 ≥ 4 种', new Set(data.outsourcing.map((o) => o.status)).size >= 4);
  check('WBS 五层类型齐全', ['ROOT', 'PHASE', 'PACKAGE', 'GROUP', 'TASK'].every((t) => data.wbs.some((w) => w.nodeType === t)));
  check('存在非例行/紧急工卡', data.card.some((c) => c.isRoutine === false));
  check('游离工卡池 ≥ 3', data.card.filter((c) => c.status === 'PENDING_EFFECTIVE').length >= 3);

  console.log(`\n结果：${failed === 0 ? 'PASS（全部通过）' : `FAIL（${failed} 项未通过）`}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error('[verify-demo] 失败:', e);
  process.exit(1);
});
