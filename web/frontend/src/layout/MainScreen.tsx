/**
 * MainScreen — 主屏
 *
 * 页面与 URL 同步：
 *   /OPWeb                     入口（按已选工位跳到工卡列表或工位选择）
 *   /OPWeb/station             工位类型 / 工位选择，可带 ?type=sorting
 *   /OPWeb/cards               当前工位工卡列表
 *   /OPWeb/cards/:cardId       工卡详情（可直接用 URL 打开）
 *   /OPWeb/device-register     测量设备管理
 */
import { useCallback, useEffect } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Spin } from 'antd';
import { useOpContext } from './OPContext';
import { useLocalConfig } from '../hooks/useLocalConfig';
import StationSelect from '../pages/op/StationSelect';
import WorkCardList from '../pages/op/WorkCardList';
import WorkCardDetail from '../pages/op/WorkCardDetail';
import DeviceRegister from '../pages/op/DeviceRegister';
import { OP_WORKSTATION_TYPES, type WorkstationType } from '@fmms/shared';

function isWorkstationType(value: string | null): value is WorkstationType {
  return !!value && (OP_WORKSTATION_TYPES as readonly string[]).includes(value);
}

export function MainScreen() {
  const ctx = useOpContext();
  const {
    setRequestRegister,
    setSelectedCardId,
    setWorkstationType,
    broadcastDeselectCard,
    broadcastSelectCard,
    broadcastSwitchStation,
  } = ctx;
  const { config, updateConfig, loading } = useLocalConfig();
  const location = useLocation();
  const navigate = useNavigate();

  const path = location.pathname.replace(/\/+$/, '') || '/OPWeb';
  const cardMatch = path.match(/^\/OPWeb\/cards\/([^/]+)$/);
  const cardId = cardMatch ? decodeURIComponent(cardMatch[1]) : undefined;
  const typeParam = new URLSearchParams(location.search).get('type');

  // 仅五种工位类型可选；历史配置若停在专机工位（special），按未选择处理并回工位选择页
  const rawSelectedType = config?.selected_station_type ?? ctx.workstationType;
  const selectedType = isWorkstationType(rawSelectedType ?? null) ? rawSelectedType : undefined;
  const selectedCode = config?.selected_station_code;
  const stationEntry = selectedType
    ? `/OPWeb/station?type=${encodeURIComponent(selectedType)}`
    : '/OPWeb/station';
  const cardsEntry = selectedCode ? '/OPWeb/cards' : stationEntry;

  // 「进入设备注册」回调挂到 context，供 More 弹窗触发
  useEffect(() => {
    setRequestRegister(() => navigate('/OPWeb/device-register'));
    return () => setRequestRegister(undefined);
  }, [navigate, setRequestRegister]);

  // 直接用 /OPWeb/cards/:id 打开时，把工卡同步到 context（副屏/公共组件会用到）
  useEffect(() => {
    if (cardId && ctx.selectedCardId !== cardId) {
      ctx.setSelectedCardId(cardId);
    }
  }, [cardId, ctx.selectedCardId, ctx.setSelectedCardId]);

  // 浏览器后退/直接打开列表页时，清掉详情页留下的选中工卡
  useEffect(() => {
    if (!cardId && ctx.selectedCardId) {
      ctx.setSelectedCardId(undefined);
      ctx.broadcastDeselectCard();
    }
  }, [cardId, ctx.selectedCardId, ctx.setSelectedCardId, ctx.broadcastDeselectCard]);

  const handleStationSelected = useCallback((code: string, type: WorkstationType, name: string) => {
    void updateConfig({
      selected_station_code: code,
      selected_station_type: type,
      selected_station_name: name,
    });
    setWorkstationType(type);
    broadcastSwitchStation(type);
    navigate('/OPWeb/cards', { replace: true });
  }, [updateConfig, setWorkstationType, broadcastSwitchStation, navigate]);

  const handleTypeChange = useCallback((type?: WorkstationType) => {
    navigate(type ? `/OPWeb/station?type=${encodeURIComponent(type)}` : '/OPWeb/station', {
      replace: true,
    });
  }, [navigate]);

  const handleCardSelect = useCallback((id: string) => {
    setSelectedCardId(id);
    if (selectedType) broadcastSelectCard(id, selectedType);
    navigate(`/OPWeb/cards/${encodeURIComponent(id)}`);
  }, [setSelectedCardId, broadcastSelectCard, selectedType, navigate]);

  const handleCardBack = useCallback(() => {
    setSelectedCardId(undefined);
    broadcastDeselectCard();
    navigate(cardsEntry, { replace: true });
  }, [setSelectedCardId, broadcastDeselectCard, cardsEntry, navigate]);

  const handleRegisterBack = useCallback(() => {
    navigate(cardsEntry, { replace: true });
  }, [cardsEntry, navigate]);

  // 等本地工位配置读完再决定入口，避免先跳到工位选择又被配置覆盖
  if (loading) {
    return (
      <div
        className="op-body"
        style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 320 }}
      >
        <Spin size="large" />
      </div>
    );
  }

  // 入口：已选具体工位直接进工卡列表，否则进入工位选择
  if (path === '/OPWeb') {
    return <Navigate to={cardsEntry} replace />;
  }

  // 工位选择（支持 ?type=sorting 直接进入某类型；不带 type 时显示类型列表）
  if (path === '/OPWeb/station') {
    const initialType = isWorkstationType(typeParam) ? typeParam : undefined;
    return (
      <StationSelect
        initialType={initialType}
        onSelected={handleStationSelected}
        onTypeChange={handleTypeChange}
      />
    );
  }

  // 测量设备管理
  if (path === '/OPWeb/device-register') {
    return <DeviceRegister onBack={handleRegisterBack} />;
  }

  // 工卡详情：URL 里的 cardId 就是页面内容，可直接刷新/分享
  if (cardId) {
    return <WorkCardDetail cardId={cardId} onBack={handleCardBack} />;
  }

  // 工卡列表
  if (path === '/OPWeb/cards') {
    if (!selectedType || !selectedCode) {
      return <Navigate to={stationEntry} replace />;
    }
    return <WorkCardList stationType={selectedType} onSelectCard={handleCardSelect} />;
  }

  return <Navigate to="/OPWeb" replace />;
}
