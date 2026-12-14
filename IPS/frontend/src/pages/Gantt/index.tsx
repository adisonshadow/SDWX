/**
 * 令号甘特图（排产可视化）
 *
 * 形态：按「天 × 上午/下午」半天格子展示；工卡占格，不画浮动小条。
 * - 不用先选令号：按「今天 − 回看天数（通用设置）」开窗，历史已完成/取消的自动带入；
 * - 工卡优先按 WorkCardPlanSlot（真实排产时段）渲染；无时段的卡（如非例行插单）按 plannedDate+工时兜底估算；
 *   待生效（PENDING_EFFECTIVE）占位不画成已排；
 * - 周六/周日按排产规则、通用设置里的节假日整列置灰；今天整列红色标记并自动聚焦；
 * - 左侧只显示卡号 + 状态色条，悬停看详情（名称/令号/状态/工位/计划/前置）。
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import dayjs, { type Dayjs } from 'dayjs';
import { PageContainer } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Drawer,
  Empty,
  List,
  Segmented,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  LinkOutlined,
  ReloadOutlined,
  ScheduleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import type { GanttCardRow, GanttOverview } from '@/services/gantt';
import { getGanttOverview } from '@/services/gantt';
import { runEngine, type EngineStatus } from '@/services/engine';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';
import {
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  type AppSettings,
  type WeekendWorkPeriod,
} from '@/services/appSettings';
import { useIpsWebSocket } from '@/hooks/useIpsWebSocket';
import { WS_EVENTS } from '@fmms/shared/ips';
import './index.scss';

const { Text } = Typography;

type Density = 'large' | 'medium' | 'small';
type HalfDay = 'AM' | 'PM';

const LEFT_WIDTH = 220;
/** 缩放档位：每半天格宽度（px） */
const HALF_WIDTH: Record<Density, number> = { large: 50, medium: 32, small: 20 };
const HALF_HOURS = 4;
const MAX_SLOTS_PER_CARD = 40;
const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const STATUS_COLOR: Record<string, string> = {
  PENDING_EFFECTIVE: '#8c8c8c',
  PENDING_ACCEPT: '#faad14',
  PENDING_REPAIR: '#1677ff',
  REPAIRING: '#1677ff',
  KIT_SUSPENDED: '#ff4d4f',
  LOAD_SUSPENDED: '#ff4d4f',
  REPAIR_DONE: '#52c41a',
  CANCELLED: '#bfbfbf',
};

const STATUS_LABEL: Record<string, string> = {
  PENDING_EFFECTIVE: '待生效',
  PENDING_ACCEPT: '待接受',
  PENDING_REPAIR: '待修理',
  REPAIRING: '修理中',
  KIT_SUSPENDED: '齐套挂起',
  LOAD_SUSPENDED: '负荷挂起',
  REPAIR_DONE: '修理结束',
  CANCELLED: '已取消',
};

const ORDER_STATUS_LABEL: Record<string, string> = {
  CREATED: '已创建',
  RELEASED: '已投产',
  IN_PROGRESS: '生产中',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

const FINISHED_CARD_STATUS = new Set(['REPAIR_DONE', 'CANCELLED']);
const FINISHED_ORDER_STATUS = new Set(['COMPLETED', 'CANCELLED']);

interface GanttRow {
  card: GanttCardRow;
  startHalf: HalfDay;
  slotKeys: string[];
  predCount: number;
}

const slotKey = (day: Dayjs, half: HalfDay) => `${day.format('YYYY-MM-DD')}|${half}`;

/** 某周六/周日是否落在「后续加班时段」内且对应星期被勾选（节假日由 isRestDay 优先判断） */
function isWeekendWorkdayInPeriods(
  ymd: string,
  dow: number,
  periods: WeekendWorkPeriod[],
): boolean {
  for (const period of periods) {
    if (dow === 6 && !period.saturday) continue;
    if (dow === 0 && !period.sunday) continue;
    if (ymd < period.startDate) continue;
    if (period.endDate && ymd > period.endDate) continue;
    return true;
  }
  return false;
}

export default function GanttPage() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const pastDays = settings.ganttPastDays;

  const [overview, setOverview] = useState<GanttOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [density, setDensity] = useState<Density>('large');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [onlyUnfinished, setOnlyUnfinished] = useState(false);
  const [showDag, setShowDag] = useState(false);
  const [unscheduledOpen, setUnscheduledOpen] = useState(false);
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [schedulingAll, setSchedulingAll] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 通用设置改为服务端配置：进入页面加载一次，切回本标签页时再刷新
  useEffect(() => {
    let active = true;
    const loadSettings = async () => {
      const res = await getAppSettings();
      if (!active || !isApiSuccess(res)) return;
      const data = getApiData<AppSettings>(res);
      if (data) setSettings(data);
    };
    void loadSettings();
    const onFocus = () => void loadSettings();
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getGanttOverview(pastDays);
      if (!isApiSuccess(res)) {
        setError(getApiErrorMessage(res, '甘特图加载失败'));
        setOverview(null);
        return;
      }
      setOverview(getApiData<GanttOverview>(res) ?? null);
      setError(null);
    } catch (e) {
      setError((e as Error).message || '甘特图加载失败');
    } finally {
      setLoading(false);
    }
  }, [pastDays]);

  useEffect(() => {
    void load();
  }, [load]);

  const todayKey = overview?.today ?? dayjs().format('YYYY-MM-DD');
  const today = dayjs(todayKey).startOf('day');
  const halfWidth = HALF_WIDTH[density];
  const dayWidth = halfWidth * 2;

  const holidaySet = useMemo(
    () => new Set(overview?.workCalendar.holidayDates ?? settings.holidayDates),
    [overview?.workCalendar.holidayDates, settings.holidayDates],
  );
  const includeSaturday = overview?.workCalendar.includeSaturday ?? false;
  const includeSunday = overview?.workCalendar.includeSunday ?? false;
  const weekendWorkPeriods = overview?.workCalendar.weekendWorkPeriods ?? [];

  const isRestDay = useCallback(
    (day: Dayjs): boolean => {
      const ymd = day.format('YYYY-MM-DD');
      if (holidaySet.has(ymd)) return true;
      const dow = day.day();
      if (dow === 6 && !includeSaturday && !isWeekendWorkdayInPeriods(ymd, 6, weekendWorkPeriods)) {
        return true;
      }
      if (dow === 0 && !includeSunday && !isWeekendWorkdayInPeriods(ymd, 0, weekendWorkPeriods)) {
        return true;
      }
      return false;
    },
    [includeSaturday, includeSunday, holidaySet, weekendWorkPeriods],
  );

  const orderById = useMemo(
    () => new Map((overview?.orders ?? []).map((order) => [order.id, order])),
    [overview],
  );

  const predCountByCard = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of overview?.edges ?? []) {
      if (!edge.isMandatory) continue;
      if (edge.edgeType && edge.edgeType !== 'NORMAL') continue;
      map.set(edge.toWorkCardId, (map.get(edge.toWorkCardId) ?? 0) + 1);
    }
    return map;
  }, [overview]);

  // 时间窗：今天 − 回看天数 → max(今天+14, 最晚计划)
  const days = useMemo(() => {
    const start = today.subtract(pastDays, 'day').startOf('day');
    let end = today.add(14, 'day').endOf('day');
    for (const card of overview?.cards ?? []) {
      const date = dayjs(card.plannedDate);
      if (date.isValid() && date.isAfter(end)) end = date;
    }
    if (end.diff(start, 'day') > 180) end = start.add(180, 'day');
    const list: Dayjs[] = [];
    let cur = start;
    while (cur.isBefore(end) || cur.isSame(end, 'day')) {
      list.push(cur);
      cur = cur.add(1, 'day');
      if (list.length > 200) break;
    }
    return list;
  }, [todayKey, pastDays, overview]);

  const rows: GanttRow[] = useMemo(() => {
    const list: GanttRow[] = [];
    for (const card of overview?.cards ?? []) {
      if (selectedIds.length && !selectedIds.includes(card.orderId)) continue;
      if (onlyUnfinished) {
        if (FINISHED_ORDER_STATUS.has(card.orderStatus)) continue;
        if (FINISHED_CARD_STATUS.has(card.status)) continue;
      }
      const base = dayjs(card.plannedDate);
      if (!base.isValid()) continue;
      const slotKeys: string[] = [];
      let startHalf: HalfDay = String(card.plannedHalfDay).toUpperCase() === 'PM' ? 'PM' : 'AM';
      const actualSlots = card.slots ?? [];
      const isPlaceholder = card.placeholder === true || String(card.status) === 'PENDING_EFFECTIVE';
      if (actualSlots.length > 0) {
        // 以 PlanSlot 为准（WBS 调整时段/工时切换后与负荷/产能口径一致）
        for (const s of actualSlots) {
          if (slotKeys.length >= 200) break;
          slotKeys.push(`${s.date}|${s.halfDay}`);
        }
        startHalf = actualSlots[0].halfDay;
      } else if (!isPlaceholder) {
        // 兜底：无 PlanSlot 的卡（如非例行插单）按工时估算半天格，跳过休息日
        const slotCount = Math.min(
          MAX_SLOTS_PER_CARD,
          Math.max(1, Math.ceil(Math.max(0, card.hours) / HALF_HOURS)),
        );
        let cursorDay = base.startOf('day');
        let cursorHalf: HalfDay = startHalf;
        let guard = 0;
        while (slotKeys.length < slotCount && guard < 400) {
          guard += 1;
          if (slotKeys.length > 0 && isRestDay(cursorDay)) {
            cursorDay = cursorDay.add(1, 'day');
            cursorHalf = 'AM';
            continue;
          }
          slotKeys.push(slotKey(cursorDay, cursorHalf));
          if (cursorHalf === 'AM') {
            cursorHalf = 'PM';
          } else {
            cursorDay = cursorDay.add(1, 'day');
            cursorHalf = 'AM';
          }
        }
      }

      list.push({
        card,
        startHalf,
        slotKeys,
        predCount: predCountByCard.get(card.id) ?? 0,
      });
    }
    list.sort((a, b) => {
      const da = dayjs(a.card.plannedDate);
      const db = dayjs(b.card.plannedDate);
      if (!da.isSame(db)) return da.valueOf() - db.valueOf();
      return a.startHalf === 'AM' ? -1 : 1;
    });
    return list;
  }, [overview, selectedIds, onlyUnfinished, isRestDay, predCountByCard]);

  // 跨页实时：排产/WBS/工卡状态变更后防抖刷新（与引擎监控/工卡详情同一 WS 通道）
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleReload = useCallback(() => {
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      void load();
    }, 600);
  }, [load]);
  useEffect(
    () => () => {
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    },
    [],
  );
  useIpsWebSocket((msg) => {
    const type = String((msg as { type?: string })?.type ?? '');
    if (
      type === WS_EVENTS.PIPELINE_CHANGED ||
      type === WS_EVENTS.WORKCARD_STATUS_CHANGED ||
      type === WS_EVENTS.ENGINE_STATUS ||
      type === WS_EVENTS.ENGINE_LOG
    ) {
      scheduleReload();
    }
  });

  const grouped = useMemo(() => {
    const map = new Map<string, { label: string; status: string; rows: GanttRow[] }>();
    for (const row of rows) {
      const order = orderById.get(row.card.orderId);
      if (!map.has(row.card.orderId)) {
        map.set(row.card.orderId, {
          label: order?.no ?? row.card.orderNo ?? row.card.orderId.slice(0, 8),
          status: order?.status ?? row.card.orderStatus,
          rows: [],
        });
      }
      map.get(row.card.orderId)!.rows.push(row);
    }
    return Array.from(map.entries());
  }, [rows, orderById]);

  // 打开/切换缩放时聚焦今天
  const todayIndex = days.findIndex((day) => day.isSame(today, 'day'));
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || todayIndex < 0) return;
    const frame = window.requestAnimationFrame(() => {
      const todayLeft = todayIndex * dayWidth;
      el.scrollLeft = Math.max(0, todayLeft - el.clientWidth * 0.3);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [todayIndex, dayWidth, days.length, pastDays, overview?.today]);

  const orderOptions = (overview?.orders ?? [])
    .filter((order) => order.cardCount > 0)
    .map((order) => ({
      value: order.id,
      label: `${order.no}${order.productModel ? `（${order.productModel}）` : ''}`,
    }));

  const unscheduledCount = overview?.unscheduled.count ?? 0;
  const unscheduledOrders = overview?.unscheduled.orders ?? [];
  const rangeLabel = `${days[0]?.format('YYYY-MM-DD') ?? ''} ~ ${days[days.length - 1]?.format('YYYY-MM-DD') ?? ''}`;

  /** 直接在甘特页触发单个令号排产（不必跳转引擎监控） */
  const scheduleOne = async (order: { id: string; no: string }) => {
    setSchedulingId(order.id);
    try {
      const res = await runEngine(order.id);
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '排产失败'));
        return;
      }
      const data = getApiData<EngineStatus>(res);
      const effected = data?.effected ?? 0;
      const total = data?.total ?? 0;
      if (effected > 0) {
        message.success(`令号 ${order.no} 排产完成：生效 ${effected}/${total} 张`);
      } else {
        message.warning(
          `令号 ${order.no} 没有可排的待生效工卡（生效 0/${total}）：请先确认工卡已生效，或到「单台计划(WBS)」检查计划时段`,
        );
      }
      await load();
    } catch (e) {
      message.error((e as Error)?.message || '排产失败');
    } finally {
      setSchedulingId(null);
    }
  };

  /** 全量重算（等价于引擎监控页的「手动触发全量重算」） */
  const scheduleAll = async () => {
    setSchedulingAll(true);
    try {
      const res = await runEngine();
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '排产失败'));
        return;
      }
      const data = getApiData<EngineStatus>(res);
      const effected = data?.effected ?? 0;
      const total = data?.total ?? 0;
      if (effected > 0) message.success(`全量重算完成：生效 ${effected}/${total} 张`);
      else message.warning(`没有可排的待生效工卡（生效 0/${total}）：请先确认工卡已生效或到单台计划检查`);
      await load();
    } catch (e) {
      message.error((e as Error)?.message || '排产失败');
    } finally {
      setSchedulingAll(false);
    }
  };

  const renderCells = (row: GanttRow | null, isOrderRow: boolean) => {
    const slotSet = row ? new Set(row.slotKeys) : null;
    const color = row ? STATUS_COLOR[row.card.status] ?? '#1677ff' : undefined;
    return days.map((day) => {
      const rest = isRestDay(day);
      const isToday = day.isSame(today, 'day');
      return (
        <Fragment key={day.toISOString()}>
          {(['AM', 'PM'] as HalfDay[]).map((half) => {
            const occupied = slotSet?.has(slotKey(day, half)) ?? false;
            const halfLabel = half === 'AM' ? '上午' : '下午';
            return (
              <div
                key={half}
                className={[
                  'gantt-cell',
                  isOrderRow ? 'is-order' : '',
                  rest ? 'is-rest' : '',
                  occupied ? 'is-on' : '',
                  half === 'AM' ? 'is-am' : 'is-pm',
                  isToday && half === 'AM' ? 'is-today-start' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{
                  width: halfWidth,
                  ...(occupied && color ? { background: color } : null),
                }}
                title={
                  occupied && row
                    ? `${row.card.workCardNo} · ${STATUS_LABEL[row.card.status] ?? row.card.status} · ${day.format('MM-DD')} ${halfLabel}`
                    : undefined
                }
              />
            );
          })}
        </Fragment>
      );
    });
  };

  const renderCardDetail = (row: GanttRow) => (
    <div className="gantt-detail">
      <div className="gantt-detail__row">
        <span>工卡</span>
        <b>{row.card.workCardNo}</b>
      </div>
      <div className="gantt-detail__row">
        <span>名称</span>
        <b>{row.card.name || '—'}</b>
      </div>
      <div className="gantt-detail__row">
        <span>令号</span>
        <b>{row.card.orderNo || '—'}</b>
      </div>
      <div className="gantt-detail__row">
        <span>状态</span>
        <b>{STATUS_LABEL[row.card.status] ?? row.card.status}</b>
      </div>
      <div className="gantt-detail__row">
        <span>工位</span>
        <b>
          {row.card.workstationNo || '—'}
          {row.card.workstationName ? `（${row.card.workstationName}）` : ''}
        </b>
      </div>
      <div className="gantt-detail__row">
        <span>计划</span>
        <b>
          {dayjs(row.card.plannedDate).format('YYYY-MM-DD')} {row.startHalf === 'AM' ? '上午' : '下午'} ·{' '}
          {row.card.hours}h
        </b>
      </div>
      <div className="gantt-detail__row">
        <span>前置</span>
        <b>{row.predCount} 条</b>
      </div>
    </div>
  );

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Card
        title="令号甘特图"
        extra={
          <Space wrap>
            <Button
              danger={unscheduledCount > 0}
              icon={<ScheduleOutlined />}
              title="未排产：未完成/未取消、且仍有待生效或未排期工卡的令号；点击查看列表并可直接触发排产"
              onClick={() => setUnscheduledOpen(true)}
            >
              未排产令号 {unscheduledCount}
            </Button>
            <Switch
              checkedChildren="DAG"
              unCheckedChildren="DAG"
              checked={showDag}
              onChange={setShowDag}
            />
            <Segmented
              value={density}
              onChange={(value) => setDensity(value as Density)}
              options={[
                { label: '大', value: 'large' },
                { label: '中', value: 'medium' },
                { label: '小', value: 'small' },
              ]}
            />
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
              刷新
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div className="gantt-filters">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="令号筛选（不选 = 全部显示）"
              style={{ minWidth: 280, maxWidth: 520, flex: 1 }}
              options={orderOptions}
              value={selectedIds}
              onChange={(values) => setSelectedIds(values)}
            />
            <Checkbox
              checked={onlyUnfinished}
              onChange={(event) => setOnlyUnfinished(event.target.checked)}
            >
              只看已排产未完成
            </Checkbox>
            <Button
              type="text"
              icon={<SettingOutlined />}
              onClick={() => navigate('/master/general-settings')}
              title="在「基础配置 → 通用设置」里调整回看天数、节假日"
            >
              回看 {pastDays} 天
            </Button>
            <Text type="secondary" className="gantt-summary">
              {rangeLabel} · {grouped.length} 个令号 · {rows.length} 张工卡
            </Text>
          </div>

          {error ? <Alert type="error" showIcon message={error} /> : null}

          <div className="gantt-legend">
            {Object.entries(STATUS_LABEL).map(([key, label]) => (
              <span key={key} className="gantt-legend__item">
                <i style={{ background: STATUS_COLOR[key] }} />
                {label}
              </span>
            ))}
            <span className="gantt-legend__item">
              <i className="gantt-legend__rest" />
              休息日
            </span>
            <span className="gantt-legend__item">
              <i className="gantt-legend__today-line" />
              今天
            </span>
            <span className="gantt-legend__hint">每格 = 上午 / 下午（各 {HALF_HOURS}h）</span>
          </div>

          {loading && !overview ? (
            <Empty description="甘特图加载中…" />
          ) : rows.length === 0 ? (
            <Empty
              description={
                onlyUnfinished
                  ? `窗口（${rangeLabel}）内没有未完成的已排产工卡；可取消勾选查看全部`
                  : `窗口（${rangeLabel}）内没有已排产工卡，可打开未排产令号直接触发排产`
              }
            >
              <Button type="primary" icon={<ScheduleOutlined />} onClick={() => setUnscheduledOpen(true)}>
                处理未排产令号
              </Button>
            </Empty>
          ) : (
            <div className="gantt-scroll" ref={scrollRef}>
              <div className="gantt-grid" style={{ width: LEFT_WIDTH + days.length * dayWidth }}>
                <div className="gantt-head">
                  <div className="gantt-head__left">工卡</div>
                  <div className="gantt-head__days">
                    <div className="gantt-head__day-row">
                      {days.map((day) => {
                        const rest = isRestDay(day);
                        const isToday = day.isSame(today, 'day');
                        return (
                          <div
                            key={day.toISOString()}
                            className={`gantt-day${rest ? ' is-rest' : ''}${isToday ? ' is-today' : ''}`}
                            style={{ width: dayWidth }}
                          >
                            <b>{day.format('MM-DD')}</b>
                            <span>{WEEKDAY_LABEL[day.day()]}</span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="gantt-head__half-row">
                      {days.map((day) => {
                        const rest = isRestDay(day);
                        const isToday = day.isSame(today, 'day');
                        return (
                          <Fragment key={`${day.toISOString()}-halves`}>
                            <div
                              className={`gantt-half is-am${rest ? ' is-rest' : ''}${isToday ? ' is-today-start' : ''}`}
                              style={{ width: halfWidth }}
                            >
                              上
                            </div>
                            <div
                              className={`gantt-half is-pm${rest ? ' is-rest' : ''}`}
                              style={{ width: halfWidth }}
                            >
                              下
                            </div>
                          </Fragment>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {grouped.map(([orderId, group]) => (
                  <div className="gantt-group" key={orderId}>
                    <div className="gantt-order-row">
                      <div className="gantt-order-row__left">
                        <Link to={`/plan/orders/${orderId}`}>{group.label}</Link>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {ORDER_STATUS_LABEL[group.status] ?? group.status}
                        </Tag>
                        <span>{group.rows.length} 张</span>
                      </div>
                      <div className="gantt-order-row__cells">{renderCells(null, true)}</div>
                    </div>

                    {group.rows.map((row) => {
                      const color = STATUS_COLOR[row.card.status] ?? '#1677ff';
                      return (
                        <div className="gantt-row" key={row.card.id}>
                          <Tooltip title={renderCardDetail(row)}>
                            <div
                              className="gantt-row__left"
                              style={{ boxShadow: `inset 4px 0 0 ${color}` }}
                            >
                              <Link
                                to={`/dispatch/workcards/${row.card.id}`}
                                className="gantt-row__no"
                              >
                                {row.card.workCardNo}
                              </Link>
                              {showDag && row.predCount > 0 ? (
                                <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                                  <LinkOutlined /> {row.predCount}
                                </Tag>
                              ) : null}
                            </div>
                          </Tooltip>
                          <div className="gantt-row__cells">{renderCells(row, false)}</div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Space>
      </Card>

      <Drawer
        title={`未排产令号（${unscheduledCount}）`}
        open={unscheduledOpen}
        onClose={() => setUnscheduledOpen(false)}
        size={780}
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
              刷新
            </Button>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={schedulingAll}
              disabled={schedulingAll || schedulingId !== null || unscheduledOrders.length === 0}
              onClick={() => void scheduleAll()}
            >
              全部重算
            </Button>
          </Space>
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          title="可直接在这里触发排产，不需要跳转引擎监控"
          description="未排产 = 未完工/未取消、且仍有待生效（PENDING_EFFECTIVE）或未排期工卡的令号。「立即排产」只重算该令号的待生效工卡；若显示生效 0 张，说明没有待生效工卡可排，请到「单台计划(WBS)」或「游离工卡池」处理工卡状态/计划时段。"
        />
        {unscheduledOrders.length === 0 ? (
          <Empty description="当前没有未排产令号（窗口内已排产或令号已完工）" />
        ) : (
          <List
            dataSource={unscheduledOrders}
            renderItem={(order) => (
              <List.Item
                actions={[
                  <Button
                    key="run"
                    type="primary"
                    size="small"
                    icon={<ThunderboltOutlined />}
                    loading={schedulingId === order.id}
                    disabled={schedulingAll || (schedulingId !== null && schedulingId !== order.id)}
                    onClick={() => void scheduleOne(order)}
                  >
                    立即排产
                  </Button>,
                  <Button
                    key="wbs"
                    size="small"
                    onClick={() => {
                      setUnscheduledOpen(false);
                      navigate(`/plan/wbs?orderId=${order.id}`);
                    }}
                  >
                    单台计划
                  </Button>,
                  <Button
                    key="detail"
                    size="small"
                    onClick={() => {
                      setUnscheduledOpen(false);
                      navigate(`/plan/orders/${order.id}`);
                    }}
                  >
                    令号详情
                  </Button>,
                ]}
              >
                <List.Item.Meta
                  title={
                    <Space>
                      <Text strong>{order.no}</Text>
                      <Tag>{ORDER_STATUS_LABEL[order.status] ?? order.status}</Tag>
                    </Space>
                  }
                  description={`工卡 ${order.cardCount} 张 · 待生效 ${order.pendingCount} 张${
                    order.pendingCount === 0 ? ' · 存在未排期工卡' : ''
                  }`}
                />
              </List.Item>
            )}
          />
        )}
        <div
          style={{
            marginTop: 16,
            paddingTop: 12,
            borderTop: '1px solid #f0f0f0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Space wrap>
            <Button
              size="small"
              onClick={() => {
                setUnscheduledOpen(false);
                navigate('/plan/floating');
              }}
            >
              游离工卡池
            </Button>
            <Button
              size="small"
              onClick={() => {
                setUnscheduledOpen(false);
                navigate('/plan/orders');
              }}
            >
              令号投产列表
            </Button>
          </Space>
          <Button
            size="small"
            type="link"
            onClick={() => {
              setUnscheduledOpen(false);
              navigate('/engine/monitor');
            }}
          >
            去引擎监控查看日志
          </Button>
        </div>
      </Drawer>
    </PageContainer>
  );
}
