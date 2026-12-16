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
import { expandScheme } from '../lib/bomTree.js';
import { deriveLegacyNodeType } from '../lib/materialTags.js';
import { parsePageParams, toListPayload } from '../lib/paging.js';
import { ok, fail, handleError } from '../lib/response.js';
import { parseOr400, parseQueryOr400 } from '../lib/validate.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { EADAF_ROUTES, WS_EVENTS } from '@fmms/shared/ips';
import { loadAppSettings as getAppSettings } from '../lib/appSettings.js';
import { nextWorkshopOrderNo } from '../lib/numbering.js';
import { firePcsReport } from '../lib/pcsReporter.js';
import {
  WBS_EDITABLE_CARD_STATUSES,
  addWorkingDays,
  compareSlot,
  isWorkingSlot,
  isWeekendWorkday,
  maxSlot,
  nextSlotAfter,
  nextWorkingSlotAfter,
  normalizeHalf,
  parseYmdLocal,
  shiftSlotDays,
  shiftSlotRefsWorkingDays,
  slotDateToStored,
  slotFromStoredDate,
  wbsReadonlyReason,
  type WorkCalendar,
  type SlotRef,
} from '../lib/wbsRules.js';
import { resolveWbsBucket } from '../lib/wbsHierarchy.js';
import { requireWbsWrite, userHasIpsPermission } from '../auth/ipsPermissions.js';
import { IPS_WBS_WRITE_PERMISSION } from '../lib/ipsOrgModel.js';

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

/** 操作记录时间戳：YYYY-MM-DD HH:mm（服务器本地时区） */
function auditStamp(date = new Date()): string {
  return `${localYmd(date)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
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

/** 不占用产能的工卡状态：终态（完成/取消）+ 未排产占位（待生效） */
const SLOT_EXCLUDED_CARD_STATUSES = new Set(['REPAIR_DONE', 'CANCELLED', 'PENDING_EFFECTIVE']);
async function excludedSlotCardIds(): Promise<Set<string>> {
  const cards = await repo.workCardRepo.listAll().catch(() => ({ items: [] as Array<Record<string, any>> }));
  const out = new Set<string>();
  for (const c of cards.items) {
    if (c.id && SLOT_EXCLUDED_CARD_STATUSES.has(String(c.status ?? '').toUpperCase())) out.add(String(c.id));
  }
  return out;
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

/** 前序工卡（WorkCardEdge from）未完成的列表；接受/提交时校验 DAG 依赖 */
async function predecessorBlockersFor(cardId: string): Promise<string[]> {
  // 演示/存量数据兼容开关：IPS_FLOW_GUARDS=off 时跳过前序与必检校验（状态机校验仍生效）
  if (process.env.IPS_FLOW_GUARDS === 'off') return [];
  const edges = await repo.workCardEdgeRepo.listByTo(cardId).catch(() => ({
    items: [] as Array<{ fromWorkCardId?: string; edgeType?: string; isMandatory?: boolean }>,
  }));
  const blockers: string[] = [];
  for (const edge of edges.items) {
    // 仅「强制 + 正常流转」边构成前置约束（FAIL/REWORK/PASS 等辅助边不阻塞）
    if (edge.edgeType && edge.edgeType !== 'NORMAL') continue;
    if (edge.isMandatory === false) continue;
    if (!edge.fromWorkCardId) continue;
    const pred = await repo.workCardRepo.get(edge.fromWorkCardId).catch(() => null);
    if (!pred) continue;
    if (['REPAIR_DONE', 'CANCELLED'].includes(String(pred.status))) continue;
    blockers.push(`${pred.workCardNo ?? pred.id}（${pred.status ?? '未知'}）`);
  }
  return blockers;
}

/** 投产过程中已创建的对象，失败时按序补偿删除（避免残留半成品令号） */
interface LaunchCreated {
  orderId?: string;
  bomInstanceId?: string;
  bomNodeIds: string[];
  bopInstanceId?: string;
  planId?: string;
  wbsNodeIds: string[];
  opInstanceIds: string[];
  cardIds: string[];
  taskIds: string[];
  slotIds: string[];
  stepInstanceIds: string[];
  edgeIds: string[];
  partIds: string[];
  kitReqIds: string[];
}

async function rollbackLaunch(created: LaunchCreated): Promise<void> {
  const del = async (route: string, id: string | undefined) => {
    if (!id) return;
    await eadafClient.deleteOne(route, id).catch(() => undefined);
  };
  // 按依赖反序删除：边 → 时段/任务 → 工步 → 工卡 → 工序实例 → WBS → 计划 → BOM → BOP → 令号
  for (const id of created.edgeIds) await del(EADAF_ROUTES.workCardEdge, id);
  for (const id of created.kitReqIds) await del(EADAF_ROUTES.workCardKitRequirement, id);
  for (const id of created.partIds) await del(EADAF_ROUTES.workCardPart, id);
  for (const id of created.slotIds) await del(EADAF_ROUTES.workCardPlanSlot, id);
  for (const id of created.taskIds) await del(EADAF_ROUTES.workCardTask, id);
  for (const id of created.stepInstanceIds) await del(EADAF_ROUTES.stepInstance, id);
  for (const id of created.cardIds) await del(EADAF_ROUTES.workCard, id);
  for (const id of created.opInstanceIds) await del(EADAF_ROUTES.operationInstance, id);
  for (const id of [...created.wbsNodeIds].reverse()) await del(EADAF_ROUTES.wbsNode, id);
  await del(EADAF_ROUTES.singleUnitPlan, created.planId);
  for (const id of created.bomNodeIds) await del(EADAF_ROUTES.bomInstanceNode, id);
  await del(EADAF_ROUTES.bomInstance, created.bomInstanceId);
  await del(EADAF_ROUTES.bopInstance, created.bopInstanceId);
  await del(EADAF_ROUTES.workshopOrder, created.orderId);
}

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

    // 0.1 预检 BOP 引用的标准工序（在创建任何对象前失败，避免残留半成品）
    const processOpById = new Map<
      string,
      NonNullable<Awaited<ReturnType<typeof repo.processOperationRepo.get>>>
    >();
    for (const node of bopNodes.items) {
      const op = node.operationId
        ? await repo.processOperationRepo.get(node.operationId).catch(() => null)
        : null;
      if (!op) {
        return fail(res, 400, `BOP 节点 ${node.nodeNo} 引用的标准工序不存在，无法投产`, null);
      }
      processOpById.set(node.operationId!, op);
    }

    // 1. 车间令号
    const appSettings = getAppSettings();
    const orderNo =
      body.workshopOrderNo ??
      (await nextWorkshopOrderNo(appSettings.workshopOrderNoPrefix, body.repairMethod));
    // 工卡编号前缀取服务端通用设置（通用设置 → 编号规则）
    const workCardNoPrefix = appSettings.workCardNoPrefix;
    const planStartDate = body.planStartDate ?? new Date().toISOString().slice(0, 10);

    // 1.1 唯一性预检：车间令号 + 预测工卡号（冲突时明确 400，而不是 500 + 残留半成品）
    const dupOrder = (
      await eadafClient.findFiltered<Record<string, unknown>>(
        EADAF_ROUTES.workshopOrder,
        { workshopOrderNo: orderNo },
        { limit: 1 },
      )
    ).items[0];
    if (dupOrder) {
      return fail(res, 400, `车间令号 ${orderNo} 已存在，请更换车间令号后重试`, null);
    }
    const plannedCardNos = bopNodes.items.map((_, index) =>
      repo.genWorkCardNo(orderNo, index + 1, workCardNoPrefix, appSettings.workshopOrderNoPrefix),
    );
    for (const no of plannedCardNos) {
      const dupCard = await repo.workCardRepo.getByNo(no);
      if (dupCard) {
        return fail(
          res,
          400,
          `工卡编号 ${no} 已存在（同月同序号/同修理方式重复投产），请清理旧令号或更换车间令号后重试`,
          null,
        );
      }
    }

    const created: LaunchCreated = {
      bomNodeIds: [],
      wbsNodeIds: [],
      opInstanceIds: [],
      cardIds: [],
      taskIds: [],
      slotIds: [],
      stepInstanceIds: [],
      edgeIds: [],
      partIds: [],
      kitReqIds: [],
    };
    try {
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
    created.orderId = order.id;

    // 2. BOM 实例（若方案挂了 BOM，冻结一棵展开树：含部件引用子件）
    let bomInstanceId: string | null = null;
    let bomRows: Awaited<ReturnType<typeof expandScheme>> = [];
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
      created.bomInstanceId = bomInstanceId ?? undefined;
      if (bomInstanceId) {
        // 展开表：项号/路径/累乘用量/来源方案（REF 已展开）
        const rows = await expandScheme(bopScheme.bomSchemeId).catch(() => []);
        bomRows = rows;
        const createdByPath = new Map<string, string>();
        for (const row of rows) {
          const nodeRow = await repo.bomInstanceNodeRepo.create(
            withoutNulls({
              bomInstanceId,
              materialId: row.materialId,
              nodeType: deriveLegacyNodeType(row.tags, 'PART_SMALL'),
              quantity: row.totalQty,
              unit: row.unit,
              bizNo: row.itemNo,
              occurrencePath: row.path,
              refSchemeId: row.sourceSchemeId,
              depth: row.depth,
              name: row.name,
            }),
          );
          if (!nodeRow.id) continue;
          created.bomNodeIds.push(String(nodeRow.id));
          createdByPath.set(row.path, String(nodeRow.id));
          const parentPath = row.path.includes('/')
            ? row.path.slice(0, row.path.lastIndexOf('/'))
            : '';
          const parentId = parentPath ? createdByPath.get(parentPath) : undefined;
          if (parentId) {
            await repo.bomInstanceNodeRepo.update(String(nodeRow.id), { parentId });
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
    created.bopInstanceId = bopInstance.id;

    // 4. 单台计划 + WBS 根
    const planName = `${orderNo} 单台计划`;
    const plan = await repo.singleUnitPlanRepo.create({
      workshopOrderId: order.id,
      name: planName,
    });
    created.planId = plan.id;
    const rootNode = await repo.wbsNodeRepo.create({
      code: `WBS-${orderNo}`,
      name: planName,
      level: 0,
      nodeType: 'ROOT',
      mpath: `WBS-${orderNo}`,
      sortOrder: 0,
      workshopOrderId: order.id,
      singleUnitPlanId: plan.id,
      isRoutine: true,
      isMaterialBundle: false,
      status: 'PENDING_EFFECTIVE',
      processName: product.name ?? product.productNo,
      processDescription: `${product.model ?? ''} ${body.repairMethod} 投产`,
    });
    if (rootNode.id) created.wbsNodeIds.push(rootNode.id);

    // 4.1 WBS 五层（ROOT → PHASE → PACKAGE → GROUP → TASK）懒创建缓存
    // 阶段/作业包按工位归类（见 lib/wbsHierarchy.ts），工位分组按工位聚合；
    // 修复此前投产只生成 ROOT + TASK 平铺、缺少 L2~L4 的问题。
    const wbsRootCode = `WBS-${orderNo}`;
    const phaseIdByCode = new Map<string, { id?: string; code: string; mpath: string }>();
    const pkgIdByCode = new Map<string, { id?: string; code: string; mpath: string }>();
    const groupIdByCode = new Map<string, { id?: string; code: string; mpath: string; sortOrder: number }>();
    const groupSortByPkg = new Map<string, number>();
    const ensureWbsGroup = async (
      workstation:
        | { id?: string; stationType?: string | null; stationNo?: string; name?: string | null }
        | undefined,
    ): Promise<{ groupId: string; groupCode: string; groupMpath: string }> => {
      const bucket = resolveWbsBucket(
        workstation
          ? { stationNo: workstation.stationNo, stationType: workstation.stationType, name: workstation.name }
          : null,
      );
      const phaseCode = `${wbsRootCode}-${bucket.phase.code}`;
      let phase = phaseIdByCode.get(bucket.phase.code);
      if (!phase) {
        const phaseNode = await repo.wbsNodeRepo.create(
          withoutNulls({
            code: phaseCode,
            name: bucket.phase.name,
            level: 1,
            nodeType: 'PHASE',
            parentId: rootNode.id,
            mpath: `${wbsRootCode}/${phaseCode}`,
            sortOrder: bucket.phase.sortOrder,
            workshopOrderId: order.id,
            singleUnitPlanId: plan.id,
            isRoutine: true,
            isMaterialBundle: false,
            status: 'PENDING_EFFECTIVE',
            processName: bucket.phase.name,
            processDescription: bucket.phase.description,
          }),
        );
        phase = { id: phaseNode.id, code: phaseCode, mpath: `${wbsRootCode}/${phaseCode}` };
        phaseIdByCode.set(bucket.phase.code, phase);
        if (phaseNode.id) created.wbsNodeIds.push(phaseNode.id);
      }
      const pkgCode = `${wbsRootCode}-${bucket.pkg.code}`;
      let pkg = pkgIdByCode.get(bucket.pkg.code);
      if (!pkg) {
        const pkgNode = await repo.wbsNodeRepo.create(
          withoutNulls({
            code: pkgCode,
            name: bucket.pkg.name,
            level: 2,
            nodeType: 'PACKAGE',
            parentId: phase.id,
            mpath: `${phase.mpath}/${pkgCode}`,
            sortOrder: bucket.pkg.sortOrder,
            workshopOrderId: order.id,
            singleUnitPlanId: plan.id,
            isRoutine: !bucket.pkg.code.startsWith('L3-07'),
            isMaterialBundle: false,
            status: 'PENDING_EFFECTIVE',
            processName: bucket.pkg.name,
            processDescription: bucket.pkg.description,
          }),
        );
        pkg = { id: pkgNode.id, code: pkgCode, mpath: `${phase.mpath}/${pkgCode}` };
        pkgIdByCode.set(bucket.pkg.code, pkg);
        if (pkgNode.id) created.wbsNodeIds.push(pkgNode.id);
      }
      const groupCode = `${wbsRootCode}-L4-${bucket.pkg.code}-${bucket.stationKey}`;
      let group = groupIdByCode.get(groupCode);
      if (!group) {
        const sort = (groupSortByPkg.get(bucket.pkg.code) ?? 0) + 1;
        groupSortByPkg.set(bucket.pkg.code, sort);
        const groupNode = await repo.wbsNodeRepo.create(
          withoutNulls({
            code: groupCode,
            name: bucket.groupName,
            level: 3,
            nodeType: 'GROUP',
            parentId: pkg.id,
            mpath: `${pkg.mpath}/${groupCode}`,
            sortOrder: sort,
            workshopOrderId: order.id,
            singleUnitPlanId: plan.id,
            workstationId: workstation?.id,
            workstationType: workstation?.stationType,
            isRoutine: !bucket.pkg.code.startsWith('L3-07'),
            isMaterialBundle: false,
            status: 'PENDING_EFFECTIVE',
            processName: `${bucket.groupName}承接作业`,
            processDescription: `${bucket.groupName}按工卡执行作业，完成本工位执行结果上报`,
          }),
        );
        group = {
          id: groupNode.id,
          code: groupCode,
          mpath: `${pkg.mpath}/${groupCode}`,
          sortOrder: sort,
        };
        groupIdByCode.set(groupCode, group);
        if (groupNode.id) created.wbsNodeIds.push(groupNode.id);
      }
      return { groupId: String(group.id), groupCode: group.code, groupMpath: group.mpath };
    };

    // 5. BOP 节点 → 工序实例 / 工卡 / 任务 / 时段 / 工步实例 / WBS L5
    const workCards: Array<Record<string, unknown>> = [];
    // 物料主数据一次拉全（投产生成工卡零件/齐套需求用）
    const allMaterialsRes = await repo.materialRepo
      .listAll()
      .catch(() => ({ items: [] as Array<{ id?: string; materialNo?: string; name?: string }> }));
    const materialById = new Map(
      allMaterialsRes.items.filter((m) => m.id).map((m) => [String(m.id), m]),
    );
    const workstationByOperationId = new Map<
      string,
      { id?: string; stationType?: string | null; stationNo?: string; name?: string | null }
    >();
    let seq = 1;
    let prevCardId: string | null = null;
    for (const node of bopNodes.items) {
      const processOp = node.operationId ? processOpById.get(node.operationId) ?? null : null;
      if (!processOp) {
        throw new Error(`BOP 节点 ${node.nodeNo} 引用的标准工序不存在，无法投产`);
      }

      let workstation:
        | { id?: string; stationType?: string | null; stationNo?: string; name?: string | null }
        | undefined = node.operationId ? workstationByOperationId.get(node.operationId) : undefined;
      if (!workstation && processOp.defaultWorkstationId) {
        const ws = await repo.workstationRepo.get(processOp.defaultWorkstationId).catch(() => null);
        workstation = ws
          ? { id: ws.id, stationType: ws.stationType, stationNo: ws.stationNo, name: ws.name }
          : undefined;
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
      if (opInstance.id) created.opInstanceIds.push(opInstance.id);

      const plannedHalfDay = seq % 2 === 1 ? 'AM' : 'PM';
      const standardHours = Number(processOp.standardHours ?? 4);
      const card = await repo.workCardRepo.create(
        withoutNulls({
          workCardNo: repo.genWorkCardNo(
            orderNo,
            seq,
            workCardNoPrefix,
            appSettings.workshopOrderNoPrefix,
          ),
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
      if (card.id) created.cardIds.push(card.id);

      const task = await repo.workCardTaskRepo.create({
        workCardId: card.id,
        singleUnitPlanId: plan.id,
        plannedDate: planStartDate,
        plannedHalfDay,
        wbsOrder: seq,
        name: `${String(card.workCardNo ?? '')} 任务`,
      });
      if (task.id) created.taskIds.push(task.id);

      if (workstation?.id) {
        const slotRow = await repo.workCardPlanSlotRepo.create({
          workCardId: card.id,
          workstationId: workstation.id,
          slotDate: new Date(`${planStartDate}T00:00:00+08:00`).toISOString(),
          halfDay: plannedHalfDay,
          hours: Math.min(standardHours, 4),
          seq: 1,
          name: `${String(card.workCardNo ?? '')} ${planStartDate} ${plannedHalfDay}`,
        });
        if (slotRow.id) created.slotIds.push(slotRow.id);
      }

      const steps = await repo.processStepRepo.listByOperation(processOp.id ?? '').catch(() => ({ items: [] }));
      for (const step of steps.items) {
        const stepRow = await repo.stepInstanceRepo.create({
          operationInstanceId: opInstance.id,
          processStepId: step.id,
          stepNo: step.stepNo,
          isInspectionPoint: !!step.isInspectionPoint,
          status: 'PENDING',
          inspectionResult: 'PENDING',
          name: step.name ?? `${opLabel} ${step.stepNo}`,
        });
        if (stepRow.id) created.stepInstanceIds.push(stepRow.id);
      }

      // 工卡零件：工序材料 ∪（BOM 中命中本卡检验项 partCode 的物料）；无工序材料时取 BOM 非根节点
      const opMaterials = await repo.processOperationMaterialRepo
        .listByOperation(processOp.id ?? '')
        .catch(() => ({ items: [] as Array<{ materialId?: string; quantity?: number | string; kitCheck?: boolean }> }));
      const inspectionPartCodes = new Set<string>();
      for (const step of steps.items) {
        if (!step.id) continue;
        const items = await repo.inspectionItemRepo
          .listByProcessStep(String(step.id))
          .catch(() => ({ items: [] as Array<{ partCode?: string }> }));
        for (const item of items.items) {
          if (item.partCode) inspectionPartCodes.add(String(item.partCode));
        }
      }
      const partSpecs = new Map<string, { partCode: string; partName: string; quantity: number }>();
      const materialLabel = (materialId: string) => {
        const mat = materialById.get(materialId);
        return { materialNo: mat?.materialNo ?? materialId, name: mat?.name ?? mat?.materialNo ?? '未知物料' };
      };
      for (const om of opMaterials.items) {
        if (!om.materialId) continue;
        const label = materialLabel(String(om.materialId));
        partSpecs.set(String(om.materialId), {
          partCode: label.materialNo,
          partName: label.name,
          quantity: Math.max(1, Math.round(Number(om.quantity ?? 1))),
        });
      }
      for (const row of bomRows) {
        if (!row.materialId) continue;
        const materialId = String(row.materialId);
        const code = String(row.materialNo ?? '');
        const fromOpMaterials = opMaterials.items.length > 0;
        const take = fromOpMaterials
          ? inspectionPartCodes.has(code)
          : Number(row.depth ?? 0) > 0;
        if (!take || partSpecs.has(materialId)) continue;
        partSpecs.set(materialId, {
          partCode: code || materialId,
          partName: String(row.name ?? code),
          quantity: Math.max(1, Math.round(Number(row.totalQty ?? 1))),
        });
      }
      let partSeq = 0;
      for (const part of partSpecs.values()) {
        partSeq += 1;
        const partRow = await repo.workCardPartRepo.create(
          withoutNulls({
            workCardId: card.id,
            partCode: part.partCode,
            partName: part.partName,
            quantity: part.quantity,
            status: 'PENDING',
            barcode: `${String(card.workCardNo ?? '')}-${String(partSeq).padStart(2, '0')}`,
            remark: '投产按工序物料/BOM 生成',
          }),
        );
        if (partRow.id) created.partIds.push(String(partRow.id));
      }
      // 齐套需求：需要齐套的工序 → 仅按工序物料中 kitCheck=true 的项生成待确认需求
      if (processOp.kitRequired) {
        const kitMaterials = opMaterials.items.filter((m) => m.materialId && m.kitCheck === true);
        for (const om of kitMaterials) {
          const label = materialLabel(String(om.materialId));
          const reqRow = await repo.kitRequirementRepo.create(
            withoutNulls({
              workCardId: card.id,
              dimension: 'MATERIAL',
              materialId: om.materialId,
              name: label.name,
              satisfied: false,
            }),
          );
          if (reqRow.id) created.kitReqIds.push(String(reqRow.id));
        }
      }

      const wbsGroup = await ensureWbsGroup(workstation);
      const taskNode = await repo.wbsNodeRepo.create(
        withoutNulls({
          code: `WBS-${orderNo}-L5-${String(seq).padStart(3, '0')}`,
          name: `${opLabel} 工卡任务`,
          level: 4,
          nodeType: 'TASK',
          parentId: wbsGroup.groupId,
          mpath: `${wbsGroup.groupMpath}/WBS-${orderNo}-L5-${String(seq).padStart(3, '0')}`,
          sortOrder: seq,
          workshopOrderId: order.id,
          singleUnitPlanId: plan.id,
          workstationId: workstation?.id,
          workstationType: workstation?.stationType,
          workCardTaskId: task.id,
          operationInstanceId: opInstance.id,
          // 与工卡/工序口径一致：非例行工序 / 需齐套工序分别落到 WBS 标记上
          isRoutine: processOp.category !== 'NON_ROUTINE',
          isMaterialBundle: !!processOp.kitRequired,
          status: 'PENDING_EFFECTIVE',
          processName: opLabel,
          processDescription: `${opLabel}：按工艺要求执行并回填执行数据`,
          estimatedMinutes: Math.round(standardHours * 60),
        }),
      );
      await repo.workCardRepo.update(card.id!, { wbsNodeId: taskNode.id });
      if (taskNode.id) created.wbsNodeIds.push(taskNode.id);

      if (prevCardId && card.id) {
        const edgeRow = await repo.workCardEdgeRepo.create({
          fromWorkCardId: prevCardId,
          toWorkCardId: card.id,
          edgeType: 'NORMAL',
          isMandatory: true,
        });
        if (edgeRow.id) created.edgeIds.push(edgeRow.id);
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
      // 中途失败：按反序补偿删除已创建对象，避免残留空令号/BOM/BOP/WBS
      await rollbackLaunch(created);
      return handleError(res, e);
    }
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
// WBS 单台计划
// ═══════════════════════════════════════════

const WBS_NODE_LEVEL: Record<string, number> = { ROOT: 0, PHASE: 1, PACKAGE: 2, GROUP: 3, TASK: 4 };
const WBS_STATUS_VALUES = new Set([...WBS_EDITABLE_CARD_STATUSES, ...TERMINAL_CARD_STATUSES, 'REPAIRING']);

type WbsCardRow = Record<string, any>;

function wbsDayOrdinal(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
}
function wbsSlotOrdinal(s: SlotRef): number {
  return wbsDayOrdinal(s.date) * 2 + (s.half === 'PM' ? 1 : 0);
}
function wbsOrdinalToSlot(o: number): SlotRef {
  const dt = new Date(Math.floor(o / 2) * 86400000);
  return {
    date: `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`,
    half: o % 2 === 1 ? 'PM' : 'AM',
  };
}
function wbsCardStart(card: WbsCardRow | null | undefined): SlotRef | null {
  const date = parseYmdLocal(card?.plannedDate);
  if (!date) return null;
  return { date, half: normalizeHalf(card?.plannedHalfDay) };
}
function wbsTaskStart(task: WbsCardRow | null | undefined): SlotRef | null {
  const date = parseYmdLocal(task?.plannedDate);
  if (!date) return null;
  return { date, half: normalizeHalf(task?.plannedHalfDay) };
}
function wbsSlotRefs(slots: WbsCardRow[] | undefined): SlotRef[] {
  const out: SlotRef[] = [];
  for (const s of slots ?? []) {
    const ref = slotFromStoredDate(s.slotDate, s.halfDay);
    if (ref) out.push(ref);
  }
  out.sort(compareSlot);
  return out;
}
/** 按计划时间排序的原始 PlanSlot 行（EADAF Find 不保证顺序；多时段卡写回必须一一对应） */
function wbsSortedSlots(slots: WbsCardRow[] | undefined): WbsCardRow[] {
  return [...(slots ?? [])].sort((a, b) => {
    const ra = slotFromStoredDate(a.slotDate, a.halfDay);
    const rb = slotFromStoredDate(b.slotDate, b.halfDay);
    if (ra && rb) {
      const c = compareSlot(ra, rb);
      if (c !== 0) return c;
    }
    return Number(a.seq ?? 0) - Number(b.seq ?? 0);
  });
}
function wbsMaxOfSlots(start: SlotRef | null, slots: SlotRef[]): SlotRef | null {
  return slots.reduce<SlotRef | null>((acc, s) => maxSlot(acc, s), start);
}
function wbsTaskForNode(node: Record<string, any>, tasks: WbsCardRow[], card: WbsCardRow | null): WbsCardRow | null {
  if (node.workCardTaskId) {
    const byId = tasks.find((t) => String(t.id) === String(node.workCardTaskId));
    if (byId) return byId;
  }
  if (card?.id) {
    return tasks.find((t) => String(t.workCardId) === String(card.id)) ?? null;
  }
  return null;
}

interface WbsPlanContext {
  order: Record<string, any> | null;
  cards: WbsCardRow[];
  nodes: Record<string, any>[];
  tasks: WbsCardRow[];
  slotsByCard: Map<string, WbsCardRow[]>;
  cardById: Map<string, WbsCardRow>;
  cardByNodeId: Map<string, WbsCardRow>;
  incoming: Map<string, string[]>;
  outgoing: Map<string, string[]>;
  /** 全量计划时段（跨令号，用于手工调整时的工位产能校验） */
  allSlots: WbsCardRow[];
}

/**
 * 加载 WBS 写操作上下文。
 * - 默认对读取失败静默降级（只读展示/树查询）；
 * - `strict: true` 用于写路径：任一读取失败直接抛出（fail-closed），避免 DAG/只读/时段校验失效；
 * - 计划时段改为一次全量拉取后在内存分组，避免逐卡 N+1 与 100 条截断。
 */
async function loadWbsContext(orderId: string, opts: { strict?: boolean } = {}): Promise<WbsPlanContext> {
  const strict = opts.strict === true;
  const read = <T>(p: Promise<unknown>, fallback: T): Promise<T> =>
    strict ? (p as Promise<T>) : p.then((v) => v as T).catch(() => fallback);
  const [order, cardsRes, nodes, tasksRes, allCardsRes, allEdges, allSlotsRes] = await Promise.all([
    read<Awaited<ReturnType<typeof repo.workshopOrderRepo.get>> | null>(repo.workshopOrderRepo.get(orderId), null),
    read<{ items: WbsCardRow[] }>(repo.workCardRepo.listByOrder(orderId), { items: [] }),
    read<{ items: Array<Record<string, any>> }>(repo.wbsNodeRepo.listByOrder(orderId), { items: [] }),
    read<{ items: WbsCardRow[] }>(repo.workCardTaskRepo.listByOrder(orderId), { items: [] }),
    read<{ items: WbsCardRow[] }>(repo.workCardRepo.listAll(), { items: [] }),
    read<Array<Record<string, any>>>(repo.workCardEdgeRepo.listAll(), []),
    read<{ items: WbsCardRow[] }>(repo.workCardPlanSlotRepo.listAll(), { items: [] }),
  ]);
  const cards = cardsRes.items;
  const slotsByCard = new Map<string, WbsCardRow[]>();
  for (const card of cards) {
    if (card.id) slotsByCard.set(String(card.id), []);
  }
  for (const slot of allSlotsRes.items) {
    const key = String(slot.workCardId ?? '');
    if (!key) continue;
    const list = slotsByCard.get(key);
    if (list) list.push(slot);
  }
  const cardById = new Map<string, WbsCardRow>();
  for (const card of allCardsRes.items) {
    if (card.id) cardById.set(String(card.id), card);
  }
  const cardByNodeId = new Map<string, WbsCardRow>();
  for (const card of cards) {
    if (card.wbsNodeId) cardByNodeId.set(String(card.wbsNodeId), card);
  }
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const edge of allEdges) {
    if (!edge.fromWorkCardId || !edge.toWorkCardId) continue;
    if (edge.edgeType && edge.edgeType !== 'NORMAL') continue;
    if (edge.isMandatory === false) continue;
    const from = String(edge.fromWorkCardId);
    const to = String(edge.toWorkCardId);
    incoming.set(to, [...(incoming.get(to) ?? []), from]);
    outgoing.set(from, [...(outgoing.get(from) ?? []), to]);
  }
  return {
    order,
    cards,
    nodes: nodes.items,
    tasks: tasksRes.items,
    slotsByCard,
    cardById,
    cardByNodeId,
    incoming,
    outgoing,
    allSlots: allSlotsRes.items,
  };
}

/** 加载 WBS 工作历（周末按 ScheduleConfig + AppSettings 后续加班时段；节假日按 AppSettings.holidayDates） */
async function loadWbsCalendar(): Promise<WorkCalendar> {
  const [cfg, settings] = await Promise.all([
    repo.scheduleConfigRepo.getDefault().catch(() => null),
    Promise.resolve(getAppSettings()),
  ]);
  return {
    includeSaturday: !!cfg?.includeSaturday,
    includeSunday: !!cfg?.includeSunday,
    holidayDates: new Set(settings.holidayDates ?? []),
    weekendWorkPeriods: settings.weekendWorkPeriods ?? [],
  };
}

/**
 * 单台计划写操作串行化（同一 BFF 实例内）：避免并发调整/顺延交错读写同一令号造成半更新/覆盖写。
 * 说明：多实例部署时仍需数据库级乐观锁/版本号（见问题清单 §21.2 待办）。
 */
let wbsWriteChain: Promise<void> = Promise.resolve();
function serializeWbsWrites(_req: unknown, res: { once: (event: string, cb: () => void) => void }, next: () => void): void {
  const run = wbsWriteChain.then(
    () =>
      new Promise<void>((resolve) => {
        res.once('finish', resolve);
        res.once('close', resolve);
        next();
      }),
  );
  wbsWriteChain = run.catch(() => undefined);
}

/** 不占用产能的工卡状态（与引擎 usage / 负荷统计同口径） */
const WBS_CAPACITY_EXCLUDED_STATUSES = new Set(['REPAIR_DONE', 'CANCELLED', 'PENDING_EFFECTIVE']);

interface WbsSlotChange {
  cardId: string;
  workstationId?: string | null;
  slots: Array<{ ref: SlotRef; hours: number }>;
}

/**
 * 工位半日产能校验（跨令号）：
 * - 其他卡占用 = 同工位所有非终态/非待生效卡时段（排除本次变更的卡旧时段）；
 * - 仅当「新占用 > 半日产能」且「比变更前更差」时报错，避免历史已超订数据阻断裁剪/原样调整；
 * - 无工位/无产能配置的卡跳过。
 */
async function checkWbsCapacity(
  ctx: WbsPlanContext,
  changes: WbsSlotChange[],
  excludeCardIds: Set<string>,
): Promise<string | null> {
  const wsIds = [...new Set(changes.map((c) => c.workstationId).filter(Boolean).map(String))];
  if (wsIds.length === 0) return null;
  const capByWs = new Map<string, { perHalf: number; label: string }>();
  for (const wsId of wsIds) {
    const ws = await repo.workstationRepo.get(wsId).catch(() => null);
    if (!ws) continue;
    const cap = await effectiveCapacityOf(ws).catch(() => ({ dailyLoadHours: 8 }));
    capByWs.set(wsId, {
      perHalf: Math.max(1, Number(cap.dailyLoadHours ?? 8) / 2),
      label: String(ws.stationNo ?? ws.id ?? wsId),
    });
  }
  if (capByWs.size === 0) return null;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const oldUsage = new Map<string, number>();
  const otherUsage = new Map<string, number>();
  for (const slot of ctx.allSlots) {
    const wsId = slot.workstationId ? String(slot.workstationId) : '';
    if (!wsId || !capByWs.has(wsId)) continue;
    const cardId = String(slot.workCardId ?? '');
    const card = cardId ? ctx.cardById.get(cardId) : undefined;
    if (card && WBS_CAPACITY_EXCLUDED_STATUSES.has(String(card.status ?? '').toUpperCase())) continue;
    const ref = slotFromStoredDate(slot.slotDate, slot.halfDay);
    if (!ref) continue;
    const key = `${wsId}|${ref.date}|${ref.half}`;
    const hours = Number(slot.hours ?? 0);
    oldUsage.set(key, (oldUsage.get(key) ?? 0) + hours);
    if (!excludeCardIds.has(cardId)) otherUsage.set(key, (otherUsage.get(key) ?? 0) + hours);
  }
  const newUsage = new Map<string, number>();
  const addByKey = new Map<string, number>();
  for (const change of changes) {
    if (!change.workstationId) continue;
    const wsId = String(change.workstationId);
    if (!capByWs.has(wsId)) continue;
    for (const slot of change.slots) {
      if (!(slot.hours > 0)) continue;
      const key = `${wsId}|${slot.ref.date}|${slot.ref.half}`;
      addByKey.set(key, (addByKey.get(key) ?? 0) + Number(slot.hours));
    }
  }
  for (const [key, add] of addByKey) {
    const [wsId, date, half] = key.split('|');
    const cap = capByWs.get(wsId);
    if (!cap) continue;
    const next = (otherUsage.get(key) ?? 0) + add;
    const before = oldUsage.get(key) ?? 0;
    newUsage.set(key, next);
    if (next > cap.perHalf + 1e-6 && next > before + 1e-6) {
      return `工位 ${cap.label} ${date} ${half} 产能不足：其它工卡占用 ${round2(otherUsage.get(key) ?? 0)}h + 本次 ${round2(add)}h = ${round2(next)}h，超过半日产能 ${cap.perHalf}h`;
    }
  }
  return null;
}

function wbsCardForNode(ctx: WbsPlanContext, node: Record<string, any>): WbsCardRow | null {
  if (node.id && ctx.cardByNodeId.has(String(node.id))) return ctx.cardByNodeId.get(String(node.id)) ?? null;
  if (node.operationInstanceId) {
    return (
      ctx.cards.find((c) => String(c.operationInstanceId ?? '') === String(node.operationInstanceId)) ?? null
    );
  }
  return null;
}

function wbsEffectiveStart(
  cardId: string,
  card: WbsCardRow,
  newStarts?: Map<string, SlotRef>,
): SlotRef | null {
  const override = newStarts?.get(cardId);
  if (override) return override;
  return wbsCardStart(card);
}

function wbsEffectiveSlots(
  cardId: string,
  ctx: WbsPlanContext,
  newSlots?: Map<string, SlotRef[]>,
): SlotRef[] {
  if (newSlots?.has(cardId)) return newSlots.get(cardId) ?? [];
  return wbsSlotRefs(ctx.slotsByCard.get(cardId));
}

function wbsEffectiveEnd(
  cardId: string,
  card: WbsCardRow,
  ctx: WbsPlanContext,
  newStarts?: Map<string, SlotRef>,
  newSlots?: Map<string, SlotRef[]>,
): SlotRef | null {
  return wbsMaxOfSlots(wbsEffectiveStart(cardId, card, newStarts), wbsEffectiveSlots(cardId, ctx, newSlots));
}

/** 校验目标计划时段：前序/后续 DAG 冲突 + 计划窗口提示 */
function checkWbsPlanConflicts(
  ctx: WbsPlanContext,
  card: WbsCardRow,
  targetStart: SlotRef,
  targetSlots: SlotRef[],
  newStarts?: Map<string, SlotRef>,
  newSlots?: Map<string, SlotRef[]>,
): { error?: string; warnings: string[] } {
  const cardId = String(card.id);
  const newEnd = wbsMaxOfSlots(targetStart, targetSlots);
  for (const predId of ctx.incoming.get(cardId) ?? []) {
    if (predId === cardId) continue;
    const pred = ctx.cardById.get(predId);
    if (!pred || TERMINAL_CARD_STATUSES.has(String(pred.status ?? '').toUpperCase())) continue;
    const predEnd = wbsEffectiveEnd(predId, pred, ctx, newStarts, newSlots);
    if (!predEnd) continue;
    if (compareSlot(targetStart, nextSlotAfter(predEnd)) < 0) {
      return {
        error: `不能早于前序工卡 ${String(pred.workCardNo ?? predId.slice(0, 8))} 的结束时段之后（前序结束 ${predEnd.date} ${predEnd.half}）`,
        warnings: [],
      };
    }
  }
  for (const succId of ctx.outgoing.get(cardId) ?? []) {
    if (succId === cardId) continue;
    const succ = ctx.cardById.get(succId);
    if (!succ || TERMINAL_CARD_STATUSES.has(String(succ.status ?? '').toUpperCase())) continue;
    const succStart = wbsEffectiveStart(succId, succ, newStarts);
    if (!succStart) continue;
    if (newEnd && compareSlot(newEnd, succStart) >= 0) {
      return {
        error: `调整后结束时段（${newEnd.date} ${newEnd.half}）不早于后续工卡 ${String(succ.workCardNo ?? succId.slice(0, 8))} 的开始时段（${succStart.date} ${succStart.half}），请先顺延后续工卡`,
        warnings: [],
      };
    }
  }
  const warnings: string[] = [];
  const planEnd = parseYmdLocal(ctx.order?.planEndDate);
  if (newEnd && planEnd && newEnd.date > planEnd) {
    warnings.push(`调整后结束 ${newEnd.date} 超出令号计划结束日期 ${planEnd}`);
  }
  return { warnings };
}

function formatPlanSlots(slots: WbsCardRow[]): Array<Record<string, any>> {
  return slots
    .map((s) => {
      const ref = slotFromStoredDate(s.slotDate, s.halfDay);
      return {
        id: s.id ?? null,
        date: ref?.date ?? null,
        halfDay: ref?.half ?? normalizeHalf(s.halfDay),
        hours: Number(s.hours ?? 0),
        seq: Number(s.seq ?? 1),
        workstationId: s.workstationId ?? null,
      };
    })
    .filter((s) => s.date)
    .sort(
      (a, b) =>
        compareSlot(
          { date: String(a.date), half: a.halfDay as 'AM' | 'PM' },
          { date: String(b.date), half: b.halfDay as 'AM' | 'PM' },
        ) || Number(a.seq) - Number(b.seq),
    );
}

/** WBS 多级树（按令号）+ 对应工卡/计划时段（供单台计划页一次取全，避免 >100 截断） */
opRouter.get('/wbs/trees/:workshopOrderId', async (req, res) => {
  try {
    const ctx = await loadWbsContext(req.params.workshopOrderId);
    const tree = repo.buildWbsTree(ctx.nodes as never);
    const wbsPerm = await userHasIpsPermission(req, IPS_WBS_WRITE_PERMISSION, 'update');
    const cards = ctx.cards.map((card) => ({
      ...card,
      planSlots: formatPlanSlots(ctx.slotsByCard.get(String(card.id)) ?? []),
    }));
    return ok(res, {
      tree,
      total: ctx.nodes.length,
      order: ctx.order
        ? {
            id: ctx.order.id,
            workshopOrderNo: ctx.order.workshopOrderNo,
            name: ctx.order.name,
            status: ctx.order.status,
            repairMethod: ctx.order.repairMethod,
            planStartDate: ctx.order.planStartDate ?? null,
            planEndDate: ctx.order.planEndDate ?? null,
          }
        : null,
      cards,
      editableStatuses: [...WBS_EDITABLE_CARD_STATUSES],
      canWrite: wbsPerm.allowed,
      writeDeniedReason: wbsPerm.allowed ? null : wbsPerm.reason ?? '当前账号无单台计划调整权限',
    });
  } catch (e) {
    return handleError(res, e);
  }
});

const WbsNodeUpdateSchema = z.object({
  code: z.string().optional(),
  name: z.string().optional(),
  level: z.number().int().min(0).max(4).optional(),
  nodeType: z.enum(['ROOT', 'TASK', 'GROUP', 'PHASE', 'PACKAGE']).optional(),
  parentId: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
  workstationId: z.string().nullable().optional(),
  status: z.string().optional(),
  remark: z.string().nullable().optional(),
});

/** 更新 WBS 节点（结构校验：编码唯一、父节点同令号且不成环、类型/层级一致、状态合法） */
opRouter.patch('/wbs/nodes/:id', requireWbsWrite, serializeWbsWrites, async (req, res) => {
  try {
    const body = parseOr400(req, res, WbsNodeUpdateSchema);
    if (!body) return;
    const node = await repo.wbsNodeRepo.get(req.params.id).catch(() => null);
    if (!node?.id || !node.workshopOrderId) return fail(res, 404, 'WBS 节点不存在', null);
    const order = await repo.workshopOrderRepo.get(node.workshopOrderId).catch(() => null);
    if (order && ['COMPLETED', 'CANCELLED'].includes(String(order.status ?? '').toUpperCase())) {
      return fail(res, 400, '令号已终态（完工/取消），WBS 结构只读', null);
    }
    const allNodes = (await repo.wbsNodeRepo.listByOrder(node.workshopOrderId)).items;
    const byId = new Map(allNodes.filter((n) => n.id).map((n) => [String(n.id), n]));
    const nextType = body.nodeType ?? node.nodeType;
    if (body.nodeType !== undefined && nextType !== node.nodeType) {
      const children = allNodes.filter((n) => String(n.parentId ?? '') === String(node.id));
      if (nextType === 'TASK' && children.length > 0) {
        return fail(res, 400, '存在子节点的节点不能改为任务节点（TASK）', null);
      }
      if (node.nodeType === 'TASK' && nextType !== 'TASK') {
        const cards = (await repo.workCardRepo.listByOrder(node.workshopOrderId)).items;
        if (cards.some((c) => String(c.wbsNodeId ?? '') === String(node.id))) {
          return fail(res, 400, '该任务节点已关联工卡，不能改为汇总节点', null);
        }
      }
    }
    const patch: Record<string, unknown> = {};
    if (body.code !== undefined) {
      const code = body.code.trim();
      if (!code) return fail(res, 400, 'WBS 编码不能为空', null);
      if (allNodes.some((n) => n.id !== node.id && String(n.code ?? '').trim() === code)) {
        return fail(res, 400, `WBS 编码 ${code} 在当前令号下已存在`, null);
      }
      patch.code = code;
    }
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.nodeType !== undefined) patch.nodeType = nextType;
    if (body.nodeType !== undefined || body.level !== undefined) {
      const expected = WBS_NODE_LEVEL[String(nextType ?? '')];
      if (expected == null) return fail(res, 400, `非法的节点类型：${String(nextType)}`, null);
      if (body.level !== undefined && body.level !== expected) {
        return fail(res, 400, `节点类型 ${String(nextType)} 与层级 ${body.level} 不一致（应为 ${expected}）`, null);
      }
      if (body.nodeType !== undefined) patch.level = expected;
      else if (body.level !== undefined) patch.level = body.level;
    }
    let nextParentId: string | null | undefined;
    if ('parentId' in body) nextParentId = body.parentId ?? null;
    if (nextType === 'ROOT' && nextParentId) return fail(res, 400, '根节点不能有父节点', null);
    if (nextType !== 'ROOT' && !nextParentId) return fail(res, 400, '非根节点必须指定父节点', null);
    if (nextParentId) {
      if (nextParentId === node.id) return fail(res, 400, '父节点不能是节点自身', null);
      const parent = byId.get(nextParentId);
      if (!parent) return fail(res, 400, '父节点不存在或不属于当前令号', null);
      if (parent.nodeType === 'TASK') return fail(res, 400, '任务节点（TASK）不能作为父节点', null);
      const expectedLevel = WBS_NODE_LEVEL[String(nextType ?? '')];
      if (
        expectedLevel != null &&
        ('parentId' in body || body.nodeType !== undefined) &&
        parent.level != null &&
        Number(parent.level) !== expectedLevel - 1
      ) {
        return fail(
          res,
          400,
          `父节点层级应为 L${expectedLevel - 1}（当前父节点 L${parent.level}），不能跨层挂接`,
          null,
        );
      }
      // 成环校验：沿父链向上不能回到当前节点
      let cursor: string | null | undefined = nextParentId;
      const seen = new Set<string>();
      while (cursor) {
        if (cursor === node.id) return fail(res, 400, '父节点设置会形成环', null);
        if (seen.has(cursor)) break;
        seen.add(cursor);
        cursor = byId.get(cursor)?.parentId ?? null;
      }
      patch.parentId = nextParentId;
    } else if ('parentId' in body) {
      patch.parentId = null;
    }
    if (body.status !== undefined) {
      // WBS 状态由工卡状态与汇总规则自动维护（recomputeWbsStatuses），不接受手工修改
      return fail(res, 400, 'WBS 节点状态由工卡/汇总自动维护，不可手工修改', null);
    }
    if (body.sortOrder !== undefined) patch.sortOrder = body.sortOrder;
    if (body.workstationId !== undefined) patch.workstationId = body.workstationId;
    if (body.remark !== undefined) patch.remark = body.remark;
    if (Object.keys(patch).length === 0) return fail(res, 400, '没有可更新的字段', null);
    const updated = await repo.wbsNodeRepo.update(req.params.id, patch);
    // 编码/父节点变化时重算 mpath（含后代）
    if (body.code !== undefined || 'parentId' in body) {
      const refreshed = await repo.wbsNodeRepo.listByOrder(node.workshopOrderId);
      const freshById = new Map(refreshed.items.filter((n) => n.id).map((n) => [String(n.id), n]));
      const computeMpath = (id: string, depth = 0): string => {
        if (depth > 20) return String(freshById.get(id)?.code ?? '');
        const cur = freshById.get(id);
        if (!cur) return '';
        const parentPath = cur.parentId ? computeMpath(String(cur.parentId), depth + 1) : '';
        return parentPath ? `${parentPath}/${String(cur.code ?? '')}` : String(cur.code ?? '');
      };
      const target = freshById.get(req.params.id);
      const targetPath = target ? computeMpath(String(target.id)) : '';
      const updatePaths = async (id: string, mpath: string): Promise<void> => {
        const cur = freshById.get(id);
        if (!cur) return;
        if (String(cur.mpath ?? '') !== mpath) {
          await repo.wbsNodeRepo.update(id, { mpath }).catch(() => undefined);
        }
        for (const child of refreshed.items.filter((n) => String(n.parentId ?? '') === id)) {
          if (child.id) await updatePaths(String(child.id), `${mpath}/${String(child.code ?? '')}`);
        }
      };
      if (target) await updatePaths(req.params.id, targetPath);
    }
    // 结构变化后重算状态投影（父节点/根状态随 TASK 变化）
    await repo.recomputeWbsStatuses(node.workshopOrderId).catch(() => undefined);
    const fresh = await repo.wbsNodeRepo.get(req.params.id).catch(() => null);
    return ok(res, fresh ?? updated);
  } catch (e) {
    return handleError(res, e);
  }
});

const WbsPlanSchema = z.object({
  plannedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '计划日期格式须为 YYYY-MM-DD'),
  plannedHalfDay: z.enum(['AM', 'PM']),
});

/** 调整任务计划时段：校验只读/日期边界/DAG，并同步工卡、单台计划任务、计划时段 */
opRouter.patch('/wbs/nodes/:id/plan', requireWbsWrite, serializeWbsWrites, async (req, res) => {
  try {
    const body = parseOr400(req, res, WbsPlanSchema);
    if (!body) return;
    const node = await repo.wbsNodeRepo.get(req.params.id).catch(() => null);
    if (!node?.id || !node.workshopOrderId) return fail(res, 404, 'WBS 节点不存在', null);
    if (node.nodeType !== 'TASK') return fail(res, 400, '仅任务节点（TASK）可调整计划时段', null);
    const ctx = await loadWbsContext(node.workshopOrderId, { strict: true });
    const card = wbsCardForNode(ctx, node);
    if (!card?.id) return fail(res, 400, '该任务节点未关联工卡，无法调整计划时段', null);
    const readonly = wbsReadonlyReason(card.status, ctx.order?.status);
    if (readonly) return fail(res, 400, readonly, null);
    if (String(card.status ?? '').toUpperCase() === 'PENDING_EFFECTIVE') {
      return fail(res, 400, '该工卡待生效（未排产），请先排产/生效后再调整计划时段', null);
    }
    const targetStart: SlotRef = { date: body.plannedDate, half: body.plannedHalfDay };
    const today = localYmd(new Date());
    const planStart = parseYmdLocal(ctx.order?.planStartDate);
    const floor = planStart && planStart > today ? planStart : today;
    if (targetStart.date < floor) {
      return fail(res, 400, `计划日期不能早于 ${floor}（今天/令号计划开始日期）`, null);
    }
    const task = wbsTaskForNode(node, ctx.tasks, card);
    const oldSlots = wbsSlotRefs(ctx.slotsByCard.get(String(card.id)));
    // 已排产卡片以首个计划时段为准（历史数据 card.plannedDate 可能与时段漂移）
    const oldStart = oldSlots[0] ?? wbsCardStart(card) ?? wbsTaskStart(task) ?? null;
    if (!oldStart) return fail(res, 400, '该工卡缺少原计划时段，无法计算平移', null);
    const delta = wbsSlotOrdinal(targetStart) - wbsSlotOrdinal(oldStart);
    const newSlotRefs = oldSlots.map((s) => wbsOrdinalToSlot(wbsSlotOrdinal(s) + delta));
    const newStarts = new Map<string, SlotRef>([[String(card.id), targetStart]]);
    const newSlotsMap = new Map<string, SlotRef[]>([[String(card.id), newSlotRefs]]);
    const check = checkWbsPlanConflicts(ctx, card, targetStart, newSlotRefs, newStarts, newSlotsMap);
    if (check.error) return fail(res, 400, check.error, null);
    // 工作历：目标时段（含多时段卡平移后的全部时段）必须在工作日（周末/节假日按排产配置与 AppSettings）
    const cal = await loadWbsCalendar();
    if (!isWorkingSlot(targetStart, cal) || newSlotRefs.some((r) => !isWorkingSlot(r, cal))) {
      return fail(
        res,
        400,
        '目标时段包含非工作日（周末/节假日，按排产配置与节假日设置），请调整到工作日后再试',
        null,
      );
    }
    const oldRaw = wbsSortedSlots(ctx.slotsByCard.get(String(card.id)));
    // 工位半日产能校验（跨令号；排除本卡旧时段）
    const capacityError = await checkWbsCapacity(
      ctx,
      [
        {
          cardId: String(card.id),
          workstationId: card.workstationId,
          slots: newSlotRefs.map((ref, i) => ({ ref, hours: Number(oldRaw[i]?.hours ?? 0) })),
        },
      ],
      new Set([String(card.id)]),
    );
    if (capacityError) return fail(res, 400, capacityError, null);
    await repo.workCardRepo.update(String(card.id), {
      plannedDate: targetStart.date,
      plannedHalfDay: targetStart.half,
    });
    if (task?.id) {
      await repo.workCardTaskRepo.update(String(task.id), {
        plannedDate: targetStart.date,
        plannedHalfDay: targetStart.half,
      });
    }
    for (const slot of oldRaw) {
      if (!slot.id) continue;
      const ref = slotFromStoredDate(slot.slotDate, slot.halfDay);
      if (!ref) continue;
      const next = wbsOrdinalToSlot(wbsSlotOrdinal(ref) + delta);
      await repo.workCardPlanSlotRepo.update(String(slot.id), {
        slotDate: slotDateToStored(next.date),
        halfDay: next.half,
        name: `${String(card.workCardNo ?? '')} ${next.date} ${next.half}`,
      });
    }
    // 操作留痕：追加到 WBS 节点 remark（含操作人/时间/前后时段）
    const opName = operator(req).name || '未知用户';
    const auditText = `${auditStamp()} ${opName} 调整时段 ${oldStart.date} ${oldStart.half}→${targetStart.date} ${targetStart.half}`;
    const remark = node.remark ? `${String(node.remark)}；${auditText}` : auditText;
    await repo.wbsNodeRepo.update(String(node.id), { remark });
    opHub.broadcastAll({
      type: WS_EVENTS.PIPELINE_CHANGED,
      payload: { reason: 'wbs-plan-adjust', orderId: node.workshopOrderId, workCardId: card.id },
    });
    return ok(res, {
      card: { ...card, plannedDate: targetStart.date, plannedHalfDay: targetStart.half },
      task: task ? { ...task, plannedDate: targetStart.date, plannedHalfDay: targetStart.half } : null,
      slots: formatPlanSlots(
        oldRaw.map((s, i) => ({
          ...s,
          slotDate: newSlotRefs[i] ? slotDateToStored(newSlotRefs[i].date) : s.slotDate,
          halfDay: newSlotRefs[i]?.half ?? s.halfDay,
        })),
      ),
      warnings: check.warnings,
      remark,
    });
  } catch (e) {
    return handleError(res, e);
  }
});

const WbsHoursSchema = z.object({ hours: z.number().positive().max(720) });

/**
 * 工时切换（标准/历史中位数）：仅未开工工卡可切换；同步：
 * - WorkCard.selectedHours、WbsNode.estimatedMinutes；
 * - 若已有计划时段：按新工时在同一工位/同一开始时段上重排本卡时段（缩短=裁掉末尾时段与小时；
 *   增加=在末尾半日之后顺延追加），并做 DAG 冲突校验（不重排其它工卡）。
 */
opRouter.patch('/wbs/nodes/:id/hours', requireWbsWrite, serializeWbsWrites, async (req, res) => {
  try {
    const body = parseOr400(req, res, WbsHoursSchema);
    if (!body) return;
    const node = await repo.wbsNodeRepo.get(req.params.id).catch(() => null);
    if (!node?.id || !node.workshopOrderId) return fail(res, 404, 'WBS 节点不存在', null);
    if (node.nodeType !== 'TASK') return fail(res, 400, '仅任务节点（TASK）可切换工时', null);
    const ctx = await loadWbsContext(node.workshopOrderId, { strict: true });
    const card = wbsCardForNode(ctx, node);
    if (!card?.id) return fail(res, 400, '该任务节点未关联工卡，无法切换工时', null);
    const readonly = wbsReadonlyReason(card.status, ctx.order?.status);
    if (readonly) return fail(res, 400, readonly, null);
    const task = wbsTaskForNode(node, ctx.tasks, card);
    const oldRaw = wbsSortedSlots(ctx.slotsByCard.get(String(card.id)));
    const oldRefs = wbsSlotRefs(oldRaw);
    const start = oldRefs[0] ?? wbsCardStart(card) ?? wbsTaskStart(task) ?? null;
    let perHalf = 4;
    if (card.workstationId) {
      const ws = await repo.workstationRepo.get(String(card.workstationId)).catch(() => null);
      if (ws) {
        const cap = await effectiveCapacityOf(ws).catch(() => ({ dailyLoadHours: 8 }));
        perHalf = Math.max(1, Number(cap.dailyLoadHours ?? 8) / 2);
      }
    }
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const cal = await loadWbsCalendar();
    const targetRefs: SlotRef[] = [];
    const targetHours: number[] = [];
    if (start) {
      let remaining = round2(body.hours);
      for (const ref of oldRefs) {
        if (remaining <= 0) break;
        const take = Math.min(perHalf, remaining);
        targetRefs.push(ref);
        targetHours.push(round2(take));
        remaining = round2(remaining - take);
      }
      if (targetRefs.length === 0) {
        const take = Math.min(perHalf, remaining);
        targetRefs.push(start);
        targetHours.push(round2(take));
        remaining = round2(remaining - take);
      }
      let cursor = targetRefs[targetRefs.length - 1];
      let guard = 0;
      while (remaining > 0 && guard < 800) {
        guard += 1;
        cursor = nextWorkingSlotAfter(cursor, cal);
        const take = Math.min(perHalf, remaining);
        targetRefs.push(cursor);
        targetHours.push(round2(take));
        remaining = round2(remaining - take);
      }
      if (oldRaw.length > 0 || targetRefs.length > 0) {
        const newStart = targetRefs[0] ?? start;
        const check = checkWbsPlanConflicts(
          ctx,
          card,
          newStart,
          targetRefs,
          new Map<string, SlotRef>([[String(card.id), newStart]]),
          new Map<string, SlotRef[]>([[String(card.id), targetRefs]]),
        );
        if (check.error) return fail(res, 400, check.error, null);
        const capacityError = await checkWbsCapacity(
          ctx,
          [
            {
              cardId: String(card.id),
              workstationId: card.workstationId,
              slots: targetRefs.map((ref, i) => ({ ref, hours: targetHours[i] ?? 0 })),
            },
          ],
          new Set([String(card.id)]),
        );
        if (capacityError) return fail(res, 400, capacityError, null);
      }
    }
    if (start) {
      const newStart = targetRefs[0] ?? start;
      for (let i = 0; i < targetRefs.length; i += 1) {
        const ref = targetRefs[i];
        const hours = targetHours[i] ?? 0;
        const existing = oldRaw[i];
        if (existing?.id) {
          await repo.workCardPlanSlotRepo.update(String(existing.id), {
            slotDate: slotDateToStored(ref.date),
            halfDay: ref.half,
            hours,
            seq: i + 1,
            name: `${String(card.workCardNo ?? '')} ${ref.date} ${ref.half}`,
          });
        } else {
          await repo.workCardPlanSlotRepo.create(
            withoutNulls({
              workCardId: String(card.id),
              workstationId: card.workstationId ?? undefined,
              slotDate: slotDateToStored(ref.date),
              halfDay: ref.half,
              hours,
              seq: i + 1,
              name: `${String(card.workCardNo ?? '')} ${ref.date} ${ref.half}`,
            }),
          );
        }
      }
      for (let i = targetRefs.length; i < oldRaw.length; i += 1) {
        if (oldRaw[i]?.id) await repo.workCardPlanSlotRepo.delete(String(oldRaw[i].id));
      }
      // 历史漂移修复：card/task 的起始时段与首个计划时段对齐
      await repo.workCardRepo.update(String(card.id), {
        plannedDate: newStart.date,
        plannedHalfDay: newStart.half,
        selectedHours: body.hours,
      });
      if (task?.id) {
        await repo.workCardTaskRepo.update(String(task.id), {
          plannedDate: newStart.date,
          plannedHalfDay: newStart.half,
        });
      }
    } else {
      await repo.workCardRepo.update(String(card.id), { selectedHours: body.hours });
    }
    const opName = operator(req).name || '未知用户';
    const oldSelected = Number(card.selectedHours ?? card.standardHours ?? 0);
    const auditText = `${auditStamp()} ${opName} 工时切换 ${oldSelected}h→${body.hours}h`;
    const remark = node.remark ? `${String(node.remark)}；${auditText}` : auditText;
    await repo.wbsNodeRepo.update(String(node.id), {
      estimatedMinutes: Math.round(body.hours * 60),
      remark,
    });
    opHub.broadcastAll({
      type: WS_EVENTS.PIPELINE_CHANGED,
      payload: { reason: 'wbs-hours-switch', orderId: node.workshopOrderId, workCardId: card.id },
    });
    return ok(res, {
      card: {
        ...card,
        selectedHours: body.hours,
        plannedDate: start ? (targetRefs[0]?.date ?? card.plannedDate) : card.plannedDate,
        plannedHalfDay: start ? (targetRefs[0]?.half ?? card.plannedHalfDay) : card.plannedHalfDay,
      },
      node: { ...node, estimatedMinutes: Math.round(body.hours * 60), remark },
      slots: start
        ? targetRefs.map((ref, i) => ({
            date: ref.date,
            halfDay: ref.half,
            hours: targetHours[i] ?? 0,
            seq: i + 1,
          }))
        : [],
    });
  } catch (e) {
    return handleError(res, e);
  }
});

const PostponeSchema = z.object({
  nodeIds: z.array(z.string()).min(1),
  days: z.number().int().min(1).max(60),
});

/**
 * 批量顺延：仅未开工的 TASK 节点可顺延；按工作日（跳过周末/节假日）同步后移
 * WBS 任务/工卡/计划时段；先做 DAG 校验（前序/后续冲突则整体拒绝）与工位产能校验，再落库。
 */
opRouter.post('/wbs/nodes/postpone', requireWbsWrite, serializeWbsWrites, async (req, res) => {
  try {
    const body = parseOr400(req, res, PostponeSchema);
    if (!body) return;
    const stamp = new Date().toISOString();
    const opName = operator(req).name || '未知用户';
    const nodes = await Promise.all(
      body.nodeIds.map((id) => repo.wbsNodeRepo.get(id).catch(() => null)),
    );
    const skipped: Array<{ nodeId: string; code?: string; reason: string }> = [];
    const found: Array<Record<string, any>> = [];
    for (const n of nodes) {
      if (n?.id) found.push(n as Record<string, any>);
    }
    if (found.length === 0) return fail(res, 400, '所选 WBS 节点不存在', null);
    const orderIds = [...new Set(found.map((n) => String(n.workshopOrderId ?? '')))].filter(Boolean);
    if (orderIds.length === 0) return fail(res, 400, 'WBS 节点缺少所属令号', null);
    const contextByOrder = new Map<string, WbsPlanContext>();
    for (const orderId of orderIds) contextByOrder.set(orderId, await loadWbsContext(orderId, { strict: true }));
    const cal = await loadWbsCalendar();

    interface Eligible {
      node: Record<string, any>;
      card: WbsCardRow;
      task: WbsCardRow | null;
      ctx: WbsPlanContext;
      oldStart: SlotRef;
      newStart: SlotRef;
      oldSlots: WbsCardRow[];
      newSlotRefs: SlotRef[];
    }
    const eligible: Eligible[] = [];
    for (const node of found) {
      if (node.nodeType !== 'TASK') {
        skipped.push({ nodeId: String(node.id), code: node.code, reason: '非任务节点，不参与顺延' });
        continue;
      }
      const ctx = contextByOrder.get(String(node.workshopOrderId))!;
      const card = wbsCardForNode(ctx, node);
      if (!card?.id) {
        skipped.push({ nodeId: String(node.id), code: node.code, reason: '未关联工卡' });
        continue;
      }
      const readonly = wbsReadonlyReason(card.status, ctx.order?.status);
      if (readonly) {
        skipped.push({ nodeId: String(node.id), code: node.code, reason: readonly });
        continue;
      }
      if (String(card.status ?? '').toUpperCase() === 'PENDING_EFFECTIVE') {
        skipped.push({ nodeId: String(node.id), code: node.code, reason: '待生效（未排产），请先排产/生效后再顺延' });
        continue;
      }
      const task = wbsTaskForNode(node, ctx.tasks, card);
      const oldSlots = wbsSortedSlots(ctx.slotsByCard.get(String(card.id)));
      const oldSlotRefs = wbsSlotRefs(oldSlots);
      const oldStart = oldSlotRefs[0] ?? wbsCardStart(card) ?? wbsTaskStart(task) ?? null;
      if (!oldStart) {
        skipped.push({ nodeId: String(node.id), code: node.code, reason: '缺少原计划时段' });
        continue;
      }
      const newSlotRefs = shiftSlotRefsWorkingDays(oldSlotRefs, body.days, cal);
      const newStart = newSlotRefs[0] ?? addWorkingDays(oldStart, body.days, cal);
      eligible.push({
        node,
        card,
        task,
        ctx,
        oldStart,
        newStart,
        oldSlots,
        newSlotRefs,
      });
    }
    if (eligible.length === 0) {
      const reason = skipped.map((s) => `${s.code ?? s.nodeId.slice(0, 8)}（${s.reason}）`).join('；');
      return fail(res, 400, `所选节点均不可顺延：${reason}`, null);
    }
    // 预校验：全部可顺延节点一起计算新时段，检查 DAG 冲突
    const newStartsByOrder = new Map<string, Map<string, SlotRef>>();
    const newSlotsByOrder = new Map<string, Map<string, SlotRef[]>>();
    for (const item of eligible) {
      const oid = String(item.node.workshopOrderId);
      if (!newStartsByOrder.has(oid)) newStartsByOrder.set(oid, new Map());
      if (!newSlotsByOrder.has(oid)) newSlotsByOrder.set(oid, new Map());
      newStartsByOrder.get(oid)!.set(String(item.card.id), item.newStart);
      newSlotsByOrder.get(oid)!.set(String(item.card.id), item.newSlotRefs);
    }
    const conflicts: string[] = [];
    const warnings: string[] = [];
    for (const item of eligible) {
      const oid = String(item.node.workshopOrderId);
      const check = checkWbsPlanConflicts(
        item.ctx,
        item.card,
        item.newStart,
        item.newSlotRefs,
        newStartsByOrder.get(oid),
        newSlotsByOrder.get(oid),
      );
      if (check.error) conflicts.push(`${String(item.card.workCardNo ?? item.card.id)}：${check.error}`);
      warnings.push(...check.warnings);
    }
    if (conflicts.length > 0) {
      return fail(res, 400, `顺延会破坏工卡先后顺序：${conflicts.join('；')}`, null);
    }
    // 工位半日产能校验（整批一起计算；排除本批卡旧时段，避免互相挤占被误判）
    const batchCardIds = new Set(eligible.map((item) => String(item.card.id)));
    const capacityError = await checkWbsCapacity(
      eligible[0].ctx,
      eligible.map((item) => ({
        cardId: String(item.card.id),
        workstationId: item.card.workstationId,
        slots: item.newSlotRefs.map((ref, i) => ({ ref, hours: Number(item.oldSlots[i]?.hours ?? 0) })),
      })),
      batchCardIds,
    );
    if (capacityError) return fail(res, 400, `顺延后工位产能不足：${capacityError}`, null);

    let postponed = 0;
    let shiftedTasks = 0;
    let shiftedSlots = 0;
    for (const item of eligible) {
      const { node, card, task, oldSlots, newSlotRefs, newStart } = item;
      for (let i = 0; i < oldSlots.length; i += 1) {
        const slot = oldSlots[i];
        const next = newSlotRefs[i];
        if (!slot.id || !next) continue;
        await repo.workCardPlanSlotRepo.update(String(slot.id), {
          slotDate: slotDateToStored(next.date),
          halfDay: next.half,
          name: `${String(card.workCardNo ?? '')} ${next.date} ${next.half}`,
        });
        shiftedSlots += 1;
      }
      await repo.workCardRepo.update(String(card.id), {
        plannedDate: newStart.date,
        plannedHalfDay: newStart.half,
      });
      if (task?.id) {
        await repo.workCardTaskRepo.update(String(task.id), {
          plannedDate: newStart.date,
          plannedHalfDay: newStart.half,
        });
        shiftedTasks += 1;
      }
      const auditText = `顺延 ${body.days} 个工作日 @ ${stamp}（操作人：${opName}）`;
      const remark = node.remark ? `${String(node.remark)}；${auditText}` : auditText;
      await repo.wbsNodeRepo.update(String(node.id), { remark });
      postponed += 1;
    }
    opHub.broadcastAll({
      type: WS_EVENTS.PIPELINE_CHANGED,
      payload: { reason: 'postpone', days: body.days, nodeIds: body.nodeIds },
    });
    return ok(res, { postponed, shiftedTasks, shiftedSlots, skipped, warnings });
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
    const [kitReqRaw, outsourcingRaw, outEdgesRaw, inEdgesRaw, opInstance, steps, workstation, parts] =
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
        // 工卡零件：检验抽屉按本卡零件过滤共用标准工步下的检验项
        repo.workCardPartRepo.listByCard(req.params.id).then((r) => r.items).catch(() => []),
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
      parts,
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
    await repo.syncOrderStatusAfterCardChange(req.params.id, 'PENDING_ACCEPT');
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
      await repo.syncOrderStatusAfterCardChange(id, 'CANCELLED');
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
    const blockers = await predecessorBlockersFor(req.params.id);
    if (blockers.length > 0) {
      return fail(res, 409, `前序工卡未完成，不能接受：${blockers.join('、')}`, null);
    }
    const op = operator(req);
    const now = new Date().toISOString();
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'REPAIRING',
      acceptedAt: now,
      repairStartedAt: now,
      acceptOperatorName: op.name || undefined,
    });
    await repo.syncOrderStatusAfterCardChange(req.params.id, 'REPAIRING');
    firePcsReport('workcard.accepted', {
      workCardNo: updated.workCardNo ?? card.workCardNo ?? null,
      status: 'REPAIRING',
      acceptedAt: now,
      repairStartedAt: now,
      acceptOperatorName: op.name || null,
      stationType: updated.stationType ?? card.stationType ?? null,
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
    const blockers = await predecessorBlockersFor(req.params.id);
    if (blockers.length > 0) {
      return fail(res, 409, `前序工卡未完成，不能提交：${blockers.join('、')}`, null);
    }
    const kit = await repo.checkKit(req.params.id);
    if (!kit.satisfied) {
      return fail(res, 400, `齐套未满足（缺 ${kit.missing} 项），不能提交`, null);
    }
    // 强制检验点（定义了检验项的）必须全部 PASS；同时收口工步状态并回写检验结果
    const stepCheck = await repo.validateAndSyncCardStepsForSubmit(card);
    if (!stepCheck.ok) {
      return fail(res, 400, stepCheck.message ?? '强制检验未通过，不能提交', null);
    }
    const now = new Date().toISOString();
    const updated = await repo.workCardRepo.update(req.params.id, {
      status: 'REPAIR_DONE',
      repairFinishedAt: now,
      progress: 100,
      occupiesPipeline: false,
    });
    // 工卡完工后同步 WBS 任务节点；若令号下全部工卡终态，则令号自动 COMPLETED、WBS 根收口
    await repo.syncOrderStatusAfterCardChange(req.params.id, 'REPAIR_DONE');
    firePcsReport('workcard.completed', {
      workCardNo: updated.workCardNo ?? card.workCardNo ?? null,
      status: 'REPAIR_DONE',
      repairFinishedAt: now,
      stationType: updated.stationType ?? card.stationType ?? null,
      qualifiedCount: updated.qualifiedCount ?? null,
      unqualifiedCount: updated.unqualifiedCount ?? null,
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
    const workCardId = String(req.params.workCardId ?? '');
    const [result, card, outsourcingRes] = await Promise.all([
      repo.kitRequirementRepo.listByCard(workCardId),
      repo.workCardRepo.get(workCardId).catch(() => null),
      repo.outsourcingRepo.listByCard(workCardId).catch(() => ({ items: [] as Record<string, unknown>[] })),
    ]);
    const materialIds = [
      ...new Set(
        result.items
          .map((r) => r.materialId)
          .filter((id): id is string => typeof id === 'string' && !!id),
      ),
    ];
    const materialById = new Map<string, Record<string, unknown>>();
    await Promise.all(
      materialIds.map(async (mid) => {
        const material = await repo.materialRepo.get(mid).catch(() => null);
        if (material) materialById.set(mid, material as unknown as Record<string, unknown>);
      }),
    );
    const outsourcingById = new Map<string, Record<string, unknown>>(
      (outsourcingRes.items ?? [])
        .filter((o) => o.id)
        .map((o) => [String(o.id), o as unknown as Record<string, unknown>]),
    );
    const items = result.items.map((r) => {
      const material = r.materialId ? materialById.get(r.materialId) ?? null : null;
      const label = material
        ? [material.materialNo, material.name].filter(Boolean).join(' · ')
        : r.name || null;
      return {
        ...r,
        materialLabel: label || r.materialId || null,
        material: material
          ? {
              materialNo: material.materialNo ?? null,
              name: material.name ?? null,
              spec: material.spec ?? null,
              modelNo: material.modelNo ?? null,
              unit: material.unit ?? null,
              tagCodes: material.tagCodes ?? null,
              binCode: material.binCode ?? null,
              outsourceType: material.outsourceType ?? null,
            }
          : null,
        outsourcing: r.outsourcingId
          ? outsourcingById.get(String(r.outsourcingId)) ?? null
          : null,
      };
    });
    // 工卡摘要 + 令号/工位/工序可读信息（避免抽屉里只看到 UUID）
    let workCardSummary: Record<string, unknown> | null = null;
    if (card) {
      const [order, workstation, opInstance] = await Promise.all([
        card.workshopOrderId
          ? repo.workshopOrderRepo.get(String(card.workshopOrderId)).catch(() => null)
          : Promise.resolve(null),
        card.workstationId
          ? repo.workstationRepo.get(String(card.workstationId)).catch(() => null)
          : Promise.resolve(null),
        card.operationInstanceId
          ? repo.operationInstanceRepo.get(String(card.operationInstanceId)).catch(() => null)
          : Promise.resolve(null),
      ]);
      workCardSummary = {
        id: card.id,
        workCardNo: card.workCardNo,
        name: card.name,
        status: card.status,
        priority: card.priority,
        plannedDate: card.plannedDate ?? null,
        plannedHalfDay: card.plannedHalfDay ?? null,
        standardHours: card.standardHours ?? null,
        workshopOrderId: card.workshopOrderId ?? null,
        workshopOrderNo: order?.workshopOrderNo ?? null,
        workstationId: card.workstationId ?? null,
        workstationName: workstation
          ? `${workstation.stationNo}${workstation.name ? `（${workstation.name}）` : ''}`
          : null,
        operationName: opInstance?.name || card.name || null,
      };
    }
    return ok(res, { ...result, items, workCard: workCardSummary, outsourcing: outsourcingRes.items ?? [] });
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

/** 确认齐套满足（body 可选 requirementIds；缺省确认该工卡全部未满足项） */
opRouter.post('/workcards/:id/kit/confirm', async (req, res) => {
  try {
    const card = await repo.workCardRepo.get(req.params.id);
    if (!card) return fail(res, 404, '工卡不存在', null);
    const ids: string[] | undefined = Array.isArray(req.body?.requirementIds)
      ? req.body.requirementIds.map(String)
      : undefined;
    const reqs = await repo.kitRequirementRepo.listByCard(req.params.id);
    let updated = 0;
    for (const r of reqs.items) {
      if (!r.id) continue;
      if (ids && !ids.includes(String(r.id))) continue;
      if (r.satisfied) continue;
      await repo.kitRequirementRepo.update(String(r.id), { satisfied: true });
      updated += 1;
    }
    const kit = await repo.checkKit(req.params.id);
    opHub.broadcastAll({
      type: WS_EVENTS.KIT_CHANGED,
      payload: { workCardId: req.params.id, ...kit },
    });
    return ok(res, { updated, kit });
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
    await repo.syncOrderStatusAfterCardChange(req.params.id, 'KIT_SUSPENDED');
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
    await repo.syncOrderStatusAfterCardChange(req.params.id, 'PENDING_REPAIR');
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
  /** 参照工序实例：非例行会新建独立 OperationInstance（复制其 processOperationId），不复用原实例 */
  operationInstanceId: z.string().min(1),
  workstationId: z.string().min(1),
  priority: z.enum(['NON_ROUTINE', 'URGENT']).default('NON_ROUTINE'),
  pipelineOrder: z.number().int().positive().optional(),
  /** 非例行工序名称（默认：参照工序名 + （非例行）） */
  operationName: z.string().trim().max(120).optional(),
  /** 预计工时（默认 4h；同步卡/WBS 预计工时；未预占 PlanSlot，属直接插单） */
  standardHours: z.number().positive().max(720).optional(),
  remark: z.string().optional(),
});

interface NonRoutineWbsResult {
  node: Record<string, any>;
  createdNodeIds: string[];
}

/**
 * 非例行工卡纳入 WBS：在 ROOT 下建立 1.09 异常返工/追加排故独立分支：
 * PHASE「L2-04 异常返工/追加排故阶段（1.09）」→ PACKAGE「L3-08 异常返工/追加排故作业包」→ GROUP「{工位}异常返工组」→ TASK。
 * 分支节点 isRoutine=false；TASK 关联新工序实例 / 工卡任务 / 工卡（card.wbsNodeId 回填）。
 */
async function ensureNonRoutineWbsTask(params: {
  order: Record<string, any>;
  plan: Record<string, any>;
  workstation: Record<string, any>;
  operationInstance: Record<string, any>;
  task: Record<string, any>;
  card: Record<string, any>;
  opLabel: string;
  hours: number;
  taskSeq: number;
  createdNodeIds: string[];
}): Promise<NonRoutineWbsResult> {
  const { order, plan, workstation, operationInstance, task, card, opLabel, hours, taskSeq, createdNodeIds } = params;
  const orderNo = String(order.workshopOrderNo ?? order.id);
  const nodes = (await repo.wbsNodeRepo.listByOrder(String(order.id))).items as Array<Record<string, any>>;
  const root = nodes.find((n) => n.nodeType === 'ROOT') ?? nodes.find((n) => !n.parentId);
  if (!root?.id) throw new Error('该令号缺少 WBS 根节点，无法建立异常返工分支（请先运行 wbs:backfill）');
  const rootCode = String(root.code ?? `WBS-${orderNo}`);
  const rootMpath = String(root.mpath || rootCode);
  const base = {
    workshopOrderId: order.id,
    singleUnitPlanId: plan.id,
    isRoutine: false,
    isMaterialBundle: false,
  };
  const ensure = async (
    existing: Record<string, any> | undefined,
    body: Record<string, unknown>,
  ): Promise<Record<string, any>> => {
    if (existing?.id) return existing;
    const created = (await repo.wbsNodeRepo.create(withoutNulls(body))) as Record<string, any>;
    if (created?.id) createdNodeIds.push(String(created.id));
    return created;
  };
  // 1) PHASE L2-04
  const phaseCode = `${rootCode}-L2-04`;
  const phase = await ensure(
    nodes.find((n) => n.code === phaseCode) ??
      nodes.find((n) => n.nodeType === 'PHASE' && String(n.code ?? '').endsWith('-L2-04')),
    {
      ...base,
      code: phaseCode,
      name: 'L2-04 异常返工/追加排故阶段（1.09）',
      level: 1,
      nodeType: 'PHASE',
      parentId: root.id,
      mpath: `${rootMpath}/${phaseCode}`,
      sortOrder: 4,
      status: 'PENDING_EFFECTIVE',
      processName: '异常返工/追加排故阶段',
      processDescription: '1.09 异常返工/追加排故（非例行插单/临时工序 WBS 分支）',
    },
  );
  const phaseMpath = String(phase.mpath || `${rootMpath}/${phaseCode}`);
  // 2) PACKAGE L3-08
  const pkgCode = `${rootCode}-L3-08`;
  const pkg = await ensure(
    nodes.find((n) => n.code === pkgCode) ??
      nodes.find((n) => n.nodeType === 'PACKAGE' && String(n.code ?? '').endsWith('-L3-08')),
    {
      ...base,
      code: pkgCode,
      name: 'L3-08 异常返工/追加排故作业包（1.09）',
      level: 2,
      nodeType: 'PACKAGE',
      parentId: phase.id,
      mpath: `${phaseMpath}/${pkgCode}`,
      sortOrder: 8,
      status: 'PENDING_EFFECTIVE',
      processName: '异常返工/追加排故作业包',
      processDescription: '承接非例行插单、异常返工与追加排故工卡任务',
    },
  );
  const pkgMpath = String(pkg.mpath || `${phaseMpath}/${pkgCode}`);
  // 3) GROUP（按目标工位）
  const stationKey =
    String(workstation.stationNo ?? workstation.id ?? 'WS').replace(/[^A-Za-z0-9_-]/g, '') || 'WS';
  const groupCode = `${rootCode}-L4-L3-08-${stationKey}`;
  const wsLabel = String(workstation.name ?? workstation.stationNo ?? stationKey);
  const group = await ensure(
    nodes.find((n) => n.code === groupCode),
    {
      ...base,
      code: groupCode,
      name: `${wsLabel}异常返工组`,
      level: 3,
      nodeType: 'GROUP',
      parentId: pkg.id,
      mpath: `${pkgMpath}/${groupCode}`,
      sortOrder: 1,
      workstationId: workstation.id,
      workstationType: workstation.stationType ?? undefined,
      status: 'PENDING_EFFECTIVE',
      processName: `${wsLabel}异常返工`,
      processDescription: '非例行插单/异常返工在目标工位的执行分组',
    },
  );
  const groupMpath = String(group.mpath || `${pkgMpath}/${groupCode}`);
  // 4) TASK（L5 序号顺延）
  const seq = taskSeq;
  const taskCode = `${rootCode}-L5-${String(seq).padStart(3, '0')}`;
  const taskNode = (await repo.wbsNodeRepo.create(
    withoutNulls({
      ...base,
      code: taskCode,
      name: `${opLabel} 非例行工卡任务`,
      level: 4,
      nodeType: 'TASK',
      parentId: group.id,
      mpath: `${groupMpath}/${taskCode}`,
      sortOrder: seq,
      workstationId: workstation.id,
      workstationType: workstation.stationType ?? undefined,
      workCardTaskId: task.id,
      operationInstanceId: operationInstance.id,
      isRoutine: false,
      isMaterialBundle: false,
      status: 'PENDING_ACCEPT',
      processName: opLabel,
      processDescription: '非例行插单/异常返工（1.09 分支，Insert 直达待接受）',
      estimatedMinutes: Math.round(hours * 60),
    }),
  )) as Record<string, any>;
  if (taskNode?.id) createdNodeIds.push(String(taskNode.id));
  return { node: taskNode, createdNodeIds };
}

/** 创建非例行工卡（1.09 异常返工分支）：新建工序实例/任务/WBS TASK，并插入工位管道 */
opRouter.post('/workcards/non-routine', async (req, res) => {
  const created: { cardId?: string; taskId?: string; opId?: string; nodeIds: string[] } = {
    nodeIds: [],
  };
  try {
    const body = parseOr400(req, res, NonRoutineCardSchema);
    if (!body) return;
    const order = await repo.workshopOrderRepo.get(body.workshopOrderId).catch(() => null);
    if (!order) return fail(res, 404, '车间令号不存在', null);
    if (['COMPLETED', 'CANCELLED'].includes(String(order.status ?? '').toUpperCase())) {
      return fail(res, 400, '令号已终态（完工/取消），不能新增非例行工卡', null);
    }
    const template = await repo.operationInstanceRepo.get(body.operationInstanceId).catch(() => null);
    if (!template?.id) return fail(res, 400, '参照工序实例不存在，请重新选择', null);
    if (!template.processOperationId) return fail(res, 400, '参照工序实例缺少标准工序（processOperationId）', null);
    const bopInstance = await repo.bopInstanceRepo.getByWorkshopOrder(body.workshopOrderId).catch(() => null);
    if (!bopInstance?.id) return fail(res, 400, '该令号缺少 BOP 实例，无法创建非例行工序', null);
    if (template.bopInstanceId && String(template.bopInstanceId) !== String(bopInstance.id)) {
      return fail(res, 400, '参照工序实例不属于该令号', null);
    }
    const workstation = await repo.workstationRepo.get(body.workstationId).catch(() => null);
    if (!workstation?.id) return fail(res, 400, '目标工位不存在', null);
    const plan =
      (await repo.singleUnitPlanRepo.getByWorkshopOrder(body.workshopOrderId).catch(() => null)) ??
      ((await repo.singleUnitPlanRepo.create({ workshopOrderId: body.workshopOrderId })) as Record<string, any>);
    if (!plan?.id) return fail(res, 500, '该令号缺少单台计划，无法创建非例行任务', null);
    const hours = Number(body.standardHours ?? 4);
    const opLabel = (body.operationName || '').trim() || `${String(template.name ?? '工序')}（非例行）`;
    // 下一个 L5 序号（同时用于 WorkCardTask.wbsOrder 与 WBS TASK 编码）
    const existingWbsNodes = (await repo.wbsNodeRepo.listByOrder(body.workshopOrderId)).items;
    let maxSeq = 0;
    for (const n of existingWbsNodes) {
      const m = String(n.code ?? '').match(/-L5-(\d+)$/);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
    }
    const nextSeq = maxSeq + 1;
    const cal = await loadWbsCalendar();
    const today = localYmd(new Date());
    const planStart = parseYmdLocal(order.planStartDate);
    let start = { date: planStart && planStart > today ? planStart : today, half: 'AM' as 'AM' | 'PM' };
    if (!isWorkingSlot(start, cal)) start = addWorkingDays(start, 0, cal);
    // 1) 新工序实例（非例行，独立于参照工序）
    const opInstance = (await repo.operationInstanceRepo.create(
      withoutNulls({
        name: opLabel,
        bopInstanceId: bopInstance.id,
        processOperationId: template.processOperationId,
        sourceNodeNo: template.sourceNodeNo ?? undefined,
        isRoutine: false,
      }),
    )) as Record<string, any>;
    if (!opInstance?.id) throw new Error('创建非例行工序实例失败');
    created.opId = String(opInstance.id);
    // 2) 工卡
    const card = (await repo.workCardRepo.create(
      withoutNulls({
        workCardNo: repo.genBizNo('WC-NR'),
        workshopOrderId: body.workshopOrderId,
        operationInstanceId: opInstance.id,
        bopInstanceId: bopInstance.id,
        status: 'PENDING_ACCEPT',
        isRoutine: false,
        kitRequired: false,
        priority: body.priority,
        workstationId: workstation.id,
        stationType: workstation.stationType ?? undefined,
        pipelineOrder: body.pipelineOrder ?? 1,
        occupiesPipeline: false,
        plannedDate: start.date,
        plannedHalfDay: start.half,
        standardHours: hours,
        selectedHours: hours,
        remark: body.remark ?? '非例行插单',
      }),
    )) as Record<string, any>;
    if (!card?.id) throw new Error('创建非例行工卡失败');
    created.cardId = String(card.id);
    // 3) 单台计划任务（甘特/单台计划数据源）
    const task = (await repo.workCardTaskRepo.create(
      withoutNulls({
        workCardId: card.id,
        singleUnitPlanId: plan.id,
        plannedDate: start.date,
        plannedHalfDay: start.half,
        wbsOrder: nextSeq,
      }),
    )) as Record<string, any>;
    if (!task?.id) throw new Error('创建非例行工卡任务失败');
    created.taskId = String(task.id);
    // 4) WBS 1.09 异常返工分支 + TASK
    const wbs = await ensureNonRoutineWbsTask({
      order,
      plan,
      workstation,
      operationInstance: opInstance,
      task,
      card,
      opLabel,
      hours,
      taskSeq: nextSeq,
      createdNodeIds: created.nodeIds,
    });
    created.nodeIds = wbs.createdNodeIds;
    if (!wbs.node?.id) throw new Error('创建非例行 WBS 任务节点失败');
    const updatedCard = (await repo.workCardRepo.update(String(card.id), {
      wbsNodeId: wbs.node.id,
    })) as Record<string, any>;
    created.nodeIds = []; // 已全部成功，不再补偿
    created.cardId = undefined;
    created.taskId = undefined;
    created.opId = undefined;
    await repo.syncOrderStatusAfterCardChange(String(card.id), 'PENDING_ACCEPT').catch(() => undefined);
    opHub.broadcast(
      { type: WS_EVENTS.PIPELINE_CHANGED, payload: { workstationId: body.workstationId, inserted: updatedCard } },
      undefined,
    );
    opHub.broadcastAll({
      type: WS_EVENTS.PIPELINE_CHANGED,
      payload: { reason: 'non-routine', orderId: body.workshopOrderId, workCardId: card.id, wbsNodeId: wbs.node.id },
    });
    return ok(res, { ...updatedCard, wbsNodeId: wbs.node.id, workCardTaskId: task.id, wbsTask: wbs.node });
  } catch (e) {
    // 补偿回滚：按创建逆序清理，避免半成品（卡/任务/工序/WBS 节点）
    const cleanup: Array<[string, string | undefined]> = [
      [EADAF_ROUTES.workCard, created.cardId],
      [EADAF_ROUTES.workCardTask, created.taskId],
      [EADAF_ROUTES.operationInstance, created.opId],
      ...[...created.nodeIds].reverse().map((id): [string, string] => [EADAF_ROUTES.wbsNode, id]),
    ];
    for (const [route, id] of cleanup) {
      if (!id) continue;
      await eadafClient.deleteOne(route, id).catch(() => undefined);
    }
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
    await repo.syncOrderStatusAfterCardChange(req.params.id, 'PENDING_EFFECTIVE');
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
    // 节假日（AppSettings.holidayDates）与周末一起作为非工作日，排产槽位跳过；
    // 后续加班时段（AppSettings.weekendWorkPeriods）内勾选的周六/周日按工作日处理，节假日优先。
    const engineSettings = getAppSettings();
    const holidaySet = new Set(engineSettings.holidayDates ?? []);
    const weekendWorkPeriods = engineSettings.weekendWorkPeriods ?? [];
    const preferMedian = config?.preferHistoricalMedian !== false;
    let horizonDays = Math.max(7, Math.min(30, Number(config?.effectiveLookaheadSlots ?? 4) * 3));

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
    // 单台计划任务（甘特图/单台计划按 task.plannedDate 画；派工后要跟工卡计划同步）
    const allTasks = await repo.workCardTaskRepo.listAll();
    const taskByCard = new Map(
      allTasks.items.filter((t) => t.workCardId).map((t) => [String(t.workCardId), t]),
    );
    // 工卡依赖（WorkCardEdge）：排产需按前序工卡完成后再排后续工序
    const allEdges = await repo.workCardEdgeRepo.listAll().catch(() => []);
    const incomingByCard = new Map<string, string[]>();
    for (const edge of allEdges) {
      if (!edge.fromWorkCardId || !edge.toWorkCardId) continue;
      // 仅强制 NORMAL 边构成排产前置约束；FAIL/REWORK/PASS 等返工边不阻塞排产
      if (edge.edgeType && edge.edgeType !== 'NORMAL') continue;
      if (edge.isMandatory === false) continue;
      const list = incomingByCard.get(String(edge.toWorkCardId)) ?? [];
      list.push(String(edge.fromWorkCardId));
      incomingByCard.set(String(edge.toWorkCardId), list);
    }
    const allCardsForPred = await repo.workCardRepo.listAll().catch(() => ({ items: [] as typeof floating.items }));
    const cardById = new Map(allCardsForPred.items.filter((c) => c.id).map((c) => [String(c.id), c]));

    // 排产窗口：至少覆盖到相关令号的最晚计划结束日期 + 7 天（上限 60 天）
    let latestPlanEnd = '';
    for (const card of floating.items) {
      const ord = card.workshopOrderId ? orderById.get(card.workshopOrderId) : null;
      const end = String(ord?.planEndDate ?? '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(end) && end > latestPlanEnd) latestPlanEnd = end;
    }
    if (latestPlanEnd) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const endDate = new Date(`${latestPlanEnd}T00:00:00`);
      const days = Math.ceil((endDate.getTime() - today.getTime()) / 86400000) + 7;
      if (Number.isFinite(days)) horizonDays = Math.max(horizonDays, Math.min(60, days));
    }

    // 工位产能统一取 WorkstationCapacity（按生效日期），与负荷/利用率口径一致
    const capacityByWs = new Map<string, { dailyLoadHours: number; pipelineCapacityFactor: number }>();
    for (const ws of workstations.items) {
      if (!ws.id) continue;
      const cap = await effectiveCapacityOf(ws);
      capacityByWs.set(ws.id, cap);
    }

    const ymdLocal = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

    // 排产依赖/窗口工具：半日槽位可比较（AM < PM），前序结束后的最早开始 = 下一半日
    type SlotRef = { date: string; half: 'AM' | 'PM' };
    const HALF_RANK: Record<string, number> = { AM: 0, PM: 1 };
    const compareSlot = (a: SlotRef, b: SlotRef) =>
      a.date === b.date ? HALF_RANK[a.half] - HALF_RANK[b.half] : a.date.localeCompare(b.date);
    const maxSlot = (a: SlotRef | null, b: SlotRef | null): SlotRef | null => {
      if (!a) return b;
      if (!b) return a;
      return compareSlot(a, b) >= 0 ? a : b;
    };
    const nextSlotAfter = (slot: SlotRef): SlotRef => {
      if (slot.half === 'AM') return { date: slot.date, half: 'PM' };
      const d = new Date(`${slot.date}T00:00:00`);
      d.setDate(d.getDate() + 1);
      return { date: ymdLocal(d), half: 'AM' };
    };
    const predEndCache = new Map<string, SlotRef | 'terminal' | null>();
    /** 前序工卡结束位置：终态=不约束；否则取最晚计划时段（无时段则退回工卡 plannedDate） */
    const resolvePredEnd = async (predId: string): Promise<SlotRef | 'terminal' | null> => {
      if (predEndCache.has(predId)) return predEndCache.get(predId) ?? null;
      let result: SlotRef | 'terminal' | null = null;
      const pc = cardById.get(predId);
      if (pc && ['REPAIR_DONE', 'CANCELLED'].includes(String(pc.status))) {
        result = 'terminal';
      } else {
        let best: SlotRef | null = null;
        const predSlots = await repo.workCardPlanSlotRepo
          .listByCard(predId)
          .catch(() => ({ items: [] as Array<{ slotDate?: string; halfDay?: string }> }));
        for (const s of predSlots.items) {
          if (!s.slotDate) continue;
          const d = new Date(String(s.slotDate));
          if (Number.isNaN(d.getTime())) continue;
          // 时段以 +08:00 的 00:00 存成 UTC ISO；按 +08 还原出计划日期
          const local = new Date(d.getTime() + 8 * 3600 * 1000);
          const ref: SlotRef = {
            date: ymdLocal(new Date(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())),
            half: String(s.halfDay ?? 'AM') === 'PM' ? 'PM' : 'AM',
          };
          best = maxSlot(best, ref);
        }
        if (!best && pc?.plannedDate && /^\d{4}-\d{2}-\d{2}$/.test(String(pc.plannedDate))) {
          best = {
            date: String(pc.plannedDate),
            half: String(pc.plannedHalfDay ?? 'AM') === 'PM' ? 'PM' : 'AM',
          };
        }
        result = best;
      }
      predEndCache.set(predId, result);
      return result;
    };
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    const slotDays: Array<{ date: Date; half: 'AM' | 'PM' }> = [];
    for (let offset = 0; offset < horizonDays; offset += 1) {
      const date = new Date(base);
      date.setDate(date.getDate() + offset);
      const dow = date.getDay();
      const ymd = localYmd(date);
      if (holidaySet.has(ymd)) continue;
      if (dow === 6 && !includeSaturday && !isWeekendWorkday(ymd, 6, weekendWorkPeriods)) continue;
      if (dow === 0 && !includeSunday && !isWeekendWorkday(ymd, 0, weekendWorkPeriods)) continue;
      slotDays.push({ date, half: 'AM' }, { date, half: 'PM' });
    }

    // 已占用产能（按 工位+日期+半日 累计）
    // 注意：重算前先清掉本次待生效工卡的既有计划时段（投产时预置的占位时段），
    // 否则它们既占产能、又会让甘特图与工卡计划日期错位。
    const floatingIds = new Set(floating.items.map((c) => c.id).filter(Boolean));
    for (const cardId of floatingIds) {
      if (!cardId) continue;
      const existingSlots = await repo.workCardPlanSlotRepo.listByCard(cardId);
      for (const slot of existingSlots.items) {
        if (slot.id) await repo.workCardPlanSlotRepo.delete(slot.id);
      }
    }
    const usage = new Map<string, number>();
    for (const ws of workstations.items) {
      if (!ws.id) continue;
      const slots = await repo.workCardPlanSlotRepo.listByWorkstation(ws.id);
      for (const slot of slots.items) {
        // 终态卡与待生效占位时段不占用产能（否则已完成/取消/未排产卡会挤占后续排产）
        const slotCard = slot.workCardId ? cardById.get(String(slot.workCardId)) : undefined;
        if (
          slotCard &&
          ['REPAIR_DONE', 'CANCELLED', 'PENDING_EFFECTIVE'].includes(String(slotCard.status ?? ''))
        ) {
          continue;
        }
        const date = new Date(String(slot.slotDate));
        if (Number.isNaN(date.getTime())) continue;
        const key = `${ws.id}|${ymdLocal(date)}|${String(slot.halfDay ?? 'AM')}`;
        usage.set(key, (usage.get(key) ?? 0) + Number(slot.hours ?? 0));
      }
    }

    const allocate = (workstationId: string, hours: number, minSlot: SlotRef | null = null) => {
      const daily = capacityByWs.get(workstationId)?.dailyLoadHours ?? 8;
      const perHalf = Math.max(1, daily / 2);
      const slots: Array<{ date: string; half: 'AM' | 'PM'; hours: number }> = [];
      let remaining = hours;
      for (const candidate of slotDays) {
        if (remaining <= 0) break;
        const dateText = ymdLocal(candidate.date);
        const cand: SlotRef = { date: dateText, half: candidate.half };
        if (minSlot && compareSlot(cand, minSlot) < 0) continue;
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
    const baseQueue = [...floating.items].sort((a, b) => {
      const pa = priorityRank[a.priority ?? 'ROUTINE'] ?? 9;
      const pb = priorityRank[b.priority ?? 'ROUTINE'] ?? 9;
      if (pa !== pb) return pa - pb;
      return Number(a.pipelineOrder ?? 999) - Number(b.pipelineOrder ?? 999);
    });
    // 按工卡 DAG 拓扑排序（前序工卡先排）；同层保持上面的优先级/管道顺序
    const floatingIdSet = new Set(floating.items.map((c) => String(c.id ?? '')).filter(Boolean));
    const processedIds = new Set<string>();
    const queue: typeof baseQueue = [];
    let guard = 0;
    while (queue.length < baseQueue.length && guard <= baseQueue.length + 2) {
      guard += 1;
      let picked = false;
      for (const c of baseQueue) {
        const cid = String(c.id ?? '');
        if (!cid || processedIds.has(cid)) continue;
        const preds = (incomingByCard.get(cid) ?? []).filter((pid) => floatingIdSet.has(pid));
        if (!preds.every((pid) => processedIds.has(pid))) continue;
        queue.push(c);
        processedIds.add(cid);
        picked = true;
        break;
      }
      if (!picked) break;
    }
    for (const c of baseQueue) {
      const cid = String(c.id ?? '');
      if (!processedIds.has(cid)) queue.push(c);
    }

    const cardEnds = new Map<string, SlotRef>();
    let effected = 0;
    let skipped = 0;
    const affectedOrders = new Set<string>();
    let seq = 1;
    for (const card of queue) {
      if (!card.id) continue;
      const cardId = String(card.id);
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

      // 最早开始：令号计划开始日期 + 前序工卡完成后的下一半日（两者取晚）
      let minSlot: SlotRef | null = null;
      const planStart = String(order?.planStartDate ?? '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(planStart)) {
        minSlot = maxSlot(minSlot, { date: planStart, half: 'AM' });
      }
      let blockedReason: string | null = null;
      for (const predId of incomingByCard.get(cardId) ?? []) {
        if (floatingIdSet.has(predId)) {
          const predEnd = cardEnds.get(predId);
          if (!predEnd) {
            blockedReason = `前序工卡 ${cardById.get(predId)?.workCardNo ?? predId.slice(0, 8)} 未排产（产能不足）`;
            break;
          }
          minSlot = maxSlot(minSlot, nextSlotAfter(predEnd));
        } else {
          const predEnd = await resolvePredEnd(predId);
          if (predEnd && predEnd !== 'terminal') minSlot = maxSlot(minSlot, nextSlotAfter(predEnd));
        }
      }
      if (blockedReason) {
        skipped += 1;
        log(`跳过 ${card.workCardNo ?? card.id}：${blockedReason}`);
        continue;
      }

      const { slots, remaining } = allocate(workstationId, hours, minSlot);
      if (remaining > 0 || slots.length === 0) {
        skipped += 1;
        log(`跳过 ${card.workCardNo ?? card.id}：${horizonDays} 天内工位 ${workstation.stationNo} 产能不足`);
        continue;
      }

      const first = slots[0];
      const last = slots[slots.length - 1];
      cardEnds.set(cardId, { date: last.date, half: last.half });
      const planEnd = String(order?.planEndDate ?? '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(planEnd) && last.date > planEnd) {
        log(`提示 ${card.workCardNo ?? card.id}：排产结束 ${last.date} 超出令号计划结束日期 ${planEnd}`);
      }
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
      // 本次重算已在上方清除该卡旧时段，这里按本次分配重建（支持跨多个半天/跨天）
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
      // 单台计划任务同步本次派工日期/半日（甘特图与单台计划按 task 画）
      const task = taskByCard.get(String(card.id));
      if (task?.id) {
        await repo.workCardTaskRepo.update(task.id, {
          plannedDate: first.date,
          plannedHalfDay: first.half,
        });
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
  // 派工后刷新 WBS 投影：TASK 跟随工卡（PENDING_ACCEPT），汇总节点 rollup
  for (const orderId of affectedOrders) {
    await repo.recomputeWbsStatuses(orderId).catch(() => undefined);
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

/** 视觉窗口未来的最远天数（只用于限制异常长尾数据） */
const GANTT_FUTURE_LIMIT_DAYS = 180;

function localYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 把 plannedDate（YYYY-MM-DD 或 ISO）归一成本地 YYYY-MM-DD */
function plannedYmd(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const date = new Date(raw.length <= 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(date.getTime())) return null;
  return localYmd(date);
}

function shiftYmd(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00`);
  date.setDate(date.getDate() + days);
  return localYmd(date);
}

/**
 * 排产甘特图总览：一次返回令号、窗口内已排工卡、工卡依赖边和未排产令号统计。
 *
 * - 默认窗口：今天往前 pastDays 天（默认 10，来自「通用设置」）到未来 180 天；
 * - 已完成/取消的历史令号也在窗口内返回，前端按「只看已排产未完成」过滤；
 * - 未排产 = 未完成/未取消且仍有 PENDING_EFFECTIVE 工卡（或全部工卡都没排期）的令号。
 */
opRouter.get('/gantt/overview', async (req, res) => {
  try {
    const rawPastDays = Number.parseInt(String(req.query.pastDays ?? '10'), 10);
    const pastDays = Math.min(90, Math.max(1, Number.isFinite(rawPastDays) ? rawPastDays : 10));
    const ganttSettings = getAppSettings();

    const [orderRes, cardRes, taskRes, productRes, wsRes, scheduleConfig, planSlotsRes] = await Promise.all([
      eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workshopOrder),
      repo.workCardRepo.listAll(),
      eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workCardTask),
      eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.product),
      repo.workstationRepo.list(),
      repo.scheduleConfigRepo.getDefault(),
      repo.workCardPlanSlotRepo.listAll(),
    ]);

    const today = localYmd(new Date());
    const windowStart = shiftYmd(today, -pastDays);
    const windowEnd = shiftYmd(today, GANTT_FUTURE_LIMIT_DAYS);

    const productById = new Map(productRes.items.map((p) => [String(p.id), p]));
    const orderById = new Map(orderRes.items.map((o) => [String(o.id), o]));
    const workstationById = new Map(
      wsRes.items.filter((ws) => ws.id).map((ws) => [String(ws.id), ws]),
    );
    const taskByCard = new Map(
      taskRes.items
        .filter((task) => task.workCardId)
        .map((task) => [String(task.workCardId), task]),
    );
    // 计划时段（真实排产事实源）：按工卡分组、按时间排序
    const slotsByCard = new Map<string, Array<{ date: string; halfDay: 'AM' | 'PM' }>>();
    for (const slot of planSlotsRes.items) {
      const cardId = String(slot.workCardId ?? '');
      if (!cardId) continue;
      const ref = slotFromStoredDate(slot.slotDate, slot.halfDay);
      if (!ref) continue;
      const list = slotsByCard.get(cardId) ?? [];
      list.push({ date: ref.date, halfDay: ref.half });
      slotsByCard.set(cardId, list);
    }
    for (const list of slotsByCard.values()) {
      list.sort((a, b) =>
        compareSlot({ date: a.date, half: a.halfDay }, { date: b.date, half: b.halfDay }),
      );
    }

    interface CardRow {
      id: string;
      workCardNo: string;
      name: string;
      orderId: string;
      orderNo: string;
      orderStatus: string;
      status: string;
      plannedDate: string;
      plannedHalfDay: string;
      hours: number;
      workstationNo: string;
      workstationName: string;
      /** 计划时段（真实排产；待生效占位不返回，前端不画成已排） */
      slots: Array<{ date: string; halfDay: 'AM' | 'PM' }>;
      placeholder: boolean;
    }

    const cards: CardRow[] = [];
    const aggByOrder = new Map<
      string,
      {
        cardCount: number;
        scheduledCount: number;
        pendingCount: number;
        minDate: string | null;
        maxDate: string | null;
      }
    >();
    const visibleCardIds = new Set<string>();

    for (const card of cardRes.items) {
      const orderId = String(card.workshopOrderId ?? '');
      if (!orderId) continue;
      const agg = aggByOrder.get(orderId) ?? {
        cardCount: 0,
        scheduledCount: 0,
        pendingCount: 0,
        minDate: null,
        maxDate: null,
      };
      agg.cardCount += 1;
      if (card.status === 'PENDING_EFFECTIVE') agg.pendingCount += 1;

      const task = taskByCard.get(String(card.id));
      const plannedDate = plannedYmd(task?.plannedDate ?? card.plannedDate);
      if (plannedDate) {
        agg.scheduledCount += 1;
        if (!agg.minDate || plannedDate < agg.minDate) agg.minDate = plannedDate;
        if (!agg.maxDate || plannedDate > agg.maxDate) agg.maxDate = plannedDate;
      }
      aggByOrder.set(orderId, agg);

      if (!plannedDate || plannedDate < windowStart || plannedDate > windowEnd) continue;
      if (!card.id) continue;
      const half =
        String(task?.plannedHalfDay ?? card.plannedHalfDay ?? 'AM').toUpperCase() === 'PM'
          ? 'PM'
          : 'AM';
      const order = orderById.get(orderId);
      const workstation = card.workstationId
        ? workstationById.get(String(card.workstationId))
        : null;
      const isPendingEffective = String(card.status ?? '') === 'PENDING_EFFECTIVE';
      cards.push({
        id: String(card.id),
        workCardNo: String(card.workCardNo ?? ''),
        name: String(card.name ?? ''),
        orderId,
        orderNo: String(order?.workshopOrderNo ?? ''),
        orderStatus: String(order?.status ?? ''),
        status: String(card.status ?? ''),
        plannedDate,
        plannedHalfDay: half,
        hours: Number(card.selectedHours ?? card.standardHours ?? 0),
        workstationNo: String(workstation?.stationNo ?? ''),
        workstationName: String(workstation?.name ?? ''),
        slots: isPendingEffective ? [] : slotsByCard.get(String(card.id)) ?? [],
        placeholder: isPendingEffective,
      });
      visibleCardIds.add(String(card.id));
    }

    const orders = orderRes.items.map((order) => {
      const id = String(order.id);
      const product = productById.get(String(order.productId ?? ''));
      const agg = aggByOrder.get(id);
      return {
        id,
        no: String(order.workshopOrderNo ?? order.bizNo ?? id.slice(0, 8)),
        status: String(order.status ?? ''),
        productModel: String(product?.model ?? product?.productNo ?? ''),
        repairMethod: String(order.repairMethod ?? ''),
        planStartDate: plannedYmd(order.planStartDate),
        planEndDate: plannedYmd(order.planEndDate),
        cardCount: agg?.cardCount ?? 0,
        scheduledCount: agg?.scheduledCount ?? 0,
        pendingCount: agg?.pendingCount ?? 0,
        minPlannedDate: agg?.minDate ?? null,
        maxPlannedDate: agg?.maxDate ?? null,
      };
    });

    const allEdges = await repo.workCardEdgeRepo.listAll();
    const edges = allEdges
      .filter((edge) => edge.toWorkCardId && visibleCardIds.has(String(edge.toWorkCardId)))
      .map((edge) => ({
        fromWorkCardId: String(edge.fromWorkCardId ?? ''),
        toWorkCardId: String(edge.toWorkCardId ?? ''),
        isMandatory: edge.isMandatory !== false,
        edgeType: String(edge.edgeType ?? 'NORMAL'),
      }));

    const unscheduledOrders = orders
      .filter(
        (order) =>
          order.cardCount > 0 &&
          order.status !== 'COMPLETED' &&
          order.status !== 'CANCELLED' &&
          (order.pendingCount > 0 || order.scheduledCount === 0),
      )
      .map((order) => ({
        id: order.id,
        no: order.no,
        status: order.status,
        cardCount: order.cardCount,
        pendingCount: order.pendingCount,
      }));

    return ok(res, {
      today,
      pastDays,
      windowStart,
      windowEnd,
      workCalendar: {
        includeSaturday: Boolean(scheduleConfig?.includeSaturday),
        includeSunday: Boolean(scheduleConfig?.includeSunday),
        holidayDates: ganttSettings.holidayDates ?? [],
        weekendWorkPeriods: ganttSettings.weekendWorkPeriods ?? [],
      },
      orders,
      cards,
      edges,
      unscheduled: { count: unscheduledOrders.length, orders: unscheduledOrders },
    });
  } catch (e) {
    return handleError(res, e);
  }
});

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
    // 负荷只统计有效占用：排除终态卡与待生效占位时段（与引擎 usage 同口径）
    const excludedCardIds = await excludedSlotCardIds();
    const loads = await Promise.all(
      workstations.items.map(async (ws) => {
        const slots = ws.id
          ? await repo.workCardPlanSlotRepo.listByWorkstation(ws.id)
          : { items: [], total: 0 };
        const inWindow = slots.items.filter(
          (slot) =>
            inHorizon(slot.slotDate, start, end) && !excludedCardIds.has(String(slot.workCardId ?? '')),
        );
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
    const excludedCardIds = await excludedSlotCardIds();
    const items = await Promise.all(
      workstations.items.map(async (ws) => {
        const slots = ws.id
          ? await repo.workCardPlanSlotRepo.listByWorkstation(ws.id)
          : { items: [], total: 0 };
        const plannedHours = slots.items
          .filter(
            (slot) =>
              inHorizon(slot.slotDate, start, end) && !excludedCardIds.has(String(slot.workCardId ?? '')),
          )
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
