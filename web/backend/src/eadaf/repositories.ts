/**
 * Repositories — 工位页面字段与 IPS 实体之间的适配层。
 * 页面仍用原来的字段名；写入 EADAF 前换成 IPS 的 camelCase。
 */
import { eadafClient, type FindParams, type FindResult } from './EADAFClient.js';
import { DomainError } from '../errors.js';
import { EADAF_ROUTES } from '@fmms/shared';
import { EADAF_ROUTES as IPS_ROUTES } from '@fmms/shared/ips/routes';
import { firePcsReport } from '../lib/pcsReporter.js';
import type {
  WorkCard,
  Workstation,
  WorkCardPart,
  InspectionItem,
  InspectionRecord,
  MeasuringTool,
  LineStockItem,
  WbsNode,
  OutsourceOrder,
  OutsourceReinspectionRecord,
  ScrapRecord,
  InventoryTransaction,
  NotificationLog,
  TrayTemplate,
  TraySlot,
  Bop,
  WorkStep,
  AgvTask,
  InspectionResultData,
  InspectionResultItem,
} from '@fmms/shared';
import {
  type Row,
  mapAgv,
  mapBop,
  mapCall,
  mapInspectionItem,
  mapInspectionRecord,
  mapOutsource,
  mapReinspection,
  mapPart,
  mapScrap,
  mapSlot,
  mapStepInstance,
  mapStock,
  mapStockItem,
  mapTool,
  mapTray,
  mapWbs,
  mapWorkCard,
  mapWorkstation,
  mapTx,
  toAgv,
  toBop,
  toCall,
  toInspectionRecord,
  toInspectionItem,
  toOutsource,
  toReinspection,
  toPart,
  toScrap,
  toSlot,
  toStockItem,
  toTool,
  toTx,
  toWbs,
  toWorkCard,
  toWorkstation,
} from './ipsMap.js';

const R = EADAF_ROUTES;
/** 空值归一为 undefined（仅用于新补的工步/依赖校验） */
const asText = (v: unknown): string | undefined => (v == null || v === '' ? undefined : String(v));

async function mappedFind<T>(
  routePath: string,
  map: (row: Row) => T,
  params?: FindParams,
): Promise<FindResult<T>> {
  const res = await eadafClient.find<Row>(routePath, params);
  return { ...res, items: res.items.map(map) };
}

async function mappedFiltered<T>(
  routePath: string,
  filter: Row,
  map: (row: Row) => T,
  params: Omit<FindParams, 'filter'> = {},
): Promise<FindResult<T>> {
  return mappedFind(routePath, map, { ...params, filter, limit: params.limit ?? 100 });
}

async function findMappedById<T extends { id?: string }>(
  routePath: string,
  id: string,
  map: (row: Row) => T,
  codeOf?: (item: T) => string | undefined,
): Promise<T | null> {
  for (let skip = 0; skip < 500; skip += 100) {
    const res = await eadafClient.find<Row>(routePath, { limit: 100, skip });
    for (const row of res.items) {
      const item = map(row);
      if (item.id === id || (codeOf && codeOf(item) === id)) return item;
    }
    if (res.items.length < 100) break;
  }
  return null;
}

// ============ 工位 ============
export const workstationRepo = {
  list: (params?: { type?: string }) =>
    params?.type
      ? mappedFiltered<Workstation>(R.workstation, { stationType: params.type }, mapWorkstation)
      : mappedFind<Workstation>(R.workstation, mapWorkstation),
  getByCode: async (code: string) => {
    const res = await mappedFiltered<Workstation>(R.workstation, { stationNo: code }, mapWorkstation);
    return res.items[0] ?? null;
  },
  getById: async (id: string) => findMappedById(R.workstation, id, mapWorkstation, (item) => item.station_code),
  create: (body: Partial<Workstation> & { station_code: string; station_name: string; station_type: string }) =>
    eadafClient.create<Row>(R.workstation, toWorkstation(body, true)).then(mapWorkstation),
};

// ============ 工卡 ============
export const workCardRepo = {
  list: async (params?: { stationType?: string; status?: string; workstationId?: string }) => {
    const filter: Row = {};
    if (params?.stationType) filter.stationType = params.stationType;
    if (params?.workstationId) filter.workstationId = params.workstationId;
    // pending 对应多种 IPS 状态，取回后在本地筛。其余状态一对一。
    const pending = params?.status === 'pending';
    if (params?.status && !pending) {
      filter.status = params.status === 'in_progress'
        ? 'REPAIRING'
        : params.status === 'completed'
          ? 'REPAIR_DONE'
          : params.status === 'cancelled'
            ? 'CANCELLED'
            : params.status;
    }
    const res = await eadafClient.findAll<Row>(R.workCard, { filter, limit: 100 });
    const items = res.items.map(mapWorkCard).filter((card) => !pending || card.status === 'pending');
    return { ...res, items, total: pending ? items.length : res.total };
  },
  get: async (id: string) => findMappedById(R.workCard, id, mapWorkCard, (item) => item.card_code),
  getByCode: async (cardCode: string) => {
    const res = await mappedFiltered<WorkCard>(R.workCard, { workCardNo: cardCode }, mapWorkCard, { limit: 1 });
    return res.items[0] ?? null;
  },
  create: (body: Partial<WorkCard> & { card_code: string; card_name: string; station_type: string; status: string }) =>
    eadafClient.create<Row>(R.workCard, toWorkCard(body, true)).then(mapWorkCard),
  update: (id: string, body: Partial<WorkCard>) =>
    eadafClient.update(R.workCard, id, toWorkCard(body, false)),
};

// ============ WBS 节点 ============
export const wbsNodeRepo = {
  getByCode: async (wbsCode: string) => {
    const res = await mappedFiltered<WbsNode>(R.wbsNode, { code: wbsCode }, mapWbs);
    return res.items[0] ?? null;
  },
  get: async (id: string) => findMappedById(R.wbsNode, id, mapWbs, (item) => item.wbs_code),
  create: (body: Partial<WbsNode>) => eadafClient.create<Row>(R.wbsNode, toWbs(body, true)).then(mapWbs),
};

// ============ 零部件 ============
/**
 * 工卡补齐展示字段：产品（编码/名称/型号）、令号（workshopOrderNo）、序列号（产品批架次/架次参考）。
 * 仅在工卡列表/详情出口调用，不放进 workCardRepo.get（避免内部调用产生额外全量查询）。
 */
export async function enrichWorkCards(cards: WorkCard[]): Promise<WorkCard[]> {
  if (!cards.length) return cards;
  const [orders, products, factories] = await Promise.all([
    eadafClient.findAll<Row>(IPS_ROUTES.workshopOrder).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(IPS_ROUTES.product).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(IPS_ROUTES.factoryOrder).catch(() => ({ items: [] as Row[] })),
  ]);
  const orderById = new Map(orders.items.filter((o) => o.id).map((o) => [String(o.id), o]));
  const productById = new Map(products.items.filter((p) => p.id).map((p) => [String(p.id), p]));
  const factoryById = new Map(factories.items.filter((f) => f.id).map((f) => [String(f.id), f]));
  return cards.map((card) => {
    const order = card.workshop_order_id ? orderById.get(String(card.workshop_order_id)) : undefined;
    const product = order?.productId ? productById.get(String(order.productId)) : undefined;
    const factory = order?.factoryOrderId ? factoryById.get(String(order.factoryOrderId)) : undefined;
    return {
      ...card,
      order_no: asText(order?.workshopOrderNo) ?? card.order_no,
      product_code: asText(product?.productNo) ?? card.product_code,
      product_name: asText(product?.name) ?? asText(product?.productNo) ?? card.product_name,
      product_model: asText(product?.model) ?? card.product_model,
      batch_no: asText(order?.workshopOrderNo) ?? card.batch_no,
      serial_no:
        asText(product?.batchSerial) ?? asText(factory?.aircraftRef) ?? card.serial_no,
    };
  });
}

export const workCardPartRepo = {
  listByCard: (cardId: string) =>
    mappedFiltered<WorkCardPart>(R.workCardPart, { workCardId: cardId }, mapPart, { limit: 100 }),
  listAll: async () => {
    const res = await eadafClient.findAll<Row>(R.workCardPart, {});
    return { ...res, items: res.items.map(mapPart) };
  },
  update: (id: string, body: Partial<WorkCardPart>) =>
    eadafClient.update(R.workCardPart, id, toPart(body)),
  create: (body: Partial<WorkCardPart> & { work_card_id: string; part_code: string; part_name: string }) =>
    eadafClient.create<Row>(R.workCardPart, toPart(body)).then(mapPart),
};

/** 工卡工序上下文：工卡 → OperationInstance → ProcessOperation → ProcessStep */
export interface CardOperationInfo {
  operation_instance_id?: string;
  process_operation_id?: string;
  /** 工序编码：标准工序 operationNo，缺省回退 BOP 节点号 sourceNodeNo */
  operation_code?: string;
  /** 工序名称：工序实例 name，缺省回退标准工序 name */
  operation_name?: string;
  process_steps_by_id: Map<string, Row>;
}

/**
 * 解析工卡的工序实例/标准工序/标准工步模板。
 * 详情页用它补「工序名称/工序编码」以及工步的模板名称、检验规范、标准工时。
 */
export async function cardOperationInfo(
  operationInstanceId: string | undefined,
): Promise<CardOperationInfo> {
  if (!operationInstanceId) return { process_steps_by_id: new Map() };
  const opInst = await findRawId(IPS_ROUTES.operationInstance, operationInstanceId);
  const processOperationId = asText(opInst?.processOperationId);
  const [processOperations, processSteps] = await Promise.all([
    // EADAF Find 不支持按 id 过滤；标准工序数量有限，拉全后本地匹配
    eadafClient
      .findAll<Row>(IPS_ROUTES.processOperation)
      .catch(() => ({ items: [] as Row[] })),
    processOperationId
      ? eadafClient
          .findAll<Row>(IPS_ROUTES.processStep, { filter: { operationId: processOperationId } })
          .catch(() => ({ items: [] as Row[] }))
      : Promise.resolve({ items: [] as Row[] }),
  ]);
  const processOperation = processOperationId
    ? processOperations.items.find((row) => row.id === processOperationId)
    : undefined;
  return {
    operation_instance_id: operationInstanceId,
    process_operation_id: processOperationId,
    operation_code: asText(processOperation?.operationNo) ?? asText(opInst?.sourceNodeNo),
    operation_name: asText(opInst?.name) ?? asText(processOperation?.name),
    process_steps_by_id: new Map(
      processSteps.items.filter((row) => row.id).map((row) => [String(row.id), row]),
    ),
  };
}

// ============ 工步实例（IPS production/StepInstance）============
export const stepInstanceRepo = {
  /**
   * 某工序实例下的工步实例（按 sortOrder/stepNo 排序）。
   * processStepsById 传入标准工步模板时，会一并带出模板名称、检验规范、标准工时等展示字段。
   */
  listByOperation: async (
    operationInstanceId: string,
    processStepsById?: Map<string, Row>,
  ): Promise<FindResult<WorkStep>> => {
    const res = await eadafClient.findAll<Row>(R.stepInstance, { filter: { operationInstanceId } });
    const items = res.items
      .map((row) => {
        const template =
          processStepsById && row.processStepId
            ? processStepsById.get(String(row.processStepId))
            : undefined;
        return mapStepInstance(row, undefined, undefined, template);
      })
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    return { ...res, items };
  },
  listAll: async (): Promise<FindResult<WorkStep>> => {
    const res = await eadafClient.findAll<Row>(R.stepInstance, {});
    return { ...res, items: res.items.map((row) => mapStepInstance(row)) };
  },
};

// ============ 检测项 ============
export const inspectionItemRepo = {
  listByWorkStep: async (workStepId: string) => {
    // 工位端可能传 IPS StepInstance id；检测项挂在标准工序 ProcessStep 上，先换算
    const instance = await findRawId(R.stepInstance, workStepId);
    const processStepId = instance?.processStepId ? String(instance.processStepId) : workStepId;
    return inspectionItemRepo.listByProcessStep(processStepId);
  },
  listByProcessStep: async (processStepId: string) => {
    const res = await eadafClient.findAll<Row>(R.inspectionItem, { filter: { processStepId } });
    return { ...res, items: res.items.map(mapInspectionItem) };
  },
  listByPartCode: (partCode: string) =>
    mappedFiltered<InspectionItem>(R.inspectionItem, { partCode }, mapInspectionItem, { limit: 100 }),
  listByWbsNode: (wbsNodeId: string) =>
    mappedFiltered<InspectionItem>(R.inspectionItem, { wbsNodeId }, mapInspectionItem, { limit: 100 }),
  listAll: (params?: FindParams) => mappedFind<InspectionItem>(R.inspectionItem, mapInspectionItem, params),
  /** 全量检测项（找齐分页；脚本/自检用，不受 100 条限制） */
  listEverything: async () => {
    const res = await eadafClient.findAll<Row>(R.inspectionItem, {});
    return { ...res, items: res.items.map(mapInspectionItem) };
  },
  update: (id: string, body: Partial<InspectionItem>) =>
    eadafClient.update(R.inspectionItem, id, toInspectionItem(body, false)),
  getById: async (id: string) => {
    const row = await findRawId(R.inspectionItem, id);
    return row ? mapInspectionItem(row) : null;
  },
  getByCode: async (itemCode: string) => {
    const res = await mappedFiltered<InspectionItem>(
      R.inspectionItem,
      { itemCode },
      mapInspectionItem,
      { limit: 1 },
    );
    return res.items[0] ?? null;
  },
  /**
   * 按工卡汇总检测项（IPS 模型）：
   *   工卡.operationInstanceId → 工步实例 StepInstance → processStepId → InspectionItem
   * 只保留 partCode 命中本卡零件的检测项（未填 partCode 的通用项保留），
   * 避免多个产品共用工步时把别的产品的检测项带到处置页。
   * 兼容：没有工序实例或未命中时，退回 WBS + 零件编码。
   */
  listByWorkCard: async (workCardId: string): Promise<FindResult<InspectionItem>> => {
    const [card, parts] = await Promise.all([
      workCardRepo.get(workCardId),
      workCardPartRepo.listByCard(workCardId).catch(() => ({ items: [] as WorkCardPart[], total: 0 })),
    ]);
    if (!card) return { items: [], total: 0 };

    const partCodes = new Set(parts.items.map((p) => p.part_code).filter((code): code is string => !!code));
    const byKey = new Map<string, InspectionItem>();
    const put = (item: InspectionItem) => {
      if (item.part_code && partCodes.size > 0 && !partCodes.has(item.part_code)) return;
      const key = item.id ?? item.item_code;
      if (key) byKey.set(key, item);
    };

    let hasOperationSteps = false;
    if (card.operation_instance_id) {
      const steps = await stepInstanceRepo.listByOperation(card.operation_instance_id).catch(() => ({
        items: [] as WorkStep[],
        total: 0,
      }));
      hasOperationSteps = steps.items.some((s) => !!s.process_step_id);
      for (const step of steps.items) {
        if (!step.process_step_id) continue;
        const res = await inspectionItemRepo
          .listByProcessStep(step.process_step_id)
          .catch(() => ({ items: [] as InspectionItem[], total: 0 }));
        res.items.forEach(put);
      }
    }

    // 兼容旧数据：仅当工卡没有可用的工序实例/工步时，才按 WBS + 零件编码兜底；
    // 有工步实例但工步未配检验项时保持为空（避免把其它工序的检验项按 partCode 误带进来）
    if (byKey.size === 0 && !hasOperationSteps) {
      if (card.wbs_node_id) {
        for (const part of parts.items) {
          if (!part.part_code) continue;
          const res = await inspectionItemRepo
            .listByPartCode(part.part_code)
            .catch(() => ({ items: [] as InspectionItem[], total: 0 }));
          res.items.forEach(put);
        }
        const byWbs = await inspectionItemRepo
          .listByWbsNode(card.wbs_node_id)
          .catch(() => ({ items: [] as InspectionItem[], total: 0 }));
        byWbs.items.forEach(put);
      }
    }

    const items = [...byKey.values()].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    return { items, total: items.length };
  },
};

// ============ 检测记录 ============
export const inspectionRecordRepo = {
  listByWorkCard: (workCardId: string) =>
    mappedFiltered<InspectionRecord>(R.inspectionRecord, { workCardId }, mapInspectionRecord, { limit: 100 }),
  listAll: async () => {
    const res = await eadafClient.findAll<Row>(R.inspectionRecord, {});
    return { ...res, items: res.items.map(mapInspectionRecord) };
  },
  create: (body: Partial<InspectionRecord>) =>
    eadafClient.create<Row>(R.inspectionRecord, toInspectionRecord(body, true)).then(mapInspectionRecord),
  update: (id: string, body: Partial<InspectionRecord>) =>
    eadafClient.update(R.inspectionRecord, id, toInspectionRecord(body, false)),
  remove: (id: string) => eadafClient.deleteOne(R.inspectionRecord, id),
};

/**
 * 工卡 → 工步实例索引（processStepId → StepInstance.id）。
 * 检测项挂在标准工步上，检测记录必须落到「本卡」的工步实例，不能再用占位 id。
 */
export async function stepInstancesByProcess(workCardId: string): Promise<Map<string, string>> {
  const card = await workCardRepo.get(workCardId);
  const map = new Map<string, string>();
  if (!card?.operation_instance_id) return map;
  const steps = await stepInstanceRepo.listByOperation(card.operation_instance_id);
  for (const step of steps.items) {
    if (step.id && step.process_step_id) map.set(step.process_step_id, step.id);
  }
  return map;
}

/** InspectionRecord ↔ InspectionResultData 互转（结果值统一 PASS / FAIL / PENDING） */
export async function recordsToInspectionResult(
  records: InspectionRecord[],
  items: InspectionItem[],
): Promise<InspectionResultData> {
  const itemById = new Map(items.filter((i) => i.id).map((i) => [i.id!, i]));
  const resultItems: InspectionResultItem[] = records.map((r) => {
    const item = r.inspection_item_id ? itemById.get(r.inspection_item_id) : undefined;
    return {
      item_code: item?.item_code ?? r.measure_tool_code ?? '',
      inspection_item_id: r.inspection_item_id,
      measured_value: r.measured_value,
      text_value: r.text_value,
      result: (r.result ?? 'PENDING') as InspectionResultItem['result'],
      photo_object_ids: r.photo_object_id ? [r.photo_object_id] : undefined,
      image_urls: r.image_urls,
      collected_at: r.inspect_time,
      collected_by: r.is_manual ? 'manual' : 'auto',
    };
  });
  return {
    items: resultItems,
    summary: {
      total: resultItems.length,
      PASS: resultItems.filter((r) => r.result === 'PASS').length,
      FAIL: resultItems.filter((r) => r.result === 'FAIL').length,
      PENDING: resultItems.filter((r) => r.result === 'PENDING').length,
    },
  };
}

export async function saveInspectionResultData(
  workCardId: string,
  data: InspectionResultData,
  operator?: { id?: string; name?: string },
): Promise<void> {
  const [existing, card] = await Promise.all([
    inspectionRecordRepo.listByWorkCard(workCardId),
    workCardRepo.get(workCardId),
  ]);
  if (!card) throw new DomainError(`工卡不存在: ${workCardId}`, 404, 'WORK_CARD_NOT_FOUND');
  const existingByItemId = new Map(
    existing.items.filter((r) => r.inspection_item_id).map((r) => [r.inspection_item_id!, r]),
  );

  // 工步实例：工卡.operationInstanceId → StepInstance，按 processStepId 建索引
  const stepByProcess = await stepInstancesByProcess(workCardId);
  const stepResults = new Map<string, string[]>();

  for (const item of data.items) {
    // IPS-012：检测结果只接受 EADAF 枚举 PASS / FAIL / PENDING（页面不再做大小写映射）
    if (!item.result || !['PASS', 'FAIL', 'PENDING'].includes(item.result)) {
      throw new DomainError(
        `检测结果必须是 PASS / FAIL / PENDING，收到: ${JSON.stringify(item.result ?? null)}（检测项 ${item.item_code || item.inspection_item_id || '?'}）`,
        400,
        'INSPECTION_RESULT_INVALID',
      );
    }
    const inspItem = item.inspection_item_id
      ? await inspectionItemRepo.getById(item.inspection_item_id)
      : item.item_code
        ? await inspectionItemRepo.getByCode(item.item_code)
        : null;
    if (!inspItem?.id) {
      throw new DomainError(`检测项不存在：${item.item_code || item.inspection_item_id || '(空)'}`, 400, 'INSPECTION_ITEM_NOT_FOUND');
    }
    const stepInstanceId = inspItem.process_step_id ? stepByProcess.get(inspItem.process_step_id) : undefined;
    if (!stepInstanceId) {
      throw new DomainError(
        `检测项「${inspItem.item_code}」没有匹配的工步实例（工卡缺 operationInstanceId，或 processStepId 不在本卡工步中），无法保存检测记录`,
        409,
        'STEP_INSTANCE_NOT_FOUND',
      );
    }

    const body: Partial<InspectionRecord> = {
      work_card_id: workCardId,
      step_instance_id: stepInstanceId,
      inspection_item_id: inspItem.id,
      result: item.result,
      measured_value: item.measured_value,
      text_value: item.text_value,
      is_manual: item.collected_by === 'manual',
      operator_id: operator?.id,
      operator_name: operator?.name,
      inspect_time: item.collected_at ?? new Date().toISOString(),
      photo_object_id: item.photo_object_ids?.[0],
      image_urls: item.image_urls,
    };

    const prev = existingByItemId.get(inspItem.id);
    if (prev?.id) {
      await inspectionRecordRepo.update(prev.id, body);
    } else {
      await inspectionRecordRepo.create(body);
    }
    // 汇总工步检验结果（保存时即回写，工卡详情/看板可立即看到；提交时还会统一复核）
    const bucket = stepResults.get(stepInstanceId) ?? [];
    bucket.push(item.result);
    stepResults.set(stepInstanceId, bucket);
  }

  // 回写 StepInstance.inspectionResult / status：全部 PASS→PASS；有 FAIL→FAIL；否则 PENDING
  for (const [stepInstanceId, results] of stepResults) {
    const finalResult = results.some((r) => r === 'FAIL')
      ? 'FAIL'
      : results.some((r) => r === 'PENDING')
        ? 'PENDING'
        : results.every((r) => r === 'PASS')
          ? 'PASS'
          : 'PENDING';
    await eadafClient
      .update(R.stepInstance, stepInstanceId, {
        inspectionResult: finalResult,
        ...(finalResult === 'PENDING' ? {} : { status: 'DONE' }),
      })
      .catch(() => undefined);
  }
}

/**
 * 工卡状态变更后同步 WBS 任务节点 / 令号状态（与 IPS BFF 同口径）：
 * - 接受 → WBS 任务节点 REPAIRING；提交 → REPAIR_DONE 并同步节点；
 * - 令号下全部工卡终态（REPAIR_DONE/CANCELLED）→ 令号自动 COMPLETED（全取消则 CANCELLED），WBS 根同步收口。
 */
export async function syncOrderStatusAfterCardChange(
  workCardId: string,
  _cardStatus: 'PENDING_EFFECTIVE' | 'PENDING_ACCEPT' | 'PENDING_REPAIR' | 'REPAIRING' | 'KIT_SUSPENDED' | 'LOAD_SUSPENDED' | 'REPAIR_DONE' | 'CANCELLED',
): Promise<void> {
  const card = await findRawId(IPS_ROUTES.workCard, workCardId);
  if (!card) return;
  const orderId = asText(card.workshopOrderId);
  if (!orderId) return;
  const cards = await eadafClient
    .findAll<Row>(IPS_ROUTES.workCard, { filter: { workshopOrderId: orderId } })
    .catch(() => ({ items: [] as Row[] }));
  const list = cards.items;
  const allTerminal =
    list.length > 0 && list.every((c) => ['REPAIR_DONE', 'CANCELLED'].includes(String(c.status)));
  if (allTerminal) {
    const anyDone = list.some((c) => String(c.status) === 'REPAIR_DONE');
    await eadafClient
      .update(IPS_ROUTES.workshopOrder, orderId, { status: anyDone ? 'COMPLETED' : 'CANCELLED' })
      .catch(() => undefined);
  }
  const wbsNodes = await eadafClient
    .findAll<Row>(IPS_ROUTES.wbsNode, { filter: { workshopOrderId: orderId } })
    .catch(() => ({ items: [] as Row[] }));
  const byId = new Map<string, Row>();
  for (const n of wbsNodes.items) {
    if (n.id) byId.set(String(n.id), { ...n });
  }
  const cardByWbs = new Map(list.filter((c) => c.wbsNodeId).map((c) => [String(c.wbsNodeId), c]));
  // TASK 跟随工卡状态
  for (const node of byId.values()) {
    if (node.nodeType !== 'TASK' || !node.id) continue;
    const c = cardByWbs.get(String(node.id));
    if (c?.status && String(node.status ?? '') !== String(c.status)) {
      await eadafClient
        .update(IPS_ROUTES.wbsNode, String(node.id), { status: String(c.status) })
        .catch(() => undefined);
      node.status = String(c.status);
    }
  }
  // 汇总节点自底向上 rollup（与 IPS BFF lib/wbsRules.rollupWbsStatus 同口径）
  const rollup = (statuses: unknown[]): string | null => {
    const arr = statuses.map((s) => String(s ?? '').toUpperCase()).filter(Boolean);
    if (arr.length === 0) return null;
    if (arr.every((s) => s === 'CANCELLED')) return 'CANCELLED';
    if (arr.every((s) => s === 'REPAIR_DONE' || s === 'CANCELLED')) return 'REPAIR_DONE';
    const has = (st: string) => arr.includes(st);
    if (has('REPAIRING')) return 'REPAIRING';
    if (has('PENDING_REPAIR')) return 'PENDING_REPAIR';
    if (has('KIT_SUSPENDED')) return 'KIT_SUSPENDED';
    if (has('LOAD_SUSPENDED')) return 'LOAD_SUSPENDED';
    if (has('PENDING_ACCEPT')) return 'PENDING_ACCEPT';
    if (has('PENDING_EFFECTIVE')) return 'PENDING_EFFECTIVE';
    return arr[0];
  };
  const nonTask = [...byId.values()]
    .filter((n) => n.nodeType !== 'TASK' && n.id)
    .sort((a, b) => Number(b.level ?? 0) - Number(a.level ?? 0));
  // 按 TASK 后代归并；空 PHASE/PACKAGE/GROUP 不参与，避免空分支污染父级/ROOT
  const childrenByParent = new Map<string, string[]>();
  for (const n of byId.values()) {
    if (n.parentId && n.id) {
      childrenByParent.set(String(n.parentId), [
        ...(childrenByParent.get(String(n.parentId)) ?? []),
        String(n.id),
      ]);
    }
  }
  const taskStatusesUnder = (id: string, seen = new Set<string>()): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const node = byId.get(id);
    if (!node) return [];
    if (node.nodeType === 'TASK') return node.status ? [String(node.status)] : [];
    const out: string[] = [];
    for (const childId of childrenByParent.get(id) ?? []) out.push(...taskStatusesUnder(childId, seen));
    return out;
  };
  for (const node of nonTask) {
    const taskStatuses = taskStatusesUnder(String(node.id));
    if (taskStatuses.length === 0) continue;
    const desired = rollup(taskStatuses);
    if (desired && String(node.status ?? '') !== desired) {
      await eadafClient
        .update(IPS_ROUTES.wbsNode, String(node.id), { status: desired })
        .catch(() => undefined);
      node.status = desired;
    }
  }
}

/** 取工卡在 EADAF 的原始 IPS 状态（映射后的 pending 含 PENDING_EFFECTIVE/KIT_SUSPENDED 等多种，需要区分） */
export async function getRawCardStatus(workCardId: string): Promise<string | null> {
  const raw = await findRawId(IPS_ROUTES.workCard, workCardId).catch(() => null);
  return asText(raw?.status) ?? null;
}

/** 齐套未满足项：工卡存在未确认（satisfied !== true）的齐套需求时返回其名称 */
export async function cardKitBlockers(workCardId: string): Promise<string[]> {
  const reqs = await eadafClient
    .findAll<Row>(IPS_ROUTES.workCardKitRequirement, { filter: { workCardId } })
    .catch(() => ({ items: [] as Row[] }));
  return reqs.items
    .filter((r) => r.satisfied !== true)
    .map((r) => asText(r.name) ?? asText(r.dimension) ?? '齐套需求');
}

/** 工卡前序依赖：按 WorkCardEdge 的 from 工卡是否已完成/取消，返回未完成的前序 */
export async function cardPredecessorBlockers(
  workCardId: string,
): Promise<Array<{ id: string; label: string }>> {
  // 演示/存量数据兼容开关：IPS_FLOW_GUARDS=off 时跳过前序与必检校验
  if (process.env.IPS_FLOW_GUARDS === 'off') return [];
  const edges = await eadafClient
    .findAll<Row>(IPS_ROUTES.workCardEdge, { filter: { toWorkCardId: workCardId } })
    .catch(() => ({ items: [] as Row[] }));
  if (!edges.items.length) return [];
  const allCards = await eadafClient.findAll<Row>(R.workCard).catch(() => ({ items: [] as Row[] }));
  const byId = new Map(allCards.items.filter((c) => c.id).map((c) => [String(c.id), c]));
  const blockers: Array<{ id: string; label: string }> = [];
  for (const edge of edges.items) {
    // 仅「强制 + 正常流转」边构成前置约束（FAIL/REWORK/PASS 等辅助边不阻塞）
    const edgeType = asText(edge.edgeType);
    if (edgeType && edgeType !== 'NORMAL') continue;
    if (edge.isMandatory === false) continue;
    const predId = String(edge.fromWorkCardId ?? '');
    if (!predId) continue;
    const pred = byId.get(predId);
    const status = String(pred?.status ?? '');
    if (!pred || status === 'REPAIR_DONE' || status === 'CANCELLED') continue;
    blockers.push({ id: predId, label: `${String(pred.workCardNo ?? predId.slice(0, 8))}（${status || '未知'}）` });
  }
  return blockers;
}

/**
 * 结卡前校验并收口工步：
 * - 强制检验点（且定义了检验项）必须全部 PASS，否则拒绝提交；
 * - 按检验记录汇总回写 StepInstance.inspectionResult；
 * - 提交时所有工步状态收口为 DONE（当前无逐工步执行入口）。
 */
export async function validateAndSyncCardSteps(
  workCardId: string,
  incoming?: InspectionResultData,
): Promise<{ ok: boolean; message?: string }> {
  const card = await workCardRepo.get(workCardId);
  if (!card?.operation_instance_id) return { ok: true };
  const steps = await eadafClient
    .findAll<Row>(IPS_ROUTES.stepInstance, { filter: { operationInstanceId: card.operation_instance_id } })
    .catch(() => ({ items: [] as Row[] }));
  if (!steps.items.length) return { ok: true };
  const opInst = await findRawId(IPS_ROUTES.operationInstance, card.operation_instance_id);
  const processOperationId = asText(opInst?.processOperationId);
  const processSteps = processOperationId
    ? await eadafClient
        .findAll<Row>(IPS_ROUTES.processStep, { filter: { operationId: processOperationId } })
        .catch(() => ({ items: [] as Row[] }))
    : { items: [] as Row[] };
  const psById = new Map(processSteps.items.filter((s) => s.id).map((s) => [String(s.id), s]));
  const records = await eadafClient
    .findAll<Row>(IPS_ROUTES.inspectionRecord, { filter: { workCardId } })
    .catch(() => ({ items: [] as Row[] }));
  const resultsByStep = new Map<string, string[]>();
  const resultByItem = new Map<string, string>();
  for (const r of records.items) {
    const sid = asText(r.stepInstanceId);
    const result = (asText(r.result) ?? 'PENDING').toUpperCase();
    if (sid) resultsByStep.set(sid, [...(resultsByStep.get(sid) ?? []), result]);
    const iid = asText(r.inspectionItemId);
    if (iid) resultByItem.set(iid, result);
  }
  // 本次提交携带的检验结果（尚未落库时也参与校验，校验通过后才保存）
  const incomingByItem = new Map<string, string>();
  for (const item of incoming?.items ?? []) {
    if (item.inspection_item_id) {
      incomingByItem.set(String(item.inspection_item_id), (item.result ?? 'PENDING').toUpperCase());
    }
  }
  const guardsOn = process.env.IPS_FLOW_GUARDS !== 'off';
  const errors: string[] = [];
  const stepPatches: Array<{ id: string; patch: Row }> = [];
  for (const step of steps.items) {
    const stepId = String(step.id ?? '');
    if (!stepId) continue;
    const ps = step.processStepId ? psById.get(String(step.processStepId)) : undefined;
    const items = step.processStepId
      ? await eadafClient
          .findAll<Row>(IPS_ROUTES.inspectionItem, { filter: { processStepId: String(step.processStepId) } })
          .catch(() => ({ items: [] as Row[] }))
      : { items: [] as Row[] };
    const hasInspection = items.items.length > 0;
    // 逐检测项取结果：本次提交 > 已落库记录；若都没有，退回按工步汇总
    let recs: string[] = [];
    if (hasInspection) {
      recs = items.items
        .map((it) => {
          const iid = String(it.id ?? '');
          return incomingByItem.get(iid) ?? resultByItem.get(iid) ?? '';
        })
        .filter(Boolean);
      if (!recs.length) recs = resultsByStep.get(stepId) ?? [];
    } else {
      recs = resultsByStep.get(stepId) ?? [];
    }
    let result = (asText(step.inspectionResult) ?? 'PENDING').toUpperCase();
    if (hasInspection && recs.length) {
      result = recs.some((x) => x === 'FAIL')
        ? 'FAIL'
        : recs.some((x) => x === 'PENDING')
          ? 'PENDING'
          : recs.every((x) => x === 'PASS')
            ? 'PASS'
            : 'PENDING';
    }
    const isMandatory =
      guardsOn &&
      hasInspection &&
      (ps?.isMandatoryInspection === true ||
        (ps?.isMandatoryInspection == null && step.isInspectionPoint === true));
    if (isMandatory && result !== 'PASS') {
      errors.push(`${asText(step.stepNo) ?? '?'}（${asText(step.name) ?? '检验点'}）当前 ${result}`);
    }
    const patch: Row = {};
    if (hasInspection && result !== (asText(step.inspectionResult) ?? 'PENDING').toUpperCase()) {
      patch.inspectionResult = result;
    }
    if (asText(step.status) !== 'DONE') patch.status = 'DONE';
    if (Object.keys(patch).length) stepPatches.push({ id: stepId, patch });
  }
  // 先校验、后落库：校验失败时既不改工步状态，也不保存检验记录
  if (errors.length) {
    return { ok: false, message: `强制检验点未合格，不能提交工卡：${errors.join('；')}` };
  }
  for (const { id, patch } of stepPatches) {
    await eadafClient.update(IPS_ROUTES.stepInstance, id, patch).catch(() => undefined);
  }
  return { ok: true };
}

// ============ 测量工具 ============
export const measuringToolRepo = {
  list: (params?: { workstationId?: string }) =>
    mappedFind<MeasuringTool>(R.measuringTool, mapTool, params?.workstationId ? { limit: 100 } : undefined),
  getByCode: async (code: string) => {
    const res = await mappedFiltered<MeasuringTool>(R.measuringTool, { bizNo: code }, mapTool);
    return res.items[0] ?? null;
  },
  create: (body: Partial<MeasuringTool> & { tool_code: string; tool_name: string }) =>
    eadafClient.create<Row>(R.measuringTool, toTool(body, true)).then(mapTool),
};

// ============ 物料（IPS master/Material）============
export interface MaterialLite {
  id?: string;
  material_no: string;
  name?: string;
  node_type?: string;
  /** 标签编码串（逗号分隔）：大件 SIZE_LARGE / 协作件 SRC_COLLAB 以此为准 */
  tag_codes?: string;
  bin_code?: string;
}

export const materialRepo = {
  /** 全量物料（19 条左右；货位/大件判定用） */
  listAll: async (): Promise<MaterialLite[]> => {
    const res = await eadafClient.findAll<Row>(R.material, {});
    const s = (v: unknown) => (v == null || v === '' ? undefined : String(v));
    return res.items.map((row) => ({
      id: s(row.id),
      material_no: s(row.materialNo) ?? '',
      name: s(row.name),
      node_type: s(row.nodeType),
      tag_codes: s(row.tagCodes),
      bin_code: s(row.binCode),
    }));
  },
  update: (id: string, body: { binCode?: string }) => eadafClient.update(R.material, id, body),
};

// ============ 线边库 ============
export const lineStockRepo = {
  /** 全部库区（超过 100 条时找齐；线边库通常个位数） */
  list: async (params?: FindParams) => {
    const res = await eadafClient.findAll<Row>(R.lineStock, { filter: params?.filter });
    return { ...res, items: res.items.map(mapStock) };
  },
  getByType: async (stockType: string) => {
    const res = await lineStockRepo.list();
    return res.items.find((s) => s.stock_type === stockType) ?? null;
  },
  getById: async (id: string) => {
    const res = await lineStockRepo.list();
    return res.items.find((s) => s.id === id) ?? null;
  },
};

export const lineStockItemRepo = {
  /** 某库全部结存（超过一页时找齐，不静默截断） */
  listByStock: async (stockId: string) => {
    const first = await mappedFiltered<LineStockItem>(R.lineStockItem, { stockId }, mapStockItem, { limit: 100 });
    if (first.items.length < 100) return first;
    const all = await eadafClient.findAll<Row>(R.lineStockItem, { filter: { stockId } });
    return { ...all, items: all.items.map(mapStockItem) };
  },
  listAll: async () => {
    const res = await eadafClient.findAll<Row>(R.lineStockItem, {});
    return { ...res, items: res.items.map(mapStockItem) };
  },
  create: (body: Partial<LineStockItem> & { stock_id: string; part_code: string; quantity: number }) =>
    eadafClient.create<Row>(R.lineStockItem, toStockItem(body)).then(mapStockItem),
  update: (id: string, body: Partial<LineStockItem>) =>
    eadafClient.update(R.lineStockItem, id, toStockItem(body)),
  remove: (id: string) => eadafClient.deleteOne(R.lineStockItem, id),
};

// ============ 委外单 ============
export const outsourceRepo = {
  list: (params?: { workCardId?: string } & FindParams) => {
    const filter = params?.workCardId ? { workCardId: params.workCardId } : undefined;
    return filter
      ? mappedFiltered<OutsourceOrder>(R.outsourceOrder, filter, mapOutsource, { limit: params?.limit ?? 100 })
      : mappedFind<OutsourceOrder>(R.outsourceOrder, mapOutsource, params);
  },
  create: async (body: Partial<OutsourceOrder> & { order_no: string; part_code: string; quantity: number; outsource_status: string }) => {
    const created = await eadafClient.create<Row>(R.outsourceOrder, toOutsource(body, true)).then(mapOutsource);
    // PCS 上报：委外单创建（状态 ISSUED）
    firePcsReport('outsourcing.created', {
      orderNo: created.order_no ?? body.order_no ?? null,
      partCode: created.part_code ?? body.part_code ?? null,
      quantity: created.quantity ?? body.quantity ?? null,
      workCardId: created.workCardId ?? body.workCardId ?? null,
      status: created.outsource_status ?? body.outsource_status ?? null,
    });
    return created;
  },
  update: (id: string, body: Partial<OutsourceOrder>) =>
    eadafClient.update(R.outsourceOrder, id, toOutsource(body, false)),
};

// ============ 委外复检记录 ============
export const reinspectionRepo = {
  listByCard: (workCardId: string, params?: FindParams) =>
    mappedFiltered<OutsourceReinspectionRecord>(
      R.reinspectionRecord,
      { workCardId },
      mapReinspection,
      { limit: params?.limit ?? 100 },
    ),
  create: (
    body: Partial<OutsourceReinspectionRecord> & {
      biz_no: string;
      work_card_id: string;
      work_card_part_id: string;
      part_code: string;
      result: 'PASS' | 'FAIL';
    },
  ) => eadafClient.create<Row>(R.reinspectionRecord, toReinspection(body)).then(mapReinspection),
  remove: (id: string) => eadafClient.deleteOne(R.reinspectionRecord, id),
};

// ============ 报废记录 ============
export const scrapRepo = {
  create: async (body: Partial<ScrapRecord> & { scrap_no: string; quantity: number; scrap_time: string }) => {
    const created = await eadafClient.create<Row>(R.scrapRecord, toScrap(body)).then(mapScrap);
    // PCS 上报：报废登记
    firePcsReport('scrap.created', {
      scrapNo: created.scrap_no ?? body.scrap_no ?? null,
      partCode: created.part_code ?? body.part_code ?? null,
      quantity: created.quantity ?? body.quantity ?? null,
      workCardId: created.work_card_id ?? body.work_card_id ?? null,
      reason: created.scrap_reason ?? body.scrap_reason ?? null,
    });
    return created;
  },
  list: (params?: { workCardId?: string }) =>
    params?.workCardId
      ? mappedFiltered<ScrapRecord>(R.scrapRecord, { workCardId: params.workCardId }, mapScrap)
      : mappedFind<ScrapRecord>(R.scrapRecord, mapScrap),
  remove: (id: string) => eadafClient.deleteOne(R.scrapRecord, id),
};

// ============ 出入库流水 ============
export const inventoryTxRepo = {
  create: async (body: Partial<InventoryTransaction> & { transaction_no: string; part_code: string; transaction_type: string; quantity: number; transaction_time: string }) => {
    const created = await eadafClient.create<Row>(R.inventoryTransaction, toTx(body)).then(mapTx);
    // PCS 上报：线边出入库流水
    firePcsReport('inventory.transaction.created', {
      transactionNo: created.transaction_no ?? body.transaction_no ?? null,
      partCode: created.part_code ?? body.part_code ?? null,
      transactionType: created.transaction_type ?? body.transaction_type ?? null,
      quantity: created.quantity ?? body.quantity ?? null,
      workCardId: created.work_card_id ?? body.work_card_id ?? null,
      stockId: created.stock_id ?? body.stock_id ?? null,
    });
    return created;
  },
  list: (params?: { stockId?: string }) =>
    params?.stockId
      ? mappedFiltered<InventoryTransaction>(R.inventoryTransaction, { stockId: params.stockId }, mapTx)
      : mappedFind<InventoryTransaction>(R.inventoryTransaction, mapTx),
  /** 某零件编码的全部流水（时间倒序；件级追溯用） */
  listByPartCode: async (partCode: string) => {
    const res = await eadafClient.findAll<Row>(R.inventoryTransaction, { filter: { partCode } });
    return res.items.map(mapTx).sort((a, b) => (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''));
  },
  /** 某工卡的全部流水（时间倒序） */
  listByCard: async (cardId: string) => {
    const res = await eadafClient.findAll<Row>(R.inventoryTransaction, { filter: { workCardId: cardId } });
    return res.items.map(mapTx).sort((a, b) => (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''));
  },
  /** 最近流水（全库，时间倒序） */
  listRecent: async (limit = 100) => {
    const res = await eadafClient.findAll<Row>(R.inventoryTransaction, {});
    return res.items
      .map(mapTx)
      .sort((a, b) => (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''))
      .slice(0, limit);
  },
  /** 全库流水（对账/审计用，分页取全量，不能截断） */
  listAll: async () => {
    const res = await eadafClient.findAll<Row>(R.inventoryTransaction, {});
    return res.items.map(mapTx).sort((a, b) => (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''));
  },
  remove: (id: string) => eadafClient.deleteOne(R.inventoryTransaction, id),
};

// ============ 呼叫日志 ============
export const notificationRepo = {
  create: (body: Partial<NotificationLog> & { call_type: string; call_time: string; is_responded: boolean }) =>
    eadafClient.create<Row>(R.notificationLog, toCall(body)).then(mapCall),
  get: async (id: string): Promise<NotificationLog | null> => {
    for (let skip = 0; skip < 1000; skip += 100) {
      const res = await eadafClient.find<Row>(R.notificationLog, { limit: 100, skip });
      const hit = res.items.find((row) => row.id === id);
      if (hit) return mapCall(hit);
      if (res.items.length < 100) break;
    }
    return null;
  },
  update: async (id: string, body: Partial<NotificationLog>): Promise<void> => {
    await eadafClient.update(R.notificationLog, id, toCall(body));
  },
  list: (params?: { workstationId?: string; isResponded?: boolean }) => {
    const filter: Row = {};
    if (params?.workstationId) filter.workstationId = params.workstationId;
    if (params?.isResponded != null) filter.isResponded = params.isResponded;
    return Object.keys(filter).length > 0
      ? mappedFiltered<NotificationLog>(R.notificationLog, filter, mapCall)
      : mappedFind<NotificationLog>(R.notificationLog, mapCall);
  },
};

// ============ 形迹模版 ============
async function findRawId(routePath: string, id: string): Promise<Record<string, unknown> | null> {
  for (let skip = 0; skip < 500; skip += 100) {
    const res = await eadafClient.find<Record<string, unknown>>(routePath, { limit: 100, skip });
    const hit = res.items.find((row) => row.id === id);
    if (hit) return hit;
    if (res.items.length < 100) break;
  }
  return null;
}

const REPAIR_METHOD_LABELS: Record<string, string> = {
  OVERHAUL: '大修',
  CHECK: '检修',
  DETECT: '检测',
  OIL_SEAL: '油封',
  TROUBLESHOOT: '排故',
};

async function resolveBopSchemeId(card: Record<string, unknown> | null): Promise<string | undefined> {
  const instanceId = card?.bopInstanceId ? String(card.bopInstanceId) : '';
  if (instanceId) {
    const instance = await findRawId(R.bopInstance, instanceId);
    if (instance?.bopSchemeId) return String(instance.bopSchemeId);
  }
  const orderId = card?.workshopOrderId ? String(card.workshopOrderId) : '';
  if (!orderId) return undefined;
  const order = await findRawId(R.workshopOrder, orderId);
  return order?.bopSchemeId ? String(order.bopSchemeId) : undefined;
}

async function bopSchemeIdOfCard(cardId: string): Promise<string | undefined> {
  return resolveBopSchemeId(await findRawId(R.workCard, cardId));
}

export async function repairSchemeOfCard(cardId: string) {
  const schemeId = await bopSchemeIdOfCard(cardId);
  if (!schemeId) return null;
  const scheme = await findRawId(R.bopScheme, schemeId);
  if (!scheme) return null;
  const method = scheme.repairMethod ? String(scheme.repairMethod) : '';
  const productModel = scheme.productModel ? String(scheme.productModel) : '';
  const name = scheme.name ? String(scheme.name) : '';
  return {
    id: String(scheme.id),
    name: name || [productModel, REPAIR_METHOD_LABELS[method] ?? method].filter(Boolean).join(' '),
    product_model: productModel,
    repair_method: method,
    repair_method_label: REPAIR_METHOD_LABELS[method] ?? method,
    version: scheme.version != null && scheme.version !== '' ? Number(scheme.version) : undefined,
  };
}

export const trayTemplateRepo = {
  list: (params?: FindParams) => mappedFind<TrayTemplate>(R.trayTemplate, mapTray, params),
  /**
   * 工位只用已发布模版。工卡能解析到维修方案时按方案取；否则用分拣工位类型下的已发布模版。
   */
  listForCard: async (cardId?: string) => {
    const res = await mappedFind<TrayTemplate>(R.trayTemplate, mapTray, { limit: 100 });
    const published = res.items.filter((item) => item.status === 'published');
    if (!cardId) return { ...res, items: published, total: published.length };
    const schemeId = await bopSchemeIdOfCard(cardId);
    if (schemeId) {
      const matched = published.filter((item) => item.bop_scheme_id === schemeId);
      if (matched.length) return { ...res, items: matched, total: matched.length };
    }
    const sorting = published.filter((item) => !item.workstation_type || item.workstation_type === 'sorting');
    return { ...res, items: sorting, total: sorting.length };
  },
  get: async (id: string) => findMappedById(R.trayTemplate, id, mapTray, (item) => item.template_code),
};

export const traySlotRepo = {
  listByTemplate: (templateId: string) =>
    mappedFiltered<TraySlot>(R.traySlot, { templateId }, mapSlot, { limit: 100 }),
  update: (id: string, body: Partial<TraySlot>) =>
    eadafClient.update(R.traySlot, id, toSlot(body)),
};

export async function withMaterialNames(slots: TraySlot[]): Promise<TraySlot[]> {
  if (!slots.length) return slots;
  const materials = await eadafClient.find<Row>(R.material, { limit: 100 });
  const byId = new Map(materials.items.filter((row) => row.id).map((row) => [String(row.id), row]));
  return slots.map((slot) => {
    const material = slot.material_id ? byId.get(slot.material_id) : undefined;
    const name = material?.name ? String(material.name) : slot.material_name;
    const code = slot.part_code || (material?.materialNo ? String(material.materialNo) : undefined);
    return { ...slot, material_name: name, part_code: code, slot_name: name || slot.slot_name };
  });
}

// ============ 工步（IPS StepInstance，不再依赖 fmms WorkStep）============
export const workStepRepo = {
  listByWbs: async (wbsNodeId: string): Promise<FindResult<WorkStep>> => {
    const cards = await eadafClient.findFiltered<Row>(R.workCard, { wbsNodeId }, { limit: 1 });
    const card = cards.items[0];
    const operationInstanceId = card?.operationInstanceId ? String(card.operationInstanceId) : '';
    if (!operationInstanceId) return { items: [], total: 0 };
    const steps = await eadafClient.findFiltered<Row>(R.stepInstance, { operationInstanceId }, { limit: 100 });
    return { items: steps.items.map((row) => mapStepInstance(row, card?.id ? String(card.id) : undefined, wbsNodeId)), total: steps.total };
  },
  list: async (params?: FindParams): Promise<FindResult<WorkStep>> => {
    const res = await eadafClient.find<Row>(R.stepInstance, params);
    return { items: res.items.map((row) => mapStepInstance(row)), total: res.total };
  },
};

// ============ 修理记录（IPS production/RepairRecord，不再依赖 fmms Bop）============
export const bopRepo = {
  list: (params?: FindParams) => mappedFind<Bop>(R.repairRecord, mapBop, params),
  create: (body: Partial<Bop> & { recordNo: string; repairMethod: string; status: string; workCardId?: string; partCode?: string }) =>
    eadafClient.create<Row>(R.repairRecord, toBop(body)).then(mapBop),
  update: (id: string, body: Partial<Bop>) =>
    eadafClient.update(R.repairRecord, id, toBop({ ...body, recordNo: body.recordNo ?? '', repairMethod: body.repairMethod ?? '', status: body.status ?? 'completed' })),
};

// ============ AGV 转运任务 ============
export const agvTaskRepo = {
  list: (params?: { fromStation?: string; status?: string } & FindParams) => {
    const filter: Row = {};
    if (params?.fromStation) filter.fromStation = params.fromStation;
    if (params?.status) filter.status = params.status;
    return Object.keys(filter).length > 0
      ? mappedFiltered<AgvTask>(R.agvTask, filter, mapAgv, { limit: params?.limit ?? 50 })
      : mappedFind<AgvTask>(R.agvTask, mapAgv, params);
  },
  create: (body: Partial<AgvTask> & { taskNo: string; fromStation: string; toStation: string; status: string }) =>
    eadafClient.create<Row>(R.agvTask, toAgv(body)).then(mapAgv),
  update: (id: string, body: Partial<AgvTask>) =>
    eadafClient.update(R.agvTask, id, toAgv(body)),
  remove: (id: string) => eadafClient.deleteOne(R.agvTask, id),
};

export type { FindResult };
