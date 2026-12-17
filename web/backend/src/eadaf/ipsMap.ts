/**
 * 工位 BFF 仍对页面使用原来的字段名。
 * 这里把它们换成 IPS 实体的 camelCase，并把工卡、委外状态换成 IPS 枚举。
 */
import type {
  WorkCard,
  Workstation,
  WorkCardPart,
  InspectionItem,
  InspectionRecord,
  MeasuringTool,
  LineStock,
  LineStockItem,
  WbsNode,
  OutsourceOrder,
  OutsourceReinspectionRecord,
  ScrapRecord,
  InventoryTransaction,
  NotificationLog,
  TrayTemplate,
  TraySlot,
  TrayHotZone,
  AgvTask,
  WorkCardStatus,
  Bop,
  WorkStep,
  InspectionImage,
} from '@fmms/shared';

export type Row = Record<string, unknown>;

const TO_CARD_STATUS: Record<string, string> = {
  pending: 'PENDING_ACCEPT',
  in_progress: 'REPAIRING',
  completed: 'REPAIR_DONE',
  cancelled: 'CANCELLED',
};

const FROM_CARD_STATUS: Record<string, WorkCardStatus> = {
  PENDING_ACCEPT: 'pending',
  PENDING_REPAIR: 'pending',
  PENDING_EFFECTIVE: 'pending',
  KIT_SUSPENDED: 'pending',
  LOAD_SUSPENDED: 'pending',
  REPAIRING: 'in_progress',
  REPAIR_DONE: 'completed',
  CANCELLED: 'cancelled',
};

const TO_OUTSOURCE: Record<string, string> = {
  pending: 'ISSUED',
  created: 'ISSUED',
  sent: 'ISSUED',
  shipped: 'ISSUED',
  received: 'RETURNED',
  returned: 'RETURNED',
  completed: 'ACCEPTED',
  cancelled: 'CANCELLED',
  in_progress: 'IN_PROGRESS',
};

export function compact(row: Row): Row {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}

function text(value: unknown): string | undefined {
  if (value == null || value === '') return undefined;
  return String(value);
}

function num(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function bool(value: unknown): boolean | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return Boolean(value);
}

function jsonText(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function parseJson(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string' || !value.trim().startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** 解析 InspectionRecord.imageUrls（jsonb/字符串数组），统一成图片对象数组 */
function parseImages(value: unknown): InspectionImage[] | undefined {
  let list: unknown = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const maybe = (value as Record<string, unknown>).urls;
    list = Array.isArray(maybe) ? maybe : undefined;
  }
  if (!Array.isArray(list)) return undefined;
  const images = list
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    .map((row) => ({
      object_id: String(row.object_id ?? row.objectId ?? ''),
      file_name: row.file_name != null ? String(row.file_name) : row.fileName != null ? String(row.fileName) : undefined,
      mime_type: row.mime_type != null ? String(row.mime_type) : row.mimeType != null ? String(row.mimeType) : undefined,
      description: row.description != null ? String(row.description) : undefined,
    }))
    .filter((row) => row.object_id);
  return images.length > 0 ? images : undefined;
}

export function toCardStatus(status: string | undefined): string | undefined {
  if (!status) return undefined;
  return TO_CARD_STATUS[status] ?? status;
}

export function fromCardStatus(status: unknown): WorkCardStatus {
  const raw = text(status) ?? 'pending';
  return FROM_CARD_STATUS[raw] ?? (raw as WorkCardStatus);
}

export function mapWorkCard(row: Row): WorkCard {
  return {
    id: text(row.id),
    card_code: text(row.workCardNo) ?? '',
    card_name: text(row.name) ?? '',
    station_type: text(row.stationType) ?? '',
    wbs_node_id: text(row.wbsNodeId),
    operation_instance_id: text(row.operationInstanceId),
    workshop_order_id: text(row.workshopOrderId),
    status: fromCardStatus(row.status),
    accept_operator_name: text(row.acceptOperatorName),
    accept_time: text(row.acceptedAt),
    start_time: text(row.repairStartedAt),
    complete_time: text(row.repairFinishedAt),
    progress: num(row.progress),
    qualified_parts: num(row.qualifiedCount),
    unqualified_parts: num(row.unqualifiedCount),
    current_station_id: text(row.workstationId),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toWorkCard(body: Partial<WorkCard> & { workshop_order_id?: string; bop_instance_id?: string }, creating: boolean): Row {
  const row: Row = {
    workCardNo: body.card_code,
    name: body.card_name,
    stationType: body.station_type,
    status: toCardStatus(body.status),
    acceptOperatorName: body.accept_operator_name,
    acceptedAt: body.accept_time,
    repairStartedAt: body.start_time,
    repairFinishedAt: body.complete_time,
    progress: body.progress,
    qualifiedCount: body.qualified_parts,
    unqualifiedCount: body.unqualified_parts,
    workstationId: body.current_station_id,
    wbsNodeId: body.wbs_node_id,
    remark: body.remark,
  };
  if (creating) {
    // C12：不再用占位 UUID；创建工卡必须给真实令号与工序实例
    if (!body.workshop_order_id) throw new Error('创建工卡缺少 workshop_order_id（真实车间令号）');
    if (!body.operation_instance_id) throw new Error('创建工卡缺少 operation_instance_id（真实工序实例）');
    row.workshopOrderId = body.workshop_order_id;
    row.operationInstanceId = body.operation_instance_id;
    if (body.bop_instance_id) row.bopInstanceId = body.bop_instance_id;
    row.isRoutine = false;
    row.kitRequired = false;
    row.priority = 'ROUTINE';
    row.occupiesPipeline = false;
    if (!row.status) row.status = 'PENDING_ACCEPT';
    if (!row.name) row.name = row.workCardNo;
  }
  return compact(row);
}

export function mapBop(row: Row): Bop {
  return {
    id: text(row.id),
    recordNo: text(row.recordNo) ?? '',
    repairMethod: text(row.repairMethod) ?? '',
    repairDate: text(row.repairDate),
    equipmentTooling: text(row.equipmentTooling),
    process: text(row.process),
    conclusion: text(row.conclusion),
    defectDescription: text(row.defectDescription),
    responsiblePerson: text(row.responsiblePerson),
    status: text(row.status) ?? 'completed',
    remark: text(row.remark),
  };
}

export function toBop(
  body: Partial<Bop> & { recordNo: string; repairMethod: string; status: string; workCardId?: string; partCode?: string },
): Row {
  return compact({
    recordNo: body.recordNo,
    name: body.recordNo,
    repairMethod: body.repairMethod,
    repairDate: body.repairDate,
    equipmentTooling: body.equipmentTooling,
    process: body.process,
    conclusion: body.conclusion,
    defectDescription: body.defectDescription,
    responsiblePerson: body.responsiblePerson,
    status: body.status,
    remark: body.remark,
    workCardId: body.workCardId,
    partCode: body.partCode,
  });
}

/**
 * IPS StepInstance → 工位端 WorkStep 视图。
 * template 为该实例对应的标准工步 ProcessStep（可选），用于补名称/检验规范/标准工时/强制检验/排序。
 * 注意：旧 fmms 的 operation_content / quality_standard / tool_code 在 IPS 中没有对应字段，不再映射；
 * 检验结果只放在 inspection_result，绝不能拿来当质量标准。
 */
export function mapStepInstance(
  row: Row,
  _workCardId?: string,
  wbsNodeId?: string,
  template?: Row,
): WorkStep {
  const stepNo = text(row.stepNo);
  return {
    id: text(row.id),
    step_code: stepNo ?? '',
    step_name: text(row.name) ?? stepNo ?? '',
    wbs_node_id: wbsNodeId,
    process_step_id: text(row.processStepId),
    is_inspection_point: row.isInspectionPoint === true,
    step_status: text(row.status),
    inspection_result: text(row.inspectionResult),
    process_step_name: text(template?.name),
    inspection_spec: text(template?.inspectionSpec),
    is_mandatory_inspection: template ? bool(template.isMandatoryInspection) : undefined,
    standard_hours: text(template?.standardHours),
    sort_order: num(template?.sortOrder) ?? (Number(stepNo?.replace(/\D/g, '')) || 0),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function mapWorkstation(row: Row): Workstation {
  return {
    id: text(row.id),
    station_code: text(row.stationNo) ?? '',
    station_name: text(row.name) ?? '',
    // stationType 非五类/为空时归入「专机工位」（special），不再回退到 areaType（如 FAULT_REPAIR 非 OPWeb 工位类型）
    station_type: ((text(row.stationType) || 'special') as Workstation['station_type']),
    line_zone: text(row.lineZone),
    measurement_host: text(row.measurementHost),
    measurement_port: num(row.measurementPort),
    location: text(row.location),
    ip_address: text(row.ipAddress),
    is_active: bool(row.enabled),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toWorkstation(
  body: Partial<Workstation> & { station_code?: string; station_name?: string; station_type?: string },
  creating: boolean,
): Row {
  const row: Row = {
    stationNo: body.station_code,
    name: body.station_name,
    stationType: body.station_type,
    lineZone: body.line_zone,
    measurementHost: body.measurement_host,
    measurementPort: body.measurement_port,
    location: body.location,
    ipAddress: body.ip_address,
    enabled: body.is_active,
    remark: body.remark,
  };
  if (creating) {
    row.areaType = 'FAULT_REPAIR';
    row.dailyLoadHours = 8;
    row.pipelineCapacityFactor = 1;
    if (row.enabled == null) row.enabled = true;
  }
  return compact(row);
}

export function mapWbs(row: Row): WbsNode {
  return {
    id: text(row.id),
    wbs_code: text(row.code) ?? '',
    wbs_name: text(row.name) ?? '',
    parent_id: text(row.parentId),
    node_level: num(row.level) ?? 0,
    workshop_order_id: text(row.workshopOrderId),
    sort_order: num(row.sortOrder),
    process_code: text(row.processCode),
    process_name: text(row.processName),
    process_description: text(row.processDescription),
    process_resources: parseJson(row.processResources),
    estimated_minutes: num(row.estimatedMinutes),
    workstation_type: text(row.workstationType),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toWbs(body: Partial<WbsNode>, creating: boolean): Row {
  const row: Row = {
    code: body.wbs_code,
    name: body.wbs_name,
    parentId: body.parent_id,
    level: body.node_level,
    sortOrder: body.sort_order,
    processCode: body.process_code,
    processName: body.process_name,
    processDescription: body.process_description,
    processResources: body.process_resources ? JSON.stringify(body.process_resources) : undefined,
    estimatedMinutes: body.estimated_minutes,
    workstationType: body.workstation_type,
    remark: body.remark,
  };
  if (creating) {
    // C12：WBS 创建必须挂真实令号
    if (!body.workshop_order_id) throw new Error('创建 WBS 节点缺少 workshop_order_id（真实车间令号）');
    row.workshopOrderId = body.workshop_order_id;
    row.nodeType = 'TASK';
    row.isRoutine = false;
    row.isMaterialBundle = false;
    if (row.level == null) row.level = 1;
    if (!row.name) row.name = row.code;
  }
  return compact(row);
}

export function mapPart(row: Row): WorkCardPart {
  // EADAF 枚举为 PENDING/REPAIRED/SCRAPPED/COMPLETED/PROCESSING；历史演示数据为小写 pending/done；
  // 前端统一用小写 pending/checking/done
  const rawStatus = (text(row.status) ?? 'pending').toLowerCase();
  const status: WorkCardPart['status'] =
    rawStatus === 'processing' || rawStatus === 'checking'
      ? 'checking'
      : rawStatus === 'completed' || rawStatus === 'done' || rawStatus === 'repaired' || rawStatus === 'scrapped'
        ? 'done'
        : 'pending';
  return {
    id: text(row.id),
    work_card_id: text(row.workCardId) ?? '',
    part_code: text(row.partCode) ?? '',
    part_name: text(row.partName) ?? '',
    model: text(row.model),
    barcode: text(row.barcode),
    quantity: num(row.quantity) ?? 1,
    status,
    disposal_result: text(row.disposalResult) as WorkCardPart['disposal_result'],
    suggested_disposal: text(row.suggestedDisposal),
    category: text(row.category),
    scan_barcode: text(row.scanBarcode),
    logistics_status: text(row.logisticsStatus),
    stock_item_id: text(row.stockItemId),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toPart(body: Partial<WorkCardPart>): Row {
  // 写回 EADAF 时归一为大写枚举（历史小写数据 PATCH 时也转为合法枚举）
  const rawStatus = body.status ? String(body.status).toLowerCase() : undefined;
  const status =
    rawStatus === 'pending'
      ? 'PENDING'
      : rawStatus === 'checking' || rawStatus === 'processing'
        ? 'PROCESSING'
        : rawStatus === 'done' || rawStatus === 'completed'
          ? 'COMPLETED'
          : rawStatus === 'repaired'
            ? 'REPAIRED'
            : rawStatus === 'scrapped'
              ? 'SCRAPPED'
              : body.status;
  return compact({
    workCardId: body.work_card_id,
    partCode: body.part_code,
    partName: body.part_name,
    model: body.model,
    barcode: body.barcode,
    quantity: body.quantity,
    status,
    disposalResult: body.disposal_result,
    suggestedDisposal: body.suggested_disposal,
    category: body.category,
    scanBarcode: body.scan_barcode,
    logisticsStatus: body.logistics_status,
    stockItemId: body.stock_item_id,
    remark: body.remark,
  });
}

export function mapInspectionItem(row: Row): InspectionItem {
  return {
    id: text(row.id),
    item_code: text(row.itemCode) ?? text(row.bizNo) ?? '',
    item_name: text(row.name) ?? '',
    wbs_node_id: text(row.wbsNodeId),
    process_step_id: text(row.processStepId),
    part_code: text(row.partCode),
    measure_tool_code: text(row.measureToolCode),
    nominal_value: num(row.nominalValue),
    upper_tolerance: num(row.upperTolerance),
    lower_tolerance: num(row.lowerTolerance),
    unit: text(row.unit),
    sort_order: num(row.sortOrder),
    require_photo: bool(row.requirePhoto),
    inspection_method: text(row.inspectionMethod) ?? text(row.inspectionType),
    quality_criteria: text(row.qualityCriteria),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toInspectionItem(body: Partial<InspectionItem>, creating: boolean): Row {
  const method = body.inspection_method;
  const row: Row = {
    itemCode: body.item_code,
    bizNo: body.item_code,
    name: body.item_name,
    wbsNodeId: body.wbs_node_id,
    processStepId: body.process_step_id,
    partCode: body.part_code,
    measureToolCode: body.measure_tool_code,
    nominalValue: body.nominal_value,
    upperTolerance: body.upper_tolerance,
    lowerTolerance: body.lower_tolerance,
    unit: body.unit,
    sortOrder: body.sort_order,
    requirePhoto: body.require_photo,
    inspectionMethod: method,
    qualityCriteria: body.quality_criteria,
    remark: body.remark,
  };
  if (creating) {
    row.inspectionType = method === 'manual' ? 'manual' : 'tolerance';
    if (row.sortOrder == null) row.sortOrder = 0;
    if (!row.name) row.name = row.itemCode;
  }
  return compact(row);
}

export function mapInspectionRecord(row: Row): InspectionRecord {
  const rawResult = text(row.result);
  return {
    id: text(row.id),
    work_card_id: text(row.workCardId),
    step_instance_id: text(row.stepInstanceId),
    inspection_item_id: text(row.inspectionItemId),
    result: (rawResult ?? undefined) as InspectionRecord['result'],
    measured_value: num(row.measuredValue),
    text_value: text(row.defectDescription) ?? text(row.textValue),
    operator_name: text(row.inspector),
    inspect_time: text(row.inspectedAt),
    photo_object_id: text(row.photoObjectId),
    image_urls: parseImages(row.imageUrls),
    is_manual: bool(row.isManual),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toInspectionRecord(body: Partial<InspectionRecord>, creating: boolean): Row {
  const row: Row = {
    workCardId: body.work_card_id,
    stepInstanceId: body.step_instance_id,
    inspectionItemId: body.inspection_item_id,
    result: body.result,
    measuredValue: body.measured_value,
    defectDescription: body.text_value,
    inspector: body.operator_name,
    inspectedAt: body.inspect_time,
    photoObjectId: body.photo_object_id,
    imageUrls: body.image_urls && body.image_urls.length > 0 ? { urls: body.image_urls } : undefined,
    isManual: body.is_manual,
    remark: body.remark,
  };
  if (creating) {
    if (!row.result) row.result = 'PENDING';
  }
  return compact(row);
}

export function mapTool(row: Row): MeasuringTool {
  return {
    id: text(row.id),
    tool_code: text(row.bizNo) ?? text(row.serialNo) ?? '',
    tool_name: text(row.name) ?? '',
    tool_model: text(row.model),
    serial_no: text(row.serialNo),
    device_type: text(row.deviceType),
    connection_params: parseJson(row.connectionParams),
    status: text(row.status) === 'normal' ? 'online' : text(row.status) === 'fault' ? 'offline' : text(row.status),
    calibration_date: text(row.calibrationDate),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

const TO_TOOL_STATUS: Record<string, string> = {
  online: 'normal',
  offline: 'fault',
  normal: 'normal',
  fault: 'fault',
  pending_calibration: 'pending_calibration',
};

export function toTool(body: Partial<MeasuringTool>, creating: boolean): Row {
  const row: Row = {
    bizNo: body.tool_code,
    serialNo: body.serial_no ?? body.tool_code,
    name: body.tool_name,
    model: body.tool_model,
    deviceType: body.device_type,
    connectionParams: jsonText(body.connection_params),
    status: body.status ? (TO_TOOL_STATUS[body.status] ?? body.status) : undefined,
    calibrationDate: body.calibration_date,
    remark: body.remark,
  };
  if (creating && !row.status) row.status = 'normal';
  return compact(row);
}

export function mapStock(row: Row): LineStock {
  return {
    id: text(row.id),
    stock_code: text(row.stockCode) ?? '',
    stock_name: text(row.stockName) ?? '',
    stock_type: (text(row.stockType) ?? 'staging') as LineStock['stock_type'],
    location: text(row.location),
    is_active: bool(row.isActive),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toStock(body: Partial<LineStock>): Row {
  return compact({
    stockCode: body.stock_code,
    stockName: body.stock_name,
    stockType: body.stock_type,
    location: body.location,
    isActive: body.is_active,
    remark: body.remark,
  });
}

export function mapStockItem(row: Row): LineStockItem {
  return {
    id: text(row.id),
    stock_id: text(row.stockId) ?? '',
    part_code: text(row.partCode) ?? '',
    part_name: text(row.partName),
    quantity: num(row.quantity) ?? 0,
    barcode: text(row.barcode),
    source_card_id: text(row.sourceCardId),
    source_part_id: text(row.sourcePartId),
    status: text(row.status),
    unit: text(row.unit),
    bin_code: text(row.binCode),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toStockItem(body: Partial<LineStockItem>): Row {
  return compact({
    stockId: body.stock_id,
    partCode: body.part_code,
    partName: body.part_name,
    quantity: body.quantity,
    barcode: body.barcode,
    sourceCardId: body.source_card_id,
    sourcePartId: body.source_part_id,
    status: body.status,
    unit: body.unit,
    binCode: body.bin_code,
    remark: body.remark,
  });
}

export function mapOutsource(row: Row): OutsourceOrder {
  const status = text(row.status) ?? 'ISSUED';
  return {
    id: text(row.id),
    order_no: text(row.orderNo) ?? '',
    biz_no: text(row.bizNo),
    workCardId: text(row.workCardId),
    operator_name: text(row.operatorName),
    outsource_company: text(row.name),
    outsource_party: text(row.outsourceParty),
    // C2：保留 IPS 原始状态，页面按 ISSUED / IN_PROGRESS / RETURNED / ACCEPTED / CANCELLED 展示
    outsource_status: status,
    part_code: text(row.partCode) ?? '',
    part_name: text(row.partName),
    quantity: num(row.quantity) ?? 1,
    send_date: text(row.issuedAt),
    receive_date: text(row.returnedAt),
    accepted_at: text(row.acceptedAt),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toOutsource(body: Partial<OutsourceOrder>, creating: boolean): Row {
  const row: Row = {
    orderNo: body.order_no,
    bizNo: body.biz_no,
    workCardId: body.workCardId,
    name: body.outsource_company,
    outsourceParty: body.outsource_party,
    operatorName: body.operator_name,
    status: body.outsource_status ? (TO_OUTSOURCE[body.outsource_status] ?? body.outsource_status) : undefined,
    partCode: body.part_code,
    partName: body.part_name,
    quantity: body.quantity,
    issuedAt: body.send_date,
    returnedAt: body.receive_date,
    acceptedAt: body.accepted_at,
    remark: body.remark,
  };
  if (creating) {
    // C12：委外单必须挂真实工卡
    if (!row.workCardId) throw new Error('创建委外单缺少 workCardId（真实工卡）');
    if (!row.status) row.status = 'ISSUED';
  }
  return compact(row);
}

export function mapReinspection(row: Row): OutsourceReinspectionRecord {
  const rawResult = text(row.result);
  return {
    id: text(row.id),
    biz_no: text(row.bizNo),
    name: text(row.name),
    work_card_id: text(row.workCardId),
    work_card_part_id: text(row.workCardPartId),
    outsource_order_id: text(row.outsourceOrderId),
    order_no: text(row.orderNo),
    part_code: text(row.partCode) ?? '',
    part_name: text(row.partName),
    quantity: num(row.quantity),
    result: rawResult === 'PASS' || rawResult === 'FAIL' ? rawResult : 'PENDING',
    inspector: text(row.inspector),
    inspected_at: text(row.inspectedAt),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toReinspection(body: Partial<OutsourceReinspectionRecord>): Row {
  return compact({
    bizNo: body.biz_no,
    name: body.name,
    workCardId: body.work_card_id,
    workCardPartId: body.work_card_part_id,
    outsourceOrderId: body.outsource_order_id,
    orderNo: body.order_no,
    partCode: body.part_code,
    partName: body.part_name,
    quantity: body.quantity,
    result: body.result,
    inspector: body.inspector,
    inspectedAt: body.inspected_at,
    remark: body.remark,
  });
}

export function mapScrap(row: Row): ScrapRecord {
  return {
    id: text(row.id),
    scrap_no: text(row.scrapNo) ?? '',
    work_card_id: text(row.workCardId),
    part_code: text(row.partCode),
    part_name: text(row.partName),
    quantity: num(row.quantity) ?? 0,
    scrap_reason: text(row.scrapReason),
    scrap_category: text(row.scrapCategory),
    scrap_time: text(row.scrapTime) ?? '',
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toScrap(body: Partial<ScrapRecord>): Row {
  return compact({
    scrapNo: body.scrap_no,
    workCardId: body.work_card_id,
    partCode: body.part_code,
    partName: body.part_name,
    quantity: body.quantity,
    scrapReason: body.scrap_reason ?? body.remark,
    scrapCategory: body.scrap_category,
    scrapTime: body.scrap_time,
    remark: body.remark,
  });
}

export function mapTx(row: Row): InventoryTransaction {
  return {
    id: text(row.id),
    transaction_no: text(row.transactionNo) ?? '',
    stock_id: text(row.stockId),
    part_code: text(row.partCode) ?? '',
    part_name: text(row.partName),
    transaction_type: text(row.transactionType) ?? '',
    quantity: num(row.quantity) ?? 0,
    unit: text(row.unit),
    operator_id: text(row.operatorId),
    operator_name: text(row.operatorName),
    transaction_time: text(row.transactionTime) ?? '',
    work_card_id: text(row.workCardId),
    work_card_part_id: text(row.workCardPartId),
    stock_item_id: text(row.stockItemId),
    source_doc_type: text(row.sourceDocType),
    source_doc_no: text(row.sourceDocNo),
    target_stock_id: text(row.targetStockId),
    reason: text(row.reason),
    related_barcode: text(row.relatedBarcode),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toTx(body: Partial<InventoryTransaction>): Row {
  return compact({
    transactionNo: body.transaction_no,
    stockId: body.stock_id,
    partCode: body.part_code,
    partName: body.part_name,
    transactionType: body.transaction_type,
    quantity: body.quantity,
    unit: body.unit,
    operatorId: body.operator_id,
    operatorName: body.operator_name,
    transactionTime: body.transaction_time,
    workCardId: body.work_card_id,
    workCardPartId: body.work_card_part_id,
    stockItemId: body.stock_item_id,
    sourceDocType: body.source_doc_type,
    sourceDocNo: body.source_doc_no,
    targetStockId: body.target_stock_id,
    reason: body.reason,
    relatedBarcode: body.related_barcode,
    remark: body.remark,
  });
}

export function mapCall(row: Row): NotificationLog {
  return {
    id: text(row.id),
    workstation_id: text(row.workstationId),
    call_type: text(row.callType) ?? '',
    call_content: text(row.callContent),
    call_time: text(row.callTime) ?? '',
    caller_name: text(row.callerName),
    is_responded: bool(row.isResponded) ?? false,
    status: text(row.status) || 'sent',
    accepted_by: text(row.acceptedBy),
    accepted_at: text(row.acceptedAt),
    completed_at: text(row.completedAt),
    remark: text(row.remark),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toCall(body: Partial<NotificationLog>): Row {
  return compact({
    workstationId: body.workstation_id,
    callType: body.call_type,
    callContent: body.call_content,
    callTime: body.call_time,
    callerName: body.caller_name,
    isResponded: body.is_responded,
    status: body.status,
    acceptedBy: body.accepted_by,
    acceptedAt: body.accepted_at,
    completedAt: body.completed_at,
    remark: body.remark,
  });
}

export function mapTray(row: Row): TrayTemplate {
  return {
    id: text(row.id),
    template_code: text(row.templateCode) ?? '',
    template_name: text(row.templateName) ?? text(row.name) ?? '',
    workstation_type: text(row.workstationType),
    trayPhotoObjectId: text(row.photoObjectId),
    status: text(row.status),
    bop_scheme_id: text(row.bopSchemeId),
    material_class_id: text(row.materialClassId),
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toTray(body: Partial<TrayTemplate>): Row {
  return compact({
    templateCode: body.template_code,
    templateName: body.template_name,
    workstationType: body.workstation_type,
  });
}

function parseHotZone(value: unknown): TrayHotZone | undefined {
  if (!value) return undefined;
  try {
    const raw = typeof value === 'string'
      ? JSON.parse(value) as Partial<TrayHotZone>
      : value as Partial<TrayHotZone>;
    if (![raw.x, raw.y, raw.w, raw.h].every((n) => Number.isFinite(n))) return undefined;
    return {
      shape: raw.shape === 'circle' || raw.shape === 'rect' ? raw.shape : 'square',
      x: Number(raw.x),
      y: Number(raw.y),
      w: Number(raw.w),
      h: Number(raw.h),
    };
  } catch {
    return undefined;
  }
}

export function mapSlot(row: Row): TraySlot {
  const zone = parseHotZone(row.hotZone);
  return {
    id: text(row.id),
    template_id: text(row.templateId) ?? '',
    slot_code: text(row.slotCode) ?? text(row.partCode) ?? text(row.id) ?? '',
    part_code: text(row.partCode),
    material_id: text(row.materialId),
    instance_no: num(row.instanceNo),
    hot_zone: zone,
    slot_shape: 'rect',
    position_x: zone?.x,
    position_y: zone?.y,
    width: zone?.w,
    height: zone?.h,
    required: bool(row.required) ?? true,
    slotStatus: text(row.slotStatus),
    sort_order: num(row.sortOrder) ?? 0,
    created_at: text(row.created_at) ?? text(row.createdAt),
    updated_at: text(row.updated_at) ?? text(row.updatedAt),
  };
}

export function toSlot(body: Partial<TraySlot>): Row {
  return compact({
    templateId: body.template_id,
    partCode: body.part_code ?? body.slot_code,
    materialId: body.material_id,
    instanceNo: body.instance_no,
    slotCode: body.slot_code,
    hotZone: body.hot_zone ? JSON.stringify(body.hot_zone) : undefined,
    required: body.required,
    slotStatus: body.slotStatus,
    sortOrder: body.sort_order,
  });
}

export function mapAgv(row: Row): AgvTask {
  const rawAction = text(row.action);
  return {
    id: text(row.id),
    taskNo: text(row.taskNo) ?? '',
    action: rawAction === 'in' || rawAction === 'out' ? rawAction : undefined,
    fromStation: text(row.fromStation) ?? '',
    toStation: text(row.toStation) ?? '',
    workCardId: text(row.workCardId),
    carrierInfo: text(row.carrierInfo),
    status: text(row.status) ?? '',
    remark: text(row.remark),
  };
}

export function toAgv(body: Partial<AgvTask>): Row {
  return compact({
    taskNo: body.taskNo,
    action: body.action,
    fromStation: body.fromStation,
    toStation: body.toStation,
    carrierInfo: body.carrierInfo,
    status: body.status,
    workCardId: body.workCardId,
  });
}
