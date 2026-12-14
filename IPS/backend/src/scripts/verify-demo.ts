/**
 * Demo 数据校验 — 直接读 EADAF，检查数量、引用完整性与页面硬条件。
 *
 * 用法：pnpm --filter @ips/backend run demo:verify
 * 退出码 0 = 全部通过；非 0 = 有问题（同时打印明细）。
 */
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { expandScheme } from '../lib/bomTree.js';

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
  material: R.material,
  materialTag: R.materialTag,
  materialSeries: R.materialSeries,
  materialSubstitution: R.materialSubstitution,
  bomScheme: R.bomScheme,
  bomNode: R.bomSchemeNode,
  bomInstanceNode: R.bomInstanceNode,
  opMaterial: R.processOperationMaterial,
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

  console.log('\n[物料与 BOM 模型]');
  {
    const materialIds = ids(data.material);
    const tagCodes = new Set(data.materialTag.map((t) => text(t.tagCode)));
    const schemes = data.bomScheme;
    const schemeById = new Map(schemes.map((s) => [text(s.id), s]));
    const nodes = data.bomNode;
    const nodesByScheme = new Map<string, Row[]>();
    for (const n of nodes) {
      const key = text(n.bomSchemeId);
      const list = nodesByScheme.get(key) ?? [];
      list.push(n);
      nodesByScheme.set(key, list);
    }

    const roles = ['ROLE_ROOT', 'ROLE_ASSEMBLY', 'ROLE_PART'];
    const badRole = data.material.filter((m) => {
      const own = text(m.tagCodes).split(',').filter(Boolean);
      const count = own.filter((c) => roles.includes(c)).length;
      return count !== 1;
    });
    check('每个物料恰有 1 个结构角色标签', badRole.length === 0, `异常 ${badRole.length} 个`);

    const badTag = data.material.filter((m) =>
      text(m.tagCodes)
        .split(',')
        .filter(Boolean)
        .some((c) => !tagCodes.has(c)),
    );
    check('物料标签均在标签字典中', badTag.length === 0, `异常 ${badTag.length} 个`);

    const noUnit = nodes.filter((n) => !text(n.unit));
    check('BOM 节点均有单位', noUnit.length === 0, `缺单位 ${noUnit.length} 个`);

    const noKind = nodes.filter((n) => !text(n.nodeKind));
    check('BOM 节点均有 nodeKind', noKind.length === 0, `缺 nodeKind ${noKind.length} 个`);

    const bomNos = schemes.map((s) => text(s.bomNo)).filter(Boolean);
    // 版本族允许同一 bomNo 的 DRAFT（升版/修订）与 PUBLISHED 并存；同编码同状态必须唯一
    const bomKeys = schemes.map((s) => `${text(s.bomNo)}#${text(s.versionStatus) || 'UNKNOWN'}`);
    check(
      '每个 BOM 方案有方案编码且同编码同状态唯一（DRAFT/PUBLISHED 可并存）',
      bomNos.length === schemes.length && new Set(bomKeys).size === bomKeys.length,
      `编码 ${bomNos.length}/${schemes.length}，同编码同状态 ${new Set(bomKeys).size}/${bomKeys.length}`,
    );

    const badRoot = schemes.filter((s) => !s.rootMaterialId || !materialIds.has(text(s.rootMaterialId)));
    check('适用主体物料有效', badRoot.length === 0, `异常 ${badRoot.length} 个`);

    const refNodes = nodes.filter((n) => text(n.nodeKind) === 'REF');
    const badRef = refNodes.filter((n) => {
      const targetScheme = schemeById.get(text(n.refBomSchemeId));
      if (!targetScheme) return true;
      const targetNodes = nodesByScheme.get(text(n.refBomSchemeId)) ?? [];
      const target = targetNodes.find((x) => text(x.id) === text(n.refBomNodeId));
      if (!target) return true;
      return !targetNodes.some((x) => text(x.parentId) === text(target.id));
    });
    check('REF 目标存在且为非叶节点', badRef.length === 0, `REF ${refNodes.length} 个，异常 ${badRef.length}`);

    const unpublishedRef = refNodes.filter(
      (n) => schemeById.get(text(n.refBomSchemeId))?.versionStatus !== 'PUBLISHED',
    );
    check('REF 目标方案均已发布', unpublishedRef.length === 0, `未发布 ${unpublishedRef.length}`);

    // 引用图无环 + 深度
    const edges = new Map<string, Set<string>>();
    for (const n of refNodes) {
      const from = text(n.bomSchemeId);
      const to = text(n.refBomSchemeId);
      const set = edges.get(from) ?? new Set<string>();
      set.add(to);
      edges.set(from, set);
    }
    let hasCycle = false;
    const visit = (id: string, stack: Set<string>, done: Set<string>): number => {
      if (stack.has(id)) {
        hasCycle = true;
        return 0;
      }
      if (done.has(id)) return 0;
      stack.add(id);
      let depth = 1;
      for (const next of edges.get(id) ?? []) {
        depth = Math.max(depth, 1 + visit(next, stack, done));
      }
      stack.delete(id);
      done.add(id);
      return depth;
    };
    const done = new Set<string>();
    let maxDepth = 0;
    for (const s of schemes) maxDepth = Math.max(maxDepth, visit(text(s.id), new Set(), done));
    check('BOM 引用无环', !hasCycle);
    check('BOM 引用深度 ≤ 6', maxDepth <= 6, `最深 ${maxDepth}`);

    // 展开：引用子件被带入
    const mlgScheme = schemes.find((s) => text(s.bomNo) === 'BOM-A320-MLG-001');
    const mlgRows = mlgScheme ? await expandScheme(text(mlgScheme.id)).catch(() => []) : [];
    check(
      '展开清单包含引用子件',
      mlgRows.some((r) => r.viaRef),
      `${mlgRows.length} 行，引用 ${mlgRows.filter((r) => r.viaRef).length} 行`,
    );

    const instRows = data.bomInstanceNode;
    const withPath = instRows.filter((r) => text(r.occurrencePath));
    check('BOM 实例节点含出现路径', withPath.length === instRows.length, `${withPath.length}/${instRows.length}`);

    const legacyCollabField = data.opMaterial.filter((m) => 'isCollaboration' in m);
    check(
      '工序物料已无 isCollaboration 字段（协作性只看物料标签）',
      legacyCollabField.length === 0,
      `残留 ${legacyCollabField.length} 条`,
    );

    const sub = data.materialSubstitution;
    check('存在等效互换关系（演示版本族）', sub.some((s) => text(s.relationType) === 'EQUIVALENT'), `${sub.length} 条`);
  }

  console.log('\n[引用完整性]');
  check('工位 ≥ 10', data.workstation.length >= 10, `${data.workstation.length}`);  check('工卡.workstationId 有效', data.card.every((c) => !c.workstationId || wsIds.has(text(c.workstationId))));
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
  // ── WBS 五层结构与状态一致性（单台计划） ──
  const wbsById = new Map(data.wbs.filter((w) => w.id).map((w) => [text(w.id), w]));
  const cardByWbsId = new Map(data.card.filter((c) => c.wbsNodeId).map((c) => [text(c.wbsNodeId), c]));
  const wbsOfOrder = (orderId: string) => data.wbs.filter((w) => text(w.workshopOrderId) === orderId);
  const multiRootOrders = data.order.filter((o) => {
    const roots = wbsOfOrder(text(o.id)).filter((w) => !w.parentId);
    return roots.length !== 1;
  });
  check(
    '每个令号 WBS 单根',
    multiRootOrders.length === 0,
    multiRootOrders.length ? multiRootOrders.map((o) => text(o.workshopOrderNo)).join(',') : `令号 ${data.order.length} 个`,
  );
  const notFiveLevel = data.order.filter((o) => {
    const types = new Set(wbsOfOrder(text(o.id)).map((w) => text(w.nodeType)));
    return !['ROOT', 'PHASE', 'PACKAGE', 'GROUP', 'TASK'].every((t) => types.has(t));
  });
  check(
    '每个令号 WBS 五层齐全（ROOT/PHASE/PACKAGE/GROUP/TASK）',
    notFiveLevel.length === 0,
    notFiveLevel.length ? notFiveLevel.map((o) => text(o.workshopOrderNo)).join(',') : `令号 ${data.order.length} 个`,
  );
  const badWbsChain = data.wbs.filter((w) => {
    if (w.nodeType !== 'TASK') return false;
    const chain: string[] = [];
    let cur = wbsById.get(text(w.parentId));
    let guard = 0;
    while (cur && guard < 10) {
      guard += 1;
      chain.push(text(cur.nodeType));
      cur = cur.parentId ? wbsById.get(text(cur.parentId)) : undefined;
    }
    return chain.join('>') !== 'GROUP>PACKAGE>PHASE>ROOT';
  });
  check(
    'WBS TASK 层级链完整（GROUP→PACKAGE→PHASE→ROOT）',
    badWbsChain.length === 0,
    badWbsChain.length ? `${badWbsChain.length} 条异常：${badWbsChain.slice(0, 3).map((w) => text(w.code)).join(',')}` : `${data.wbs.filter((w) => w.nodeType === 'TASK').length} 个 TASK`,
  );
  const wbsTaskStatusMismatch = data.wbs.filter((w) => {
    if (w.nodeType !== 'TASK') return false;
    const card = cardByWbsId.get(text(w.id));
    return card && text(card.status) !== text(w.status);
  });
  check(
    'WBS TASK 状态与工卡一致',
    wbsTaskStatusMismatch.length === 0,
    wbsTaskStatusMismatch.length ? `${wbsTaskStatusMismatch.length} 条不一致` : '全部一致',
  );
  const wbsTaskRoutineMismatch = data.wbs.filter((w) => {
    if (w.nodeType !== 'TASK') return false;
    const card = cardByWbsId.get(text(w.id));
    return card && Boolean(card.isRoutine ?? true) !== Boolean(w.isRoutine);
  });
  check(
    'WBS TASK 例行/非例行标记与工卡一致',
    wbsTaskRoutineMismatch.length === 0,
    wbsTaskRoutineMismatch.length ? `${wbsTaskRoutineMismatch.length} 条不一致` : '全部一致',
  );
  const unclosedOrders = data.order.filter((o) => {
    const cards = data.card.filter((c) => text(c.workshopOrderId) === text(o.id));
    if (cards.length === 0) return false;
    if (!cards.every((c) => ['REPAIR_DONE', 'CANCELLED'].includes(text(c.status)))) return false;
    const anyDone = cards.some((c) => text(c.status) === 'REPAIR_DONE');
    const expected = anyDone ? 'COMPLETED' : 'CANCELLED';
    const root = wbsOfOrder(text(o.id)).find((w) => w.nodeType === 'ROOT');
    return text(o.status) !== expected || text(root?.status) !== (anyDone ? 'REPAIR_DONE' : 'CANCELLED');
  });
  check(
    '全部工卡终态的令号已自动收口（令号状态与 WBS 根一致）',
    unclosedOrders.length === 0,
    unclosedOrders.length ? unclosedOrders.map((o) => `${text(o.workshopOrderNo)}:${text(o.status)}`).join(',') : '全部已收口',
  );
  // 计划一致性：工卡 / 单台任务起始 = 首个计划时段（历史漂移修复后应恒等）
  const slotStartOf = (s: Row): { date: string; half: 'AM' | 'PM' } | null => {
    const raw = text(s.slotDate);
    const half: 'AM' | 'PM' = text(s.halfDay).toUpperCase() === 'PM' ? 'PM' : 'AM';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { date: raw, half };
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    const local = new Date(d.getTime() + 8 * 3600 * 1000);
    return {
      date: `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}-${String(local.getUTCDate()).padStart(2, '0')}`,
      half,
    };
  };
  const slotsByCard = new Map<string, Row[]>();
  for (const s of data.slot) {
    const key = text(s.workCardId);
    slotsByCard.set(key, [...(slotsByCard.get(key) ?? []), s]);
  }
  const firstSlotOf = (cardId: string) => {
    const list = (slotsByCard.get(cardId) ?? [])
      .map((s) => ({ raw: s, ref: slotStartOf(s) }))
      .filter((x) => x.ref) as Array<{ raw: Row; ref: { date: string; half: 'AM' | 'PM' } }>;
    list.sort((a, b) =>
      a.ref.date === b.ref.date
        ? (a.ref.half === 'PM' ? 1 : 0) - (b.ref.half === 'PM' ? 1 : 0)
        : a.ref.date.localeCompare(b.ref.date),
    );
    return list[0]?.ref ?? null;
  };
  const taskByCard = new Map(data.task.filter((t) => t.workCardId).map((t) => [text(t.workCardId), t]));
  const cardStartDrift = data.card.filter((c) => {
    const first = firstSlotOf(text(c.id));
    if (!first) return false;
    return (
      text(c.plannedDate) !== first.date ||
      (text(c.plannedHalfDay).toUpperCase() === 'PM' ? 'PM' : 'AM') !== first.half
    );
  });
  check(
    '工卡计划起始与首个计划时段一致',
    cardStartDrift.length === 0,
    cardStartDrift.length ? `${cardStartDrift.length} 条漂移：${cardStartDrift.slice(0, 5).map((c) => text(c.workCardNo)).join(',')}` : '全部一致',
  );
  const taskStartDrift = data.card.filter((c) => {
    const first = firstSlotOf(text(c.id));
    const task = taskByCard.get(text(c.id));
    if (!first || !task) return false;
    return (
      text(task.plannedDate) !== first.date ||
      (text(task.plannedHalfDay).toUpperCase() === 'PM' ? 'PM' : 'AM') !== first.half
    );
  });
  check(
    '单台计划任务起始与首个计划时段一致',
    taskStartDrift.length === 0,
    taskStartDrift.length ? `${taskStartDrift.length} 条漂移` : '全部一致',
  );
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
