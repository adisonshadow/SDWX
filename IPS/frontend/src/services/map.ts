/**
 * 产线地图接口 → /api/ips/overview/map
 */
import { request } from '@/utils/request';

export interface MapStationCard {
  id: string;
  no: string;
  status: string;
  statusLabel: string;
  orderNo: string;
  productModel: string;
  hours: number;
  priority: string;
}

export interface MapStation {
  id: string;
  no: string;
  name: string;
  zone: string;
  zoneLabel: string;
  areaType: string;
  stationType: string;
  enabled: boolean;
  wip: number;
  calls: number;
  cards: MapStationCard[];
}

export interface MapZone {
  key: string;
  label: string;
  stationCount: number;
  wip: number;
  calls: number;
  stations: MapStation[];
}

export interface MapKpi {
  code: string;
  label: string;
  value: number;
  /** 计划值（如「今日完工」的今日计划工卡数） */
  planned?: number;
  unit?: string;
  sub: string;
}

export interface MapCall {
  id: string;
  stationNo: string;
  stationName: string;
  typeName: string;
  status: string;
  waitingMin: number;
  content: string;
}

export interface MapAlert {
  code: string;
  level: string;
  type: string;
  content: string;
  at: string | null;
}

export interface MapOverview {
  generatedAt: string;
  today: string;
  kpis: MapKpi[];
  zones: MapZone[];
  calls: MapCall[];
  alerts: MapAlert[];
}

export function getMapOverview() {
  return request<MapOverview>('/api/ips/overview/map');
}
