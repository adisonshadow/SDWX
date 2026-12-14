/**
 * 生产大屏接口（高级产线业务 → 生产大屏）
 */
import { request } from '@/utils/request';

export interface ScreenKpi {
  code: string;
  label: string;
  value: number;
  /** 计划值（如「今日完工」的今日计划工卡数） */
  planned?: number;
  unit?: string;
  sub: string;
}

export interface ScreenOverview {
  generatedAt: string;
  kpis: ScreenKpi[];
  orders: {
    stats: Record<string, number>;
    total: number;
    active: Array<{
      no: string;
      product: string;
      status: string;
      cards: number;
      done: number;
      planEnd: string | null;
    }>;
  };
  cards: {
    stats: Record<string, number>;
    total: number;
    active: number;
    done: number;
  };
  trend: {
    anchorDate: string;
    days: Array<{ label: string; date: string; value: number }>;
    total: number;
  };
  zones: Array<{ zone: string; count: number }>;
  stations: Array<{ no: string; name: string; zone: string; cards: number; hours: number }>;
  calls: {
    open: Array<{
      id: string;
      station: string;
      type: string;
      typeName: string;
      lightColor: string | null;
      status: string;
      waitingMin: number;
      content: string;
      at: string | null;
    }>;
    stats: { sent: number; accepted: number; completed: number; total: number };
  };
  alerts: {
    open: Array<{ code: string; level: string; type: string; content: string; at: string | null }>;
    stats: { unresolved: number; total: number };
  };
  quality: { total: number; pass: number; fail: number; pending: number; fpy: number };
  kit: {
    total: number;
    satisfied: number;
    rate: number;
    unsatisfied: Array<{ card: string; dimension: string; dimensionLabel: string }>;
  };
  parts: { total: number; processing: number; done: number; scrapped: number };
}

/** 生产大屏总览 */
export function getScreenOverview() {
  return request<ScreenOverview>('/api/ips/screen/overview');
}
