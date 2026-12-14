/**
 * 故检修理线产线地图（工作台 / 原 /viz/map 共用）
 *
 * 展示范围：粗洗 → 分拣 → 故检1/2 → 修理 → 收发 + 试验/线边库/异常；
 * 拆解、装配等其它线不展示（后端已过滤）。
 *
 * 组件只负责渲染，数据由父级拉取（工作台 15 秒刷新一次）。
 */
import { useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, Empty, Space, Tag, Tooltip, Typography } from 'antd';
import type { MapOverview, MapStation, MapZone } from '@/services/map';
import './index.scss';

const { Text } = Typography;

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

const ZONE_COLOR: Record<string, string> = {
  WASH: '#13c2c2',
  SORTING: '#722ed1',
  INSPECTION: '#1677ff',
  REPAIR: '#fa8c16',
  RECEIVE_SEND: '#52c41a',
  TEST: '#eb2f96',
  STORAGE: '#2f54eb',
  EXCEPTION: '#ff4d4f',
};

/** 主流程（故检修理线） */
const FLOW_ZONES = ['SORTING', 'INSPECTION', 'REPAIR', 'RECEIVE_SEND'];
/** 辅助区（仍属本线，拆解/装配不在其中） */
const SUPPORT_ZONES = ['WASH', 'TEST', 'STORAGE', 'EXCEPTION'];

function waitingText(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} 小时`;
  return `${Math.round(minutes / 1440)} 天`;
}

function StationTile({ station, onOpen }: { station: MapStation; onOpen: (s: MapStation) => void }) {
  const className = [
    'map-station',
    station.enabled ? '' : 'is-off',
    station.wip > 0 ? 'is-busy' : '',
    station.calls > 0 ? 'is-call' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Tooltip
      title={
        station.cards.length
          ? station.cards
              .slice(0, 6)
              .map((c) => `${c.no} · ${c.statusLabel} · ${c.orderNo}`)
              .join('；')
          : station.enabled
            ? '空闲'
            : '工位已停用'
      }
    >
      <div
        className={className}
        role="button"
        tabIndex={0}
        onClick={() => station.enabled && onOpen(station)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && station.enabled) onOpen(station);
        }}
      >
        <div className="map-station__head">
          <span className="map-station__no">{station.no}</span>
          <span className="map-station__name">{station.name}</span>
        </div>
        <div className="map-station__meta">
          <span>
            在制 <b>{station.wip}</b> 张
          </span>
          {station.calls > 0 ? <span className="map-station__call">呼叫 {station.calls}</span> : null}
          {!station.enabled ? <span className="map-station__off">停用</span> : null}
        </div>
        <div className="map-station__cards">
          {station.cards.length ? (
            station.cards.slice(0, 3).map((card) => (
              <span
                key={card.id}
                className="map-chip"
                style={{ color: STATUS_COLOR[card.status] ?? '#1677ff' }}
              >
                {card.no} · {STATUS_LABEL[card.status] ?? card.statusLabel}
              </span>
            ))
          ) : (
            <span className="map-station__idle">{station.enabled ? '空闲' : '—'}</span>
          )}
          {station.cards.length > 3 ? <span className="map-more">+{station.cards.length - 3}</span> : null}
        </div>
      </div>
    </Tooltip>
  );
}

function ZoneBlock({ zone, onOpen }: { zone: MapZone; onOpen: (s: MapStation) => void }) {
  return (
    <div
      className={`map-stage${zone.calls > 0 ? ' is-call' : ''}`}
      style={{ ['--stage-color' as string]: ZONE_COLOR[zone.key] ?? '#1677ff' }}
    >
      <div className="map-stage__head">
        <span className="map-stage__title">{zone.label}</span>
        <span className="map-stage__meta">
          {zone.stationCount} 工位 · {zone.wip} 张在制
        </span>
        {zone.calls > 0 ? <span className="map-stage__call">呼叫 {zone.calls}</span> : null}
      </div>
      <div className="map-stage__stations">
        {zone.stations.map((station) => (
          <StationTile key={station.id} station={station} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}

export default function ProductionLineMap({
  data,
  leftTop,
  sideBottom,
}: {
  data: MapOverview | null;
  /** 左侧主区顶部内容（工作台传快捷入口） */
  leftTop?: ReactNode;
  /** 右侧栏底部内容（工作台传工位负荷） */
  sideBottom?: ReactNode;
}) {
  const navigate = useNavigate();

  const zoneByKey = useMemo(
    () => new Map((data?.zones ?? []).map((zone) => [zone.key, zone])),
    [data],
  );
  const flowZones = FLOW_ZONES.map((key) => zoneByKey.get(key)).filter(
    (zone): zone is MapZone => Boolean(zone),
  );
  const supportZones = SUPPORT_ZONES.map((key) => zoneByKey.get(key)).filter(
    (zone): zone is MapZone => Boolean(zone),
  );

  const openStation = (station: MapStation) => {
    navigate(`/dispatch/workcards?workstationId=${station.id}`);
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="map-kpis">
        {(data?.kpis ?? []).map((kpi) => (
          <div className="map-kpi" key={kpi.code}>
            <div className="map-kpi__label">{kpi.label}</div>
            <div className="map-kpi__value">
              {kpi.planned != null ? (
                <>
                  {kpi.value}
                  <span className="map-kpi__planned"> / {kpi.planned}</span>
                </>
              ) : (
                kpi.value
              )}
              {kpi.unit ? <small>{kpi.unit}</small> : null}
            </div>
            <div className="map-kpi__sub">{kpi.sub}</div>
          </div>
        ))}
      </div>

      <div className="map-layout">
        <div className="map-main">
          {leftTop}
          <div className="map-section-title">主流程</div>
          <div className="map-flow">
            {flowZones.map((zone, index) => (
              <div className="map-flow__item" key={zone.key}>
                {index > 0 ? <span className="map-flow__arrow">→</span> : null}
                <ZoneBlock zone={zone} onOpen={openStation} />
              </div>
            ))}
            {!flowZones.length ? <Empty description="暂无主流程工位数据" /> : null}
          </div>

          <div className="map-section-title">辅助区</div>
          <div className="map-support">
            {supportZones.map((zone) => (
              <ZoneBlock key={zone.key} zone={zone} onOpen={openStation} />
            ))}
            {!supportZones.length ? <Empty description="暂无辅助区工位数据" /> : null}
          </div>
        </div>

        <aside className="map-side">
          <Card
            size="small"
            title="待处理异常"
            extra={
              <Text type="secondary" style={{ fontSize: 12 }}>
                呼叫 {data?.calls.length ?? 0} · 预警 {data?.alerts.length ?? 0}
              </Text>
            }
          >
            <div className="map-issue">
              <div className="map-issue__title">安灯呼叫</div>
              {(data?.calls ?? []).slice(0, 4).map((call) => (
                <div className="map-issue__row" key={call.id}>
                  <i className={call.status === 'sent' ? 'is-sent' : 'is-accepted'} />
                  <span className="map-issue__main">
                    <b>{call.stationNo}</b> {call.typeName}
                  </span>
                  <span className="map-issue__time">{waitingText(call.waitingMin)}</span>
                </div>
              ))}
              {!data?.calls.length ? <div className="map-issue__empty">暂无未闭环呼叫</div> : null}
            </div>

            <div className="map-issue">
              <div className="map-issue__title">预警</div>
              {(data?.alerts ?? []).slice(0, 4).map((alert) => (
                <div className="map-issue__row" key={alert.code}>
                  <Tag
                    color={alert.level === '紧急' ? 'red' : alert.level === '高' ? 'orange' : 'gold'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {alert.level}
                  </Tag>
                  <span className="map-issue__main" title={alert.content}>
                    {alert.content}
                  </span>
                </div>
              ))}
              {!data?.alerts.length ? <div className="map-issue__empty">暂无未闭环预警</div> : null}
            </div>
          </Card>
          {sideBottom}
        </aside>
      </div>
    </Space>
  );
}
