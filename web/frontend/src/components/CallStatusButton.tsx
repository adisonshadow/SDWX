/**
 * 顶栏喇叭（「更多」左边那颗）：颜色与安灯保持一致。
 *
 * 规则和 /api/andon/status 一致：
 * - 还有未接受（sent）的呼叫：按呼叫类型亮红/黄，多条时红优先；
 * - 只剩已接受（accepted）：绿；
 * - 没有未结束的呼叫：熄灭（暗灰）。
 * 点开显示本工位最近一条呼叫。已取消、发出超过 10 分钟，或已被更新的呼叫顶掉时不显示。
 */
import { useEffect, useMemo, useState } from 'react';
import { Modal } from 'antd';
import { SoundOutlined } from '@ant-design/icons';
import { get } from '../api/request';
import { formatOpTime } from '../utils/time';
import { CALL_TYPE_LABELS, type NotificationLog } from '@fmms/shared';

const TEN_MINUTES = 10 * 60 * 1000;
/** 呼叫类型没配 lightColor 时的兜底，与 andon 接口一致：故障类红灯，其余黄灯 */
const FALLBACK_RED = new Set(['tool_fault', 'equipment_fault']);
const STATUS_LABEL: Record<string, string> = {
  sent: '已发出',
  accepted: '已接受',
  completed: '处理完成',
  cancelled: '已取消',
};

type LightColor = 'red' | 'yellow';
type AndonTone = LightColor | 'green' | 'off';

function lightOf(type: string, lightColors: Record<string, LightColor>): LightColor {
  return lightColors[type] ?? (FALLBACK_RED.has(type) ? 'red' : 'yellow');
}

/** 和 web BFF GET /api/andon/status 同一套取色规则 */
function andonTone(items: NotificationLog[], lightColors: Record<string, LightColor>): AndonTone {
  const open = items.filter((item) => item.status === 'sent' || item.status === 'accepted');
  const pending = open.filter((item) => item.status === 'sent');
  if (pending.length > 0) {
    return pending.some((item) => lightOf(item.call_type, lightColors) === 'red') ? 'red' : 'yellow';
  }
  return open.length > 0 ? 'green' : 'off';
}

function latestVisible(items: NotificationLog[]): NotificationLog | null {
  const sorted = [...items].sort((a, b) => String(b.call_time).localeCompare(String(a.call_time)));
  const latest = sorted[0];
  if (!latest) return null;
  if (latest.status === 'cancelled') return null;
  const sentAt = Date.parse(latest.call_time);
  if (!Number.isFinite(sentAt) || Date.now() - sentAt > TEN_MINUTES) return null;
  if (latest.status !== 'sent' && latest.status !== 'accepted' && latest.status !== 'completed') return null;
  return latest;
}

export default function CallStatusButton({ stationCode }: { stationCode?: string }) {
  const [items, setItems] = useState<NotificationLog[]>([]);
  const [names, setNames] = useState<Record<string, string>>({ ...CALL_TYPE_LABELS });
  const [lightColors, setLightColors] = useState<Record<string, LightColor>>({});
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!stationCode) {
      setItems([]);
      return;
    }
    let stopped = false;
    const load = () => {
      get<{ items: NotificationLog[] }>(`/api/op/calls?station_code=${encodeURIComponent(stationCode)}`)
        .then((data) => {
          if (!stopped) setItems(data.items ?? []);
        })
        .catch(() => {
          if (!stopped) setItems([]);
        });
    };
    load();
    const timer = window.setInterval(load, 4000);
    window.addEventListener('fmms-call-sent', load);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('fmms-call-sent', load);
    };
  }, [stationCode]);

  useEffect(() => {
    get<{ items: Array<{ code: string; name: string; light_color?: string }> }>('/api/op/call-types')
      .then((data) => {
        const next = { ...CALL_TYPE_LABELS } as Record<string, string>;
        const colors: Record<string, LightColor> = {};
        for (const item of data.items ?? []) {
          next[item.code] = item.name;
          colors[item.code] = item.light_color === 'red' ? 'red' : 'yellow';
        }
        setNames(next);
        setLightColors(colors);
      })
      .catch(() => undefined);
  }, []);

  const call = useMemo(() => latestVisible(items), [items]);
  const tone = useMemo(() => andonTone(items, lightColors), [items, lightColors]);

  if (!call) return null;
  const status = call.status || 'sent';
  const typeName = names[call.call_type] || call.call_type;

  return (
    <>
      <button
        type="button"
        className={`op-header-btn op-call-status-btn is-${tone}`}
        aria-label="最近呼叫"
        onClick={() => setOpen(true)}
      >
        <SoundOutlined />
      </button>
      <Modal title="呼叫状态" open={open} onCancel={() => setOpen(false)} footer={null} centered>
        <p>类型：{typeName}</p>
        <p>问题描述：{call.call_content || '无'}</p>
        <p>当前状态：{STATUS_LABEL[status] || status}</p>
        <p>接受人：{call.accepted_by || '—'}</p>
        <p>接受时间：{formatOpTime(call.accepted_at) || '—'}</p>
        <p>完成时间：{formatOpTime(call.completed_at) || '—'}</p>
      </Modal>
    </>
  );
}
