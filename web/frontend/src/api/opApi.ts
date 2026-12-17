/**
 * OP API — 工位作业接口封装
 * 对接 BFF /api/op/* 路由
 * 字段对齐 EADAF apis.json（新字段名）
 */
import { get, post, patch, put, upload, type Paged } from './request';
import type {
  Workstation,
  WorkCard,
  WorkCardPart,
  InspectionItem,
  MeasuringTool,
  NotificationLog,
  OutsourceOrder,
  OutsourceReinspectionRecord,
  LineStock,
  LineStockItem,
  TrayTemplate,
  TraySlot,
  WbsNode,
  WorkStep,
  Bop,
  AgvTask,
  WorkstationType,
  PartStatus,
  DisposalResult,
  StockType,
  InspectionResultData,
} from '@fmms/shared';

const BASE = '/api/op';

// ---- 工位 ----
export const fetchWorkstations = (type?: WorkstationType) =>
  get<Paged<Workstation>>(`${BASE}/workstations${type ? `?type=${type}` : ''}`);

export const fetchWorkstation = (code: string) => get<Workstation>(`${BASE}/workstations/${code}`);

// ---- 工卡 ----
/** 工卡列表：BFF 一次最多取 100 条（EADAF limit 上限），分页在前端做 */
export const fetchWorkCards = (params: { stationType?: string; status?: string }) => {
  const q = new URLSearchParams();
  if (params.stationType) q.set('station_type', params.stationType);
  if (params.status) q.set('status', params.status);
  const qs = q.toString();
  return get<Paged<WorkCard>>(`${BASE}/workcards${qs ? `?${qs}` : ''}`);
};

export interface RepairSchemeInfo {
  id: string;
  name: string;
  product_model: string;
  repair_method: string;
  repair_method_label: string;
  version?: number;
}

export interface WorkCardDetail {
  work_card: WorkCard & { inspection_result?: InspectionResultData };
  parts: WorkCardPart[];
  wbs_node: WbsNode | null;
  /** IPS 工序编码（ProcessOperation.operationNo，缺省回退 BOP 节点号） */
  operation_code?: string;
  /** IPS 工序名称（OperationInstance.name） */
  operation_name?: string;
  work_steps?: WorkStep[];
  repair_scheme?: RepairSchemeInfo | null;
  inspection_items?: InspectionItem[];
}

export const fetchWorkCardDetail = (id: string) => get<WorkCardDetail>(`${BASE}/workcards/${id}`);

export const acceptWorkCard = (id: string) => post<WorkCard>(`${BASE}/workcards/${id}/accept`);

export const updateWorkCardProgress = (id: string, progress: number) =>
  patch(`${BASE}/workcards/${id}/progress`, { progress });

export const submitWorkCard = (id: string, inspectionResult?: InspectionResultData) =>
  post<WorkCard>(`${BASE}/workcards/${id}/submit`, inspectionResult ? { inspection_result: inspectionResult } : undefined);

export const saveInspectionResult = (id: string, result: InspectionResultData) =>
  post(`${BASE}/workcards/${id}/inspection-result`, result);

// ---- 零部件 ----
export const fetchWorkCardParts = (cardId: string) => get<Paged<WorkCardPart>>(`${BASE}/workcards/${cardId}/parts`);

export const updatePart = (partId: string, body: { status?: PartStatus; disposal_result?: DisposalResult }) =>
  patch(`${BASE}/parts/${partId}`, body);

// ---- 检测项（按工卡/工步/零件，不按 WBS）----
export const fetchInspectionItems = (params: {
  workCardId?: string;
  workStepId?: string;
  partCode?: string;
}) => {
  const q = new URLSearchParams();
  if (params.workCardId) q.set('work_card_id', params.workCardId);
  if (params.workStepId) q.set('work_step_id', params.workStepId);
  if (params.partCode) q.set('part_code', params.partCode);
  return get<Paged<InspectionItem>>(`${BASE}/inspection-items?${q}`);
};

/** 测量设备台账（含适配程序设备类型、状态），用于判断能否下发测量 */
export const fetchMeasuringTools = () => get<Paged<MeasuringTool>>(`${BASE}/tools`);

// ---- 测量适配程序 measurement-exe ----
export interface MeasurementTaskResult {
  taskId: string;
  deviceType: string;
  paramCode: string;
  callbackUrl: string | null;
  stationCode?: string;
  adapterBaseUrl: string;
  requirement: Record<string, unknown> | null;
}

/** 点击检测项 → 向本机 measurement-exe 下发一笔测量任务 */
export const createMeasurementTask = (body: {
  work_card_id: string;
  item_code: string;
  station_code?: string;
  station_name?: string;
}) => post<MeasurementTaskResult>(`${BASE}/measurement/tasks`, body);

/** 查询测量适配程序健康状态与当前回调地址 */
export const fetchMeasurementExe = () =>
  get<{ health: Record<string, unknown>; callback: Record<string, unknown>; expected_callback_url: string }>(
    `${BASE}/measurement/exe`,
  );

/** 把 BFF 回调地址注册到 measurement-exe（不传则按当前 Host 生成） */
export const registerMeasurementCallback = (callbackUrl?: string) =>
  put<{ callbackUrl: string }>(`${BASE}/measurement/exe/callback`, { callback_url: callbackUrl });

// ---- 测量工具 ----
export const registerTool = (body: Partial<MeasuringTool> & { tool_code: string; tool_name: string }) =>
  post<MeasuringTool>(`${BASE}/tools`, body);

// ---- 异常呼叫 ----
export const createCall = (body: {
  call_type: string;
  description?: string;
  station_code?: string;
}) => post<NotificationLog>(`${BASE}/call`, body);

// ---- 修理（委外/报废）----
export const createOutsource = (body: {
  source_card_id?: string;
  outsource_party?: string;
  outsource_company?: string;
  part_codes?: string[];
  part_code?: string;
  part_name?: string;
  quantity?: number;
}) => post<OutsourceOrder>(`${BASE}/outsource`, body);

export const createScrap = (body: {
  card_id?: string;
  work_card_id?: string;
  items: Array<{
    part_code?: string;
    part_name?: string;
    part_id?: string;
    quantity: number;
    scrap_type?: string;
    scrap_category?: string;
    reason?: string;
    scrap_reason?: string;
  }>;
}) => post(`${BASE}/scrap`, body);

/** 修理执行弹窗选项（来自 IPS 维修资源主数据） */
export interface RepairOptions {
  methods: string[];
  equipment_toolings: string[];
}

export const fetchRepairOptions = () => get<RepairOptions>(`${BASE}/repair-options`);

/** 修理记录（IPS RepairRecord） */
export const createRepairRecord = (body: {
  method: string;
  equipment?: string;
  process?: string;
  conclusion?: string;
  defect_description?: string;
  work_card_id?: string;
  part_id?: string;
}) => post<Bop>(`${BASE}/disposal/repair`, body);

export const requestShortage = (body: {
  work_card_id: string;
  scrap_category?: string;
  items: Array<{ part_code?: string; part_name?: string; quantity?: number }>;
}) => post<NotificationLog>(`${BASE}/shortage`, body);

// ---- 收发（线边库/出入库）----

/** 线边库动作（与 BFF services/inventory.ts 的 RX_ACTIONS 一一对应） */
export type RxActionCode =
  | 'OUTSOURCE_CACHE_IN'
  | 'STAGING_IN'
  | 'SCRAP_IN'
  | 'OUTSOURCE_SHIP'
  | 'OUTSOURCE_RETURN'
  | 'OUTSOURCE_ACCEPT'
  | 'LINE_ISSUE_REQUEST'
  | 'LINE_ISSUE_APPROVE'
  | 'LINE_ISSUE_REJECT'
  | 'LINE_ISSUE'
  | 'SCRAP_OUT'
  | 'WAREHOUSE_IN'
  | 'TRANSFER'
  | 'ADJUST_IN'
  | 'ADJUST_OUT';

export interface StockDTO {
  id: string;
  stock_code: string;
  stock_name: string;
  stock_type: string;
  location?: string | null;
}

export interface StockItemDTO {
  id?: string;
  stock_id: string;
  stock_type: string;
  stock_code?: string;
  location?: string | null;
  part_code: string;
  part_name?: string | null;
  quantity: number;
  barcode?: string | null;
  source_card_id?: string | null;
  source_part_id?: string | null;
  status?: string | null;
  unit?: string | null;
  bin_code?: string | null;
}

export interface InventoryTxDTO {
  id?: string;
  transaction_no: string;
  time: string;
  action?: RxActionCode | null;
  label: string;
  direction: 'in' | 'out' | 'transfer' | 'event' | null;
  part_code: string;
  part_name?: string | null;
  quantity: number;
  unit?: string | null;
  stock_type: string | null;
  target_stock_type: string | null;
  stock_id?: string | null;
  target_stock_id?: string | null;
  operator?: string | null;
  work_card_id?: string | null;
  work_card_part_id?: string | null;
  source_doc_type?: string | null;
  source_doc_no?: string | null;
  note?: string | null;
}

/** 零件 + 收发状态（后端按最新流水推导） */
export interface PartRxDTO extends WorkCardPart {
  business_type: 'warehouse' | 'outsource' | 'staging' | 'scrap';
  is_large: boolean;
  in_stock: boolean;
  stock_type: string | null;
  last_action: RxActionCode | null;
  last_label: string | null;
  last_time: string | null;
  last_target: string | null;
}

export interface ReceiveOverview {
  card_id: string;
  stocks: StockDTO[];
  stock_items: StockItemDTO[];
  parts: PartRxDTO[];
  transactions: InventoryTxDTO[];
  outsource_orders: Array<{
    id?: string;
    order_no: string;
    part_code?: string;
    part_name?: string;
    quantity?: number;
    status?: string;
    send_date?: string;
    receive_date?: string;
    accepted_at?: string;
  }>;
  reinspection_records: OutsourceReinspectionRecord[];
  /** 当前用户的串件权限（后端按 EADAF 权限计算） */
  permissions?: { line_issue_request: boolean; line_issue_approve: boolean };
}

export const fetchReceiveOverview = (cardId: string) =>
  get<ReceiveOverview>(`${BASE}/inventory/overview?card_id=${encodeURIComponent(cardId)}`);

export const fetchInventoryTransactions = (params: { cardId?: string; stockType?: string; limit?: number }) => {
  const q = new URLSearchParams();
  if (params.cardId) q.set('card_id', params.cardId);
  if (params.stockType) q.set('stock_type', params.stockType);
  if (params.limit) q.set('limit', String(params.limit));
  const qs = q.toString();
  return get<{ items: InventoryTxDTO[]; total: number }>(`${BASE}/inventory/transactions${qs ? `?${qs}` : ''}`);
};

/** 一次记账（一笔请求只对应一个零件；方向由 action 决定） */
export const createInventoryMovement = (body: {
  card_id: string;
  part_id?: string;
  action: RxActionCode;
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
}) =>
  post<{ transaction: { id?: string }; transaction_label: string; stock_items: StockItemDTO[] }>(
    `${BASE}/inventory/transaction`,
    body,
  );

/** 登记委外复检记录（PASS/FAIL；复检合格接收前必须已登记最新 PASS） */
export const recordReinspection = (body: {
  card_id: string;
  part_id: string;
  result: 'PASS' | 'FAIL';
  inspector?: string;
  remark?: string;
}) => post<OutsourceReinspectionRecord>(`${BASE}/inventory/reinspection`, body);

/** 立库交接：批量登记 + 生成 AGV 任务 */
export const handoverToWarehouse = (body: {
  card_id: string;
  part_ids: string[];
  station_code?: string;
  note?: string;
  force?: boolean;
}) => post<{ task: { id?: string; taskNo: string }; transactions: Array<{ id?: string }> }>(`${BASE}/inventory/handover`, body);

/** 库区 + 结存（兼容旧接口，供其它页面/脚本使用） */
export const fetchInventory = () =>
  get<Paged<LineStock> & { stock_items: Array<LineStockItem & { stock_type?: StockType; stock_code?: string; location?: string }> }>(
    `${BASE}/inventory`,
  );

// ---- 形迹模版 ----
export const fetchTrayTemplates = (cardId?: string) =>
  get<Paged<TrayTemplate>>(`${BASE}/tray-templates${cardId ? `?card_id=${encodeURIComponent(cardId)}` : ''}`);

export const fetchTrayTemplateDetail = (id: string) =>
  get<{ template: TrayTemplate; slots: TraySlot[] }>(`${BASE}/tray-templates/${id}`);

export const updateTraySlot = (slotId: string, body: { required?: boolean; slotStatus?: string; filled?: boolean }) =>
  patch(`${BASE}/tray-slots/${slotId}`, body);

// ---- 存储 ----
export const uploadFile = (filename: string, file: File) => upload(`${BASE}/storage/upload`, filename, file);

// ---- AGV 转运 ----
export const requestAgv = (body: {
  action: 'in' | 'out';
  from_station: string;
  to_station?: string;
  card_id?: string;
  carrier_info?: string;
}) => post<AgvTask>(`${BASE}/agv`, body);
