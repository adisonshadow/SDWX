/**
 * OPMoreModal — 更多功能弹窗
 *
 * 呼叫、登出、切换工位、设置（字体大小 / 默认全屏）、副屏开关与主副屏全屏
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Modal, Switch, App } from 'antd';
import {
  ArrowLeftOutlined,
  LogoutOutlined,
  PhoneOutlined,
  ReloadOutlined,
  SettingOutlined,
  SwapOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { logout } from '../auth/auth';
import { fetchWorkstations } from '../api/opApi';
import { isSecondaryScreen } from '../layout/opScreenMode';
import { useLocalConfig, useLocalHabits } from '../hooks/useLocalConfig';
import { useOpContext } from '../layout/OPContext';
import CallModal from './CallModal';
import {
  OP_FONT_SCALE_LABELS,
  OP_FONT_SCALES,
} from '../hooks/useOpFontScale';
import {
  OP_WORKSTATION_TYPES,
  WORKSTATION_TYPE_LABELS,
  type WorkstationType,
} from '@fmms/shared';

type MoreView = 'main' | 'station' | 'settings';

export default function OPMoreModal({
  open,
  onClose,
  stationCode,
  onRefresh,
}: {
  open: boolean;
  onClose: () => void;
  stationCode?: string;
  onRefresh?: () => void;
}) {
  const { message, modal } = App.useApp();
  const ctx = useOpContext();
  const { config, updateConfig, isElectron } = useLocalConfig();
  const { updateHabits, setFontScale, getFontScale } = useLocalHabits();
  const currentFontScale = getFontScale();
  const navigate = useNavigate();
  const location = useLocation();
  const isSecondary = isSecondaryScreen(location.pathname, location.search);
  const [view, setView] = useState<MoreView>('main');
  const [callOpen, setCallOpen] = useState(false);
  const [mainFullscreen, setMainFullscreen] = useState(false);
  const [secondaryFullscreen, setSecondaryFullscreen] = useState(false);
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  /** 工位类型 → 工位编号（右侧展示；同一类型多个时用 / 分隔） */
  const [stationCodes, setStationCodes] = useState<Partial<Record<WorkstationType, string[]>>>({});

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetchWorkstations()
      .then((res) => {
        if (cancelled) return;
        const grouped: Partial<Record<WorkstationType, string[]>> = {};
        for (const ws of res.items) {
          if (!ws.station_type || !ws.station_code) continue;
          const key = ws.station_type as WorkstationType;
          grouped[key] = [...(grouped[key] ?? []), ws.station_code];
        }
        setStationCodes(grouped);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !isElectron) return;
    const api = window.electronAPI;
    if (!api?.getMainFullscreen) return;

    void Promise.all([
      api.getMainFullscreen!(),
      api.getSecondaryFullscreen?.() ?? Promise.resolve(false),
      api.getSecondaryOpen?.() ?? Promise.resolve(false),
    ]).then(([mainFs, secFs, secOpen]) => {
      setMainFullscreen(mainFs);
      setSecondaryFullscreen(secFs);
      setSecondaryOpen(secOpen);
    });

    const off = api.onSecondaryChanged?.((next) => setSecondaryOpen(next));
    return () => off?.();
  }, [open, isElectron]);

  const handleClose = () => {
    setView('main');
    onClose();
  };

  const handleLogout = () => {
    modal.confirm({
      title: '确认登出',
      content: '登出后需重新登录 SSO',
      okText: '登出',
      cancelText: '取消',
      onOk: () => logout(),
    });
  };

  const switchStation = (key: string) => {
    if (key === '__select__') {
      updateConfig({
        selected_station_type: undefined,
        selected_station_code: undefined,
        selected_station_name: undefined,
      });
      ctx.setWorkstationType(undefined);
      ctx.broadcastSwitchStation(undefined);
    } else {
      const type = key as WorkstationType;
      // 切换类型时清空具体工位，进入该类型的工位选择
      updateConfig({
        selected_station_type: type,
        selected_station_code: undefined,
        selected_station_name: undefined,
      });
      ctx.setWorkstationType(type);
      ctx.broadcastSwitchStation(type);
    }
    ctx.setSelectedCardId(undefined);
    ctx.broadcastDeselectCard();
    if (!isSecondary) {
      navigate(
        key === '__select__'
          ? '/OPWeb/station'
          : `/OPWeb/station?type=${encodeURIComponent(key)}`,
        { replace: true },
      );
    }
    message.success('工位已切换');
    handleClose();
  };

  const handleRefresh = () => {
    if (onRefresh) onRefresh();
    else window.location.reload();
    handleClose();
  };

  const handleMainFullscreen = async (checked: boolean) => {
    setMainFullscreen(checked);
    try {
      const api = window.electronAPI;
      if (!api?.setMainFullscreen) {
        message.warning('请重启工位客户端以启用全屏控制');
        setMainFullscreen(!checked);
        return;
      }
      const next = await api.setMainFullscreen(checked);
      setMainFullscreen(next);
      updateHabits({ main_fullscreen: next });
    } catch (e) {
      setMainFullscreen(!checked);
      message.error(`主屏全屏切换失败: ${(e as Error).message}`);
    }
  };

  const handleSecondaryFullscreen = async (checked: boolean) => {
    setSecondaryFullscreen(checked);
    try {
      const api = window.electronAPI;
      if (!api?.setSecondaryFullscreen) {
        message.warning('请重启工位客户端以启用全屏控制');
        setSecondaryFullscreen(!checked);
        return;
      }
      const next = await api.setSecondaryFullscreen(checked);
      setSecondaryFullscreen(next);
      updateHabits({ secondary_fullscreen: next });
    } catch (e) {
      setSecondaryFullscreen(!checked);
      message.error(`副屏全屏切换失败: ${(e as Error).message}`);
    }
  };

  /** 开关副屏（Electron：IPC 控制；浏览器：弹窗） */
  const handleSecondaryToggle = async () => {
    const api = window.electronAPI;
    try {
      if (api?.toggleSecondary) {
        const next = await api.toggleSecondary();
        setSecondaryOpen(next);
        return;
      }
      // 浏览器：window.open 副屏
      const popup = window.open(`${window.location.origin}/OPWeb/secondary`, 'fmms-secondary', 'popup=yes');
      if (!popup) {
        message.warning('无法打开副屏窗口，请检查浏览器弹窗拦截设置');
        return;
      }
      setSecondaryOpen(true);
    } catch (e) {
      message.error(`副屏切换失败: ${(e as Error).message}`);
    }
  };

  const title =
    view === 'station' ? '切换工位' : view === 'settings' ? '设置' : '更多';

  return (
    <>
      <Modal
        title={
          view === 'main' ? (
            title
          ) : (
            <button
              type="button"
              className="op-more-back"
              onClick={() => setView('main')}
            >
              <ArrowLeftOutlined />
              {title}
            </button>
          )
        }
        open={open}
        onCancel={handleClose}
        footer={null}
        width={480}
        destroyOnHidden
        afterClose={() => setView('main')}
      >
        {view === 'main' && (
          <>
            <div className="op-more-menu op-more-menu-grid" style={{ marginTop: 30 }}>
              <button
                type="button"
                className="op-more-item"
                onClick={() => {
                  handleClose();
                  setCallOpen(true);
                }}
              >
                <PhoneOutlined />
                <span>呼叫</span>
              </button>
              <button
                type="button"
                className="op-more-item"
                onClick={() => {
                  handleClose();
                  ctx.requestRegister?.();
                }}
                disabled={!ctx.requestRegister}
              >
                <ToolOutlined />
                <span>测量设备管理</span>
              </button>
              <button type="button" className="op-more-item" onClick={() => setView('station')}>
                <SwapOutlined />
                <span>切换工位</span>
              </button>
              <button type="button" className="op-more-item" onClick={() => setView('settings')}>
                <SettingOutlined />
                <span>设置</span>
              </button>
              <button type="button" className="op-more-item" onClick={handleRefresh}>
                <ReloadOutlined />
                <span>刷新</span>
              </button>
              <button type="button" className="op-more-item op-more-item-danger" onClick={handleLogout}>
                <LogoutOutlined />
                <span>登出</span>
              </button>
            </div>

            {isElectron && (
              <div className="op-more-display-controls">
                <div className="op-more-settings-row">
                  <span>副屏</span>
                  <Switch checked={secondaryOpen} onChange={() => void handleSecondaryToggle()} />
                </div>
                {secondaryOpen && (
                  <>
                    <div className="op-more-settings-row">
                      <span>主屏全屏</span>
                      <Switch checked={mainFullscreen} onChange={(v) => void handleMainFullscreen(v)} />
                    </div>
                    <div className="op-more-settings-row">
                      <span>副屏全屏</span>
                      <Switch
                        checked={secondaryFullscreen}
                        onChange={(v) => void handleSecondaryFullscreen(v)}
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}

        {view === 'station' && (
          <div className="op-more-menu">
            {OP_WORKSTATION_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className="op-more-item"
                onClick={() => switchStation(type)}
              >
                <SwapOutlined />
                <span className="op-more-item-label">{WORKSTATION_TYPE_LABELS[type]}</span>
                {stationCodes[type]?.length ? (
                  <span className="op-more-item-code">{stationCodes[type].join(' / ')}</span>
                ) : null}
              </button>
            ))}
            <button
              type="button"
              className="op-more-item"
              onClick={() => switchStation('__select__')}
            >
              <SwapOutlined />
              <span>重新选择工位</span>
            </button>
          </div>
        )}

        {view === 'settings' && (
          <div className="op-more-settings">
            <div className="op-more-settings-label">字体大小</div>
            <div key={currentFontScale} className="op-font-scale-group" role="radiogroup" aria-label="字体大小">
              {OP_FONT_SCALES.map((scale) => (
                <label key={scale} className="op-font-scale-option">
                  <input
                    type="radio"
                    name="op-font-scale"
                    value={scale}
                    defaultChecked={currentFontScale === scale}
                    aria-label={`字体${OP_FONT_SCALE_LABELS[scale]}`}
                    onChange={() => setFontScale(scale)}
                  />
                  <span>{OP_FONT_SCALE_LABELS[scale]}</span>
                </label>
              ))}
            </div>

            {isElectron && (
              <>
                <div className="op-more-settings-label" style={{ marginTop: 24 }}>
                  显示
                </div>
                <div className="op-more-settings-row">
                  <span>默认全屏</span>
                  <Switch
                    checked={config?.default_fullscreen ?? false}
                    onChange={(checked) => updateConfig({ default_fullscreen: checked })}
                  />
                </div>
                <div className="op-more-settings-hint">下次启动时主屏/副屏的默认全屏状态</div>
              </>
            )}
          </div>
        )}
      </Modal>

      <CallModal open={callOpen} onClose={() => setCallOpen(false)} stationCode={stationCode} />
    </>
  );
}
