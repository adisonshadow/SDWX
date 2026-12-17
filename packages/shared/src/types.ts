/**
 * FMMS 共享类型定义
 * 字段严格对齐 EADAF apis.json
 */
import type {
  WorkstationType,
  WorkCardStatus,
  PartStatus,
  DisposalResult,
  InspectionResult,
  CallType,
  StockType,
  OutsourceStatus,
  WsEventName,
} from './constants.js';

/** EADAF 标准 API 响应封装 */
export interface EadafEnvelope<T> {
  code: number;
  message: string;
  data: T;
}

/** 分页查询结果（对齐 apis.json Find 响应 data: { items, total, page, size }） */
export interface PagedResult<T> {
  items: T[];
  total: number;
  page?: number;
  size?: number;
}

// ============ 业务实体（对齐 apis.json）============

/** 工卡 */
export interface WorkCard {
  id?: string;
  card_code: string;
  card_name: string;
  station_type: string;
  wbs_node_id?: string;
  /** IPS 工序实例（StepInstance 的父） */
  operation_instance_id?: string;
  status: WorkCardStatus;
  product_code?: string;
  product_name?: string;
  product_model?: string;
  order_no?: string;
  workshop_order_id?: string;
  batch_no?: string;
  serial_no?: string;
  accept_operator_id?: string;
  accept_operator_name?: string;
  accept_time?: string;
  start_time?: string;
  complete_time?: string;
  progress?: number;
  total_parts?: number;
  qualified_parts?: number;
  unqualified_parts?: number;
  source?: string;
  remark?: string;
  current_station_id?: string;
  created_at?: string;
  updated_at?: string;
}

/** 工位 */
export interface Workstation {
  id?: string;
  station_code: string;
  station_name: string;
  station_type: WorkstationType;
  /** 产线区域/区站（SORTING/INSPECTION/REPAIR/...），与平台 areaType 分离 */
  line_zone?: string;
  /** 这台工位机上的测量适配程序（measurement-exe）地址 */
  measurement_host?: string;
  measurement_port?: number;
  location?: string;
  ip_address?: string;
  is_active?: boolean;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** WBS 节点 */
export interface WbsNode {
  id?: string;
  wbs_code: string;
  wbs_name: string;
  parent_id?: string;
  node_level: number;
  /** 所属车间令号（创建 WBS 时必须给真实 id，C12 不再用占位） */
  workshop_order_id?: string;
  sort_order?: number;
  process_code?: string;
  process_name?: string;
  process_description?: string;
  process_resources?: ProcessResource[] | Record<string, unknown>;
  estimated_minutes?: number;
  workstation_type?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 工艺资源（文件/视频） */
export interface ProcessResource {
  resource_type: 'document' | 'file' | 'video';
  title: string;
  url: string;
  mime_type?: string;
  playable_in_client?: boolean;
}

/** 检测项 */
export interface InspectionItem {
  id?: string;
  item_code: string;
  item_name: string;
  wbs_node_id?: string;
  /** IPS 标准工序工步（InspectionItem.processStepId） */
  process_step_id?: string;
  work_step_id?: string;
  part_code?: string;
  item_type?: string;
  measure_tool_code?: string;
  nominal_value?: number;
  upper_tolerance?: number;
  lower_tolerance?: number;
  unit?: string;
  sort_order?: number;
  require_photo?: boolean;
  inspection_method?: string;
  quality_criteria?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 测量图片（拍照/内窥图，带描述） */
export interface InspectionImage {
  object_id: string;
  file_name?: string;
  mime_type?: string;
  description?: string;
}

/** 检测记录 */
export interface InspectionRecord {
  id?: string;
  work_card_id?: string;
  /** IPS 工步实例（StepInstance.id），与检测项 process_step_id 对应 */
  step_instance_id?: string;
  part_id?: string;
  inspection_item_id?: string;
  measure_tool_id?: string;
  measure_tool_code?: string;
  result?: InspectionResult;
  measured_value?: number;
  text_value?: string;
  nominal_value?: number;
  upper_tolerance?: number;
  lower_tolerance?: number;
  unit?: string;
  is_manual?: boolean;
  is_overridden?: boolean;
  operator_id?: string;
  operator_name?: string;
  inspect_time?: string;
  photo_object_id?: string;
  image_urls?: InspectionImage[];
  photo_urls?: Record<string, unknown>;
  raw_data?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 测量工具 */
export interface MeasuringTool {
  id?: string;
  tool_code: string;
  tool_name: string;
  tool_model?: string;
  /** 设备编号（资产/出厂编号） */
  serial_no?: string;
  /** 对应 measurement-exe 的设备类型；空表示暂未接入工位端测量 */
  device_type?: string;
  protocol_type?: string;
  connection_params?: Record<string, unknown>;
  parseTemplate?: Record<string, unknown>;
  status?: string;
  workstation_id?: string;
  last_heartbeat?: string;
  firmware_version?: string;
  calibration_date?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 线边库 */
export interface LineStock {
  id?: string;
  stock_code: string;
  stock_name: string;
  location?: string;
  stock_type: StockType;
  is_active?: boolean;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/**
 * 线边库库存明细。
 *
 * 一条记录 = 某库中「某一批零件」的结存：优先按件条码 + 来源工卡零件定位，
 * 没有条码时才退化为按物料编码汇总。`quantity` 可大于 1（同一工卡零件行多件）。
 */
export interface LineStockItem {
  id?: string;
  stock_id: string;
  part_code: string;
  part_name?: string;
  quantity: number;
  /** 件条码（来自 WorkCardPart.barcode）；有值时与 source_part_id 一起构成批次键 */
  barcode?: string;
  /** 来源工卡 */
  source_card_id?: string;
  /** 来源工卡零件行 */
  source_part_id?: string;
  /** 见 LineStockItemStatusEnum：IN_STOCK / RESERVED / ISSUED / CONSUMED / RETURNED */
  status?: string;
  /** 计量单位 */
  unit?: string;
  /** 货位 */
  bin_code?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 工卡零部件 */
export interface WorkCardPart {
  id?: string;
  work_card_id: string;
  part_code: string;
  part_name: string;
  /** 零件型号（IPS WorkCardPart.model） */
  model?: string;
  barcode?: string;
  scan_barcode?: string;
  category?: string;
  quantity: number;
  sorted_quantity?: number;
  status: PartStatus;
  disposal_result?: DisposalResult;
  disposal_operator_id?: string;
  disposal_operator_name?: string;
  disposal_time?: string;
  suggested_disposal?: string;
  disposal_remark?: string;
  sort_order?: number;
  parent_part_id?: string;
  /** 收发状态（独立于检测/处置状态）：PENDING / IN_STOCK / WAITING_OUTSOURCE / OUTSOURCED / RETURNED / SCRAPPED / TO_WAREHOUSE / ISSUED */
  logistics_status?: string | null;
  /** 当前所在库存明细行（出库后置空） */
  stock_item_id?: string | null;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 委外单 */
export interface OutsourceOrder {
  id?: string;
  order_no: string;
  /** 业务编号：BFF 新建委外单时写入来源工卡零件 id，用于同卡同物料多件时区分订单 */
  biz_no?: string;
  workCardId?: string;
  operator_id?: string;
  operator_name?: string;
  outsource_company?: string;
  outsource_party?: string;
  outsource_cost?: number;
  outsource_status: OutsourceStatus | string;
  part_code: string;
  part_name?: string;
  quantity: number;
  send_date?: string;
  receive_date?: string;
  accepted_at?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 委外复检记录（收发站登记的复检结果，供复检合格接收校验） */
export interface OutsourceReinspectionRecord {
  id?: string;
  biz_no?: string;
  name?: string;
  work_card_id?: string;
  work_card_part_id?: string;
  outsource_order_id?: string;
  order_no?: string;
  part_code: string;
  part_name?: string;
  quantity?: number;
  result: InspectionResult;
  inspector?: string;
  inspected_at?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 报废记录 */
export interface ScrapRecord {
  id?: string;
  scrap_no: string;
  work_card_id?: string;
  part_id?: string;
  part_code?: string;
  part_name?: string;
  quantity: number;
  scrap_category?: string;
  scrap_reason?: string;
  scrap_time: string;
  operator_id?: string;
  operator_name?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 出入库流水 */
export interface InventoryTransaction {
  id?: string;
  transaction_no: string;
  stock_id?: string;
  part_code: string;
  part_name?: string;
  transaction_type: 'stock_in' | 'stock_out' | 'transfer' | string;
  quantity: number;
  unit?: string;
  operator_id?: string;
  operator_name?: string;
  transaction_time: string;
  /** 工卡 / 工卡零件行（追溯主键） */
  work_card_id?: string;
  work_card_part_id?: string;
  /** 本次动作涉及的库存明细行 */
  stock_item_id?: string;
  /** 来源单据：WORK_CARD / OUTSOURCING / SCRAP / HANDOVER / COUNT */
  source_doc_type?: string;
  source_doc_no?: string;
  /** 移库目标库 */
  target_stock_id?: string;
  /** 业务动作 code，见 inboundReason 字典 */
  reason?: string;
  /** 相关条码 */
  related_barcode?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 异常呼叫日志 */
export interface NotificationLog {
  id?: string;
  workstation_id?: string;
  call_type: CallType | string;
  call_content?: string;
  call_time: string;
  caller_id?: string;
  caller_name?: string;
  is_responded: boolean;
  /** sent | accepted | completed | cancelled */
  status?: string;
  accepted_by?: string;
  accepted_at?: string;
  completed_at?: string;
  respond_time?: string;
  responder_id?: string;
  responder_name?: string;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 示意图热区，相对图片宽高 0–1。shape 为 circle 时工位画成圆 */
export interface TrayHotZone {
  shape?: 'rect' | 'square' | 'circle';
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 形迹托盘模版 */
export interface TrayTemplate {
  id?: string;
  template_code: string;
  template_name: string;
  workstation_type?: string;
  description?: string;
  trayPhotoObjectId?: string;
  status?: string;
  bop_scheme_id?: string;
  material_class_id?: string;
  created_at?: string;
  updated_at?: string;
}

/** 形迹槽位 */
export interface TraySlot {
  id?: string;
  template_id: string;
  slot_code: string;
  slot_name?: string;
  slot_shape: string;
  position_x?: number;
  position_y?: number;
  width?: number;
  height?: number;
  part_code?: string;
  material_id?: string;
  material_name?: string;
  instance_no?: number;
  hot_zone?: TrayHotZone;
  required: boolean;
  slotStatus?: string;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}

/** 工步 */
export interface WorkStep {
  id?: string;
  step_code?: string;
  step_name?: string;
  wbs_node_id?: string;
  /** IPS 标准工序工步 id（StepInstance.processStepId）；检测项按它关联 */
  process_step_id?: string;
  /** 是否检验点（来自 StepInstance.isInspectionPoint） */
  is_inspection_point?: boolean;
  /** IPS 工步实例执行状态（PENDING / IN_PROGRESS / DONE / SKIPPED） */
  step_status?: string;
  /** IPS 工步实例检验结果（PENDING / PASS / FAIL） */
  inspection_result?: string;
  /** IPS 标准工步 ProcessStep.name（如“…—准备”）；旧卡无模板时为空 */
  process_step_name?: string;
  /** IPS 标准工步 ProcessStep.inspectionSpec（检验规范） */
  inspection_spec?: string;
  /** IPS 标准工步 ProcessStep.isMandatoryInspection */
  is_mandatory_inspection?: boolean;
  /** IPS 标准工步 ProcessStep.standardHours（小时） */
  standard_hours?: string;
  /** @deprecated 旧 fmms 字段，IPS 工步无对应数据，不再映射 */
  operation_content?: string;
  /** @deprecated 旧 fmms 字段，不再映射；检验规范请用 inspection_spec */
  quality_standard?: string;
  /** @deprecated 旧 fmms 字段，IPS 无工步级工具；工具在检验项 measure_tool_code 上 */
  tool_code?: string;
  sort_order?: number;
  remark?: string;
  created_at?: string;
  updated_at?: string;
}

/** 修理记录（EADAF 实体名 Bop） */
export interface Bop {
  id?: string;
  recordNo: string;
  repairMethod: string;
  repairDate?: string;
  equipmentTooling?: string;
  process?: string;
  conclusion?: string;
  defectDescription?: string;
  responsiblePerson?: string;
  status: string;
  remark?: string;
}

/** AGV 转运任务 */
export interface AgvTask {
  id?: string;
  taskNo: string;
  /** 转运方向：in=进站，out=出站；立库交接生成的任务为 out */
  action?: 'in' | 'out';
  fromStation: string;
  toStation: string;
  /** 关联工卡（立库交接/收发转运） */
  workCardId?: string;
  inboundRequestTime?: string;
  outboundRequestTime?: string;
  completedTime?: string;
  carrierInfo?: string;
  status: string;
  remark?: string;
}

// ============ 检测结果聚合 DTO（BFF ↔ 前端，由 InspectionRecord 聚合）============

/** 单条检测结果 */
export interface InspectionResultItem {
  item_code: string;
  inspection_item_id?: string;
  measured_value?: number;
  result: InspectionResult;
  photo_object_ids?: string[];
  image_urls?: InspectionImage[];
  text_value?: string;
  collected_at?: string;
  collected_by?: 'auto' | 'manual';
}

/** 工卡检测结果汇总（结果值统一用 PASS / FAIL / PENDING） */
export interface InspectionResultData {
  items: InspectionResultItem[];
  summary: {
    total: number;
    PASS: number;
    FAIL: number;
    PENDING: number;
  };
}

// ============ WebSocket ============

export interface WsMessage<T = unknown> {
  type: WsEventName;
  payload: T;
}

/** 采集数据帧（Electron → BFF） */
export interface CollectFrame {
  tool_code: string;
  station_code?: string;
  operator_id?: string;
  card_id?: string;
  item_code?: string;
  raw: string;
  ts: string;
}

/** 采集回显（BFF WS → 前端） */
export interface CollectEcho {
  tool_code: string;
  item_code?: string;
  measured_value?: number;
  result?: InspectionResult;
  raw: string;
  ts: string;
}

// ============ SSO / 本地配置 ============

export interface SsoUserInfo {
  user_id?: string;
  id?: string;
  username?: string;
  name?: string;
  email?: string;
  department_id?: string;
  [key: string]: unknown;
}

export interface LocalConfig {
  op_base_url: string;
  eadaf_frontend_url: string;
  sso_application_id: string;
  selected_station_code?: string;
  selected_station_name?: string;
  selected_station_type?: WorkstationType;
  dual_screen: boolean;
  default_fullscreen?: boolean;
}

/** OPWeb 字体档位（触摸屏） */
export type OpFontScale = 'small' | 'medium' | 'large';

export interface UserHabits {
  recent_card_ids: string[];
  page_size: number;
  sound_alarm: boolean;
  last_secondary_tab?: string;
  font_scale?: OpFontScale;
  main_fullscreen?: boolean;
  secondary_fullscreen?: boolean;
}
