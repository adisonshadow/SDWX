/**
 * 业务编排路由 (/api/ips/*)
 *
 * 全部经 authenticate 中间件保护。
 * 数据存取经 repositories → EADAFClient → EADAF（routePath 格式 IPS/{module}/{Entity}）。
 * 响应信封 { code, message, data }；写操作带 WS 广播。
 *
 * 通用 CRUD 代理见 crud.routes.ts（/api/ips/crud/*），覆盖全部实体基础增删改查。
 * 本文件实现按 docs/模块的 业务工作流编排端点。
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { opHub } from '../ws/opHub.js';
import * as repo from '../eadaf/repositories.js';
import { parsePageParams, toListPayload } from '../lib/paging.js';
import { ok, fail, handleError } from '../lib/response.js';
import { parseOr400, parseQueryOr400 } from '../lib/validate.js';
import { WS_EVENTS } from '@fmms/shared/ips';

export const opRouter = Router();
opRouter.use(authenticate);

/** 操作人信息（取自 req.user） */
function operator(req: { user?: { user_id?: string; id?: string; name?: string; username?: string } }): {
  id: string;
  name: string;
} {
  return {
    id: req.user?.user_id ?? req.user?.id ?? 'unknown',
    name: req.user?.name ?? req.user?.username ?? '',
  };
}

/** 今天 00:00（服务器本地时区） */
function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/** [今天, 今天+days) 的时间窗，用于负荷/利用率按 horizon 聚合 */
function horizonRange(days: number): { start: Date; end: Date; days: number } {
  const start = startOfToday();
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  return { start, end, days };
}

function inHorizon(value: unknown, start: Date, end: Date): boolean {
  if (!value) return false;
  const date = new Date(String(value));
  return !Number.isNaN(date.getTime()) && date >= start && date < end;
}

/** 日期/时间字符串加天数；无法解析时返回 undefined */
function addDaysToDate(value: unknown, days: number): string | undefined {
  if (!value) return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return undefined;
  date.setDate(date.getDate() + days);
  const text = String(value);
  // 原值是纯日期（YYYY-MM-DD）时保持纯日期，避免前后端比较口径变化
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? date.toISOString().slice(0, 10) : date.toISOString();
}

/** EADAF 对已建模字段不接受 null；创建/更新前剔除空值 */
function withoutNulls(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value === null || value === undefined) continue;
    out[key] = value;
  }
  return out;
}

/**
 * 工位有效产能（唯一口径）：取 WorkstationCapacity 中 effectiveFrom ≤ 今天的最新一条；
 * 没有配置时才回退到 Workstation.dailyLoadHours。负荷、利用率、排产引擎统一用本函数。
 */
async function effectiveCapacityOf(ws: {
  id?: string | null;
  dailyLoadHours?: unknown;
  pipelineCapacityFactor?: unknown;
}): Promise<{ dailyLoadHours: number; pipelineCapacityFactor: number; effectiveFrom: string | null; source: string }> {
  let effective: { dailyLoadHours?: unknown; pipelineCapacityFactor?: unknown; effectiveFrom?: unknown } | undefined;
  if (ws.id) {
    const caps = await repo.workstationCapacityRepo.listByWorkstation(ws.id);
    const today = new Date().toISOString().slice(0, 10);
    effective = caps.items
      .filter((c) => !c.effectiveFrom || String(c.effectiveFrom).slice(0, 10) <= today)
      .sort((a, b) => String(b.effectiveFrom ?? '').localeCompare(String(a.effectiveFrom ?? '')))[0];
  }
  return {
    dailyLoadHours: Number(effective?.dailyLoadHours ?? ws.dailyLoadHours ?? 8),
    pipelineCapacityFactor: Number(
      effective?.pipelineCapacityFactor ?? ws.pipelineCapacityFactor ?? 1,
    ),
    effectiveFrom: effective?.effectiveFrom ? String(effective.effectiveFrom).slice(0, 10) : null,
    source: effective ? 'WorkstationCapacity' : 'Workstation.dailyLoadHours',
  };
}

/** 工卡状态守卫：终态不允许再流转 */
const TERMINAL_CARD_STATUSES = new Set(['REPAIR_DONE', 'CANCELLED']);

function rejectTerminalCard(
  card: { status?: string | null; workCardNo?: string | null },
  res: Parameters<typeof fail>[0],
): boolean {
  if (card.status && TERMINAL_CARD_STATUSES.has(card.status)) {
    fail(res, 409, `工卡 ${card.workCardNo ?? ''} 已处于终态 ${card.status}，不能再操作`, null);
    return true;
  }
  return false;
}

function requireCardStatus(
  card: { status?: string | null; workCardNo?: string | null },
  allowed: string[],
  res: Parameters<typeof fail>[0],
): boolean {
  if (card.status && !allowed.includes(card.status)) {
    fail(
      res,
      409,
      `工卡 ${card.workCardNo ?? ''} 当前状态为 ${card.status}，不允许该操作（需要 ${allowed.join('/')}）`,
      null,
    );
    return true;
  }
  return false;
}

// ═══════════════════════════════════════════
// 主数据查询（聚合视图）
// ═══════════════════════════════════════════

/** 工位列表 */
opRouter.get('/workstations', async (req, res) => {
  try {
    const result = await repo.workstationRepo.list({
      ...(req.query.areaType ? { areaType: String(req.query.areaType) } : {}),
    });
    return ok(res, result);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 工序 / BOP 聚合读已迁至 craft.routes.ts（含工步边、物料、BOP 边） */

// ═══════════════════════════════════════════
// 令号投产向导
// ═══════════════════════════════════════════

const LaunchOrderSchema = z.object({
  factoryOrderId: z.string().min(1),
  productId: z.string().min(1),
  repairMethod: z.enum(['OVERHAUL', 'CHECK', 'DETECT', 'OIL_SEAL', 'TROUBLESHOOT']),
  bopSchemeId: z.string().min(1),
  workshopOrderNo: z.string().min(1).optional(),
  planStartDate: z.string().optional(),
  planEndDate: z.string().optional(),
});

/**
 * 令号投产向导（完整链路）：
 * 校验主数据 → 车间令号 → BOP 实例（冻结方案版本）→ BOM 实例 → 单台计划 → WBS 根
 * → 按 BOP 节点生成 工序实例 / 工卡 / 工卡任务 / 计划时段 / 工步实例 / WBS L5 → 工卡 DAG。
 *
 * 工卡初始 PENDING_EFFECTIVE：需在「游离工卡池」生效后才进入工位管道。
 */
opRouter.post('/orders/launch', async (req, res) => {
  try {
    const body = parseOr400(req, res, LaunchOrderSchema);
    if (!body) return;

    // 0. 主数据校验：防止投产错配（产品型号 / 修理方式 / 方案状态）
    const [factoryOrder, product, bopScheme] = await Promise.all([
      repo.factoryOrderRepo.get(body.factoryOrderId).catch(() => null),
      repo.productRepo.get(body.productId).catch(() => null),
      repo.bopSchemeRepo.get(body.bopSchemeId).catch(() => null),
    ]);
    if (!factoryOrder) return fail(res, 400, '厂级指令不存在', null);
    if (!product) return fail(res, 400, '产品不存在', null);
    if (!bopScheme) return fail(res, 400, '维修方案不存在', null);
    if (bopScheme.versionStatus !== 'PUBLISHED') {
      return fail(res, 400, `维修方案不是已发布状态（当前 ${bopScheme.versionStatus}），不能投产`, null);
    }
    if (bopScheme.repairMethod !== body.repairMethod) {
      return fail(res, 400, `修理方式与方案不一致：方案=${bopScheme.repairMethod}，投产=${body.repairMethod}`, null);
    }
    if (bopScheme.productModel && product.model && bopScheme.productModel !== product.model) {
      return fail(res, 400, `产品型号与方案不一致：方案=${bopScheme.productModel}，产品=${product.model}`, null);
    }

    const bopNodes = await repo.bopOperationNodeRepo.listByScheme(body.bopSchemeId);
    if (bopNodes.items.length === 0) {
      return fail(res, 400, '维修方案没有工序节点，无法投产', null);
    }

    // 1. 车间令号
    const orderNo =
      body.workshopOrderNo ?? repo.genBizNo(`WO-${body.repairMethod.slice(0, 2)}`);
    const planStartDate = body.planStartDate ?? new Date().toISOString().slice(0, 10);
    const order = await repo.workshopOrderRepo.create(
      withoutNulls({
        workshopOrderNo: orderNo,
        name: `${product.name ?? product.productNo} ${body.repairMethod}`,
        factoryOrderId: body.factoryOrderId,
        productId: body.productId,
        repairMethod: body.repairMethod,
        bopSchemeId: body.bopSchemeId,
        planStartDate,
        planEndDate: body.planEndDate,
        status: 'RELEASED',
      }),
    );

    // 2. BOM 实例（若方案挂了 BOM，冻结一棵树）
    let bomInstanceId: string | null = null;
    if (bopScheme.bomSchemeId) {
      const bomScheme = await repo.bomSchemeRepo.get(bopScheme.bomSchemeId).catch(() => null);
      const bomInstance = await repo.bomInstanceRepo.create(
        withoutNulls({
          workshopOrderId: order.id,
          bomSchemeId: bopScheme.bomSchemeId,
          frozenSchemeVersion: Number(bomScheme?.version ?? 1),
          name: `${orderNo} BOM 实例`,
        }),
      );
      bomInstanceId = String(bomInstance.id ?? '') || null;
      if (bomInstanceId) {
        const bomNodes = await repo.bomSchemeNodeRepo.listByScheme(bopScheme.bomSchemeId);
        const createdBySchemeNode = new Map<string, string>();
        for (const node of bomNodes.items) {
          const created = await repo.bomInstanceNodeRepo.create(
            withoutNulls({
              bomInstanceId,
              materialId: node.materialId,
              nodeType: node.nodeType,
              quantity: node.quantity,
              name: node.name,
            }),
          );
          if (node.id && created.id) createdBySchemeNode.set(node.id, String(created.id));
        }
        for (const node of bomNodes.items) {
          const parentId = node.parentId ? createdBySchemeNode.get(node.parentId) : undefined;
          const currentId = node.id ? createdBySchemeNode.get(node.id) : undefined;
          if (parentId && currentId) {
            await repo.bomInstanceNodeRepo.update(currentId, { parentId });
          }
        }
      }
    }

    // 3. BOP 实例（冻结方案版本；挂了 BOM 就绑定 BOM 实例）
    const bopInstance = await repo.bopInstanceRepo.create({
      workshopOrderId: order.id,
      bopSchemeId: body.bopSchemeId,
      frozenSchemeVersion: Number(bopScheme.version ?? 1),
      name: bopScheme.name || `${orderNo} 维修方案实例`,
      ...(bomInstanceId ? { bomInstanceId } : {}),
    });

    // 4. 单台计划 + WBS 根
    const planName = `${orderNo} 单台计划`;
    const plan = await repo.singleUnitPlanRepo.create({
      workshopOrderId: order.id,
      name: planName,
    });
    const rootNode = await repo.wbsNodeRepo.create({
      code: `WBS-${orderNo}`,
      name: planName,
      level: 0,
      nodeType: 'ROOT',
      workshopOrderId: order.id,
      singleUnitPlanId: plan.id,
      isRoutine: true,
      isMaterialBundle: false,
      status: 'PENDING_EFFECTIVE',
      processName: product.name ?? product.productNo,
      processDescription: `${product.model ?? ''} ${body.repairMethod} 投产`,
    });

    // 5. BOP 节点 → 工序实例 / 工卡 / 任务 / 时段 / 工步实例 / WBS L5
    const workCards: Array<Record<string, unknown>> = [];
    const workstationByOperationId = new Map<string, { id?: string; stationType?: string | null }>();
    let seq = 1;
    let prevCardId: string | null = null;
    for (const node of bopNodes.items) {
      const processOp = node.operationId
        ? await repo.processOperationRepo.get(node.operationId).catch(() => null)
        : null;
      if (!processOp) {
        return fail(res, 400, `BOP 节点 ${node.nodeNo} 引用的标准工序不存在，无法投产`, null);
      }

      let workstation: { id?: string; stationType?: string | null } | undefined =
        node.operationId ? workstationByOperationId.get(node.operationId) : undefined;
      if (!workstation && processOp.defaultWorkstationId) {
        const ws = await repo.workstationRepo.get(processOp.defaultWorkstationId).catch(() => null);
        workstation = ws ? { id: ws.id, stationType: ws.stationType } : undefined;
        if (node.operationId) workstationByOperationId.set(node.operationId, workstation ?? {});
      }

      const opLabel = node.name || processOp.name || processOp.operationNo;
      const opInstance = await repo.operationInstanceRepo.create({
        bopInstanceId: bopInstance.id,
        processOperationId: processOp.id,
        sourceNodeNo: node.nodeNo,
        isRoutine: true,
        name: opLabel,
      });

      const plannedHalfDay = seq % 2 === 1 ? 'AM' : 'PM';
      const standardHours = Number(processOp.standardHours ?? 4);
      const card = await repo.workCardRepo.create(
        withoutNulls({
          workCardNo: repo.genWorkCardNo(orderNo, seq),
          name: opLabel,
          workshopOrderId: order.id,
          operationInstanceId: opInstance.id,
          bopInstanceId: bopInstance.id,
          status: 'PENDING_EFFECTIVE',
          isRoutine: processOp.category !== 'NON_ROUTINE',
          kitRequired: !!processOp.kitRequired,
          priority: processOp.category === 'NON_ROUTINE' ? 'NON_ROUTINE' : 'ROUTINE',
          workstationId: workstation?.id,
          stationType: workstation?.stationType,
          plannedDate: planStartDate,
          plannedHalfDay,
          standardHours,
          selectedHours: standardHours,
          occupiesPipeline: false,
          pipelineOrder: seq,
        }),
      );
      workCards.push(card as unknown as Record<string, unknown>);

      const task = await repo.workCardTaskRepo.create({
        workCardId: card.id,
        singleUnitPlanId: plan.id,
        plannedDate: planStartDate,
        plannedHalfDay,
        wbsOrder: seq,
        name: `${String(card.workCardNo ?? '')} 任务`,
      });

      if (workstation?.id) {
        await repo.workCardPlanSlotRepo.create({
          workCardId: card.id,
          workstationId: workstation.id,
          slotDate: new Date(`${planStartDate}T00:00:00+08:00`).toISOString(),
          halfDay: plannedHalfDay,
          hours: Math.min(standardHours, 4),
          seq: 1,
          name: `${String(card.workCardNo ?? '')} ${planStartDate} ${plannedHalfDay}`,
        });
      }

      const steps = await repo.processStepRepo.listByOperation(processOp.id ?? '').catch(() => ({ items: [] }));
      for (const step of steps.items) {
        await repo.stepInstanceRepo.create({
          operationInstanceId: opInstance.id,
          processStepId: step.id,
          stepNo: step.stepNo,
          isInspectionPoint: !!step.isInspectionPoint,
          status: 'PENDING',
          inspectionResult: 'PENDING',
          name: step.name ?? `${opLabel} ${step.stepNo}`,
        });
      }

      const taskNode = await repo.wbsNodeRepo.create(
        withoutNulls({
          code: `WBS-${orderNo}-L5-${String(seq).padStart(3, '0')}`,
          name: `${opLabel} 工卡任务`,
          level: 4,
          nodeType: 'TASK',
          parentId: rootNode.id,
          mpath: `WBS-${orderNo}/WBS-${orderNo}-L5-${String(seq).padStart(3, '0')}`,
          sortOrder: seq,
          workshopOrderId: order.id,
          singleUnitPlanId: plan.id,
          workstationId: workstation?.id,
          workstationType: workstation?.stationType,
          workCardTaskId: task.id,
          operationInstanceId: opInstance.id,
          isRoutine: true,
          isMaterialBundle: false,
          status: 'PENDING_EFFECTIVE',
          processName: opLabel,
          processDescription: `${opLabel}：按工艺要求执行并回填执行数据`,
          estimatedMinutes: Math.round(standardHours * 60),
        }),
      );
      await repo.workCardRepo.update(card.id!, { wbsNodeId: taskNode.id });

      if (prevCardId && card.id) {
        await repo.workCardEdgeRepo.create({
          fromWorkCardId: prevCardId,
          toWorkCardId: card.id,
          edgeType: 'NORMAL',
          isMandatory: true,
        });
      }
      prevCardId = card.id ?? prevCardId;
      seq += 1;
    }

    opHub.broadcastAll({
      type: WS_EVENTS.ORDER_LAUNCHED,
      payload: { workshopOrderId: order.id, workshopOrderNo: orderNo, workCardCount: workCards.length },
    });

    return ok(res, {
      workshopOrder: order,
      bopInstance,
      bomInstanceId,
      workCards,
      singleUnitPlanId: plan.id,
      wbsRootId: rootNode.id,
      counts: { workCards: workCards.length, bopNodes: bopNodes.items.length },
    });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 令号总览（令号 + 工卡列表 + 单台计划 + BOP 实例） */
opRouter.get('/orders/:workshopOrderId', async (req, res) => {
  try {
    const overview = await repo.getOrderOverview(req.params.workshopOrderId);
    return ok(res, overview);
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// WBS
// ═══════════════════════════════════════════

/** WBS 多级树（按令号） */
opRouter.get('/wbs/trees/:workshopOrderId', async (req, res) => {
  try {
    const nodes = await repo.wbsNodeRepo.listByOrder(req.params.workshopOrderId);
    const tree = repo.buildWbsTree(nodes.items);
    return ok(res, { tree, total: nodes.items.length });
  } catch (e) {
    return handleError(res, e);
  }
});

const WbsNodeUpdateSchema = z.object({
  code: z.string().optional(),
  name: z.string().optional(),
  level: z.number().int().optional(),
  nodeType: z.enum(['ROOT', 'TASK', 'GROUP', 'PHASE', 'PACKAGE']).optional(),
  parentId: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
  workstationId: z.string().nullable().optional(),
  status: z.string().optional(),
  remark: z.string().nullable().optional(),
});

/** 更新 WBS 节点 */
opRouter.patch('/wbs/nodes/:id', async (req, res) => {
  try {
    const body = parseOr400(req, res, WbsNodeUpdateSchema);
    if (!body) return;
    const updated = await repo.wbsNodeRepo.update(req.params.id, body);
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

const PostponeSchema = z.object({
  nodeIds: z.array(z.string()).min(1),
  days: z.number().int().positive(),
});

/** 批量顺延：WBS 节点 → 工卡任务/工卡/计划时段一起后移 */
opRouter.post('/wbs/nodes/postpone', async (req, res) => {
  try {
    const body = parseOr400(req, res, PostponeSchema);
    if (!body) return;
    const stamp = new Date().toISOString();
    let postponed = 0;
    let shiftedTasks = 0;
    let shiftedSlots = 0;

    for (const id of body.nodeIds) {
      const node = await repo.wbsNodeRepo.get(id);
      if (!node) continue;
      await repo.wbsNodeRepo.update(id, { remark: `顺延 ${body.days} 天 @ ${stamp}` });
      postponed += 1;

      if (!node.workCardTaskId) continue;
      const task = await repo.workCardTaskRepo.get(node.workCardTaskId);
      if (!task) continue;
      const taskDate = addDaysToDate(task.plannedDate, body.days);
      if (taskDate) {
        await repo.workCardTaskRepo.update(task.id!, { plannedDate: taskDate });
        shiftedTasks += 1;
      }
      if (!task.workCardId) continue;

      const card = await repo.workCardRepo.get(task.workCardId);
      if (card?.id) {
        const cardDate = addDaysToDate(card.plannedDate, body.days);
        if (cardDate) await repo.workCardRepo.update(card.id, { plannedDate: cardDate });
        const slots = await repo.workCardPlanSlotRepo.listByCard(card.id);
        for (const slot of slots.items) {
          const slotDate = addDaysToDate(slot.slotDate, body.days);
          if (slotDate && slot.id) {
            await repo.workCardPlanSlotRepo.update(slot.id, { slotDate });
            shiftedSlots += 1;
          }
        }
      }
    }

    opHub.broadcastAll({ type: WS_EVENTS.PIPELINE_CHANGED, payload: { reason: 'postpone', days: body.days } });
    return ok(res, { postponed, shiftedTasks, shiftedSlots });
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 工卡作业
// ═══════════════════════════════════════════

const WorkCardListQuerySchema = z.object({
  workshopOrderId: z.string().optional(),
  workstationId: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  /** 需要齐套的工卡 */
  kitRequired: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === true || v === 'true')),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().optional(),
});

/** 工卡列表（分页对齐 EADAF Skill §3.2.1：limit+skip → items+pagination） */
opRouter.get('/workcards', async (req, res) => {
  try {
    const q = parseQueryOr400(req, res, WorkCardListQuerySchema);
    if (!q) return;
    const filter: Record<string, unknown> = {};
    if (q.workshopOrderId) filter.workshopOrderId = q.workshopOrderId;
    if (q.workstationId) filter.workstationId = q.workstationId;
    if (q.status) filter.status = q.status;
    if (q.priority) filter.priority = q.priority;
    if (q.kitRequired !== undefined) filter.kitRequired = q.kitRequired;
    const pageParams = parsePageParams({
      page: q.page,
      pageSize: q.pageSize ?? q.limit,
      limit: q.limit,
    });
    const result = await repo.workCardRepo.list(filter, {
      limit: pageParams.limit,
      skip: pageParams.skip,
    });
    return ok(res, toListPayload(result, pageParams));
  } catch (e) {
    return handleError(res, e);
  }
});

/** 游离工卡池（待生效） */
opRouter.get('/workcards/floating', async (req, res) => {
  try {
    const filter: Record<string, unknown> = { status: 'PENDING_EFFECTIVE' };
    if (req.query.workstationId) filter.workstationId = String(req.query.workstationId);
    if (req.query.priority) filter.priority = String(req.query.priority);
    const result = await repo.workCardRepo.list(filter);
    return ok(res, result);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 工卡详情（聚合 工序/工步/齐套/DAG） */
opRouter.get('/workcards/:id', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    const [kitReqRaw, outsourcingRaw, outEdgesRaw, inEdgesRaw, opInstance, steps, workstation] =
      await Promise.all([
        repo.kitRequirementRepo.listByCard(req.params.id).then((r) => r.items).catch(() => []),
        repo.outsourcingRepo.listByCard(req.params.id).then((r) => r.items).catch(() => []),
        repo.workCardEdgeRepo.listByFrom(req.params.id).then((r) => r.items).catch(() => []),
        repo.workCardEdgeRepo.listByTo(req.params.id).then((r) => r.items).catch(() => []),
        card.operationInstanceId
          ? repo.operationInstanceRepo.get(card.operationInstanceId).catch(() => null)
          : Promise.resolve(null),
        card.operationInstanceId
          ? repo.stepInstanceRepo
              .listByOperation(card.operationInstanceId)
              .then((r) => r.items)
              .catch(() => [])
          : Promise.resolve([]),
        card.workstationId
          ? repo.workstationRepo.get(card.workstationId).catch(() => null)
          : Promise.resolve(null),
      ]);
    const kit = await repo.checkKit(req.params.id).catch(() => null);
    let operationLabel: string | null =
      opInstance?.name || card.name || opInstance?.sourceNodeNo || null;
    if (!operationLabel && opInstance?.processOperationId) {
      const processOp = await repo.processOperationRepo
        .get(opInstance.processOperationId)
        .catch(() => null);
      operationLabel = processOp?.name || processOp?.operationNo || null;
    }
    const workstationName = workstation
      ? `${workstation.stationNo}${workstation.name ? `（${workstation.name}）` : ''}`
      : null;

    /** 物料名称：齐套 / 委外共用，避免直接露 UUID */
    const materialIds = [
      ...new Set(
        [...kitReqRaw, ...outsourcingRaw]
          .map((r) => r.materialId)
          .filter((id): id is string => !!id),
      ),
    ];
    const materialLabelById = new Map<string, string>();
    await Promise.all(
      materialIds.map(async (mid) => {
        const m = await repo.materialRepo.get(mid).catch(() => null);
        if (!m) return;
        const label = [m.materialNo, m.name].filter(Boolean).join(' · ') || mid;
        materialLabelById.set(mid, label);
      }),
    );
    const kitRequirements = kitReqRaw.map((r) => ({
      ...r,
      materialLabel: r.materialId
        ? materialLabelById.get(r.materialId) || r.materialId
        : r.name || null,
    }));
    const outsourcing = outsourcingRaw.map((r) => ({
      ...r,
      materialLabel: r.materialId
        ? materialLabelById.get(r.materialId) || r.materialId
        : r.name || null,
    }));

    /** DAG 边两端工卡：工卡号 + 名称，避免直接露 UUID */
    const edgeCardIds = [
      ...new Set(
        [...outEdgesRaw, ...inEdgesRaw].flatMap((e) =>
          [e.fromWorkCardId, e.toWorkCardId].filter(Boolean),
        ),
      ),
    ];
    const edgeCardLabelById = new Map<string, string>();
    await Promise.all(
      edgeCardIds.map(async (cid) => {
        const c = await repo.workCardRepo.get(cid).catch(() => null);
        if (!c) return;
        const label = [c.workCardNo, c.name].filter(Boolean).join(' · ') || cid;
        edgeCardLabelById.set(cid, label);
      }),
    );
    const enrichEdge = (e: (typeof outEdgesRaw)[number]) => ({
      ...e,
      fromWorkCardLabel: edgeCardLabelById.get(e.fromWorkCardId) || e.fromWorkCardId,
      toWorkCardLabel: edgeCardLabelById.get(e.toWorkCardId) || e.toWorkCardId,
    });
    const outEdges = outEdgesRaw.map(enrichEdge);
    const inEdges = inEdgesRaw.map(enrichEdge);

    return ok(res, {
      workCard: card,
      operationInstance: opInstance
        ? { ...opInstance, name: opInstance.name || operationLabel }
        : null,
      workstationName,
      steps,
      kitRequirements,
      outsourcing,
      outEdges,
      inEdges,
      kit,
    });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 手动生效工卡（PENDING_EFFECTIVE → PENDING_ACCEPT，推工位） */
opRouter.post('/workcards/:id/effect', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (requireCardStatus(card, ['PENDING_EFFECTIVE'], res)) return;
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'PENDING_ACCEPT',
      occupiesPipeline: true,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_EFFECTED,
      payload: { id: req.params.id, status: 'PENDING_ACCEPT' },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 取消工卡（批量） */
const CancelSchema = z.object({ ids: z.array(z.string()).min(1) });
opRouter.post('/workcards/cancel', async (req, res) => {
  try {
    const body = parseOr400(req, res, CancelSchema);
    if (!body) return;
    const cancelled: string[] = [];
    const skipped: Array<{ id: string; status?: string | null }> = [];
    for (const id of body.ids) {
      const card = await repo.workCardRepo.get(id);
      if (!card) continue;
      if (TERMINAL_CARD_STATUSES.has(String(card.status))) {
        skipped.push({ id, status: card.status });
        continue;
      }
      await repo.workCardRepo.update(id, { status: 'CANCELLED', occupiesPipeline: false });
      cancelled.push(id);
    }
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_CANCELLED,
      payload: { ids: cancelled, status: 'CANCELLED' },
    });
    return ok(res, { cancelled: cancelled.length, skipped });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 接受工卡（PENDING_ACCEPT / PENDING_REPAIR → REPAIRING） */
opRouter.post('/workcards/:id/accept', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (requireCardStatus(card, ['PENDING_ACCEPT', 'PENDING_REPAIR'], res)) return;
    const op = operator(req);
    const now = new Date().toISOString();
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'REPAIRING',
      acceptedAt: now,
      repairStartedAt: now,
      acceptOperatorName: op.name || undefined,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_STATUS_CHANGED,
      payload: { id: req.params.id, status: 'REPAIRING', operator: op.name },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 更新工卡进度（落库 + 广播） */
const ProgressSchema = z.object({ progress: z.number().min(0).max(100) });
opRouter.patch('/workcards/:id/progress', async (req, res) => {
  try {
    const body = parseOr400(req, res, ProgressSchema);
    if (!body) return;
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (rejectTerminalCard(card, res)) return;
    const updated = await repo.workCardRepo.update(req.params.id, { progress: body.progress });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_PROGRESS,
      payload: { id: req.params.id, progress: body.progress },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 提交工卡（REPAIRING → REPAIR_DONE）；提交前校验齐套与终态 */
opRouter.post('/workcards/:id/submit', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (requireCardStatus(card, ['REPAIRING'], res)) return;
    const kit = await repo.checkKit(req.params.id);
    if (!kit.satisfied) {
      return fail(res, 400, `齐套未满足（缺 ${kit.missing} 项），不能提交`, null);
    }
    const now = new Date().toISOString();
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'REPAIR_DONE',
      repairFinishedAt: now,
      progress: 100,
      occupiesPipeline: false,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_STATUS_CHANGED,
      payload: { id: req.params.id, status: 'REPAIR_DONE' },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 齐套管理
// ═══════════════════════════════════════════

/** 齐套需求列表 */
opRouter.get('/kit/requirements/:workCardId', async (req, res) => {
  try {
    const result = await repo.kitRequirementRepo.listByCard(req.params.workCardId);
    return ok(res, result);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 齐套校验 */
opRouter.post('/kit/check/:workCardId', async (req, res) => {
  try {
    const result = await repo.checkKit(req.params.workCardId);
    opHub.broadcastAll({
      type: WS_EVENTS.KIT_CHANGED,
      payload: { workCardId: req.params.workCardId, ...result },
    });
    return ok(res, result);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 齐套挂起工卡 */
opRouter.post('/workcards/:id/suspend', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (requireCardStatus(card, ['PENDING_ACCEPT', 'PENDING_REPAIR', 'REPAIRING'], res)) return;
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'KIT_SUSPENDED',
      occupiesPipeline: false,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_STATUS_CHANGED,
      payload: { id: req.params.id, status: 'KIT_SUSPENDED' },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 恢复挂起工卡（齐套满足后回到 PENDING_REPAIR，并恢复管道占用） */
opRouter.post('/workcards/:id/resume', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (requireCardStatus(card, ['KIT_SUSPENDED', 'LOAD_SUSPENDED'], res)) return;
    const kit = await repo.checkKit(req.params.id);
    if (!kit.satisfied) {
      return fail(res, 400, `齐套未满足（缺 ${kit.missing} 项），无法恢复`, null);
    }
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'PENDING_REPAIR',
      occupiesPipeline: true,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_STATUS_CHANGED,
      payload: { id: req.params.id, status: 'PENDING_REPAIR' },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 非例行插单
// ═══════════════════════════════════════════

const NonRoutineCardSchema = z.object({
  workshopOrderId: z.string().min(1),
  operationInstanceId: z.string().min(1),
  workstationId: z.string().min(1),
  priority: z.enum(['NON_ROUTINE', 'URGENT']).default('NON_ROUTINE'),
  pipelineOrder: z.number().int().positive().optional(),
  remark: z.string().optional(),
});

/** 创建非例行工卡并插入工位管道 */
opRouter.post('/workcards/non-routine', async (req, res) => {
  try {
    const body = parseOr400(req, res, NonRoutineCardSchema);
    if (!body) return;
    const order = await repo.workshopOrderRepo.get(body.workshopOrderId);
    if (!order) return fail(res, 404, '车间令号不存在', null);

    const card = await repo.workCardRepo.create({
      workCardNo: repo.genBizNo('WC-NR'),
      workshopOrderId: body.workshopOrderId,
      operationInstanceId: body.operationInstanceId,
      status: 'PENDING_ACCEPT',
      isRoutine: false,
      kitRequired: false,
      priority: body.priority,
      workstationId: body.workstationId,
      pipelineOrder: body.pipelineOrder ?? 1,
      occupiesPipeline: false,
      remark: body.remark ?? '非例行插单',
    });

    opHub.broadcast(
      { type: WS_EVENTS.PIPELINE_CHANGED, payload: { workstationId: body.workstationId, inserted: card } },
      undefined,
    );
    return ok(res, card);
  } catch (e) {
    return handleError(res, e);
  }
});

/** Recall：召回已生效工卡至待生效（不是待接受） */
opRouter.post('/workcards/:id/recall', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    if (rejectTerminalCard(card, res)) return;
    if (card.status === 'PENDING_EFFECTIVE') {
      return fail(res, 409, '工卡已处于待生效状态，无需召回', null);
    }
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'PENDING_EFFECTIVE',
      occupiesPipeline: false,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.WORKCARD_STATUS_CHANGED,
      payload: { id: req.params.id, status: 'PENDING_EFFECTIVE', action: 'recall' },
    });
    return ok(res, updated);
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 排产引擎
// ═══════════════════════════════════════════

interface EngineState {
  running: boolean;
  lastRunAt: string | null;
  lastRunError: string | null;
  runCount: number;
}
const engineState: EngineState = {
  running: false,
  lastRunAt: null,
  lastRunError: null,
  runCount: 0,
};

/** 引擎状态 */
opRouter.get('/engine/status', async (_req, res) => {
  try {
    return ok(res, engineState);
  } catch (e) {
    return handleError(res, e);
  }
});

/**
 * 触发一次全量重算：扫描所有 PENDING_EFFECTIVE 工卡，按配置生成 WorkCardPlanSlot。
 * 这里是简化实现（实际排产引擎算法按需扩展）。
 */
opRouter.post('/engine/run', async (req, res) => {
  try {
    engineState.running = true;
    opHub.broadcastAll({ type: WS_EVENTS.ENGINE_STATUS, payload: { running: true } });

    // 支持按令号局部重算（联调/单令号补排），不传则全量
    const scopeOrderId =
      typeof req.body?.workshopOrderId === 'string' && req.body.workshopOrderId
        ? req.body.workshopOrderId
        : undefined;
    const floating = await repo.workCardRepo.listAll({
      status: 'PENDING_EFFECTIVE',
      ...(scopeOrderId ? { workshopOrderId: scopeOrderId } : {}),
    });
    const log = (message: string) =>
      opHub.broadcastAll({ type: WS_EVENTS.ENGINE_LOG, payload: { message, ts: new Date().toISOString() } });

    log(`开始重算，待生效工卡 ${floating.items.length} 张`);

    // ── 读取排产输入（配置 / 工位产能 / 工时中位数 / 工序 / 令号 / 产品）──
    const config = await repo.scheduleConfigRepo.getDefault();
    const includeSaturday = !!config?.includeSaturday;
    const includeSunday = !!config?.includeSunday;
    const preferMedian = config?.preferHistoricalMedian !== false;
    const horizonDays = Math.max(7, Math.min(30, Number(config?.effectiveLookaheadSlots ?? 4) * 3));

    const [workstations, processOps, orders, products, medians] = await Promise.all([
      repo.workstationRepo.list(),
      repo.processOperationRepo.list(),
      repo.workshopOrderRepo.list(),
      repo.productRepo.list(),
      repo.workHourMedianRepo.list(),
    ]);
    const wsById = new Map(workstations.items.filter((w) => w.id).map((w) => [w.id!, w]));
    const opById = new Map(processOps.items.filter((o) => o.id).map((o) => [o.id!, o]));
    const orderById = new Map(orders.items.filter((o) => o.id).map((o) => [o.id!, o]));
    const productById = new Map(products.items.filter((p) => p.id).map((p) => [p.id!, p]));
    const medianByKey = new Map(
      medians.items
        .filter((m) => m.processOperationId)
        .map((m) => [`${m.productModel}|${m.repairMethod}|${m.processOperationId}`, Number(m.medianHours ?? 0)]),
    );

    // 工位产能统一取 WorkstationCapacity（按生效日期），与负荷/利用率口径一致
    const capacityByWs = new Map<string, { dailyLoadHours: number; pipelineCapacityFactor: number }>();
    for (const ws of workstations.items) {
      if (!ws.id) continue;
      const cap = await effectiveCapacityOf(ws);
      capacityByWs.set(ws.id, cap);
    }

    const ymdLocal = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    const slotDays: Array<{ date: Date; half: 'AM' | 'PM' }> = [];
    for (let offset = 0; offset < horizonDays; offset += 1) {
      const date = new Date(base);
      date.setDate(date.getDate() + offset);
      const dow = date.getDay();
      if (dow === 6 && !includeSaturday) continue;
      if (dow === 0 && !includeSunday) continue;
      slotDays.push({ date, half: 'AM' }, { date, half: 'PM' });
    }

    // 已占用产能（按 工位+日期+半日 累计）
    const usage = new Map<string, number>();
    for (const ws of workstations.items) {
      if (!ws.id) continue;
      const slots = await repo.workCardPlanSlotRepo.listByWorkstation(ws.id);
      for (const slot of slots.items) {
        const date = new Date(String(slot.slotDate));
        if (Number.isNaN(date.getTime())) continue;
        const key = `${ws.id}|${ymdLocal(date)}|${String(slot.halfDay ?? 'AM')}`;
        usage.set(key, (usage.get(key) ?? 0) + Number(slot.hours ?? 0));
      }
    }

    const allocate = (workstationId: string, hours: number) => {
      const daily = capacityByWs.get(workstationId)?.dailyLoadHours ?? 8;
      const perHalf = Math.max(1, daily / 2);
      const slots: Array<{ date: string; half: 'AM' | 'PM'; hours: number }> = [];
      let remaining = hours;
      for (const candidate of slotDays) {
        if (remaining <= 0) break;
        const dateText = ymdLocal(candidate.date);
        const key = `${workstationId}|${dateText}|${candidate.half}`;
        const used = usage.get(key) ?? 0;
        const free = Math.max(0, perHalf - used);
        if (free <= 0) continue;
        const take = Math.min(free, remaining);
        usage.set(key, used + take);
        slots.push({ date: dateText, half: candidate.half, hours: take });
        remaining -= take;
      }
      return { slots, remaining };
    };

    // 优先级：紧急 > 非例行 > 例行；同优先级按管道序号/计划日期
    const priorityRank: Record<string, number> = { URGENT: 0, NON_ROUTINE: 1, ROUTINE: 2 };
    const queue = [...floating.items].sort((a, b) => {
      const pa = priorityRank[a.priority ?? 'ROUTINE'] ?? 9;
      const pb = priorityRank[b.priority ?? 'ROUTINE'] ?? 9;
      if (pa !== pb) return pa - pb;
      return Number(a.pipelineOrder ?? 999) - Number(b.pipelineOrder ?? 999);
    });

    let effected = 0;
    let skipped = 0;
    const affectedOrders = new Set<string>();
    let seq = 1;
    for (const card of queue) {
      if (!card.id) continue;
      const opInstance = card.operationInstanceId
        ? await repo.operationInstanceRepo.get(card.operationInstanceId).catch(() => null)
        : null;
      const processOp = opInstance?.processOperationId
        ? opById.get(opInstance.processOperationId)
        : null;
      const workstationId = card.workstationId ?? processOp?.defaultWorkstationId ?? null;
      const workstation = workstationId ? wsById.get(workstationId) : null;
      if (!workstationId || !workstation) {
        skipped += 1;
        log(`跳过 ${card.workCardNo ?? card.id}：未配置默认工位`);
        continue;
      }

      const order = card.workshopOrderId ? orderById.get(card.workshopOrderId) : null;
      const product = order?.productId ? productById.get(order.productId) : null;
      const median =
        preferMedian && product?.model && order?.repairMethod && processOp?.id
          ? medianByKey.get(`${product.model}|${order.repairMethod}|${processOp.id}`)
          : undefined;
      const hours = Math.max(
        0.5,
        Number(median ?? card.selectedHours ?? card.standardHours ?? processOp?.standardHours ?? 4),
      );

      const { slots, remaining } = allocate(workstationId, hours);
      if (remaining > 0 || slots.length === 0) {
        skipped += 1;
        log(`跳过 ${card.workCardNo ?? card.id}：${horizonDays} 天内工位 ${workstation.stationNo} 产能不足`);
        continue;
      }

      const first = slots[0];
      await repo.workCardRepo.update(
        card.id!,
        withoutNulls({
          status: 'PENDING_ACCEPT',
          workstationId,
          stationType: workstation.stationType,
          plannedDate: first.date,
          plannedHalfDay: first.half,
          selectedHours: hours,
          occupiesPipeline: true,
          pipelineOrder: seq,
        }),
      );
      const existing = await repo.workCardPlanSlotRepo.listByCard(card.id);
      if (existing.items.length === 0) {
        for (const [index, slot] of slots.entries()) {
          await repo.workCardPlanSlotRepo.create({
            workCardId: card.id,
            workstationId,
            slotDate: new Date(`${slot.date}T00:00:00+08:00`).toISOString(),
            halfDay: slot.half,
            hours: slot.hours,
            seq: index + 1,
            name: `${String(card.workCardNo ?? '')} ${slot.date} ${slot.half}`,
          });
        }
      }
      affectedOrders.add(card.workshopOrderId);
      effected += 1;
      seq += 1;
      log(`派工 ${card.workCardNo ?? card.id} → ${workstation.stationNo} ${first.date} ${first.half}（${hours}h）`);
    }

    // 令号状态推进：已派工则进入执行中
    for (const orderId of affectedOrders) {
      const order = orderById.get(orderId);
      if (order?.id && order.status === 'RELEASED') {
        await repo.workshopOrderRepo.update(order.id, { status: 'IN_PROGRESS' });
      }
    }

    if (config?.id && effected > 0) {
      // ScheduleConfig 无 lastRunAt 字段，运行信息放 engineState（内存态）
      log(`使用配置 ${config.configKey ?? 'DEFAULT'}：周六=${includeSaturday ? '排' : '不排'}，历史中位数=${preferMedian ? '优先' : '不用'}`);
    }

    log(`重算完成：派工 ${effected} 张，跳过 ${skipped} 张`);

    engineState.running = false;
    engineState.lastRunAt = new Date().toISOString();
    engineState.lastRunError = null;
    engineState.runCount += 1;
    opHub.broadcastAll({ type: WS_EVENTS.ENGINE_STATUS, payload: { running: false, runCount: engineState.runCount } });

    return ok(res, { ...engineState, effected, skipped, total: floating.items.length });
  } catch (e) {
    engineState.running = false;
    engineState.lastRunError = (e as Error).message;
    engineState.lastRunAt = new Date().toISOString();
    opHub.broadcastAll({ type: WS_EVENTS.ENGINE_STATUS, payload: { running: false, error: engineState.lastRunError } });
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 排产配置
// ═══════════════════════════════════════════

/** 排产配置（默认） */
opRouter.get('/config/schedule', async (_req, res) => {
  try {
    const config = await repo.scheduleConfigRepo.getDefault();
    return ok(res, config);
  } catch (e) {
    return handleError(res, e);
  }
});

const ScheduleConfigSchema = z.object({
  includeSaturday: z.boolean().optional(),
  includeSunday: z.boolean().optional(),
  amStart: z.string().optional(),
  amEnd: z.string().optional(),
  pmStart: z.string().optional(),
  pmEnd: z.string().optional(),
  pipelineCapacityFactor: z.number().optional(),
  effectiveLookaheadSlots: z.number().int().optional(),
  preferHistoricalMedian: z.boolean().optional(),
});

opRouter.patch('/config/schedule', async (req, res) => {
  try {
    const body = parseOr400(req, res, ScheduleConfigSchema);
    if (!body) return;
    let config = await repo.scheduleConfigRepo.getDefault();
    if (!config?.id) {
      config = await repo.scheduleConfigRepo.create({ configKey: 'DEFAULT', ...body });
    } else {
      config = await repo.scheduleConfigRepo.update(config.id, body);
    }
    return ok(res, config);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 工位产能列表 */
opRouter.get('/config/workstation-capacity', async (_req, res) => {
  try {
    const result = await repo.workstationCapacityRepo.list();
    return ok(res, result);
  } catch (e) {
    return handleError(res, e);
  }
});

const WorkstationCapacitySchema = z.object({
  workstationId: z.string().min(1),
  effectiveFrom: z.string().min(1),
  dailyLoadHours: z.union([z.number(), z.string()]),
  amHours: z.union([z.number(), z.string()]).nullable().optional(),
  pmHours: z.union([z.number(), z.string()]).nullable().optional(),
  pipelineCapacityFactor: z.union([z.number(), z.string()]).nullable().optional(),
});

/** 创建/更新工位产能（按 workstationId+effectiveFrom 判定） */
opRouter.put('/config/workstation-capacity', async (req, res) => {
  try {
    const body = parseOr400(req, res, WorkstationCapacitySchema);
    if (!body) return;
    const existing = await repo.workstationCapacityRepo.listByWorkstation(body.workstationId);
    const found = existing.items.find((c) => c.effectiveFrom === body.effectiveFrom);
    if (found?.id) {
      const updated = await repo.workstationCapacityRepo.update(found.id, body);
      return ok(res, updated);
    }
    const created = await repo.workstationCapacityRepo.create(body);
    return ok(res, created);
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 排产可视化
// ═══════════════════════════════════════════

/** 令号甘特图：工卡条带（按令号聚合工卡 + 计划时段 + 仅本令号的 DAG 边） */
opRouter.get('/gantt/workshop-order/:id', async (req, res) => {
  try {
    const [cards, tasks, allEdges] = await Promise.all([
      repo.workCardRepo.listByOrder(req.params.id),
      repo.workCardTaskRepo.listByOrder(req.params.id),
      repo.workCardEdgeRepo.listAll(),
    ]);
    const cardIds = new Set(cards.items.map((c) => c.id).filter(Boolean));
    const edges = allEdges.filter(
      (edge) => cardIds.has(edge.fromWorkCardId) || cardIds.has(edge.toWorkCardId),
    );
    return ok(res, { workCards: cards.items, tasks: tasks.items, edges });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 工位负荷：各工位未来 N 天负荷（只统计时间窗内的计划时段） */
opRouter.get('/load/workstations', async (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number.parseInt(String(req.query.days ?? '14'), 10) || 14));
    const { start, end } = horizonRange(days);
    const workstations = await repo.workstationRepo.list();
    const loads = await Promise.all(
      workstations.items.map(async (ws) => {
        const slots = ws.id
          ? await repo.workCardPlanSlotRepo.listByWorkstation(ws.id)
          : { items: [], total: 0 };
        const inWindow = slots.items.filter((slot) => inHorizon(slot.slotDate, start, end));
        const capacity = await effectiveCapacityOf(ws);
        const plannedHours = inWindow.reduce((sum, slot) => sum + Number(slot.hours ?? 0), 0);
        const capacityHours = capacity.dailyLoadHours * days;
        return {
          workstation: ws,
          slotCount: inWindow.length,
          slots: inWindow,
          plannedHours,
          dailyLoadHours: capacity.dailyLoadHours,
          pipelineCapacityFactor: capacity.pipelineCapacityFactor,
          capacityHours,
          capacitySource: capacity.source,
          capacityEffectiveFrom: capacity.effectiveFrom,
          utilization: capacityHours > 0 ? plannedHours / capacityHours : 0,
          horizonDays: days,
        };
      }),
    );
    return ok(res, { items: loads, days });
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 统计分析
// ═══════════════════════════════════════════

/** 工时中位数列表 */
opRouter.get('/analytics/work-hour-medians', async (_req, res) => {
  try {
    const result = await repo.workHourMedianRepo.list();
    return ok(res, result);
  } catch (e) {
    return handleError(res, e);
  }
});

/** 指定工卡可用的历史中位数（按 产品型号 + 修理方式 + 工序 匹配，而不是取全局第一条） */
opRouter.get('/analytics/work-hour-median', async (req, res) => {
  try {
    const workCardId = typeof req.query.workCardId === 'string' ? req.query.workCardId : '';
    if (!workCardId) return fail(res, 400, '缺少 workCardId', null);
    const card = await repo.workCardRepo.get(workCardId);
    if (!card) return fail(res, 404, '工卡不存在', null);
    const opInstance = card.operationInstanceId
      ? await repo.operationInstanceRepo.get(card.operationInstanceId).catch(() => null)
      : null;
    const processOp = opInstance?.processOperationId
      ? await repo.processOperationRepo.get(opInstance.processOperationId).catch(() => null)
      : null;
    const order = card.workshopOrderId
      ? await repo.workshopOrderRepo.get(card.workshopOrderId).catch(() => null)
      : null;
    const product = order?.productId ? await repo.productRepo.get(order.productId).catch(() => null) : null;
    const median =
      product?.model && order?.repairMethod && processOp?.id
        ? await repo.workHourMedianRepo.get(product.model, order.repairMethod, processOp.id)
        : null;
    return ok(res, {
      workCardId,
      processOperationId: processOp?.id ?? null,
      processOperationName: processOp?.name ?? null,
      productModel: product?.model ?? null,
      repairMethod: order?.repairMethod ?? null,
      standardHours: Number(card.standardHours ?? processOp?.standardHours ?? 0),
      medianHours: median ? Number(median.medianHours ?? 0) : null,
      sampleCount: median?.sampleCount ?? 0,
      found: !!median,
    });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 管道利用率（时间窗内计划工时 ÷ 窗口产能） */
opRouter.get('/analytics/utilization', async (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number.parseInt(String(req.query.days ?? '7'), 10) || 7));
    const { start, end } = horizonRange(days);
    const workstations = await repo.workstationRepo.list();
    const items = await Promise.all(
      workstations.items.map(async (ws) => {
        const slots = ws.id
          ? await repo.workCardPlanSlotRepo.listByWorkstation(ws.id)
          : { items: [], total: 0 };
        const plannedHours = slots.items
          .filter((slot) => inHorizon(slot.slotDate, start, end))
          .reduce((sum, slot) => sum + Number(slot.hours ?? 0), 0);
        const capacity = await effectiveCapacityOf(ws);
        const dailyLoadHours = capacity.dailyLoadHours;
        const capacityHours = dailyLoadHours * days;
        return {
          workstationId: ws.id,
          stationNo: ws.stationNo,
          name: ws.name ?? null,
          plannedHours,
          dailyLoadHours,
          pipelineCapacityFactor: capacity.pipelineCapacityFactor,
          capacityHours,
          capacitySource: capacity.source,
          capacityEffectiveFrom: capacity.effectiveFrom,
          horizonDays: days,
          utilization: capacityHours > 0 ? plannedHours / capacityHours : 0,
        };
      }),
    );
    return ok(res, { items, days });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 排产偏差分析（简化：按工卡计划时段 vs 实际工时） */
opRouter.get('/analytics/deviation', async (req, res) => {
  try {
    const filter: Record<string, unknown> = {};
    if (req.query.workshopOrderId) filter.workshopOrderId = String(req.query.workshopOrderId);
    const cards = await repo.workCardRepo.list(filter);
    const items = cards.items
      .filter((c) => c.selectedHours != null && c.actualHours != null)
      .map((c) => ({
        workCardId: c.id,
        workCardNo: c.workCardNo,
        selectedHours: Number(c.selectedHours ?? 0),
        actualHours: Number(c.actualHours ?? 0),
        deviation: Number(c.actualHours ?? 0) - Number(c.selectedHours ?? 0),
      }));
    const avgDeviation =
      items.length > 0 ? items.reduce((s, i) => s + i.deviation, 0) / items.length : 0;
    return ok(res, { items, avgDeviation, count: items.length });
  } catch (e) {
    return handleError(res, e);
  }
});

// ═══════════════════════════════════════════
// 预警
// ═══════════════════════════════════════════

/** 预警记录列表（EADAF 字段为 snake_case，对外归一化为前端使用的 camelCase） */
opRouter.get('/monitor/alerts', async (req, res) => {
  try {
    const filter: Record<string, unknown> = {};
    if (req.query.alertType) filter.alert_type = String(req.query.alertType);
    if (req.query.resolved !== undefined) {
      filter.is_resolved = req.query.resolved === 'true';
    }
    const result = await repo.alertRecordRepo.list(filter);
    const items = result.items.map((raw) => {
      const r = raw as unknown as Record<string, unknown>;
      return {
        ...r,
        // 前端 Dashboard / EngineMonitor 约定字段
        alertType: r.alert_type ?? r.alertType,
        content: r.alert_content ?? r.content,
        triggerAt: r.alert_time ?? r.triggerAt,
        resolved: r.is_resolved ?? r.resolved ?? false,
        alertLevel: r.alert_level ?? r.alertLevel,
      };
    });
    return ok(res, { ...result, items, total: result.total ?? items.length });
  } catch (e) {
    return handleError(res, e);
  }
});
