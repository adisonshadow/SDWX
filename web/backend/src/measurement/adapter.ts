/**
 * measurement-exe（测量适配程序）客户端 + 检测项 → 标准测量参数映射。
 *
 * 适配程序监听本机 3133，接口见 docs/面向IPS的设备测量接口.md：
 * - PUT /api/measurement/callback  注册结果回调地址
 * - POST /api/measurement/tasks    发起一笔测量（异步，结果走回调）
 * - GET  /api/measurement/health   健康检查
 *
 * 这里只做「IPS 检测项 → deviceType + 标准参数 code + requirement」的翻译，
 * 具体设备映射由适配程序本机维护。
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config/env.js';
import * as repo from '../eadaf/repositories.js';
import type { InspectionItem, WorkCard, WorkCardPart } from '@fmms/shared';

export interface MeasurementTaskInput {
  workCardId: string;
  itemCode: string;
  stationCode?: string;
  stationName?: string;
}

export interface MeasurementTaskResult {
  taskId: string;
  deviceType: string;
  paramCode: string;
  callbackUrl: string | null;
  stationCode?: string;
  /** 实际下发到的测量适配程序地址（IPS 工位配置） */
  adapterBaseUrl: string;
  requirement: Record<string, unknown> | null;
  adapter: { acceptedAt?: string } & Record<string, unknown>;
}

export interface AdapterEndpoint {
  baseUrl: string;
  stationCode?: string;
  stationName?: string;
  source: 'workstation' | 'env-fallback';
}

export class MeasurementAdapterError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'MeasurementAdapterError';
  }
}

/** 标准测量参数（与 measurement-exe/standard-params.json 对齐） */
const DEVICE_PARAMS: Record<string, string[]> = {
  endoscope: ['snapshot', 'report', 'qualified'],
  handheld_cmm: ['inner_diameter', 'roundness', 'cylindricity', 'guide_wear', 'coaxiality'],
  digital_micrometer: ['outer_diameter', 'length', 'thickness'],
  camera: ['photo'],
  barcode: ['barcode'],
  deflection_gauge: ['span', 'deflection', 'residual_deflection'],
};

const PARAM_DEVICE: Record<string, string> = Object.fromEntries(
  Object.entries(DEVICE_PARAMS).flatMap(([device, params]) => params.map((p) => [p, device])),
);

/** 检测项名称 → 标准参数 code（按关键词，长词优先） */
const NAME_PARAM_RULES: Array<[RegExp, string]> = [
  [/残余.*挠度/, 'residual_deflection'],
  [/内窥.*(图|照片|拍摄)/, 'snapshot'],
  [/报告/, 'report'],
  [/合格|判定/, 'qualified'],
  [/条码|扫码/, 'barcode'],
  [/全貌|局部|照片|拍照/, 'photo'],
  [/径向.*跳动|跳动/, 'roundness'],
  [/导向.*磨损/, 'guide_wear'],
  [/同轴度/, 'coaxiality'],
  [/圆柱度/, 'cylindricity'],
  [/圆度/, 'roundness'],
  [/内径/, 'inner_diameter'],
  [/外径/, 'outer_diameter'],
  [/跨距/, 'span'],
  [/(^|非)挠度|变形量/, 'deflection'],
  [/长度/, 'length'],
  [/厚度|壁厚/, 'thickness'],
];

/** 量具/设备信息 → deviceType（参数 code 无法判定时兜底） */
const TOOL_DEVICE_RULES: Array<[RegExp, string]> = [
  [/内窥/, 'endoscope'],
  [/三坐标|cmm/i, 'handheld_cmm'],
  [/千分尺|气动量仪|卡尺|micrometer/i, 'digital_micrometer'],
  [/挠度/, 'deflection_gauge'],
  [/相机|拍照|camera/i, 'camera'],
  [/条码|扫码|barcode/i, 'barcode'],
];

function normalizeCode(value: unknown): string {
  return String(value ?? '').trim();
}

function inferParamCode(item: InspectionItem): string | undefined {
  const code = normalizeCode(item.item_code);
  if (PARAM_DEVICE[code]) return code;
  const name = `${item.item_name ?? ''} ${item.quality_criteria ?? ''}`;
  for (const [rule, param] of NAME_PARAM_RULES) {
    if (rule.test(name)) return param;
  }
  return undefined;
}

function inferDeviceFromToolName(name: string): string | undefined {
  for (const [rule, device] of TOOL_DEVICE_RULES) {
    if (rule.test(name)) return device;
  }
  return undefined;
}

async function inferDeviceFromTool(toolCode: string | undefined): Promise<string | undefined> {
  if (!toolCode) return undefined;
  const tool = await repo.measuringToolRepo.getByCode(toolCode).catch(() => null);
  if (!tool) return undefined;
  const connection = tool.connection_params ?? {};
  const explicit = normalizeCode((connection as Record<string, unknown>).deviceType);
  if (DEVICE_PARAMS[explicit]) return explicit;
  return inferDeviceFromToolName(
    `${tool.tool_name ?? ''} ${tool.tool_model ?? ''} ${toolCode}`,
  );
}

/** 按检测项解析 measurement-exe 的 deviceType / 标准参数 code */
export async function resolveMeasurementTarget(
  item: InspectionItem,
): Promise<{ deviceType: string; paramCode: string; reason: string }> {
  const paramCode = inferParamCode(item);
  const deviceFromParam = paramCode ? PARAM_DEVICE[paramCode] : undefined;
  const deviceFromTool = await inferDeviceFromTool(item.measure_tool_code);

  const deviceType = deviceFromParam ?? deviceFromTool;
  if (!deviceType) {
    throw new MeasurementAdapterError(
      `检测项「${item.item_name ?? item.item_code ?? ''}」无法映射到测量设备：请把 item_code 配成标准参数 code，或用 measure_tool_code 关联量具`,
      400,
      'ITEM_MAPPING_MISSING',
    );
  }
  if (!paramCode) {
    throw new MeasurementAdapterError(
      `检测项「${item.item_name ?? ''}」无法映射到标准测量参数 code：请使用 standard-params.json 里的 code（如 inner_diameter/photo/span）`,
      400,
      'PARAM_MAPPING_MISSING',
    );
  }
  if (!DEVICE_PARAMS[deviceType].includes(paramCode)) {
    throw new MeasurementAdapterError(
      `参数 ${paramCode} 不属于设备 ${deviceType}；检测项「${item.item_name ?? ''}」的设备/参数映射冲突`,
      400,
      'PARAM_DEVICE_CONFLICT',
    );
  }
  return {
    deviceType,
    paramCode,
    reason: deviceFromParam ? 'param-code' : 'tool-code',
  };
}

export function measurementCallbackUrl(reqOrigin?: string): string {
  const configured = config.measurement.callbackUrl.trim();
  if (configured) return configured;
  if (reqOrigin) return `${reqOrigin.replace(/\/$/, '')}/api/collect/measurement-exe`;
  throw new MeasurementAdapterError('缺少 BFF 回调地址（可用 MEASUREMENT_CALLBACK_URL 显式配置）', 500, 'CALLBACK_URL_UNKNOWN');
}

async function adapterFetch<T>(
  baseUrl: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${baseUrl.replace(/\/$/, '')}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.measurement.timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { message: text };
    }
    if (!res.ok) {
      const code = normalizeCode(json.code) || `HTTP_${res.status}`;
      const message = normalizeCode(json.message) || `测量适配程序返回 HTTP ${res.status}`;
      throw new MeasurementAdapterError(message, res.status, code);
    }
    return json as T;
  } catch (e) {
    if (e instanceof MeasurementAdapterError) throw e;
    if ((e as Error).name === 'AbortError') {
      throw new MeasurementAdapterError(
        `连接测量适配程序超时（${url}）：请确认工位测量程序已启动`,
        504,
        'ADAPTER_TIMEOUT',
      );
    }
    throw new MeasurementAdapterError(
      `连接测量适配程序失败（${url}）：${(e as Error).message}`,
      502,
      'ADAPTER_UNREACHABLE',
    );
  } finally {
    clearTimeout(timer);
  }
}

function normalizeAdapterHost(host: string | undefined): string {
  const value = normalizeCode(host);
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value.replace(/\/$/, '');
  return `http://${value}`;
}

/**
 * 解析工位对应的测量适配程序地址。
 *
 * IPS 的 Workstation 上维护 measurementHost + measurementPort（端口默认 3133），
 * 本函数按「请求指定的工位 → 工卡所属工位 → 环境变量兜底」顺序解析。
 */
export async function resolveAdapterEndpoint(options: {
  stationCode?: string;
  cardWorkstationId?: string;
}): Promise<AdapterEndpoint> {
  let station = null;
  if (options.stationCode) {
    station = await repo.workstationRepo.getByCode(options.stationCode).catch(() => null);
    if (!station) {
      throw new MeasurementAdapterError(`工位 ${options.stationCode} 不存在`, 404, 'WORKSTATION_NOT_FOUND');
    }
  } else if (options.cardWorkstationId) {
    station = await repo.workstationRepo.getById(options.cardWorkstationId).catch(() => null);
  }

  if (station) {
    const host = normalizeAdapterHost(station.measurement_host);
    if (host) {
      const port = station.measurement_port || 3133;
      return {
        baseUrl: `${host}:${port}`,
        stationCode: station.station_code,
        stationName: station.station_name,
        source: 'workstation',
      };
    }
    throw new MeasurementAdapterError(
      `工位 ${station.station_code} 未配置测量适配程序地址：请在「工位配置」填写测量程序 IP/端口`,
      400,
      'MEASUREMENT_ADDRESS_MISSING',
    );
  }

  if (config.measurement.baseUrl) {
    return { baseUrl: config.measurement.baseUrl, source: 'env-fallback' };
  }
  throw new MeasurementAdapterError(
    '工卡没有所属工位，且 BFF 未配置 MEASUREMENT_EXE_URL 兜底地址',
    400,
    'MEASUREMENT_ADDRESS_MISSING',
  );
}

export async function getAdapterHealth(baseUrl: string): Promise<Record<string, unknown>> {
  return adapterFetch<Record<string, unknown>>(baseUrl, '/api/measurement/health');
}

export async function getAdapterCallback(baseUrl: string): Promise<Record<string, unknown>> {
  return adapterFetch<Record<string, unknown>>(baseUrl, '/api/measurement/callback');
}

export async function registerAdapterCallback(
  baseUrl: string,
  callbackUrl: string,
): Promise<Record<string, unknown>> {
  return adapterFetch<Record<string, unknown>>(baseUrl, '/api/measurement/callback', {
    method: 'PUT',
    body: JSON.stringify({ callbackUrl }),
  });
}

/** 组装 requirement（只放有值的字段，适配程序原样回传） */
function buildRequirement(item: InspectionItem): Record<string, unknown> | null {
  const requirement: Record<string, unknown> = {};
  if (item.nominal_value != null) requirement.nominal = item.nominal_value;
  if (item.upper_tolerance != null) requirement.upper = item.upper_tolerance;
  if (item.lower_tolerance != null) requirement.lower = item.lower_tolerance;
  const note = item.quality_criteria || item.inspection_method || undefined;
  if (note) requirement.note = note;
  if (item.unit) requirement.unit = item.unit;
  return Object.keys(requirement).length > 0 ? requirement : null;
}

async function listCardItems(cardId: string): Promise<InspectionItem[]> {
  const items = await repo.inspectionItemRepo.listByWorkCard(cardId);
  return items.items;
}

/**
 * 测量面板「零件」的显示文本：零件名称 - 零件型号，例如 `机轮组件 - WH-3200`。
 * 不带 OPWeb 分节标题里的 `#n、` 序号，也不显示零件编码。
 */
function buildPartLabel(item: InspectionItem, parts: WorkCardPart[]): string | undefined {
  const partCode = normalizeCode(item.part_code);
  if (!partCode) return undefined;
  const part = parts.find((row) => normalizeCode(row.part_code) === partCode);
  const name = normalizeCode(part?.part_name) || partCode;
  const model = normalizeCode(part?.model);
  return `${name}${model ? ` - ${model}` : ''}`;
}

/** 创建一笔测量任务并提交给 measurement-exe（适配程序异步回调结果） */
export async function dispatchMeasurementTask(
  input: MeasurementTaskInput,
  reqOrigin: string,
): Promise<MeasurementTaskResult> {
  const workCardId = normalizeCode(input.workCardId);
  const itemCode = normalizeCode(input.itemCode);
  if (!workCardId) throw new MeasurementAdapterError('缺少 work_card_id', 400, 'WORK_CARD_REQUIRED');
  if (!itemCode) throw new MeasurementAdapterError('缺少 item_code', 400, 'ITEM_CODE_REQUIRED');

  const card: WorkCard | null = await repo.workCardRepo.get(workCardId);
  if (!card) throw new MeasurementAdapterError('工卡不存在', 404, 'WORK_CARD_NOT_FOUND');
  const [cardItems, partRows] = await Promise.all([
    listCardItems(workCardId),
    repo.workCardPartRepo
      .listByCard(workCardId)
      .then((result) => result.items)
      .catch(() => [] as WorkCardPart[]),
  ]);
  const item = cardItems.find((row) => normalizeCode(row.item_code) === itemCode);
  if (!item) {
    throw new MeasurementAdapterError(
      `工卡 ${card.card_code} 下没有检测项 ${itemCode}`,
      404,
      'INSPECTION_ITEM_NOT_FOUND',
    );
  }

  // 工位 → 测量适配程序地址来自 IPS Workstation 配置（measurementHost/measurementPort）
  const endpoint = await resolveAdapterEndpoint({
    stationCode: input.stationCode,
    cardWorkstationId: card.current_station_id,
  });
  const target = await resolveMeasurementTarget(item);
  const callbackUrl = measurementCallbackUrl(reqOrigin);
  const taskId = randomUUID();
  const requirement = buildRequirement(item);
  const partLabel = buildPartLabel(item, partRows);
  const context: Record<string, unknown> = {
    // 回调写检测记录必须靠 workCardId 找到工卡（measurement-exe 原样回传 context）
    workCardId: workCardId,
    bizObject: item.item_name ?? itemCode,
    bizRef: itemCode,
    ...(partLabel ? { part: partLabel } : {}),
    ...(card.card_code ? { workCard: card.card_code } : {}),
    ...(endpoint.stationName ? { location: endpoint.stationName } : {}),
    ...(endpoint.stationCode ? { stationCode: endpoint.stationCode } : {}),
  };
  const payload = {
    taskId,
    deviceType: target.deviceType,
    params: [{ code: target.paramCode, ...(requirement ? { requirement } : {}) }],
    context,
  };

  // 每台工位机的适配程序各自保存回调地址；下发前确保回调指向当前 BFF
  await registerAdapterCallback(endpoint.baseUrl, callbackUrl);
  const accepted = await adapterFetch<Record<string, unknown>>(endpoint.baseUrl, '/api/measurement/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  return {
    taskId,
    deviceType: target.deviceType,
    paramCode: target.paramCode,
    callbackUrl,
    stationCode: endpoint.stationCode,
    adapterBaseUrl: endpoint.baseUrl,
    requirement,
    adapter: accepted,
  };
}
