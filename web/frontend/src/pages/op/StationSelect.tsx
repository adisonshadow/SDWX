/**
 * StationSelect — 工位选择（两步：类型 → 具体工位）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Spin, Empty } from 'antd';
import { useOPHeader } from '../../layout/OPHeaderContext';
import { fetchWorkstations } from '../../api/opApi';
import {
  OP_WORKSTATION_TYPES,
  WORKSTATION_TYPE_LABELS,
  type WorkstationType,
  type Workstation,
} from '@fmms/shared';

export default function StationSelect({
  onSelected,
  onTypeChange,
  initialType,
}: {
  onSelected: (code: string, type: WorkstationType, name: string) => void;
  /** 类型变化时同步 URL（?type=...）；返回类型列表时传 undefined */
  onTypeChange?: (type?: WorkstationType) => void;
  /** 已选定类型时直接进入该类型的工位列表（如「切换工位」后） */
  initialType?: WorkstationType;
}) {
  const [selectedType, setSelectedType] = useState<WorkstationType | null>(initialType ?? null);
  const [stations, setStations] = useState<Workstation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const autoSelectedRef = useRef<string | null>(null);
  const handleBack = useCallback(() => {
    setSelectedType(null);
    autoSelectedRef.current = null;
    onTypeChange?.(undefined);
  }, [onTypeChange]);

  useEffect(() => {
    setSelectedType(initialType ?? null);
    autoSelectedRef.current = null;
  }, [initialType]);

  useEffect(() => {
    if (!selectedType) return;
    autoSelectedRef.current = null;
    setLoading(true);
    setError('');
    fetchWorkstations(selectedType)
      .then((res) => setStations(res.items))
      .catch((e: Error) => {
        setStations([]);
        setError(e.message);
      })
      .finally(() => setLoading(false));
  }, [selectedType]);

  // 该类型只有一个工位时直接进入，不再让操作员点一次
  useEffect(() => {
    if (!selectedType || loading || error || stations.length !== 1) return;
    const ws = stations[0];
    if (!ws.station_code) return;
    const type = (ws.station_type || selectedType) as WorkstationType;
    const key = `${selectedType}:${ws.station_code}`;
    if (autoSelectedRef.current === key) return;
    autoSelectedRef.current = key;
    onSelected(ws.station_code, type, ws.station_name);
  }, [selectedType, loading, error, stations, onSelected]);

  useOPHeader({
    title: selectedType ? WORKSTATION_TYPE_LABELS[selectedType] : '选择工位类型',
    onBack: selectedType ? handleBack : undefined,
  });

  if (!selectedType) {
    return (
      <div className="op-body">
          <div className="op-card-grid-3">
            {OP_WORKSTATION_TYPES.map((type) => (
              <div
                key={type}
                className="op-part-card"
                style={{ textAlign: 'center', minHeight: 120, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}
                onClick={() => {
                  setSelectedType(type);
                  onTypeChange?.(type);
                }}
              >
                <div className="op-part-name">{WORKSTATION_TYPE_LABELS[type]}</div>
              </div>
            ))}
          </div>
        </div>
    );
  }

  return (
    <div className="op-body">
        {loading || (stations.length === 1 && !!stations[0]?.station_code) ? (
          <div style={{ textAlign: 'center', padding: 48 }}>
            <Spin size="large" />
          </div>
        ) : error ? (
          <Empty description={`工位加载失败：${error}`} />
        ) : stations.length === 0 ? (
          <Empty description="该类型暂无已配置工位" />
        ) : (
          <div className="op-card-grid-2">
            {stations.map((ws) => (
              <div
                key={ws.id ?? ws.station_code}
                className="op-part-card"
                onClick={() => onSelected(ws.station_code, (ws.station_type || selectedType) as WorkstationType, ws.station_name)}
              >
                <div className="op-part-name">{ws.station_name}</div>
                <span className="op-part-badge pending">{ws.station_code}</span>
                {ws.location && (
                  <div className="op-meta-row" style={{ marginTop: 8, color: 'var(--op-text-secondary)' }}>
                    位置：{ws.location}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
    </div>
  );
}
