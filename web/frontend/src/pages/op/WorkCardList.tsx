/**
 * WorkCardList — 工卡列表（卡片网格，参考 5702demo）
 *
 * 3列卡片网格，状态色标背景 + 状态 tag。
 * 点击卡片进入详情。
 */
import { useEffect, useState, useMemo, useCallback } from 'react';
import { BorderBeam, Spin, Empty, Pagination, Typography, type BorderBeamGradient } from 'antd';
import { useOPHeader } from '../../layout/OPHeaderContext';
import { useLocalConfig } from '../../hooks/useLocalConfig';
import { useOpWs } from '../../hooks/useOpWs';
import { fetchWorkCards, fetchWorkstation } from '../../api/opApi';
import { formatOpTime } from '../../utils/time';
import {
  WORK_CARD_STATUS_LABELS,
  WORK_CARD_STATUS_PRIORITY,
  WORKSTATION_TYPE_LABELS,
  type WorkCard,
  type WorkCardStatus,
  type WorkstationType,
} from '@fmms/shared';

/**
 * 工卡状态对应的边缘流光配色（antd BorderBeam 官方渐变预设）：
 * 执行中 Aurora / 待执行 Ember / 已完成 Forest。
 * 已取消等其它状态不显示流光。
 */
const WORK_CARD_BEAM_COLORS: Partial<Record<WorkCardStatus, BorderBeamGradient>> = {
  in_progress: [
    { color: '#7c3aed', percent: 0 },
    { color: '#06b6d4', percent: 57 },
    { color: '#67e8f9', percent: 100 },
  ],
  pending: [
    { color: '#fa541c', percent: 0 },
    { color: '#ff7875', percent: 46 },
    { color: '#ffd666', percent: 100 },
  ],
  completed: [
    { color: '#22c55e', percent: 0 },
    { color: '#a3e635', percent: 54 },
    { color: '#facc15', percent: 100 },
  ],
};

export default function WorkCardList({
  stationType,
  onSelectCard,
}: {
  stationType: WorkstationType;
  onSelectCard: (id: string) => void;
}) {
  const { config } = useLocalConfig();
  const [cards, setCards] = useState<WorkCard[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  /** 一屏 12 张（3 列 × 4 行），前端翻页 */
  const PAGE_SIZE = 12;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [stationName, setStationName] = useState('');

  // 卡片上的「N分钟前」每分钟重算一次，避免久置的大屏时间停住
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (config?.selected_station_name) {
      setStationName(config.selected_station_name);
      return;
    }
    const code = config?.selected_station_code;
    if (!code) {
      setStationName(WORKSTATION_TYPE_LABELS[stationType] ?? '');
      return;
    }
    fetchWorkstation(code)
      .then((ws) => setStationName(ws.station_name))
      .catch(() => setStationName(WORKSTATION_TYPE_LABELS[stationType] ?? ''));
  }, [config?.selected_station_code, config?.selected_station_name, stationType]);

  const headerTitle = useMemo(
    () => (stationName ? `工卡列表（${stationName}）` : '工卡列表'),
    [stationName],
  );

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    fetchWorkCards({ stationType })
      .then((res) => {
        setCards(res.items);
        setTotal(res.total ?? res.items.length);
        setPage(1);
      })
      .catch((e: Error) => {
        setCards([]);
        setError(e.message);
      })
      .finally(() => setLoading(false));
  }, [stationType]);

  useEffect(() => {
    load();
  }, [load]);

  // 多端协同：接受/进度/零件处置变化时自动刷新列表，不要求操作员手动点刷新
  useOpWs(config?.selected_station_code, (msg) => {
    if (
      msg.type === 'workcard.status.changed' ||
      msg.type === 'workcard.pushed' ||
      msg.type === 'workcard.progress' ||
      msg.type === 'part.status.changed'
    ) {
      load();
    }
  });

  useOPHeader({ title: headerTitle, onRefresh: load });

  // 按状态优先级排序：待执行 pending → 执行中 in_progress → 已完成 completed → 已取消 cancelled
  const sortedCards = useMemo(() => {
    return [...cards].sort((a, b) => {
      const pa = WORK_CARD_STATUS_PRIORITY[a.status as WorkCardStatus] ?? 99;
      const pb = WORK_CARD_STATUS_PRIORITY[b.status as WorkCardStatus] ?? 99;
      return pa - pb;
    });
  }, [cards]);

  const pageCards = useMemo(
    () => sortedCards.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [sortedCards, page],
  );

  return (
    <div className="op-body">
        {loading ? (
          <div style={{ textAlign: 'center', padding: 48 }}>
            <Spin size="large" />
          </div>
        ) : error ? (
          <Empty description={`工卡加载失败：${error}`} />
        ) : sortedCards.length === 0 ? (
          <Empty description="暂无工卡" />
        ) : (
          <div className="op-card-grid-3">
            {pageCards.map((card) => (
              <WorkCardCard key={card.id ?? card.card_code} card={card} onClick={() => onSelectCard(card.id ?? card.card_code)} />
            ))}
          </div>
        )}
        {!loading && !error && sortedCards.length > 0 && (
          <div style={{ marginTop: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <Pagination
              simple
              current={page}
              pageSize={PAGE_SIZE}
              total={sortedCards.length}
              onChange={setPage}
              showSizeChanger={false}
            />
            {total > cards.length && (
              <Typography.Text type="warning">
                共 {total} 张，当前只取到前 {cards.length} 张（EADAF 单次上限 100）
              </Typography.Text>
            )}
          </div>
        )}
    </div>
  );
}

function WorkCardCard({ card, onClick }: { card: WorkCard; onClick: () => void }) {
  const status = card.status as WorkCardStatus;
  const beamColor = WORK_CARD_BEAM_COLORS[status];
  const cardNode = (
    <div
      className={`op-workcard ${
        status === 'in_progress' ? 'processing' : status === 'cancelled' ? 'cancelled' : status
      }`}
      onClick={onClick}
    >
      <span className="op-status-tag">{WORK_CARD_STATUS_LABELS[status] ?? status}</span>
      <div className="op-task-id">{card.card_code}</div>
      {card.product_name && <div className="op-meta-row">产品：{card.product_name}</div>}
      {card.batch_no && <div className="op-meta-row">令号：{card.batch_no}</div>}
      {card.accept_time && (
        <div className="op-meta-row op-meta-time">接受时间：{formatOpTime(card.accept_time)}</div>
      )}
      {card.complete_time && (
        <div className="op-meta-row op-meta-time">完成时间：{formatOpTime(card.complete_time)}</div>
      )}
      {card.accept_operator_name && <div className="op-meta-row">操作人：{card.accept_operator_name}</div>}
      {card.progress != null && card.progress > 0 && card.status === 'in_progress' && (
        <div className="op-meta-row">
          进度：{card.progress}%
          <div className="op-progress-bar">
            <div className="op-progress-bar-fill" style={{ width: `${card.progress}%` }} />
          </div>
        </div>
      )}
    </div>
  );
  if (!beamColor) return cardNode;
  return (
    <BorderBeam
      // 卡片自带 overflow: hidden，流光层不再外扩，贴住卡片边框内侧
      outset={2}
      lineWidth={4}
      size={120}
      duration={5}
      color={beamColor}
    >
      {cardNode}
    </BorderBeam>
  );
}
