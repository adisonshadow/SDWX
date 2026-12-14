/**
 * 生产大屏（高级产线业务 → 生产大屏）
 *
 * GET /api/ips/screen/overview
 * 一次返回大屏所需的全部指标：令号/工卡/完工趋势/工位负荷/质量/齐套/呼叫/预警。
 *
 * - 数据全部来自 IPS 域业务实体（EADAF）。
 * - 屏幕每 30 秒刷新一次，这里再缓存 10 秒，避免多块屏同时刷新时把 EADAF 打满。
 * - 趋势/负荷按「最近有数据的日期」取窗口（演示数据不是当天时也能看出走势），
 *   并在返回值里带上 anchorDate 供前端标注。
 */
import { Router } from 'express';
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { authenticate } from '../middleware/auth.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import { ok, handleError } from '../lib/response.js';

type Row = Record<string, unknown>;

export const screenRouter = Router();
screenRouter.use(authenticate);

/** 在制工卡状态：已生效、尚未完工（不含待生效/已取消） */
const ACTIVE_CARD_STATUS = [
  'PENDING_ACCEPT',
  'PENDING_REPAIR',
  'REPAIRING',
  'KIT_SUSPENDED',
  'LOAD_SUSPENDED',
] as const;
const ACTIVE_CARD_SET = new Set<string>(ACTIVE_CARD_STATUS);
const ACTIVE_ORDER_SET = new Set(['RELEASED', 'IN_PROGRESS']);
const OPEN_CALL_SET = new Set(['sent', 'accepted']);

const CACHE_TTL_MS = 10_000;
let cache: { at: number; data: ScreenOverview } | null = null;

interface ScreenOverview {
  generatedAt: string;
  kpis: Array<{ code: string; label: string; value: number; planned?: number; unit?: string; sub: string }>;
  orders: {
    stats: Record<string, number>;
    total: number;
    active: Array<{
      no: string;
      product: string;
      status: string;
      cards: number;
      done: number;
      planEnd: string | null;
    }>;
  };
  cards: {
    stats: Record<string, number>;
    total: number;
    active: number;
    done: number;
  };
  trend: {
    anchorDate: string;
    days: Array<{ label: string; date: string; value: number }>;
    total: number;
  };
  zones: Array<{ zone: string; count: number }>;
  stations: Array<{ no: string; name: string; zone: string; cards: number; hours: number }>;
  calls: {
    open: Array<{
      id: string;
      station: string;
      type: string;
      typeName: string;
      lightColor: string | null;
      status: string;
      waitingMin: number;
      content: string;
      at: string | null;
    }>;
    stats: { sent: number; accepted: number; completed: number; total: number };
  };
  alerts: {
    open: Array<{ code: string; level: string; type: string; content: string; at: string | null }>;
    stats: { unresolved: number; total: number };
  };
  quality: { total: number; pass: number; fail: number; pending: number; fpy: number };
  kit: {
    total: number;
    satisfied: number;
    rate: number;
    unsatisfied: Array<{ card: string; dimension: string; dimensionLabel: string }>;
  };
  parts: { total: number; processing: number; done: number; scrapped: number };
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 本地日期 YYYY-MM-DD（服务端时区即车间时区） */
function localDateKey(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayKey(): string {
  return localDateKey(new Date().toISOString()) as string;
}

function shiftDate(key: string, deltaDays: number): string {
  const d = new Date(`${key}T00:00:00`);
  d.setDate(d.getDate() + deltaDays);
  return localDateKey(d.toISOString()) as string;
}

function dayLabel(key: string): string {
  return key.slice(5);
}

function percent(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

const DIMENSION_LABEL: Record<string, string> = {
  PERSONNEL: '人员',
  EQUIPMENT: '设备',
  MATERIAL: '物料',
};

const ALERT_LEVEL_LABEL: Record<string, string> = {
  URGENT: '紧急',
  HIGH: '高',
  NORMAL: '中',
  LOW: '低',
};

export async function buildOverview(): Promise<ScreenOverview> {
  const [
    cards,
    tasks,
    orders,
    products,
    stations,
    kits,
    records,
    calls,
    alerts,
    callTypes,
    parts,
  ] = await Promise.all([
    repo.workCardRepo.listAll().catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workCardTask).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workshopOrder).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.product).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workstation).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workCardKitRequirement).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.inspectionRecord).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.notificationLog).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.alertRecord).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.callType).catch(() => ({ items: [] as Row[] })),
    eadafClient.findAll<Row>(EADAF_ROUTES.workCardPart).catch(() => ({ items: [] as Row[] })),
  ]);

  const productById = new Map(products.items.map((p) => [str(p.id), p]));
  const stationById = new Map(stations.items.map((s) => [str(s.id), s]));
  const callTypeByCode = new Map(callTypes.items.map((t) => [str(t.typeCode), t]));
  const cardNoById = new Map(cards.items.map((c) => [str(c.id), str(c.workCardNo)]));
  const taskByCard = new Map(
    tasks.items.filter((task) => task.workCardId).map((task) => [str(task.workCardId), task]),
  );

  // ---------- 工卡 ----------
  const today = todayKey();
  const cardStats: Record<string, number> = {};
  const zoneCount: Record<string, number> = {};
  const stationLoad = new Map<string, { cards: number; hours: number }>();
  let activeCards = 0;
  let doneCards = 0;
  let doneToday = 0;
  let plannedToday = 0;
  const doneByDate = new Map<string, number>();

  for (const card of cards.items) {
    const status = str(card.status) || 'UNKNOWN';
    cardStats[status] = (cardStats[status] ?? 0) + 1;
    if (status === 'REPAIR_DONE') {
      doneCards += 1;
      const key =
        localDateKey(card.repairFinishedAt) ??
        localDateKey((card as unknown as Row).updated_at);
      if (key) {
        doneByDate.set(key, (doneByDate.get(key) ?? 0) + 1);
        if (key === today) doneToday += 1;
      }
    }

    // 今日计划：排产任务/工卡计划日期是今天的工卡（取消的不算）
    const task = taskByCard.get(str(card.id));
    const plannedDate = localDateKey(task?.plannedDate ?? (card as unknown as Row).plannedDate);
    if (plannedDate === today && status !== 'CANCELLED') plannedToday += 1;

    if (!ACTIVE_CARD_SET.has(status)) continue;
    activeCards += 1;
    const station = stationById.get(str(card.workstationId));
    const zone = str(station?.lineZone) || str(station?.areaType) || 'OTHER';
    zoneCount[zone] = (zoneCount[zone] ?? 0) + 1;
    const stationNo = str(station?.stationNo) || '未派工位';
    const bucket = stationLoad.get(stationNo) ?? { cards: 0, hours: 0 };
    bucket.cards += 1;
    bucket.hours += num(card.selectedHours) || num(card.standardHours);
    stationLoad.set(stationNo, bucket);
  }

  // ---------- 令号 ----------
  const orderStats: Record<string, number> = {};
  const orderCards = new Map<string, { total: number; done: number }>();
  for (const card of cards.items) {
    const key = str(card.workshopOrderId);
    const bucket = orderCards.get(key) ?? { total: 0, done: 0 };
    bucket.total += 1;
    if (str(card.status) === 'REPAIR_DONE') bucket.done += 1;
    orderCards.set(key, bucket);
  }
  const activeOrders = [] as ScreenOverview['orders']['active'];
  for (const order of orders.items) {
    const status = str(order.status) || 'UNKNOWN';
    orderStats[status] = (orderStats[status] ?? 0) + 1;
    if (!ACTIVE_ORDER_SET.has(status)) continue;
    const product = productById.get(str(order.productId));
    const counts = orderCards.get(str(order.id)) ?? { total: 0, done: 0 };
    activeOrders.push({
      no: str(order.workshopOrderNo) || str(order.bizNo) || str(order.id).slice(0, 8),
      product: str(product?.model) || str(product?.productNo) || str(product?.name) || '—',
      status,
      cards: counts.total,
      done: counts.done,
      planEnd: localDateKey(order.planEndDate),
    });
  }
  activeOrders.sort((a, b) => (a.planEnd ?? '9999').localeCompare(b.planEnd ?? '9999'));

  // ---------- 完工趋势：以最近有完工的日期为锚点，往前 7 天 ----------
  const anchorDate =
    [...doneByDate.keys()].sort().pop() ?? todayKey();
  const days: ScreenOverview['trend']['days'] = [];
  let trendTotal = 0;
  for (let i = 6; i >= 0; i -= 1) {
    const key = shiftDate(anchorDate, -i);
    const value = doneByDate.get(key) ?? 0;
    trendTotal += value;
    days.push({ label: dayLabel(key), date: key, value });
  }

  // ---------- 质量 ----------
  const quality = { total: 0, pass: 0, fail: 0, pending: 0, fpy: 0 };
  for (const row of records.items) {
    quality.total += 1;
    const result = str(row.result).toUpperCase();
    if (result === 'PASS') quality.pass += 1;
    else if (result === 'FAIL') quality.fail += 1;
    else quality.pending += 1;
  }
  quality.fpy = percent(quality.pass, quality.pass + quality.fail);

  // ---------- 齐套 ----------
  let kitSatisfied = 0;
  const kitUnsatisfied: ScreenOverview['kit']['unsatisfied'] = [];
  for (const row of kits.items) {
    if (row.satisfied === true) {
      kitSatisfied += 1;
      continue;
    }
    const dimension = str(row.dimension) || 'MATERIAL';
    kitUnsatisfied.push({
      card: cardNoById.get(str(row.workCardId)) ?? '—',
      dimension,
      dimensionLabel: DIMENSION_LABEL[dimension] ?? dimension,
    });
  }
  const kitTotal = kits.items.length;

  // ---------- 呼叫 ----------
  let sent = 0;
  let accepted = 0;
  let completed = 0;
  const openCalls: ScreenOverview['calls']['open'] = [];
  for (const row of calls.items) {
    const status = str(row.status);
    if (status === 'sent') sent += 1;
    else if (status === 'accepted') accepted += 1;
    else if (status === 'completed') completed += 1;
    if (!OPEN_CALL_SET.has(status)) continue;
    const station = stationById.get(str(row.workstationId));
    const typeCode = str(row.callType);
    const typeDef = callTypeByCode.get(typeCode);
    const at = str(row.callTime) || str(row.created_at) || null;
    const waitingMin = at
      ? Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60000))
      : 0;
    openCalls.push({
      id: str(row.id),
      station: str(station?.stationNo) || '—',
      type: typeCode,
      typeName: str(typeDef?.typeName) || typeCode || '呼叫',
      lightColor: (str(typeDef?.lightColor) || null) as string | null,
      status,
      waitingMin,
      content: str(row.callContent),
      at,
    });
  }
  openCalls.sort((a, b) => {
    const priority = (x: ScreenOverview['calls']['open'][number]) =>
      x.status === 'sent' ? 0 : 1;
    return priority(a) - priority(b) || b.waitingMin - a.waitingMin;
  });

  // ---------- 预警 ----------
  const openAlerts: ScreenOverview['alerts']['open'] = [];
  for (const row of alerts.items) {
    // 平台列名是 is_resolved（snake_case），部分消费方映射成 isResolved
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
  const unresolvedAlerts = openAlerts.length;

  // ---------- 工位负荷 ----------
  const stationRows: ScreenOverview['stations'] = [];
  for (const station of stations.items) {
    if (station.enabled === false) continue;
    const no = str(station.stationNo);
    const load = stationLoad.get(no) ?? { cards: 0, hours: 0 };
    stationRows.push({
      no,
      name: str(station.name) || no,
      zone: str(station.lineZone) || str(station.areaType) || 'OTHER',
      cards: load.cards,
      hours: Math.round(load.hours * 10) / 10,
    });
  }
  stationRows.sort((a, b) => b.cards - a.cards || b.hours - a.hours);
  // 未派工位单独占一行，便于发现漏派
  const unassigned = stationLoad.get('未派工位');
  if (unassigned?.cards) {
    stationRows.push({
      no: '未派工位',
      name: '未派工位',
      zone: 'OTHER',
      cards: unassigned.cards,
      hours: Math.round(unassigned.hours * 10) / 10,
    });
  }

  // ---------- 零件 ----------
  const partsStats = { total: parts.items.length, processing: 0, done: 0, scrapped: 0 };
  for (const row of parts.items) {
    const status = str(row.status).toLowerCase();
    if (status === 'processing' || status === 'pending') partsStats.processing += 1;
    else if (status === 'completed' || status === 'repaired' || status === 'done') partsStats.done += 1;
    else if (status === 'scrapped') partsStats.scrapped += 1;
  }

  const kitRate = percent(kitSatisfied, kitTotal);

  return {
    generatedAt: new Date().toISOString(),
    kpis: [
      {
        code: 'wip_orders',
        label: '在制令号',
        value: activeOrders.length,
        unit: '单',
        sub: `已投产 ${orderStats.RELEASED ?? 0} · 生产中 ${orderStats.IN_PROGRESS ?? 0} · 已完成 ${orderStats.COMPLETED ?? 0}`,
      },
      {
        code: 'wip_cards',
        label: '在制工卡',
        value: activeCards,
        unit: '张',
        sub: `待接受 ${cardStats.PENDING_ACCEPT ?? 0} · 修理中 ${cardStats.REPAIRING ?? 0} · 挂起 ${(cardStats.KIT_SUSPENDED ?? 0) + (cardStats.LOAD_SUSPENDED ?? 0)}`,
      },
      {
        code: 'done_cards',
        label: '今日完工',
        value: doneToday,
        planned: plannedToday,
        unit: '张',
        sub: `完成率 ${plannedToday ? Math.round((doneToday / plannedToday) * 1000) / 10 : 0}% · 累计完工 ${doneCards} 张`,
      },
      {
        code: 'fpy',
        label: '一次合格率',
        value: quality.fpy,
        unit: '%',
        sub: `合格 ${quality.pass} · 不合格 ${quality.fail} · 待检 ${quality.pending}`,
      },
      {
        code: 'kit_rate',
        label: '齐套率',
        value: kitRate,
        unit: '%',
        sub: `齐套 ${kitSatisfied} / 需求 ${kitTotal}`,
      },
      {
        code: 'open_issues',
        label: '未闭环异常',
        value: openCalls.length + unresolvedAlerts,
        unit: '条',
        sub: `呼叫 ${openCalls.length} · 预警 ${unresolvedAlerts}`,
      },
    ],
    orders: {
      stats: orderStats,
      total: orders.items.length,
      active: activeOrders,
    },
    cards: {
      stats: cardStats,
      total: cards.items.length,
      active: activeCards,
      done: doneCards,
    },
    trend: { anchorDate, days, total: trendTotal },
    zones: Object.entries(zoneCount)
      .map(([zone, count]) => ({ zone, count }))
      .sort((a, b) => b.count - a.count),
    stations: stationRows,
    calls: {
      open: openCalls,
      stats: { sent, accepted, completed, total: calls.items.length },
    },
    alerts: {
      open: openAlerts,
      stats: { unresolved: unresolvedAlerts, total: alerts.items.length },
    },
    quality,
    kit: {
      total: kitTotal,
      satisfied: kitSatisfied,
      rate: kitRate,
      unsatisfied: kitUnsatisfied,
    },
    parts: partsStats,
  };
}

screenRouter.get('/screen/overview', async (_req, res) => {
  try {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
      return ok(res, cache.data);
    }
    const data = await buildOverview();
    cache = { at: Date.now(), data };
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});
