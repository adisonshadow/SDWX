/**
 * 生产大屏（高级产线业务 → 生产大屏）
 *
 * 独立全屏页面，不套管理端 ProLayout：深色科技风，墙上大屏常驻。
 * 每 30 秒刷新一次 /api/ips/screen/overview；数据窗口（完工趋势）以最近有数据的日期为锚点，
 * 演示数据不是当天时也能看出走势，标题里会标注「截至 MM-DD」。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  FundProjectionScreenOutlined,
  InboxOutlined,
  ProfileOutlined,
  SafetyCertificateOutlined,
  ShopOutlined,
} from '@ant-design/icons';
import { getScreenOverview, type ScreenOverview } from '@/services/screen';
import { getApiData, getApiErrorMessage } from '@/utils/apiResponse';
import {
  KIT_DIMENSION_OPTIONS,
  LINE_ZONE_OPTIONS,
  WORK_CARD_STATUS_OPTIONS,
  WORKSHOP_ORDER_STATUS_OPTIONS,
} from '@/constants/enums';
import { SCREEN_CONFIG_STORAGE_KEY, loadScreenConfig, type ScreenConfig } from './screenConfig';
import './screen.css';

const KPI_ICONS: Record<string, ReactNode> = {
  wip_orders: <ShopOutlined />,
  wip_cards: <ProfileOutlined />,
  done_cards: <CheckCircleOutlined />,
  fpy: <SafetyCertificateOutlined />,
  kit_rate: <InboxOutlined />,
  open_issues: <AlertOutlined />,
};

const ORDER_STATUS_ORDER = ['RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CREATED', 'CANCELLED'];
const CARD_STATUS_ORDER = [
  'PENDING_EFFECTIVE',
  'PENDING_ACCEPT',
  'PENDING_REPAIR',
  'REPAIRING',
  'KIT_SUSPENDED',
  'LOAD_SUSPENDED',
  'REPAIR_DONE',
  'CANCELLED',
];

/** 令号状态饼图配色（按状态固定，图例与扇区一致） */
const ORDER_STATUS_COLORS: Record<string, string> = {
  RELEASED: '#57e6ff',
  IN_PROGRESS: '#ffb020',
  COMPLETED: '#3ddc97',
  CREATED: '#5f88a3',
  CANCELLED: '#ff5c5c',
};

function toLabelMap(options: Array<{ value: string; label: string }>): Record<string, string> {
  return Object.fromEntries(options.map((item) => [item.value, item.label]));
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function clockText(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function dateText(date: Date): string {
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${week}`;
}

function waitingText(minutes: number): string {
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

function shortDay(day: string): string {
  return day.slice(5);
}

function Panel({
  title,
  meta,
  className,
  children,
}: {
  title: string;
  meta?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`ips-screen-panel${className ? ` ${className}` : ''}`}>
      <header className="ips-screen-panel-head">
        <span className="ips-screen-panel-title">{title}</span>
        {meta ? <em className="ips-screen-panel-meta">{meta}</em> : null}
      </header>
      <div className="ips-screen-panel-body">{children}</div>
    </section>
  );
}

export default function ProductionScreenPage() {
  const [config, setConfig] = useState<ScreenConfig>(() => loadScreenConfig());
  const [data, setData] = useState<ScreenOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const refreshMs = Math.max(5, config.refreshSeconds) * 1000;

  const load = useCallback(async () => {
    try {
      const res = await getScreenOverview();
      const payload = getApiData<ScreenOverview>(res);
      if (!payload) {
        setError(getApiErrorMessage(res, '生产大屏数据格式异常'));
        return;
      }
      setData(payload);
      setError(null);
      setLastUpdated(new Date());
    } catch (e) {
      setError((e as Error).message || '生产大屏数据加载失败');
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), refreshMs);
    return () => window.clearInterval(timer);
  }, [load, refreshMs]);

  // 配置页保存后（另一个标签页），大屏即时套用新配置
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SCREEN_CONFIG_STORAGE_KEY) setConfig(loadScreenConfig());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
      return;
    }
    void document.documentElement.requestFullscreen?.();
  };

  const orderLabel = useMemo(() => toLabelMap(WORKSHOP_ORDER_STATUS_OPTIONS), []);
  const cardLabel = useMemo(() => toLabelMap(WORK_CARD_STATUS_OPTIONS), []);
  const zoneLabel = useMemo(() => toLabelMap(LINE_ZONE_OPTIONS), []);
  const kitDimensionLabel = useMemo(() => toLabelMap(KIT_DIMENSION_OPTIONS), []);

  const allKpis = data?.kpis ?? [];
  const kpis = config.kpis.length
    ? config.kpis
        .map((code) => allKpis.find((item) => item.code === code))
        .filter((item): item is ScreenOverview['kpis'][number] => Boolean(item))
    : allKpis;
  const mainColumns = [
    config.sections.orders ? 'minmax(0, 1.02fr)' : null,
    config.sections.trend ? 'minmax(0, 1.5fr)' : null,
    config.sections.issues ? 'minmax(0, 1.02fr)' : null,
  ].filter(Boolean) as string[];
  const bottomCount = [config.sections.stations, config.sections.quality, config.sections.kit].filter(Boolean).length;
  const orderStats = data?.orders.stats ?? {};
  const cardStats = data?.cards.stats ?? {};
  const activeOrders = data?.orders.active ?? [];
  const trend = data?.trend;
  const trendTotal = trend?.total ?? 0;
  const localToday = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const anchorIsToday = trend ? trend.anchorDate === localToday : true;
  const zones = data?.zones ?? [];
  const allStations = data?.stations ?? [];
  const stations = allStations.filter((item) => item.cards > 0);
  const idleStations = allStations.filter((item) => item.cards === 0);
  const maxStationCards = Math.max(1, ...stations.map((item) => item.cards));
  const openCalls = data?.calls.open ?? [];
  const sentCalls = openCalls.filter((item) => item.status === 'sent');
  const acceptedCalls = openCalls.filter((item) => item.status === 'accepted');
  const openAlerts = data?.alerts.open ?? [];
  const quality = data?.quality;
  const kit = data?.kit;
  const calls = data?.calls.stats;
  const alerts = data?.alerts.stats;

  const maxCardCount = Math.max(1, ...CARD_STATUS_ORDER.map((status) => cardStats[status] ?? 0));

  const orderPieData = ORDER_STATUS_ORDER.map((status) => ({
    status,
    name: orderLabel[status] ?? status,
    value: orderStats[status] ?? 0,
  })).filter((item) => item.value > 0);

  const tickerItems = useMemo(() => {
    const items: string[] = [];
    for (const call of openCalls.slice(0, 4)) {
      items.push(
        `${call.status === 'sent' ? '待响应' : '处理中'} · ${call.station} · ${call.typeName} · ${waitingText(call.waitingMin)}`,
      );
    }
    for (const alert of openAlerts.slice(0, 4)) {
      items.push(`预警 ${alert.code} · ${alert.type} · ${alert.content}`);
    }
    return items.length ? items : ['生产运行平稳，暂无未闭环异常'];
  }, [openCalls, openAlerts]);

  const andon = sentCalls[0];
  const reportTime = lastUpdated
    ? `${pad2(lastUpdated.getHours())}:${pad2(lastUpdated.getMinutes())}:${pad2(lastUpdated.getSeconds())}`
    : '—';

  return (
    <div className="ips-screen">
      <div className="ips-screen-grid-bg" />
      <div className="ips-screen-glow ips-screen-glow-a" />
      <div className="ips-screen-glow ips-screen-glow-b" />

      <header className="ips-screen-header">
        <div
          className="ips-screen-brand"
          role="button"
          tabIndex={0}
          title="点击进入 / 退出全屏"
          onClick={toggleFullscreen}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggleFullscreen();
            }
          }}
        >
          <img className="ips-screen-logo" src="/images/sdlogo.svg" alt="SDWX" />
          <div className="ips-screen-brand-text">
            <h1>{config.title || '生产大屏'}</h1>
            {config.subtitle ? <span>{config.subtitle}</span> : null}
          </div>
        </div>

        <div className="ips-screen-header-center">
          {andon ? (
            <div className="ips-screen-andon is-sent">
              <AlertOutlined />
              <strong>安灯 · 待响应</strong>
              <span>
                {andon.station} · {andon.typeName} · 已等待 {waitingText(andon.waitingMin)}
              </span>
              <em>{sentCalls.length} 条</em>
            </div>
          ) : acceptedCalls.length ? (
            <div className="ips-screen-andon is-accepted">
              <ClockCircleOutlined />
              <strong>呼叫处理中</strong>
              <span>{acceptedCalls.length} 条已接受、等待闭环</span>
            </div>
          ) : (
            <div className="ips-screen-live">
              <i />
              生产运行平稳
            </div>
          )}
        </div>

        <div className="ips-screen-header-right">
          <div className="ips-screen-clock">{clockText(now)}</div>
          <div className="ips-screen-date">{dateText(now)}</div>
        </div>
      </header>

      {error ? <div className="ips-screen-error">数据获取失败：{error}</div> : null}

      <section
        className="ips-screen-kpis"
        style={{ gridTemplateColumns: `repeat(${Math.max(1, Math.min(kpis.length || 6, 6))}, minmax(0, 1fr))` }}
      >
        {kpis.map((kpi) => (
          <article className={`ips-screen-kpi${kpi.code === 'open_issues' && kpi.value > 0 ? ' is-warn' : ''}`} key={kpi.code}>
            <span className="ips-screen-kpi-icon">{KPI_ICONS[kpi.code] ?? <FundProjectionScreenOutlined />}</span>
            <div className="ips-screen-kpi-main">
              <div className="ips-screen-kpi-label">{kpi.label}</div>
              <div className="ips-screen-kpi-value">
                {kpi.planned != null ? (
                  <>
                    {kpi.value}
                    <span className="ips-screen-kpi-planned"> / {kpi.planned}</span>
                  </>
                ) : (
                  kpi.value
                )}
                {kpi.unit ? <small>{kpi.unit}</small> : null}
              </div>
            </div>
            <div className="ips-screen-kpi-sub">{kpi.sub}</div>
          </article>
        ))}
        {!kpis.length ? <div className="ips-screen-kpi-skeleton">正在加载生产指标…</div> : null}
      </section>

      <main
        className={`ips-screen-main${mainColumns.length ? '' : ' is-empty'}`}
        style={mainColumns.length ? { gridTemplateColumns: mainColumns.join(' ') } : undefined}
      >
        {config.sections.orders ? (
        <Panel
          title="令号状态"
          meta={`${data?.orders.total ?? 0} 单 · 在制 ${activeOrders.length}`}
          className="ips-screen-panel-orders"
        >
          <div className="ips-screen-order-pie">
            <div className="ips-screen-order-pie-chart">
              {orderPieData.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={orderPieData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={42}
                      outerRadius={62}
                      paddingAngle={3}
                      stroke="none"
                      isAnimationActive={false}
                    >
                      {orderPieData.map((item) => (
                        <Cell
                          key={item.status}
                          fill={ORDER_STATUS_COLORS[item.status] ?? '#5f88a3'}
                        />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              ) : null}
              <div className="ips-screen-order-pie-center">
                <b>{data?.orders.total ?? 0}</b>
                <span>令号</span>
              </div>
            </div>
            <div className="ips-screen-order-pie-legend">
              {ORDER_STATUS_ORDER.map((status) => {
                const value = orderStats[status] ?? 0;
                return (
                  <div
                    className={`ips-screen-order-legend-row${value ? '' : ' is-zero'}`}
                    key={status}
                  >
                    <i style={{ background: ORDER_STATUS_COLORS[status] ?? '#5f88a3' }} />
                    <span>{orderLabel[status] ?? status}</span>
                    <b>{value}</b>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="ips-screen-sub-title">
            在制令号
            <em>{activeOrders.length} 单</em>
          </div>
          <div className="ips-screen-list">
            {activeOrders.slice(0, 5).map((order) => (
              <div className="ips-screen-row" key={order.no}>
                <span className="ips-screen-code">{order.no}</span>
                <span className="ips-screen-tag">{order.status === 'RELEASED' ? '已投产' : '生产中'}</span>
                <span className="ips-screen-muted">{order.product}</span>
                <span className="ips-screen-row-right">
                  {order.done}/{order.cards} 卡
                </span>
              </div>
            ))}
            {!activeOrders.length ? <div className="ips-screen-empty">暂无在制令号</div> : null}
          </div>

          <div className="ips-screen-sub-title">
            工卡状态
            <em>{data?.cards.total ?? 0} 张</em>
          </div>
          <div className="ips-screen-bars is-compact">
            {CARD_STATUS_ORDER.filter((status) => (cardStats[status] ?? 0) > 0).map((status) => {
              const value = cardStats[status] ?? 0;
              return (
                <div className="ips-screen-bar-row" key={status}>
                  <span className="ips-screen-bar-label">{cardLabel[status] ?? status}</span>
                  <div className="ips-screen-bar-track is-thin">
                    <i style={{ width: `${Math.max(6, (value / maxCardCount) * 100)}%` }} />
                  </div>
                  <b className="ips-screen-bar-value">{value}</b>
                </div>
              );
            })}
            {!Object.keys(cardStats).length ? <div className="ips-screen-empty">暂无工卡</div> : null}
          </div>
        </Panel>
        ) : null}

        {config.sections.trend ? (
        <Panel
          title="完工趋势"
          meta={
            <>
              近 7 日 · 共 {trendTotal} 张
              {trend && !anchorIsToday ? <i className="ips-screen-badge">截至 {shortDay(trend.anchorDate)}</i> : null}
            </>
          }
          className="ips-screen-panel-trend"
        >
          <div className="ips-screen-chart">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend?.days ?? []} margin={{ top: 10, right: 14, bottom: 4, left: 0 }}>
                <defs>
                  <linearGradient id="ipsScreenTrend" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#57e6ff" stopOpacity={0.5} />
                    <stop offset="100%" stopColor="#57e6ff" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(86,183,231,0.12)" strokeDasharray="3 5" vertical={false} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: '#7faec8', fontSize: 11 }}
                  height={22}
                />
                <YAxis
                  allowDecimals={false}
                  width={26}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: '#7faec8', fontSize: 11 }}
                />
                <Tooltip
                  cursor={{ stroke: 'rgba(87,230,255,0.35)', strokeWidth: 1 }}
                  contentStyle={{
                    background: '#061e30',
                    border: '1px solid rgba(86,183,231,0.35)',
                    borderRadius: 8,
                    color: '#d7ecf7',
                    fontSize: 12,
                  }}
                  labelStyle={{ color: '#7faec8' }}
                  formatter={(value: number) => [`${value} 张`, '完工']}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="#57e6ff"
                  strokeWidth={2}
                  fill="url(#ipsScreenTrend)"
                  dot={{ r: 3, fill: '#031a2d', stroke: '#6ceaff', strokeWidth: 1.5 }}
                  activeDot={{ r: 5 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div className="ips-screen-trend-meta">
            <div>
              <strong>{data?.cards.active ?? 0}</strong>
              <span>在制工卡</span>
            </div>
            <div>
              <strong>{data?.parts.processing ?? 0}</strong>
              <span>在制零件</span>
            </div>
            <div>
              <strong>{data?.stations.length ?? 0}</strong>
              <span>工位</span>
            </div>
            <div>
              <strong>{data?.cards.done ?? 0}</strong>
              <span>累计完工</span>
            </div>
          </div>

          <div className="ips-screen-zones">
            {zones.map((zone) => (
              <span key={zone.zone} className="ips-screen-zone">
                <i />
                {zoneLabel[zone.zone] ?? zone.zone}
                <b>{zone.count}</b>
              </span>
            ))}
            {!zones.length ? <span className="ips-screen-muted">暂无在制分布</span> : null}
          </div>
        </Panel>
        ) : null}

        {config.sections.issues ? (
        <Panel
          title="异常与呼叫"
          meta={
            <>
              待响应 <b className={sentCalls.length ? 'is-danger' : ''}>{calls?.sent ?? 0}</b> · 处理中{' '}
              {calls?.accepted ?? 0} · 预警 <b className={openAlerts.length ? 'is-warn' : ''}>{alerts?.unresolved ?? 0}</b>
            </>
          }
          className="ips-screen-panel-alerts"
        >
          <div className="ips-screen-call-stats">
            <div className={sentCalls.length ? 'is-danger' : ''}>
              <b>{calls?.sent ?? 0}</b>
              <span>待响应</span>
            </div>
            <div>
              <b>{calls?.accepted ?? 0}</b>
              <span>已接受</span>
            </div>
            <div>
              <b>{alerts?.unresolved ?? 0}</b>
              <span>未闭环预警</span>
            </div>
          </div>

          <div className="ips-screen-sub-title">
            呼叫
            <em>{openCalls.length} 条未闭环</em>
          </div>
          <div className="ips-screen-list">
            {openCalls.slice(0, 4).map((call) => (
              <div className="ips-screen-row is-call" key={call.id}>
                <span className={`ips-screen-dot${call.status === 'sent' ? ' is-danger' : ' is-warn'}`} />
                <span className="ips-screen-code">{call.station}</span>
                <span className="ips-screen-call-type">{call.typeName}</span>
                <span className="ips-screen-row-right">{waitingText(call.waitingMin)}</span>
              </div>
            ))}
            {!openCalls.length ? <div className="ips-screen-empty">暂无未闭环呼叫</div> : null}
          </div>

          <div className="ips-screen-sub-title">
            预警
            <em>{alerts?.unresolved ?? 0} 条未闭环</em>
          </div>
          <div className="ips-screen-list">
            {openAlerts.slice(0, 3).map((alert) => {
              const levelClass =
                alert.level === '紧急' || alert.level === 'URGENT'
                  ? 'p0'
                  : alert.level === '高'
                    ? 'p1'
                    : 'p2';
              return (
                <div className="ips-screen-alert-row" key={alert.code}>
                  <span className={`ips-screen-level is-${levelClass}`}>{alert.level}</span>
                  <span className="ips-screen-code">{alert.code}</span>
                  <span className="ips-screen-muted ips-screen-ellipsis">{alert.content}</span>
                </div>
              );
            })}
            {!openAlerts.length ? <div className="ips-screen-empty">暂无未闭环预警</div> : null}
          </div>
        </Panel>
        ) : null}
      </main>

      {bottomCount ? (
      <section
        className="ips-screen-bottom"
        style={{ gridTemplateColumns: `repeat(${bottomCount}, minmax(0, 1fr))` }}
      >
        {config.sections.stations ? (
        <Panel
          title="工位负荷"
          meta={`${stations.length} 个在用${idleStations.length ? ` · ${idleStations.length} 个空闲` : ''}`}
        >
          <div className="ips-screen-station-list">
            {stations.slice(0, 7).map((station) => (
              <div className="ips-screen-station-row" key={station.no}>
                <span className="ips-screen-station-name">
                  {station.no}
                  <i>{zoneLabel[station.zone] ?? station.zone}</i>
                </span>
                <div className="ips-screen-bar-track is-thin">
                  <i style={{ width: `${Math.max(5, (station.cards / maxStationCards) * 100)}%` }} />
                </div>
                <b>
                  {station.cards} 卡<small>{station.hours ? ` · ${station.hours}h` : ''}</small>
                </b>
              </div>
            ))}
            {!stations.length ? <div className="ips-screen-empty">暂无在制工位</div> : null}
          </div>
        </Panel>
        ) : null}

        {config.sections.quality ? (
        <Panel title="质量" meta={`检验 ${quality?.total ?? 0} 条`}>
          <div className="ips-screen-stat-grid">
            <div>
              <b>{quality?.pass ?? 0}</b>
              <span>合格</span>
            </div>
            <div>
              <b className={quality?.fail ? 'is-danger' : ''}>{quality?.fail ?? 0}</b>
              <span>不合格</span>
            </div>
            <div>
              <b>{quality?.pending ?? 0}</b>
              <span>待检</span>
            </div>
            <div>
              <b>{data?.parts.scrapped ?? 0}</b>
              <span>零件报废</span>
            </div>
          </div>
          <div className="ips-screen-meter">
            <div className="ips-screen-meter-head">
              <span>一次合格率 FPY</span>
              <b>{quality?.fpy ?? 0}%</b>
            </div>
            <div className="ips-screen-meter-track">
              <i style={{ width: `${Math.min(100, quality?.fpy ?? 0)}%` }} />
            </div>
          </div>
          {quality && quality.total > 0 ? (
            <div className="ips-screen-quality">
              <div className="ips-screen-quality-bar">
                <i className="is-pass" style={{ width: `${(quality.pass / quality.total) * 100}%` }} />
                <i className="is-fail" style={{ width: `${(quality.fail / quality.total) * 100}%` }} />
                <i className="is-pending" style={{ width: `${(quality.pending / quality.total) * 100}%` }} />
              </div>
              <div className="ips-screen-quality-legend">
                <span><i className="is-pass" />合格 {quality.pass}</span>
                <span><i className="is-fail" />不合格 {quality.fail}</span>
                <span><i className="is-pending" />待检 {quality.pending}</span>
              </div>
            </div>
          ) : null}
        </Panel>
        ) : null}

        {config.sections.kit ? (
        <Panel
          title="齐套"
          meta={`${kit?.satisfied ?? 0}/${kit?.total ?? 0} 需求项`}
        >
          <div className="ips-screen-meter is-kit">
            <div className="ips-screen-meter-head">
              <span>齐套率</span>
              <b>{kit?.rate ?? 0}%</b>
            </div>
            <div className="ips-screen-meter-track is-kit">
              <i style={{ width: `${Math.min(100, kit?.rate ?? 0)}%` }} />
            </div>
          </div>
          <div className="ips-screen-list is-kit">
            {(kit?.unsatisfied ?? []).slice(0, 5).map((item, index) => (
              <div className="ips-screen-row" key={`${item.card}-${item.dimension}-${index}`}>
                <span className="ips-screen-code">{item.card}</span>
                <span className="ips-screen-muted">
                  缺 {kitDimensionLabel[item.dimension] ?? item.dimensionLabel}
                </span>
              </div>
            ))}
            {!(kit?.unsatisfied ?? []).length ? <div className="ips-screen-empty">齐套全部满足</div> : null}
          </div>
        </Panel>
        ) : null}
      </section>
      ) : null}

      {config.sections.ticker ? (
      <footer className="ips-screen-ticker">
        <span className="ips-screen-ticker-label">LIVE</span>
        <div className="ips-screen-ticker-track">
          <div className="ips-screen-ticker-group">
            {[0, 1].map((copy) =>
              tickerItems.map((item, index) => (
                <span key={`${copy}-${index}`} aria-hidden={copy === 1}>
                  [{index + 1}] {item}
                </span>
              )),
            )}
          </div>
        </div>
        <span className="ips-screen-ticker-time">
          最近刷新 {reportTime} · 每 {config.refreshSeconds} 秒自动刷新
        </span>
      </footer>
      ) : null}
    </div>
  );
}
