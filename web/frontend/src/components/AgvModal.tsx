/**
 * AgvModal — AGV 物流弹窗（进站/出站大按钮）
 */
import { useEffect, useState } from 'react';
import { Modal, App, Input, Select, Spin } from 'antd';
import { LoginOutlined, LogoutOutlined } from '@ant-design/icons';
import { fetchWorkstations, requestAgv } from '../api/opApi';
import type { Workstation } from '@fmms/shared';

export default function AgvModal({
  open,
  onClose,
  cardId,
  fromStation,
}: {
  open: boolean;
  onClose: () => void;
  cardId?: string;
  fromStation?: string;
}) {
  const { message } = App.useApp();
  const [toStation, setToStation] = useState('');
  const [carrierInfo, setCarrierInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [stations, setStations] = useState<Workstation[]>([]);
  const [stationsLoading, setStationsLoading] = useState(false);

  // 目标工位从已配置工位里选，避免手输编码与 AgvTask 里的工位编码对不上
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStationsLoading(true);
    fetchWorkstations()
      .then((res) => {
        if (cancelled) return;
        setStations(res.items);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setStations([]);
        message.error(`工位列表加载失败: ${e.message}`);
      })
      .finally(() => {
        if (!cancelled) setStationsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, message]);

  const sortedStations = [...stations]
    .filter((ws) => !!ws.station_code)
    .sort((a, b) => a.station_code.localeCompare(b.station_code));
  const stationLabel = (ws: Workstation) =>
    ws.station_name ? `${ws.station_code} · ${ws.station_name}` : ws.station_code;
  const stationOptions = sortedStations.map((ws) => ({
    value: ws.station_code,
    label: stationLabel(ws),
  }));
  const fromStationWs = fromStation
    ? sortedStations.find((ws) => ws.station_code === fromStation)
    : undefined;
  const fromStationLabel = fromStationWs
    ? stationLabel(fromStationWs)
    : fromStation ?? '未选择';

  const handleAction = async (action: 'in' | 'out') => {
    if (!fromStation) {
      message.warning('请先选择工位');
      return;
    }
    setSubmitting(true);
    try {
      await requestAgv({
        action,
        from_station: fromStation,
        to_station: toStation.trim() || undefined,
        card_id: cardId,
        carrier_info: carrierInfo.trim() || undefined,
      });
      message.success(action === 'in' ? 'AGV 进站请求已发送' : 'AGV 出站请求已发送');
      setToStation('');
      setCarrierInfo('');
      onClose();
    } catch (e) {
      message.error(`AGV 请求失败: ${(e as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title="AGV 物流" open={open} onCancel={onClose} footer={null} width={440}>
      <div style={{ marginBottom: 16 }}>
        <div style={{ marginBottom: 8, color: 'var(--op-text-secondary)' }}>起始工位：{fromStationLabel}</div>
        <Select
          size="large"
          style={{ width: '100%' }}
          placeholder="目标工位（可选）"
          value={toStation || undefined}
          onChange={(value) => setToStation(value ?? '')}
          options={stationOptions}
          loading={stationsLoading}
          showSearch
          optionFilterProp="label"
          allowClear
          notFoundContent={stationsLoading ? <Spin size="small" /> : '暂无已配置工位'}
        />
        <Input
          style={{ marginTop: 10 }}
          value={carrierInfo}
          onChange={(e) => setCarrierInfo(e.target.value)}
          placeholder="载具/转运备注（可选，最多 255 字）"
          maxLength={255}
        />
      </div>
      <div style={{ display: 'flex', gap: 20, justifyContent: 'center', padding: '12px 0' }}>
        <button className="op-big-btn" disabled={submitting} onClick={() => handleAction('in')}>
          <LoginOutlined />
          进站
        </button>
        <button className="op-big-btn" disabled={submitting} onClick={() => handleAction('out')}>
          <LogoutOutlined />
          出站
        </button>
      </div>
    </Modal>
  );
}
