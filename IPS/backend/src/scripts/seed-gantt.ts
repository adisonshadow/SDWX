/**
 * 排产甘特图演示数据（幂等）
 *
 * 甘特图按「令号 → 工卡 + 工卡任务（plannedDate/plannedHalfDay）」画条带，
 * 这里造一个当天的令号 `GAN-DEMO-001`：12 张工卡分布在今天起 7 天内，
 * 带排产任务、工位、工时和工卡 DAG 边，方便演示甘特的日/周/月视图和前置关系。
 *
 * 用法（IPS/backend 下）：
 *   pnpm exec tsx src/scripts/seed-gantt.ts            # dry-run
 *   pnpm exec tsx src/scripts/seed-gantt.ts --apply    # 清理旧演示令号并重建
 */
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const ORDER_NO = 'GAN-DEMO-001';
const CARD_PREFIX = 'GAN-WC';

const log = (msg: string) => console.log(msg);

function dateKey(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface CardPlan {
  no: string;
  dayOffset: number;
  half: 'AM' | 'PM';
  status: string;
  hours: number;
  progress: number;
}

const CARD_PLANS: CardPlan[] = [
  { no: `${CARD_PREFIX}-13`, dayOffset: -3, half: 'AM', status: 'REPAIR_DONE', hours: 3, progress: 100 },
  { no: `${CARD_PREFIX}-14`, dayOffset: -2, half: 'PM', status: 'CANCELLED', hours: 2, progress: 0 },
  { no: `${CARD_PREFIX}-01`, dayOffset: 0, half: 'AM', status: 'REPAIRING', hours: 4, progress: 40 },
  { no: `${CARD_PREFIX}-02`, dayOffset: 0, half: 'PM', status: 'REPAIRING', hours: 4, progress: 55 },
  { no: `${CARD_PREFIX}-03`, dayOffset: 1, half: 'AM', status: 'REPAIRING', hours: 3, progress: 30 },
  { no: `${CARD_PREFIX}-04`, dayOffset: 1, half: 'PM', status: 'PENDING_EFFECTIVE', hours: 2, progress: 0 },
  { no: `${CARD_PREFIX}-05`, dayOffset: 2, half: 'AM', status: 'REPAIRING', hours: 6, progress: 60 },
  { no: `${CARD_PREFIX}-06`, dayOffset: 3, half: 'AM', status: 'PENDING_REPAIR', hours: 4, progress: 0 },
  { no: `${CARD_PREFIX}-07`, dayOffset: 3, half: 'PM', status: 'KIT_SUSPENDED', hours: 2, progress: 0 },
  { no: `${CARD_PREFIX}-08`, dayOffset: 4, half: 'AM', status: 'PENDING_EFFECTIVE', hours: 5, progress: 0 },
  { no: `${CARD_PREFIX}-09`, dayOffset: 5, half: 'AM', status: 'PENDING_EFFECTIVE', hours: 3, progress: 0 },
  { no: `${CARD_PREFIX}-10`, dayOffset: 5, half: 'PM', status: 'REPAIRING', hours: 4, progress: 20 },
  { no: `${CARD_PREFIX}-11`, dayOffset: 6, half: 'AM', status: 'PENDING_REPAIR', hours: 2, progress: 0 },
  { no: `${CARD_PREFIX}-12`, dayOffset: 6, half: 'PM', status: 'REPAIR_DONE', hours: 5, progress: 100 },
];

/** 工卡 DAG：前置 → 后续（用于甘特「前置数」与依赖线） */
const EDGE_PAIRS: Array<[string, string, boolean]> = [
  ['01', '02', true],
  ['02', '03', true],
  ['03', '04', true],
  ['04', '05', true],
  ['01', '06', false],
  ['06', '07', true],
  ['07', '08', true],
  ['08', '09', true],
  ['09', '10', true],
  ['10', '11', true],
  ['11', '12', true],
  ['05', '12', false],
];

async function cleanupExisting(): Promise<boolean> {
  const found = await eadafClient.findFiltered<Record<string, unknown>>(
    EADAF_ROUTES.workshopOrder,
    { workshopOrderNo: ORDER_NO },
    { limit: 5 },
  );
  const order = found.items[0];
  if (!order?.id) return false;

  const orderId = String(order.id);
  log(`清理旧演示令号 ${ORDER_NO}（${orderId.slice(0, 8)}）…`);

  const cards = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCard, {
    filter: { workshopOrderId: orderId },
  });
  const cardIds = new Set(cards.items.map((card) => String(card.id)));

  // 计划时段是负荷/利用率的数据源，先按工卡清理，避免留下孤儿时段
  const slots = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCardPlanSlot);
  for (const slot of slots.items) {
    if (!cardIds.has(String(slot.workCardId))) continue;
    if (APPLY && slot.id) await eadafClient.deleteOne(EADAF_ROUTES.workCardPlanSlot, String(slot.id));
  }

  for (const card of cards.items) {
    log(`  - 工卡 ${String(card.workCardNo ?? card.id)}`);
    if (APPLY && card.id) await eadafClient.deleteOne(EADAF_ROUTES.workCard, String(card.id));
  }

  // 工卡任务（甘特条带/单台计划依赖）：按已删工卡清理，并顺带清理历史悬空任务
  const allTasks = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCardTask);
  for (const task of allTasks.items) {
    const taskCardId = String(task.workCardId ?? '');
    if (!cardIds.has(taskCardId)) continue;
    if (APPLY && task.id) await eadafClient.deleteOne(EADAF_ROUTES.workCardTask, String(task.id));
  }

  // WBS 节点（工卡 wbsNodeId 关联）：按令号清理
  const wbsNodes = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.wbsNode, {
    filter: { workshopOrderId: orderId },
  });
  for (const node of wbsNodes.items) {
    if (APPLY && node.id) await eadafClient.deleteOne(EADAF_ROUTES.wbsNode, String(node.id));
  }

  const edges = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCardEdge);
  for (const edge of edges.items) {
    const from = String(edge.fromWorkCardId ?? '');
    const to = String(edge.toWorkCardId ?? '');
    if (!cardIds.has(from) && !cardIds.has(to)) continue;
    if (APPLY && edge.id) await eadafClient.deleteOne(EADAF_ROUTES.workCardEdge, String(edge.id));
  }

  const plans = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.singleUnitPlan, {
    filter: { workshopOrderId: orderId },
  });
  for (const plan of plans.items) {
    if (APPLY && plan.id) await eadafClient.deleteOne(EADAF_ROUTES.singleUnitPlan, String(plan.id));
  }

  // 演示用工序实例（卡片删除后按 sourceNodeNo 前缀清理）
  const instances = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.operationInstance);
  for (const instance of instances.items) {
    if (!String(instance.sourceNodeNo ?? '').startsWith('GAN-')) continue;
    if (APPLY && instance.id) {
      await eadafClient.deleteOne(EADAF_ROUTES.operationInstance, String(instance.id));
    }
  }

  if (APPLY) {
    // 清理历史悬空任务（旧演示卡删除后遗留的 workCardTask）
    const remainingCards = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCard);
    const aliveIds = new Set(remainingCards.items.map((c) => String(c.id)));
    const tasksNow = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCardTask);
    for (const task of tasksNow.items) {
      if (!aliveIds.has(String(task.workCardId ?? '')) && task.id) {
        await eadafClient.deleteOne(EADAF_ROUTES.workCardTask, String(task.id));
      }
    }
    await eadafClient.deleteOne(EADAF_ROUTES.workshopOrder, orderId);
  }
  log('  清理完成');
  return true;
}

async function main(): Promise<void> {
  log(`== 排产甘特演示数据 ${ORDER_NO}（${APPLY ? 'APPLY' : 'DRY-RUN'}）`);

  const templateOrderRes = await eadafClient.findFiltered<Record<string, unknown>>(
    EADAF_ROUTES.workshopOrder,
    { workshopOrderNo: 'LG-LH-20261101' },
    { limit: 1 },
  );
  const templateOrder = templateOrderRes.items[0] ?? null;
  if (!templateOrder) throw new Error('缺少模板令号 LG-LH-20261101，请先跑 seed:demo');

  const templateCards = await eadafClient.findFiltered<Record<string, unknown>>(
    EADAF_ROUTES.workCard,
    { workshopOrderId: String(templateOrder.id) },
    { limit: 100 },
  );
  if (!templateCards.items.length) throw new Error('模板令号下没有工卡');

  // 工卡对 operationInstanceId 有唯一约束：每张演示工卡都要造一条新的工序实例，
  // 这里从模板工卡的工序实例里取 bopInstanceId / processOperationId 作模板。
  const allInstances = await eadafClient.findAll<Record<string, unknown>>(
    EADAF_ROUTES.operationInstance,
  );
  const instanceById = new Map(
    allInstances.items.map((instance) => [String(instance.id), instance]),
  );
  const templateInstances = templateCards.items
    .map((card) => instanceById.get(String(card.operationInstanceId)))
    .filter((instance): instance is Record<string, unknown> => Boolean(instance));
  if (!templateInstances.length) throw new Error('模板工卡的工序实例不存在');

  const workstations = (await repo.workstationRepo.list()).items.filter((ws) => ws.enabled !== false);
  if (!workstations.length) throw new Error('没有启用的工位');

  await cleanupExisting();

  if (!APPLY) {
    log('\n[dry-run] 将创建：');
    log(`  令号 ${ORDER_NO}：${dateKey(-3)} ~ ${dateKey(9)}，产品 ${String(templateOrder.productId).slice(0, 8)}，修理方式 ${String(templateOrder.repairMethod)}`);
    log(`  单台计划 1 条、工卡 ${CARD_PLANS.length} 张、排产任务 ${CARD_PLANS.length} 条、工卡边 ${EDGE_PAIRS.length} 条`);
    for (const plan of CARD_PLANS) {
      log(`   - ${plan.no}  ${dateKey(plan.dayOffset)} ${plan.half}  ${plan.status}  ${plan.hours}h`);
    }
    log('\n加 --apply 才会写入。');
    return;
  }

  const order = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.workshopOrder, {
    workshopOrderNo: ORDER_NO,
    name: `${ORDER_NO} 排产甘特演示`,
    factoryOrderId: templateOrder.factoryOrderId,
    productId: templateOrder.productId,
    repairMethod: templateOrder.repairMethod,
    bopSchemeId: templateOrder.bopSchemeId ?? undefined,
    planStartDate: dateKey(-3),
    planEndDate: dateKey(9),
    status: 'IN_PROGRESS',
  });
  log(`\n+ 令号 ${ORDER_NO}（${String(order.id).slice(0, 8)}）`);

  const plan = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.singleUnitPlan, {
    name: `${ORDER_NO} 单台计划`,
    workshopOrderId: order.id,
  });
  log(`+ 单台计划（${String(plan.id).slice(0, 8)}）`);

  // WBS 五层（ROOT/PHASE/PACKAGE/GROUP/TASK）：为演示工卡提供合法 wbsNodeId，避免「工卡.wbsNodeId 无效」
  const rootCode = `WBS-${ORDER_NO}`;
  const wbsBase = {
    workshopOrderId: order.id,
    singleUnitPlanId: plan.id,
    isRoutine: true,
    isMaterialBundle: false,
  };
  const wbsRoot = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.wbsNode, {
    ...wbsBase,
    code: rootCode,
    name: `${ORDER_NO} 排产甘特演示`,
    level: 0,
    nodeType: 'ROOT',
    mpath: rootCode,
    sortOrder: 0,
    status: 'PENDING_ACCEPT',
    processName: '排产甘特演示总目标',
  });
  const wbsPhase = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.wbsNode, {
    ...wbsBase,
    code: `${rootCode}-L2-01`,
    name: '工卡执行阶段',
    level: 1,
    nodeType: 'PHASE',
    parentId: wbsRoot.id,
    mpath: `${rootCode}/${rootCode}-L2-01`,
    sortOrder: 1,
    status: 'PENDING_ACCEPT',
  });
  const wbsPkg = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.wbsNode, {
    ...wbsBase,
    code: `${rootCode}-L3-01`,
    name: '排产任务作业包',
    level: 2,
    nodeType: 'PACKAGE',
    parentId: wbsPhase.id,
    mpath: `${rootCode}/${rootCode}-L2-01/${rootCode}-L3-01`,
    sortOrder: 1,
    status: 'PENDING_ACCEPT',
  });
  const wbsGroup = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.wbsNode, {
    ...wbsBase,
    code: `${rootCode}-L4-01`,
    name: '甘特演示作业组',
    level: 3,
    nodeType: 'GROUP',
    parentId: wbsPkg.id,
    mpath: `${rootCode}/${rootCode}-L2-01/${rootCode}-L3-01/${rootCode}-L4-01`,
    sortOrder: 1,
    status: 'PENDING_ACCEPT',
  });

  const cardIdByNo = new Map<string, string>();
  let templateIndex = 0;
  for (let i = 0; i < CARD_PLANS.length; i += 1) {
    const item = CARD_PLANS[i];
    const templateInstance = templateInstances[templateIndex % templateInstances.length];
    templateIndex += 1;
    const ws = workstations[i % workstations.length];
    const plannedDate = dateKey(item.dayOffset);

    const opInstance = await eadafClient.create<Record<string, unknown>>(
      EADAF_ROUTES.operationInstance,
      {
        name: `${item.no} 工序实例`,
        bopInstanceId: templateInstance.bopInstanceId,
        processOperationId: templateInstance.processOperationId,
        sourceNodeNo: `GAN-${item.no}`,
        isRoutine: true,
      },
    );

    const card = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.workCard, {
      workCardNo: item.no,
      name: `${item.no} 演示工卡`,
      workshopOrderId: order.id,
      operationInstanceId: opInstance.id,
      status: item.status,
      isRoutine: true,
      kitRequired: item.status === 'KIT_SUSPENDED',
      priority: 'ROUTINE',
      occupiesPipeline: item.status === 'REPAIRING',
      workstationId: ws.id,
      stationType: ws.stationType ?? undefined,
      plannedDate,
      plannedHalfDay: item.half,
      standardHours: item.hours,
      selectedHours: item.hours,
      progress: item.progress,
      acceptOperatorName: '演示数据',
    });
    cardIdByNo.set(item.no.slice(-2), String(card.id));

    const cardTask = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.workCardTask, {
      name: `${item.no} 排产任务`,
      workCardId: card.id,
      singleUnitPlanId: plan.id,
      plannedDate,
      plannedHalfDay: item.half,
      wbsOrder: i + 1,
    });

    // WBS L5 任务节点 + 回填工卡 wbsNodeId
    const wbsTask = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.wbsNode, {
      ...wbsBase,
      code: `${rootCode}-L5-${String(i + 1).padStart(3, '0')}`,
      name: `${item.no} 排产任务`,
      level: 4,
      nodeType: 'TASK',
      parentId: wbsGroup.id,
      mpath: `${rootCode}/${rootCode}-L2-01/${rootCode}-L3-01/${rootCode}-L4-01/${rootCode}-L5-${String(i + 1).padStart(3, '0')}`,
      sortOrder: i + 1,
      status: item.status,
      operationInstanceId: opInstance.id,
      workstationId: ws.id,
      workstationType: ws.stationType ?? 'special',
      workCardTaskId: cardTask.id,
      processName: `${item.no} 演示工卡`,
      estimatedMinutes: Math.round(item.hours * 60),
    });
    await eadafClient.update(EADAF_ROUTES.workCard, String(card.id), { wbsNodeId: wbsTask.id });

    // 计划时段（WorkCardPlanSlot）是工位负荷/利用率的唯一数据源
    if (item.status !== 'CANCELLED') {
      const slotCount = Math.max(1, Math.ceil(item.hours / 4));
      let remaining = item.hours;
      let cursorDate = plannedDate;
      let cursorHalf: 'AM' | 'PM' = item.half;
      for (let s = 0; s < slotCount && remaining > 0; s += 1) {
        const slotHours = Math.min(4, remaining);
        await eadafClient.create(EADAF_ROUTES.workCardPlanSlot, {
          workCardId: card.id,
          workstationId: ws.id,
          slotDate: new Date(`${cursorDate}T00:00:00+08:00`).toISOString(),
          halfDay: cursorHalf,
          hours: slotHours,
          seq: s + 1,
          name: `${item.no} ${cursorDate} ${cursorHalf}`,
        });
        remaining -= slotHours;
        if (cursorHalf === 'AM') {
          cursorHalf = 'PM';
        } else {
          const next = new Date(`${cursorDate}T00:00:00`);
          next.setDate(next.getDate() + 1);
          cursorDate = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
          cursorHalf = 'AM';
        }
      }
    }

    log(`+ 工卡 ${item.no}  ${plannedDate} ${item.half}  ${item.status}  ${item.hours}h  @${ws.stationNo}`);
  }

  for (const [from, to, mandatory] of EDGE_PAIRS) {
    const fromId = cardIdByNo.get(from);
    const toId = cardIdByNo.get(to);
    if (!fromId || !toId) continue;
    await eadafClient.create(EADAF_ROUTES.workCardEdge, {
      fromWorkCardId: fromId,
      toWorkCardId: toId,
      edgeType: 'NORMAL',
      isMandatory: mandatory,
    });
  }
  log(`+ 工卡边 ${EDGE_PAIRS.length} 条`);

  const cardCount = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCard, {
    filter: { workshopOrderId: order.id },
  });
  log(`\n完成：${ORDER_NO} 工卡 ${cardCount.items.length} 张，排产任务 ${CARD_PLANS.length} 条。`);
  log(`甘特页：/viz/gantt?orders=${String(order.id)}`);
}

main().catch((e: unknown) => {
  console.error(`\n失败：${(e as Error).message}`);
  process.exit(1);
});
