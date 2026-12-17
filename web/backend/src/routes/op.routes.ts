/**
 * 工位作业 REST 路由 (/api/op/*)
 *
 * 所有路由经 authenticate 中间件保护。
 * 数据存取经 repositories → EADAFClient → IPS（routePath 格式 IPS/{scope}/{Entity}）。
 * PCS 上报：BFF 在关键事件后主动推送（见 lib/pcsReporter.ts 与 docs/PCS上报触发说明.md；
 * 配置 PCS_CALLBACK_URL 或 data/pcs-callback.json 后生效，未配置静默跳过）。
 */
import { Router } from 'express';
import { authenticate, resolveSession } from '../middleware/auth.js';
import { opHub } from '../ws/opHub.js';
import * as repo from '../eadaf/repositories.js';
import * as inventoryService from '../services/inventory.js';
import { DomainError } from '../errors.js';
import { eadafClient, EadafError } from '../eadaf/EADAFClient.js';
import { bffOrigin } from '../utils/publicOrigin.js';
import { firePcsReport } from '../lib/pcsReporter.js';
import {
  MeasurementAdapterError,
  dispatchMeasurementTask,
  getAdapterCallback,
  getAdapterHealth,
  measurementCallbackUrl,
  registerAdapterCallback,
  resolveAdapterEndpoint,
} from '../measurement/adapter.js';
import {
  WS_EVENTS,
  INGEST_ROUTE,
  EADAF_ROUTES,
  type CollectFrame,
  type PartStatus,
  type CallType,
  type InspectionResultData,
} from '@fmms/shared';

export const opRouter = Router();
opRouter.use(authenticate);

/**
 * EADAF 里 WorkCard.progress 是 varchar，读写都是字符串。
 * 统一在 BFF 出口转成 number，前端按数字处理。
 */
function withNumericProgress<T extends { progress?: unknown }>(card: T): T {
  if (!card || card.progress == null || card.progress === '') return card;
  const n = Number(card.progress);
  return Number.isFinite(n) ? { ...card, progress: n } : card;
}

/** 当前操作人 + 用户 access token（串件审批权限校验用，不能用应用令牌） */
async function actorOf(req: import('express').Request): Promise<{ id?: string; name?: string; token?: string }> {
  const resolved = await resolveSession(req);
  return {
    id: req.user?.user_id ?? req.user?.id,
    name: req.user?.name ?? req.user?.username,
    token: resolved?.session.accessToken,
  };
}

function handleError(res: import('express').Response, e: unknown): void {  if (e instanceof inventoryService.InventoryError) {
    res.status(e.status).json({
      code: e.status,
      error_code: e.code,
      message: e.message,
      data: e.detail ?? null,
    });
    return;
  }
  if (e instanceof DomainError) {
    res.status(e.status).json({
      code: e.status,
      error_code: e.code,
      message: e.message,
      data: e.detail ?? null,
    });
    return;
  }
  if (e instanceof EadafError) {
    res.status(e.httpStatus === 200 ? 500 : e.httpStatus).json({ code: e.code ?? e.httpStatus, message: e.message, data: null });
  } else {
    res.status(500).json({ code: 500, message: (e as Error).message ?? '服务器错误', data: null });
  }
}

// ============ 工位 ============
opRouter.get('/workstations', async (req, res) => {
  try {
    const result = await repo.workstationRepo.list({ type: req.query.type as string | undefined });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/workstations/:code', async (req, res) => {
  try {
    const ws = await repo.workstationRepo.getByCode(req.params.code);
    if (!ws) return res.status(404).json({ code: 404, message: '工位不存在', data: null });
    res.json({ code: 200, message: 'success', data: ws });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 工卡 ============
opRouter.get('/workcards', async (req, res) => {
  try {
    const result = await repo.workCardRepo.list({
      stationType: req.query.station_type as string | undefined,
      status: req.query.status as string | undefined,
      workstationId: req.query.workstation_id as string | undefined,
    });
    const enriched = await repo.enrichWorkCards(result.items);
    res.json({
      code: 200,
      message: 'success',
      data: { ...result, items: enriched.map(withNumericProgress) },
    });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/workcards/:id', async (req, res) => {
  try {
    const id = req.params.id;
    const work_card = await repo.workCardRepo.get(id);
    if (!work_card) return res.status(404).json({ code: 404, message: '工卡不存在', data: null });
    // 工序实例/标准工序/标准工步模板：补工序编码、工序名称与工步模板字段；失败不影响详情主体
    const operation = work_card.operation_instance_id
      ? await repo.cardOperationInfo(work_card.operation_instance_id).catch(() => undefined)
      : undefined;
    const [parts, wbsNode, inspectionRecords, workSteps, repairScheme, inspectionItems] = await Promise.all([
      repo.workCardPartRepo.listByCard(id).then((r) => r.items).catch(() => []),
      work_card.wbs_node_id
        ? repo.wbsNodeRepo.get(work_card.wbs_node_id).catch(() => null)
        : Promise.resolve(null),
      repo.inspectionRecordRepo.listByWorkCard(id).then((r) => r.items).catch(() => []),
      // IPS 模型：工卡 → 工序实例 → 工步实例（旧卡没有工序实例时才按 WBS 兜底）
      work_card.operation_instance_id
        ? repo.stepInstanceRepo
            .listByOperation(work_card.operation_instance_id, operation?.process_steps_by_id)
            .then((r) => r.items)
            .catch(() => [])
        : work_card.wbs_node_id
          ? repo.workStepRepo.listByWbs(work_card.wbs_node_id).then((r) => r.items).catch(() => [])
          : Promise.resolve([]),
      repo.repairSchemeOfCard(id).catch(() => null),
      repo.inspectionItemRepo.listByWorkCard(id).then((r) => r.items).catch(() => []),
    ]);
    const [enrichedCard] = await repo.enrichWorkCards([work_card]);
    let inspection_result: InspectionResultData | undefined;
    if (inspectionRecords.length > 0) {
      inspection_result = await repo.recordsToInspectionResult(inspectionRecords, inspectionItems);
    }
    res.json({
      code: 200,
      message: 'success',
      data: {
        work_card: { ...withNumericProgress(enrichedCard ?? work_card), inspection_result },
        parts,
        wbs_node: wbsNode,
        operation_code: operation?.operation_code,
        operation_name: operation?.operation_name,
        work_steps: workSteps,
        repair_scheme: repairScheme,
        inspection_items: inspectionItems,
      },
    });
  } catch (e) {
    handleError(res, e);
  }
});

/** 接受工卡 */
opRouter.post('/workcards/:id/accept', async (req, res) => {
  try {
    const id = req.params.id;
    const card = await repo.workCardRepo.get(id);
    if (!card) return res.status(404).json({ code: 404, message: '工卡不存在', data: null });
    // 用 EADAF 原始状态判断：mapped pending 混合了 PENDING_EFFECTIVE / KIT_SUSPENDED / LOAD_SUSPENDED 等
    const rawStatus = await repo.getRawCardStatus(id);
    if (rawStatus === 'REPAIRING' || card.status === 'in_progress') {
      return res.status(409).json({ code: 409, message: '工卡已接受，无需重复接受', data: null });
    }
    if (card.status === 'completed' || card.status === 'cancelled') {
      return res.status(409).json({ code: 409, message: `工卡当前状态 ${card.status}，不能接受`, data: null });
    }
    if (rawStatus && !['PENDING_ACCEPT', 'PENDING_REPAIR'].includes(rawStatus)) {
      const hint =
        rawStatus === 'PENDING_EFFECTIVE'
          ? '工卡尚未生效（待生效），请先在 IPS 工卡作业/排产派工生效后再接受'
          : rawStatus === 'KIT_SUSPENDED' || rawStatus === 'LOAD_SUSPENDED'
            ? `工卡已挂起（${rawStatus}），请先恢复后再接受`
            : `工卡当前状态 ${rawStatus}，不能接受`;
      return res.status(409).json({ code: 409, message: hint, data: null });
    }
    // 前序工卡未完成时不能接受（工卡依赖 DAG）
    const blockers = await repo.cardPredecessorBlockers(id);
    if (blockers.length > 0) {
      return res.status(409).json({
        code: 409,
        message: `前序工卡未完成，不能接受：${blockers.map((b) => b.label).join('、')}`,
        data: null,
      });
    }
    const now = new Date().toISOString();
    const operatorId = req.user?.user_id ?? req.user?.id ?? 'unknown';
    const operatorName = req.user?.name ?? req.user?.username ?? '';
    await repo.workCardRepo.update(id, {
      status: 'in_progress',
      accept_time: now,
      start_time: now,
      accept_operator_id: operatorId,
      accept_operator_name: operatorName,
    });
    await repo.syncOrderStatusAfterCardChange(id, 'REPAIRING');
    firePcsReport('workcard.accepted', {
      workCardNo: card.card_code ?? null,
      status: 'REPAIRING',
      acceptedAt: now,
      repairStartedAt: now,
      acceptOperatorName: operatorName || null,
      stationType: card.station_type ?? null,
    });
    const updated = await repo.workCardRepo.get(id);
    opHub.broadcast({ type: WS_EVENTS.WORKCARD_STATUS_CHANGED, payload: { id, status: 'in_progress', operator: operatorName } });
    res.json({ code: 200, message: 'success', data: updated });
  } catch (e) {
    handleError(res, e);
  }
});

/** 更新进度 */
opRouter.patch('/workcards/:id/progress', async (req, res) => {
  try {
    const progress = Number(req.body.progress);
    if (Number.isNaN(progress)) return res.status(400).json({ code: 400, message: 'progress 须为数字', data: null });
    await repo.workCardRepo.update(req.params.id, { progress });
    opHub.broadcast({ type: WS_EVENTS.WORKCARD_PROGRESS, payload: { id: req.params.id, progress } });
    res.json({ code: 200, message: 'success', data: { progress } });
  } catch (e) {
    handleError(res, e);
  }
});

/**
 * 提交工卡执行结果
 * PCS 上报由 EADAF Hook 监听此 update(status→completed) 触发，BFF 不直接上报 PCS
 */
opRouter.post('/workcards/:id/submit', async (req, res) => {
  try {
    const id = req.params.id;
    const card = await repo.workCardRepo.get(id);
    if (!card) return res.status(404).json({ code: 404, message: '工卡不存在', data: null });
    if (card.status === 'completed' || card.status === 'cancelled') {
      return res.status(409).json({ code: 409, message: `工卡当前状态 ${card.status}，不能提交`, data: null });
    }
    if (card.status !== 'in_progress') {
      return res.status(409).json({ code: 409, message: '工卡尚未接受，请先接受后再提交', data: null });
    }
    // 前序工卡未完成时不能提交
    const blockers = await repo.cardPredecessorBlockers(id);
    if (blockers.length > 0) {
      return res.status(409).json({
        code: 409,
        message: `前序工卡未完成，不能提交：${blockers.map((b) => b.label).join('、')}`,
        data: null,
      });
    }
    // 齐套未满足时不能提交（与 IPS 管理端提交/恢复同口径）
    const kitBlockers = await repo.cardKitBlockers(id);
    if (kitBlockers.length > 0) {
      return res.status(400).json({
        code: 400,
        message: `齐套未满足（缺 ${kitBlockers.length} 项：${kitBlockers.slice(0, 3).join('、')}），不能提交`,
        data: null,
      });
    }
    const now = new Date().toISOString();
    const updateBody: Record<string, unknown> = {
      status: 'completed',
      complete_time: now,
      progress: 100,
    };

    const incoming = req.body?.inspection_result as InspectionResultData | undefined;
    // 先校验（含本次提交的检验结果）→ 通过后再保存记录，避免校验失败仍留下检验记录/工步状态
    const stepCheck = await repo.validateAndSyncCardSteps(id, incoming);
    if (!stepCheck.ok) {
      return res.status(400).json({ code: 400, message: stepCheck.message ?? '强制检验未通过，不能提交', data: null });
    }

    if (incoming) {
      const operatorId = req.user?.user_id ?? req.user?.id;
      const operatorName = req.user?.name ?? req.user?.username;
      await repo.saveInspectionResultData(id, incoming, {
        id: operatorId,
        name: operatorName,
      });
    }

    // 结卡统计按“零件”口径：qualified_parts / unqualified_parts 表示零件数，不是检测项数
    const parts = await repo.workCardPartRepo.listByCard(id);
    if (parts.items.length > 0) {
      updateBody.qualified_parts = parts.items.filter((p) => p.disposal_result === 'qualified').length;
      updateBody.unqualified_parts = parts.items.filter(
        (p) => p.disposal_result != null && p.disposal_result !== 'qualified',
      ).length;
    }

    await repo.workCardRepo.update(id, updateBody);
    await repo.syncOrderStatusAfterCardChange(id, 'REPAIR_DONE');
    firePcsReport('workcard.completed', {
      workCardNo: card.card_code ?? null,
      status: 'REPAIR_DONE',
      repairFinishedAt: now,
      stationType: card.station_type ?? null,
      qualifiedCount: updateBody.qualified_parts ?? null,
      unqualifiedCount: updateBody.unqualified_parts ?? null,
    });
    const updated = await repo.workCardRepo.get(id);
    opHub.broadcast({ type: WS_EVENTS.WORKCARD_STATUS_CHANGED, payload: { id, status: 'completed' } });
    res.json({ code: 200, message: 'success', data: updated });
  } catch (e) {
    handleError(res, e);
  }
});

/** 保存检测结果（只写 InspectionRecord；工卡合格/不合格数按零件口径在结卡时统计） */
opRouter.post('/workcards/:id/inspection-result', async (req, res) => {
  try {
    const resultData = req.body as InspectionResultData;
    const operatorId = req.user?.user_id ?? req.user?.id;
    const operatorName = req.user?.name ?? req.user?.username;
    await repo.saveInspectionResultData(req.params.id, resultData, { id: operatorId, name: operatorName });
    res.json({ code: 200, message: 'success', data: { saved: true } });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 零部件 ============
opRouter.get('/workcards/:id/parts', async (req, res) => {
  try {
    const result = await repo.workCardPartRepo.listByCard(req.params.id);
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.patch('/parts/:partId', async (req, res) => {
  try {
    const body = req.body as { status?: PartStatus; disposal_result?: import('@fmms/shared').DisposalResult };
    const allParts = await repo.workCardPartRepo.listAll().catch(() => ({ items: [] as Array<Record<string, any>>, total: 0 }));
    const before = allParts.items.find((p) => p.id === req.params.partId);
    await repo.workCardPartRepo.update(req.params.partId, body);
    if (body.disposal_result) {
      firePcsReport('part.disposed', {
        partId: req.params.partId,
        workCardId: before?.work_card_id ?? null,
        partCode: before?.part_code ?? null,
        partName: before?.part_name ?? null,
        quantity: before?.quantity ?? null,
        disposalResult: body.disposal_result,
      });
    }
    opHub.broadcast({
      type: WS_EVENTS.PART_STATUS_CHANGED,
      payload: { id: req.params.partId, ...body },
    });
    res.json({ code: 200, message: 'success', data: { id: req.params.partId, ...body } });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 工步 ============
opRouter.get('/work-steps', async (req, res) => {
  try {
    const wbsNodeId = req.query.wbs_node_id as string | undefined;
    const cardId = req.query.card_id as string | undefined;
    const operationInstanceId = req.query.operation_instance_id as string | undefined;
    let result;
    if (operationInstanceId) result = await repo.stepInstanceRepo.listByOperation(operationInstanceId);
    else if (cardId) {
      const card = await repo.workCardRepo.get(cardId);
      result = card?.operation_instance_id
        ? await repo.stepInstanceRepo.listByOperation(card.operation_instance_id)
        : { items: [], total: 0 };
    } else if (wbsNodeId) result = await repo.workStepRepo.listByWbs(wbsNodeId);
    else result = await repo.workStepRepo.list({ limit: 200 });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

/**
 * 检测项列表（EADAF fmms/quality/InspectionItem）
 * Query: work_card_id | work_step_id | part_code
 * 优先按工卡汇总（工步 work_step_id + 零件 part_code），与 WBS 无直接关联。
 */
opRouter.get('/inspection-items', async (req, res) => {
  try {
    const workCardId = req.query.work_card_id as string | undefined;
    // IPS 模型：工步实例 id（step_instance_id）；work_step_id 是旧参数名，保留兼容
    const stepInstanceId =
      (req.query.step_instance_id as string | undefined) ?? (req.query.work_step_id as string | undefined);
    const partCode = req.query.part_code as string | undefined;
    let result;
    if (workCardId) result = await repo.inspectionItemRepo.listByWorkCard(workCardId);
    else if (stepInstanceId) result = await repo.inspectionItemRepo.listByWorkStep(stepInstanceId);
    else if (partCode) result = await repo.inspectionItemRepo.listByPartCode(partCode);
    else result = await repo.inspectionItemRepo.listAll({ limit: 100 });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 测量工具 ============
opRouter.get('/tools', async (req, res) => {
  try {
    const result = await repo.measuringToolRepo.list({
      workstationId: req.query.workstation_id as string | undefined,
    });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.post('/tools', async (req, res) => {
  try {
    const tool = await repo.measuringToolRepo.create(req.body);
    res.json({ code: 200, message: 'success', data: tool });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 异常呼叫 ============
opRouter.get('/call-types', async (_req, res) => {
  try {
    const result = await eadafClient.find<Record<string, unknown>>(EADAF_ROUTES.callType, { limit: 100 });
    const items = result.items
      .filter((row) => row.enabled !== false)
      .map((row) => ({
        code: String(row.typeCode ?? ''),
        name: String(row.typeName ?? ''),
        light_color: row.lightColor === 'red' ? 'red' : 'yellow',
      }));
    res.json({ code: 200, message: 'success', data: { items } });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.post('/call', async (req, res) => {
  try {
    const { call_type, description, station_code } = req.body as {
      call_type: CallType;
      description?: string;
      station_code?: string;
    };
    const callerId = req.user?.user_id ?? req.user?.id ?? 'unknown';
    const callerName = req.user?.name ?? req.user?.username ?? '';
    // 发起呼叫必须带工位编号：安灯轮询按工位返回本工位的颜色
    const stationCode = String(station_code ?? '').trim();
    if (!stationCode) {
      return res.status(400).json({ code: 400, message: '缺少工位编号 station_code', data: null });
    }
    const ws = await repo.workstationRepo.getByCode(stationCode);
    if (!ws?.id) {
      return res.status(400).json({ code: 400, message: `工位不存在: ${stationCode}`, data: null });
    }
    const workstationId = ws.id;
    const now = new Date().toISOString();
    const log = await repo.notificationRepo.create({
      workstation_id: workstationId,
      caller_id: callerId,
      caller_name: callerName,
      call_type,
      call_content: description,
      call_time: now,
      is_responded: false,
      status: 'sent',
    });
    opHub.broadcast({ type: WS_EVENTS.CALL_RECEIVED, payload: log }, station_code);
    res.json({ code: 200, message: 'success', data: log });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/calls', async (req, res) => {
  try {
    const stationCode = req.query.station_code as string | undefined;
    let workstationId: string | undefined;
    if (stationCode) {
      const ws = await repo.workstationRepo.getByCode(stationCode);
      workstationId = ws?.id;
    }
    const isResponded = req.query.status === 'resolved' ? true : req.query.status === 'pending' ? false : undefined;
    const result = await repo.notificationRepo.list({ workstationId, isResponded });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

/** 受理呼叫：sent → accepted（接收端/工位端都可调用） */
opRouter.patch('/calls/:id/accept', async (req, res) => {
  try {
    const call = await repo.notificationRepo.get(req.params.id);
    if (!call) return res.status(404).json({ code: 404, message: '呼叫不存在', data: null });
    if (call.status !== 'sent') {
      return res.status(409).json({ code: 409, message: `呼叫当前状态 ${call.status}，不能受理`, data: null });
    }
    const acceptedBy =
      (typeof req.body?.accepted_by === 'string' && req.body.accepted_by) ||
      req.user?.name ||
      req.user?.username ||
      'unknown';
    await repo.notificationRepo.update(req.params.id, {
      status: 'accepted',
      accepted_by: acceptedBy,
      accepted_at: new Date().toISOString(),
      is_responded: true,
    });
    const updated = await repo.notificationRepo.get(req.params.id);
    opHub.broadcast({ type: WS_EVENTS.CALL_RECEIVED, payload: updated });
    res.json({ code: 200, message: 'success', data: updated });
  } catch (e) {
    handleError(res, e);
  }
});

/** 完成呼叫：accepted/sent → completed */
opRouter.patch('/calls/:id/complete', async (req, res) => {
  try {
    const call = await repo.notificationRepo.get(req.params.id);
    if (!call) return res.status(404).json({ code: 404, message: '呼叫不存在', data: null });
    if (call.status === 'completed' || call.status === 'cancelled') {
      return res.status(409).json({ code: 409, message: `呼叫当前状态 ${call.status}，不能完成`, data: null });
    }
    await repo.notificationRepo.update(req.params.id, {
      status: 'completed',
      completed_at: new Date().toISOString(),
      is_responded: true,
    });
    const updated = await repo.notificationRepo.get(req.params.id);
    opHub.broadcast({ type: WS_EVENTS.CALL_RECEIVED, payload: updated });
    res.json({ code: 200, message: 'success', data: updated });
  } catch (e) {
    handleError(res, e);
  }
});

/** 取消呼叫：未完成的呼叫可取消 */
opRouter.patch('/calls/:id/cancel', async (req, res) => {
  try {
    const call = await repo.notificationRepo.get(req.params.id);
    if (!call) return res.status(404).json({ code: 404, message: '呼叫不存在', data: null });
    if (call.status === 'completed' || call.status === 'cancelled') {
      return res.status(409).json({ code: 409, message: `呼叫当前状态 ${call.status}，不能取消`, data: null });
    }
    await repo.notificationRepo.update(req.params.id, {
      status: 'cancelled',
      is_responded: true,
    });
    const updated = await repo.notificationRepo.get(req.params.id);
    opHub.broadcast({ type: WS_EVENTS.CALL_RECEIVED, payload: updated });
    res.json({ code: 200, message: 'success', data: updated });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 修理（委外/报废）============
opRouter.post('/outsource', async (req, res) => {
  try {
    const { source_card_id, outsource_party, outsource_company, part_codes, part_code, part_name, quantity } = req.body as {
      source_card_id?: string;
      outsource_party?: string;
      outsource_company?: string;
      part_codes?: string[];
      part_code?: string;
      part_name?: string;
      quantity?: number;
    };
    const company = outsource_company ?? outsource_party ?? '';
    // C12：委外单必须挂真实工卡，不再用占位 UUID
    if (!source_card_id) {
      return res.status(400).json({ code: 400, message: '缺少 source_card_id（委外单必须关联工卡）', data: null });
    }
    const operatorId = req.user?.user_id ?? req.user?.id;
    const operatorName = req.user?.name ?? req.user?.username;
    const codes = part_codes?.length ? part_codes : part_code ? [part_code] : ['UNKNOWN'];
    const orders = await Promise.all(
      codes.map((code, idx) => {
        const order_no = `WW-${Date.now()}-${idx}`;
        return repo.outsourceRepo.create({
          order_no,
          workCardId: source_card_id,
          outsource_company: company,
          outsource_party: company,
          part_code: code,
          part_name: part_name ?? code,
          quantity: quantity ?? 1,
          // 枚举以 EADAF 的建模为准：created / shipped / received / completed
          outsource_status: 'created',
          operator_id: operatorId,
          operator_name: operatorName,
        });
      }),
    );
    res.json({ code: 200, message: 'success', data: orders.length === 1 ? orders[0] : orders });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/outsource', async (req, res) => {
  try {
    const result = await repo.outsourceRepo.list({
      workCardId: req.query.card_id as string | undefined,
      limit: 100,
    });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

/** 修理记录（写入 EADAF Bop 实体） */
/**
 * 修理执行选项：IPS 维修资源主数据（IPS/master/RepairResource）
 * - REPAIR_METHOD → 修理方法
 * - EQUIPMENT / TOOLING → 修理设备/工装
 * IPS「基础配置 → 维修资源」维护，OPWeb 弹窗只读。
 */
opRouter.get('/repair-options', async (_req, res) => {
  try {
    const result = await eadafClient.findAll<Record<string, unknown>>(
      EADAF_ROUTES.repairResource,
      {},
    );
    const rows = result.items
      .map((row) => ({
        resourceNo: String(row.resourceNo ?? ''),
        name: String(row.name ?? row.resourceNo ?? '').trim(),
        resourceType: String(row.resourceType ?? ''),
      }))
      .filter((row) => row.name);
    const pick = (types: string[]) =>
      rows
        .filter((row) => types.includes(row.resourceType))
        .sort(
          (a, b) =>
            a.resourceNo.localeCompare(b.resourceNo) || a.name.localeCompare(b.name),
        )
        .map((row) => row.name);
    res.json({
      code: 200,
      message: 'success',
      data: {
        methods: [...new Set(pick(['REPAIR_METHOD']))],
        equipment_toolings: [...new Set(pick(['EQUIPMENT', 'TOOLING']))],
      },
    });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.post('/disposal/repair', async (req, res) => {
  try {
    const { method, equipment, process, conclusion, defect_description, work_card_id, part_id } = req.body as {
      method?: string;
      equipment?: string;
      process?: string;
      conclusion?: string;
      defect_description?: string;
      work_card_id?: string;
      part_id?: string;
    };
    if (!method) return res.status(400).json({ code: 400, message: '缺少修理方法', data: null });
    const operatorName = req.user?.name ?? req.user?.username ?? '';
    const record = await repo.bopRepo.create({
      recordNo: `BOP-${Date.now()}`,
      repairMethod: method,
      equipmentTooling: equipment,
      process,
      conclusion,
      defectDescription: defect_description,
      repairDate: new Date().toISOString(),
      responsiblePerson: operatorName,
      status: 'completed',
      workCardId: work_card_id,
      remark: [part_id && `part_id=${part_id}`].filter(Boolean).join('; ') || undefined,
    });
    res.json({ code: 200, message: 'success', data: record });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.post('/scrap', async (req, res) => {
  try {
    const { card_id, work_card_id, items } = req.body as {
      card_id?: string;
      work_card_id?: string;
      items: Array<{ part_code?: string; part_name?: string; part_id?: string; quantity: number; scrap_type?: string; scrap_category?: string; reason?: string; scrap_reason?: string }>;
    };
    const wcId = work_card_id ?? card_id;
    const operatorId = req.user?.user_id ?? req.user?.id;
    const operatorName = req.user?.name ?? req.user?.username;
    const now = new Date().toISOString();
    const records = await Promise.all(
      items.map((it, idx) =>
        repo.scrapRepo.create({
          scrap_no: `BF-${Date.now()}-${idx}`,
          work_card_id: wcId,
          part_id: it.part_id,
          part_code: it.part_code,
          part_name: it.part_name,
          quantity: it.quantity,
          scrap_category: it.scrap_category ?? it.scrap_type,
          scrap_reason: it.scrap_reason ?? it.reason,
          scrap_time: now,
          operator_id: operatorId,
          operator_name: operatorName,
        }),
      ),
    );
    res.json({ code: 200, message: 'success', data: records });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 缺件申领（写入呼叫日志，供 EADAF 钩子通知 PCS）============
opRouter.post('/shortage', async (req, res) => {
  try {
    const { work_card_id, items, scrap_category } = req.body as {
      work_card_id?: string;
      scrap_category?: string;
      items?: Array<{ part_code?: string; part_name?: string; quantity?: number }>;
    };
    const lines = (items ?? [])
      .map((item) => `${item.part_name ?? item.part_code ?? '零件'}×${item.quantity ?? 1}`)
      .join('、');
    if (!lines) return res.status(400).json({ code: 400, message: '缺少申领零件', data: null });
    const record = await repo.notificationRepo.create({
      call_type: 'material',
      call_time: new Date().toISOString(),
      is_responded: false,
      call_content: `缺件申领${scrap_category ? `（${scrap_category}）` : ''}：${lines}`,
      remark: work_card_id,
    });
    res.json({ code: 200, message: 'success', data: record });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 收发（线边库/出入库）============

/** 工位端库存总览：库区 + 结存 + 本卡零件收发状态 + 本卡流水 + 委外单 */
opRouter.get('/inventory/overview', async (req, res) => {
  try {
    const cardId = typeof req.query.card_id === 'string' ? req.query.card_id : '';
    if (!cardId) return res.status(400).json({ code: 400, message: '缺少 card_id', data: null });
    const resolved = await resolveSession(req);
    const data = await inventoryService.buildOverview(cardId, {
      id: resolved?.session.user.user_id,
      token: resolved?.session.accessToken,
    });
    res.json({ code: 200, message: 'success', data });
  } catch (e) {
    handleError(res, e);
  }
});

/** 出入库流水（按工卡或全库最近 N 条） */
opRouter.get('/inventory/transactions', async (req, res) => {
  try {
    const cardId = typeof req.query.card_id === 'string' ? req.query.card_id : undefined;
    const stockType = typeof req.query.stock_type === 'string' ? req.query.stock_type : undefined;
    const limitRaw = Number.parseInt(String(req.query.limit ?? ''), 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 100;
    const data = await inventoryService.listTransactions({
      cardId,
      stockType: stockType as inventoryService.StockType | undefined,
      limit,
    });
    res.json({ code: 200, message: 'success', data: { items: data, total: data.length } });
  } catch (e) {
    handleError(res, e);
  }
});

/**
 * 一次出入库/移库记账。
 *
 * 关键约定（勿再退回旧实现）：
 * - 一笔请求只对应一个零件，禁止把多选拼成一个 partCode；
 * - 方向由 action 决定，不由中文动作名猜；
 * - 结存不足、重复登记、处置类型不匹配一律 409，不静默归零；
 * - 流水写入 workCardId/workCardPartId/reason 等字段，可追溯。
 */
opRouter.post('/inventory/transaction', async (req, res) => {
  try {
    const body = req.body as {
      card_id?: string;
      part_id?: string;
      action?: string;
      quantity?: number;
      stock_type?: string;
      target_stock_type?: string;
      part_code?: string;
      part_name?: string;
      stock_item_id?: string;
      note?: string;
      force?: boolean;
      source_doc_type?: string;
      source_doc_no?: string;
    };
    const action = String(body.action ?? '');
    if (!(action in inventoryService.RX_ACTIONS)) {
      return res.status(400).json({ code: 400, message: `不支持的动作: ${action || '(空)'}`, data: null });
    }
    if (action === 'WAREHOUSE_IN') {
      return res.status(400).json({
        code: 400,
        error_code: 'INVENTORY_USE_HANDOVER',
        message: '立库交接请通过「立库交接」登记（会生成 AGV 任务和交接单号）',
        data: null,
      });
    }
    if (!body.card_id) return res.status(400).json({ code: 400, message: '缺少 card_id', data: null });
    const result = await inventoryService.recordMovement(
      {
        cardId: body.card_id,
        partId: body.part_id,
        action: action as inventoryService.RxAction,
        quantity: body.quantity,
        stockType: body.stock_type as inventoryService.StockType | undefined,
        targetStockType: body.target_stock_type as inventoryService.StockType | undefined,
        partCode: body.part_code,
        partName: body.part_name,
        stockItemId: body.stock_item_id,
        note: body.note,
        force: body.force,
        sourceDocType: body.source_doc_type,
        sourceDocNo: body.source_doc_no,
      },
      await actorOf(req),
    );
    res.json({
      code: 200,
      message: 'success',
      data: {
        transaction: result.transaction,
        transaction_label: inventoryService.actionLabel(result.transaction.reason),
        part: result.part,
        stock_items: result.stock_items,
      },
    });
  } catch (e) {
    handleError(res, e);
  }
});

/** 委外复检记录：零件“已返回待复检”时登记 PASS/FAIL；复检合格接收会校验最新一条为 PASS */
opRouter.post('/inventory/reinspection', async (req, res) => {
  try {
    const body = req.body as {
      card_id?: string;
      part_id?: string;
      result?: string;
      inspector?: string;
      remark?: string;
    };
    if (!body.card_id) return res.status(400).json({ code: 400, message: '缺少 card_id', data: null });
    if (!body.part_id) return res.status(400).json({ code: 400, message: '缺少 part_id', data: null });
    const record = await inventoryService.recordOutsourceReinspection(
      {
        cardId: body.card_id,
        partId: body.part_id,
        result: body.result ?? '',
        inspector: body.inspector,
        remark: body.remark,
      },
      await actorOf(req),
    );
    res.json({ code: 200, message: 'success', data: record });
  } catch (e) {
    handleError(res, e);
  }
});

/** 立库交接：批量登记入立库 + 生成 AGV 转运任务（交接单号写进流水） */
opRouter.post('/inventory/handover', async (req, res) => {
  try {
    const body = req.body as {
      card_id?: string;
      part_ids?: string[];
      station_code?: string;
      note?: string;
      force?: boolean;
    };
    if (!body.card_id) return res.status(400).json({ code: 400, message: '缺少 card_id', data: null });
    if (!Array.isArray(body.part_ids) || body.part_ids.length === 0) {
      return res.status(400).json({ code: 400, message: '请选择要交接的零件', data: null });
    }
    const result = await inventoryService.handoverToWarehouse(
      {
        cardId: body.card_id,
        partIds: body.part_ids,
        stationCode: body.station_code,
        note: body.note,
        force: body.force,
      },
      await actorOf(req),
    );
    res.json({
      code: 200,
      message: 'success',
      data: {
        task: result.task,
        transactions: result.movements.map((m) => m.transaction),
      },
    });
  } catch (e) {
    handleError(res, e);
  }
});

/**
 * 兼容接口：库区 + 结存拍平。
 * 新页面用 /inventory/overview；保留这个给旧调用方/脚本。
 */
opRouter.get('/inventory', async (_req, res) => {
  try {
    const stocks = await repo.lineStockRepo.list();
    const items = await repo.lineStockItemRepo.listAll();
    const stockById = new Map(stocks.items.filter((s) => s.id).map((s) => [s.id as string, s]));
    res.json({
      code: 200,
      message: 'success',
      data: {
        ...stocks,
        stock_items: items.items
          .filter((i) => stockById.has(i.stock_id))
          .map((i) => ({
            ...i,
            stock_type: stockById.get(i.stock_id)?.stock_type,
            stock_code: stockById.get(i.stock_id)?.stock_code,
            location: stockById.get(i.stock_id)?.location,
          })),
      },
    });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 形迹模版（分拣）============
opRouter.get('/tray-templates', async (req, res) => {
  try {
    const cardId = typeof req.query.card_id === 'string' ? req.query.card_id : undefined;
    const result = await repo.trayTemplateRepo.listForCard(cardId);
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/tray-templates/:id', async (req, res) => {
  try {
    const template = await repo.trayTemplateRepo.get(req.params.id);
    if (!template) return res.status(404).json({ code: 404, message: '模版不存在', data: null });
    const slots = await repo.traySlotRepo.listByTemplate(req.params.id);
    const named = await repo.withMaterialNames(slots.items);
    res.json({ code: 200, message: 'success', data: { template, slots: named } });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.patch('/tray-slots/:slotId', async (req, res) => {
  try {
    const { required, slot_status, slotStatus, filled } = req.body as {
      required?: boolean;
      slot_status?: string;
      slotStatus?: string;
      filled?: boolean;
    };
    const body: Record<string, unknown> = {};
    if (required != null) body.required = required;
    // C10：形迹槽位只用 empty / occupied（不再引入 reserved）
    const status = slotStatus ?? slot_status ?? (filled != null ? (filled ? 'occupied' : 'empty') : undefined);
    if (status != null) {
      if (!['empty', 'occupied'].includes(status)) {
        return res.status(400).json({ code: 400, message: `不支持的 slotStatus: ${status}（只允许 empty / occupied）`, data: null });
      }
      body.slotStatus = status;
    }
    if (Object.keys(body).length === 0) {
      return res.status(400).json({ code: 400, message: '没有可更新的字段', data: null });
    }
    await repo.traySlotRepo.update(req.params.slotId, body);
    res.json({ code: 200, message: 'success', data: { id: req.params.slotId, ...body } });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 采集转发（Electron → EADAF ingest）============
opRouter.post('/ingest', async (req, res) => {
  try {
    const frame = req.body as CollectFrame;
    if (!frame.raw) return res.status(400).json({ code: 400, message: '缺少 raw 数据', data: null });
    const rawBytes = Buffer.from(frame.raw, 'base64');
    if (rawBytes.length > 1024 * 1024) {
      return res.status(413).json({ code: 413, message: '采集数据超过 1MB 限制', data: null });
    }
    await eadafClient.ingest(INGEST_ROUTE, new Uint8Array(rawBytes));
    opHub.broadcast(
      { type: WS_EVENTS.COLLECT_FRAME, payload: { tool_code: frame.tool_code, item_code: frame.item_code, raw: frame.raw, ts: frame.ts } },
      frame.station_code,
    );
    res.json({ code: 200, message: 'success', data: { processed: 1 } });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 文件存储（代理 EADAF storage）============
opRouter.post('/storage/upload', async (req, res) => {
  try {
    const { filename, data, bucketId } = req.body as { filename: string; data: string; bucketId?: string };
    if (!data) return res.status(400).json({ code: 400, message: '缺少文件数据', data: null });
    const buf = Buffer.from(data, 'base64');
    const objectId = await eadafClient.uploadObject(buf, filename, bucketId);
    res.json({ code: 200, message: 'success', data: { object_id: objectId } });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/storage/:objectId/download', async (req, res) => {
  try {
    const resp = await eadafClient.downloadObject(req.params.objectId);
    const contentType = resp.headers.get('content-type') ?? 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    const buf = Buffer.from(await resp.arrayBuffer());
    res.send(buf);
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/storage/:objectId/preview', async (req, res) => {
  try {
    const resp = await eadafClient.previewObject(req.params.objectId);
    const contentType = resp.headers.get('content-type') ?? 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    const buf = Buffer.from(await resp.arrayBuffer());
    res.send(buf);
  } catch (e) {
    handleError(res, e);
  }
});

// AGV 转运（写入 EADAF AgvTask；带工卡关联，便于按工卡追溯）
opRouter.post('/agv', async (req, res) => {
  try {
    const { action: rawAction, from_station, to_station, card_id, work_card_id, carrier_info } = req.body as {
      action?: string;
      from_station?: string;
      to_station?: string;
      card_id?: string;
      work_card_id?: string;
      carrier_info?: string;
    };
    if (!from_station) return res.status(400).json({ code: 400, message: '缺少起始工位 from_station', data: null });
    const action = String(rawAction ?? '').trim();
    if (action !== 'in' && action !== 'out') {
      return res.status(400).json({ code: 400, message: 'AGV 请求必须指定 action（in 或 out）', data: null });
    }
    const carrierInfo = typeof carrier_info === 'string' ? carrier_info.trim() : '';
    if (carrierInfo.length > 255) {
      return res.status(400).json({ code: 400, message: 'carrier_info 长度不能超过 255', data: null });
    }
    const task = await repo.agvTaskRepo.create({
      taskNo: `AGV-${Date.now()}`,
      action,
      fromStation: from_station,
      toStation: to_station ?? from_station,
      workCardId: work_card_id ?? card_id,
      carrierInfo: carrierInfo || undefined,
      status: 'PENDING',
    });
    opHub.broadcast({ type: WS_EVENTS.AGV_STATUS, payload: task });
    res.json({ code: 200, message: 'success', data: task });
  } catch (e) {
    handleError(res, e);
  }
});

opRouter.get('/agv', async (req, res) => {
  try {
    const result = await repo.agvTaskRepo.list({
      fromStation: req.query.from_station as string | undefined,
      status: req.query.status as string | undefined,
      limit: 50,
    });
    res.json({ code: 200, message: 'success', data: result });
  } catch (e) {
    handleError(res, e);
  }
});

// ============ 测量适配程序 measurement-exe ============

function measurementErrorStatus(e: unknown): number {
  if (e instanceof MeasurementAdapterError) {
    if (e.status >= 400 && e.status <= 599) return e.status;
  }
  return 502;
}

/** 测量适配程序健康 + 当前回调地址（联调用；按工位解析 IP/端口） */
opRouter.get('/measurement/exe', async (req, res) => {
  try {
    const stationCode = typeof req.query.station_code === 'string' ? req.query.station_code : undefined;
    const endpoint = await resolveAdapterEndpoint({ stationCode });
    const [health, callback] = await Promise.all([
      getAdapterHealth(endpoint.baseUrl),
      getAdapterCallback(endpoint.baseUrl),
    ]);
    res.json({
      code: 200,
      message: 'success',
      data: {
        station: {
          code: endpoint.stationCode ?? null,
          name: endpoint.stationName ?? null,
          adapter_base_url: endpoint.baseUrl,
          source: endpoint.source,
        },
        health,
        callback,
        expected_callback_url: measurementCallbackUrl(bffOrigin(req)),
      },
    });
  } catch (e) {
    res.status(measurementErrorStatus(e)).json({
      code: measurementErrorStatus(e),
      message: (e as Error).message,
      data: null,
    });
  }
});

/** 把 BFF 回调地址注册到指定工位的测量适配程序（不传 callback_url 时按本次请求 Host 拼） */
opRouter.put('/measurement/exe/callback', async (req, res) => {
  try {
    const stationCode =
      typeof req.body?.station_code === 'string' ? req.body.station_code : undefined;
    const endpoint = await resolveAdapterEndpoint({ stationCode });
    const requested =
      typeof req.body?.callback_url === 'string' ? req.body.callback_url.trim() : '';
    const callbackUrl = requested || measurementCallbackUrl(bffOrigin(req));
    const result = await registerAdapterCallback(endpoint.baseUrl, callbackUrl);
    res.json({
      code: 200,
      message: '回调地址已注册',
      data: {
        station_code: endpoint.stationCode ?? null,
        adapter_base_url: endpoint.baseUrl,
        callbackUrl,
        adapter: result,
      },
    });
  } catch (e) {
    res.status(measurementErrorStatus(e)).json({
      code: measurementErrorStatus(e),
      message: (e as Error).message,
      data: null,
    });
  }
});

/**
 * 点击检测项 → 向 measurement-exe 下发测量任务。
 * body: { work_card_id, item_code, station_code?, station_name? }
 */
opRouter.post('/measurement/tasks', async (req, res) => {
  try {
    const body = (req.body ?? {}) as {
      work_card_id?: string;
      item_code?: string;
      station_code?: string;
      station_name?: string;
    };
    const data = await dispatchMeasurementTask(
      {
        workCardId: body.work_card_id ?? '',
        itemCode: body.item_code ?? '',
        stationCode: body.station_code,
        stationName: body.station_name,
      },
      bffOrigin(req),
    );
    // eslint-disable-next-line no-console
    console.log(
      `[measurement] card=${body.work_card_id} item=${body.item_code} station=${data.stationCode ?? '-'} adapter=${data.adapterBaseUrl} task=${data.taskId} device=${data.deviceType}/${data.paramCode}`,
    );
    res.json({ code: 200, message: '测量任务已下发', data });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`[measurement] 下发失败 card=${req.body?.work_card_id} item=${req.body?.item_code}: ${(e as Error).message}`);
    const status = measurementErrorStatus(e);
    res.status(status).json({ code: status, message: (e as Error).message, data: null });
  }
});
