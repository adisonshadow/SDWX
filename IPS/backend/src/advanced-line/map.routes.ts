/**
 * 产线地图（排产可视化 → 产线地图，`/viz/map`）
 *
 * GET /api/ips/overview/map
 * 一次返回「故检修理线」当前实况：工位 + 在制工卡 + 开路呼叫 + 未闭环预警 + KPI。
 *
 * - 范围只含故检修理线相关区站：粗洗/分拣/故检/修理/收发 + 试验/线边库/异常；
 *   分解、装配等其它线暂不纳入（后端直接过滤，前端也不展示）。
 * - 屏幕每 15 秒刷新一次，这里缓存 10 秒。
 */
import { Router } from 'express';
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { authenticate } from '../middleware/auth.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import { ok, handleError } from '../lib/response.js';

type Row = Record<string, unknown>;

export const mapRouter = Router();
mapRouter.use(authenticate);

const ACTIVE_CARD_SET = new Set([
  'PENDING_ACCEPT',
  'PENDING_REPAIR',
  'REPAIRING',
  'KIT_SUSPENDED',
  'LOAD_SUSPENDED',
]);
const OPEN_CALL_SET = new Set(['sent', 'accepted']);

/** 故检修理线纳入的区站顺序（分解/装配等其它线不纳入） */
const ZONE_ORDER = ['WASH', 'SORTING', 'INSPECTION', 'REPAIR', 'RECEIVE_SEND', 'TEST', 'STORAGE', 'EXCEPTION'];
const ZONE_LABEL: Record<string, string> = {
  WASH: '粗洗区',
  SORTING: '分拣区',
  INSPECTION: '故检区',
  REPAIR: '修理区',
  RECEIVE_SEND: '收发区',
  TEST: '试验区',
  STORAGE: '线边库',
  EXCEPTION: '异常处理区',
};
const EXCLUDED_ZONES = new Set(['ASSEMBLY', 'DISASSEMBLY']);

const CARD_STATUS_LABEL: Record<string, string> = {
  PENDING_EFFECTIVE: '待生效',
  PENDING_ACCEPT: '待接受',
  PENDING_REPAIR: '待修理',
  REPAIRING: '修理中',
  KIT_SUSPENDED: '齐套挂起',
  LOAD_SUSPENDED: '负荷挂起',
  REPAIR_DONE: '修理结束',
  CANCELLED: '已取消',
};

const ALERT_LEVEL_LABEL: Record<string, string> = {
  URGENT: '紧急',
  HIGH: '高',
  NORMAL: '中',
  LOW: '低',
};

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function localDateKey(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayKey(): string {
  return localDateKey(new Date().toISOString()) as string;
}

interface StationCard {
  id: string;
  no: string;
  status: string;
  statusLabel: string;
  orderNo: string;
  productModel: string;
  hours: number;
  priority: string;
}

interface StationRow {
  id: string;
  no: string;
  name: string;
  zone: string;
  zoneLabel: string;
  areaType: string;
  stationType: string;
  enabled: boolean;
  wip: number;
  calls: number;
  cards: StationCard[];
}

interface ZoneRow {
  key: string;
  label: string;
  stationCount: number;
  wip: number;
  calls: number;
  stations: StationRow[];
}

interface MapOverview {
  generatedAt: string;
  today: string;
  kpis: Array<{ code: string; label: string; value: number; planned?: number; unit?: string; sub: string }>;
  zones: ZoneRow[];
  calls: Array<{
    id: string;
    stationNo: string;
    stationName: string;
    typeName: string;
    status: string;
    waitingMin: number;
    content: string;
  }>;
  alerts: Array<{ code: string; level: string; type: string; content: string; at: string | null }>;
}

const CACHE_TTL_MS = 10_000;
let cache: { at: number; data: MapOverview } | null = null;

async function buildMapOverview(): Promise<MapOverview> {
  const [stations, cards, tasks, orders, products, calls, alerts, callTypes] = await Promise.all([
    eadafClient.findAll<Row>(EADAF_ROUTES.workstation).catch(() => ({ items: [] as Row[] })),
    repo.workCardRepo.listAll().catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workCardTask).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workshopOrder).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.product).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.notificationLog).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.alertRecord).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.callType).catch(() => ({ items: [] as Row[] })),
  ]);

  const productById = new Map(products.items.map((p) => [str(p.id), p]));
  const orderById = new Map(orders.items.map((o) => [str(o.id), o]));
  const callTypeByCode = new Map(callTypes.items.map((t) => [str(t.typeCode), t]));
  const stationById = new Map(stations.items.map((s) => [str(s.id), s]));
  const taskByCard = new Map(
    tasks.items.filter((task) => task.workCardId).map((task) => [str(task.workCardId), task]),
  );

  const orderNoOf = (card: Row) => {
    const order = orderById.get(str(card.workshopOrderId));
    return str(order?.workshopOrderNo) || str(order?.bizNo) || '—';
  };
  const productModelOf = (card: Row) => {
    const order = orderById.get(str(card.workshopOrderId));
    const product = productById.get(str(order?.productId));
    return str(product?.model) || str(product?.productNo) || '—';
  };

  const today = todayKey();
  const cardStats: Record<string, number> = {};
  let activeCards = 0;
  let doneToday = 0;
  let plannedToday = 0;
  const stationCards = new Map<string, StationCard[]>();

  for (const rawCard of cards.items) {
    const card = rawCard as unknown as Row;
    const status = str(card.status) || 'UNKNOWN';
    cardStats[status] = (cardStats[status] ?? 0) + 1;
    if (status === 'REPAIR_DONE' && localDateKey(card.repairFinishedAt) === today) doneToday += 1;

    // 今日计划：排产任务/工卡的计划日期是今天的工卡（取消的不算）
    const task = taskByCard.get(str(card.id));
    const plannedDate = localDateKey(task?.plannedDate ?? card.plannedDate);
    if (plannedDate === today && status !== 'CANCELLED') plannedToday += 1;

    if (!ACTIVE_CARD_SET.has(status)) continue;
    const stationId = str(card.workstationId);
    if (!stationId) continue;
    activeCards += 1;
    const list = stationCards.get(stationId) ?? [];
    list.push({
      id: str(card.id),
      no: str(card.workCardNo) || str(card.id).slice(0, 8),
      status,
      statusLabel: CARD_STATUS_LABEL[status] ?? status,
      orderNo: orderNoOf(card),
      productModel: productModelOf(card),
      hours: num(card.selectedHours) || num(card.standardHours),
      priority: str(card.priority),
    });
    stationCards.set(stationId, list);
  }

  // 呼叫：按工位聚合
  let sent = 0;
  let accepted = 0;
  const openCalls: MapOverview['calls'] = [];
  const callCountByStation = new Map<string, number>();
  for (const row of calls.items) {
    const status = str(row.status);
    if (status === 'sent') sent += 1;
    else if (status === 'accepted') accepted += 1;
    if (!OPEN_CALL_SET.has(status)) continue;
    const station = stationById.get(str(row.workstationId));
    const stationId = str(row.workstationId);
    callCountByStation.set(stationId, (callCountByStation.get(stationId) ?? 0) + 1);
    const typeCode = str(row.callType);
    const at = str(row.callTime) || str(row.created_at) || null;
    openCalls.push({
      id: str(row.id),
      stationNo: str(station?.stationNo) || '—',
      stationName: str(station?.name) || '',
      typeName: str(callTypeByCode.get(typeCode)?.typeName) || typeCode || '呼叫',
      status,
      waitingMin: at ? Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60000)) : 0,
      content: str(row.callContent),
    });
  }
  openCalls.sort((a, b) => (a.status === b.status ? b.waitingMin - a.waitingMin : a.status === 'sent' ? -1 : 1));

  // 预警（未闭环）
  const openAlerts: MapOverview['alerts'] = [];
  for (const row of alerts.items) {
    if (row.is_resolved === true || row.isResolved === true) continue;
    const level = str(row.alert_level).toUpperCase();
    openAlerts.push({
      code: str(row.alert_code) || str(row.id).slice(0, 8),
      level: ALERT_LEVEL_LABEL[level] ?? (level || '—'),
      type: str(row.alert_type),
      content: str(row.alert_content) || '未闭环预警',
      at: str(row.alert_time) || str(row.created_at) || null,
    });
  }
  openAlerts.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));

  // 工位行（过滤掉分解/装配等不纳入的线）
  const stationRows: StationRow[] = [];
  for (const station of stations.items) {
    const zone = str(station.lineZone) || str(station.areaType) || 'OTHER';
    if (EXCLUDED_ZONES.has(zone)) continue;
    const id = str(station.id);
    const stationCardList = stationCards.get(id) ?? [];
    stationRows.push({
      id,
      no: str(station.stationNo),
      name: str(station.name) || str(station.stationNo),
      zone,
      zoneLabel: ZONE_LABEL[zone] ?? zone,
      areaType: str(station.areaType),
      stationType: str(station.stationType),
      enabled: station.enabled !== false,
      wip: stationCardList.length,
      calls: callCountByStation.get(id) ?? 0,
      cards: stationCardList.sort((a, b) => b.hours - a.hours),
    });
  }

  const zones: ZoneRow[] = [];
  for (const key of ZONE_ORDER) {
    const list = stationRows.filter((s) => s.zone === key);
    if (!list.length) continue;
    zones.push({
      key,
      label: ZONE_LABEL[key] ?? key,
      stationCount: list.length,
      wip: list.reduce((sum, s) => sum + s.wip, 0),
      calls: list.reduce((sum, s) => sum + s.calls, 0),
      stations: list,
    });
  }

  const doneRate = plannedToday
    ? Math.round((doneToday / plannedToday) * 1000) / 10
    : 0;

  const kpis: MapOverview['kpis'] = [
    {
      code: 'wip_cards',
      label: '在制工卡',
      value: activeCards,
      unit: '张',
      sub: `待接受 ${cardStats.PENDING_ACCEPT ?? 0} · 待修理 ${cardStats.PENDING_REPAIR ?? 0}`,
    },
    {
      code: 'repairing',
      label: '修理中',
      value: cardStats.REPAIRING ?? 0,
      unit: '张',
      sub: '正在工位执行',
    },
    {
      code: 'suspended',
      label: '挂起工卡',
      value: (cardStats.KIT_SUSPENDED ?? 0) + (cardStats.LOAD_SUSPENDED ?? 0),
      unit: '张',
      sub: `齐套 ${cardStats.KIT_SUSPENDED ?? 0} · 负荷 ${cardStats.LOAD_SUSPENDED ?? 0}`,
    },
    {
      code: 'done_today',
      label: '今日完工',
      value: doneToday,
      planned: plannedToday,
      unit: '张',
      sub: `完成率 ${doneRate}% · 累计完工 ${cardStats.REPAIR_DONE ?? 0} 张`,
    },
    {
      code: 'open_issues',
      label: '未闭环异常',
      value: openCalls.length + openAlerts.length,
      unit: '条',
      sub: `呼叫 ${openCalls.length} · 预警 ${openAlerts.length}`,
    },
    {
      code: 'stations',
      label: '在用工位',
      value: stationRows.filter((s) => s.enabled).length,
      unit: '个',
      sub: `占用 ${stationRows.filter((s) => s.wip > 0).length} · 空闲 ${stationRows.filter((s) => s.enabled && s.wip === 0).length}`,
    },
  ];

  return {
    generatedAt: new Date().toISOString(),
    today,
    kpis,
    zones,
    calls: openCalls,
    alerts: openAlerts,
  };
}

mapRouter.get('/overview/map', async (_req, res) => {
  try {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) return ok(res, cache.data);
    const data = await buildMapOverview();
    cache = { at: Date.now(), data };
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});
