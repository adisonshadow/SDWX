/**
 * 工作台 — 工厂产线总览（当前一期：故检修理线）
 *
 * 设计取向：页面是「工厂产线」层级的总览，故检修理线只是其中一条线（后续可扩展拆解/总装等）。
 * - 顶部产线切换条：故检修理线（一期）+「其它产线后续接入」占位；
 * - 主区：故检修理线实时地图（工位/在制/呼叫/预警，15 秒刷新）；
 * - 右侧：快捷入口、待处理异常、工位负荷（未来 7 天利用率%，横向条形）；
 * - 不再单独占一行放负荷图，也不再展示图例。
 */
import { PageContainer } from '@ant-design/pro-components';
import { Button, Card, Select, Space, Spin, Typography } from 'antd';
import { ClockCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ProductionLineMap from '@/components/ProductionLineMap';
import { APP_VERSION } from '@/constants/version';
import { getWorkstationLoad } from '@/services/workstation';
import { getMapOverview, type MapOverview } from '@/services/map';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import './index.scss';

const { Text } = Typography;

const MAP_REFRESH_MS = 15_000;
const LOAD_REFRESH_MS = 60_000;

interface LoadItem {
  workstationId?: string;
  stationNo?: string;
  name?: string;
  plannedHours: number;
  dailyLoadHours: number;
  utilization: number;
}

interface LoadRawItem {
  workstation?: {
    id?: string;
    stationNo?: string;
    name?: string | null;
    dailyLoadHours?: string | number | null;
  };
  slots?: Array<{ hours?: string | number | null }>;
  horizonDays?: number;
}

function utilBarColor(util: number): string {
  if (util <= 0) return '#d9d9d9';
  if (util < 0.5) return '#52c41a';
  if (util < 0.85) return '#faad14';
  if (util <= 1) return '#fa8c16';
  return '#ff4d4f';
}

function normalizeLoadItems(raw: unknown, days: number): LoadItem[] {
  const data = raw as { items?: LoadRawItem[] } | null;
  return (data?.items ?? []).map((row) => {
    const plannedHours = (row.slots ?? []).reduce((sum, s) => sum + Number(s.hours ?? 0), 0);
    const daily = Number(row.workstation?.dailyLoadHours ?? 0);
    const horizon = row.horizonDays ?? days;
    const capacity = daily * Math.max(horizon, 1);
    return {
      workstationId: row.workstation?.id,
      stationNo: row.workstation?.stationNo,
      name: row.workstation?.name ?? undefined,
      plannedHours,
      dailyLoadHours: daily,
      utilization: capacity > 0 ? plannedHours / capacity : 0,
    };
  });
}

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function timeText(d: Date) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [mapData, setMapData] = useState<MapOverview | null>(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [load, setLoad] = useState<LoadItem[]>([]);
  const [loadLoading, setLoadLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const loadMap = useCallback(async () => {
    setMapLoading(true);
    try {
      const res = await getMapOverview();
      if (isApiSuccess(res)) {
        setMapData(getApiData<MapOverview>(res) ?? null);
        setLastUpdated(new Date());
      }
    } finally {
      setMapLoading(false);
    }
  }, []);

  const loadLoad = useCallback(async () => {
    setLoadLoading(true);
    try {
      const days = 7;
      const res = await getWorkstationLoad(days);
      if (isApiSuccess(res)) setLoad(normalizeLoadItems(getApiData(res), days));
    } finally {
      setLoadLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMap();
    void loadLoad();
    const mapTimer = window.setInterval(() => void loadMap(), MAP_REFRESH_MS);
    const loadTimer = window.setInterval(() => void loadLoad(), LOAD_REFRESH_MS);
    return () => {
      window.clearInterval(mapTimer);
      window.clearInterval(loadTimer);
    };
  }, [loadMap, loadLoad]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 只统计故检修理线范围内的工位（分解/装配等其它线不展示）
  const allowedStationIds = useMemo(
    () =>
      new Set(
        (mapData?.zones ?? []).flatMap((zone) => zone.stations.map((station) => station.id)),
      ),
    [mapData],
  );

  const loadChart = useMemo(
    () =>
      load
        .filter(
          (item) =>
            !allowedStationIds.size ||
            (item.workstationId != null && allowedStationIds.has(item.workstationId)),
        )
        .map((l) => ({
          stationNo: l.stationNo || l.workstationId?.slice(0, 6) || '-',
          name: l.name || l.stationNo || '-',
          利用率: Math.round(l.utilization * 100),
          utilization: l.utilization,
        }))
        .sort((a, b) => b.utilization - a.utilization),
    [load, allowedStationIds],
  );

  const utilMax = Math.max(20, ...loadChart.map((item) => item.利用率));
  const utilAvg = loadChart.length
    ? Math.round(loadChart.reduce((sum, item) => sum + item.利用率, 0) / loadChart.length)
    : 0;
  const utilPeak = loadChart.length ? loadChart[0].利用率 : 0;

  const kpi = (code: string) => mapData?.kpis.find((item) => item.code === code)?.value ?? 0;
  const reportTime = lastUpdated ? timeText(lastUpdated) : '—';

  const quickBar = (
    <div className="quick-bar">
      <span className="quick-bar__label">快捷入口</span>
      <Space size={8} wrap>
        <Button
          type="primary"
          size="small"
          className="btn-gradient-primary"
          onClick={() => navigate('/plan/orders/launch')}
        >
          令号投产
        </Button>
        <Button size="small" onClick={() => navigate('/dispatch/non-routine')}>
          非例行插单
        </Button>
        <Button size="small" onClick={() => navigate('/dispatch/workcards')}>
          工卡作业看板
        </Button>
      </Space>
    </div>
  );

  const loadCard = (
    <Card
      size="small"
      title="工位负荷（未来 7 天利用率%）"
      loading={loadLoading}
      extra={
        <Text type="secondary" style={{ fontSize: 12 }}>
          均 {utilAvg}% · 峰 {utilPeak}%
        </Text>
      }
    >
      {loadChart.length === 0 && !loadLoading ? (
        <div className="dashboard-empty">暂无负荷数据</div>
      ) : (
        <div className="util-list">
          {loadChart.map((item) => (
            <div
              className="util-row"
              key={item.stationNo}
              title={`${item.name} · 未来 7 天利用率 ${item.利用率}%`}
            >
              <span className="util-row__no">{item.stationNo}</span>
              <span className="util-row__track">
                <i
                  style={{
                    width: `${Math.min(100, (item.利用率 / Math.max(utilMax, 1)) * 100)}%`,
                    background: utilBarColor(item.utilization),
                  }}
                />
              </span>
              <b className="util-row__value">{item.利用率}%</b>
            </div>
          ))}
        </div>
      )}
    </Card>
  );

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Card
        title="工厂产线总览"
        extra={
          <Space size={16}>
            <Text type="secondary">
              <ClockCircleOutlined /> {timeText(now)}
            </Text>
            <Text type="secondary">最近刷新 {reportTime}</Text>
            <Text type="secondary">版本 {APP_VERSION}</Text>
            <Button
              type="text"
              icon={<ReloadOutlined />}
              loading={mapLoading || loadLoading}
              title="刷新"
              aria-label="刷新"
              onClick={() => {
                void loadMap();
                void loadLoad();
              }}
            />
          </Space>
        }
      >
        <Spin spinning={mapLoading && !mapData}>
          <div className="factory-lines">
            <span className="factory-lines__label">产线</span>
            <Select
              size="small"
              value="fault-repair"
              popupMatchSelectWidth={false}
              style={{ minWidth: 150 }}
              options={[{ value: 'fault-repair', label: '故检修理线' }]}
            />
            <span className="factory-lines__meta">
              在制 {kpi('wip_cards')} 张 · 未闭环 {kpi('open_issues')} 条
            </span>
          </div>

          <ProductionLineMap data={mapData} leftTop={quickBar} sideBottom={loadCard} />
        </Spin>
      </Card>
    </PageContainer>
  );
}
