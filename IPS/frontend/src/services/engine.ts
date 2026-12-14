/**
 * 排产引擎接口 → /api/ips/engine*
 */
import { request } from '@/utils/request';
import type { ApiEnvelope } from '@/utils/request';

export interface EngineStatus {
  running: boolean;
  lastRunAt: string | null;
  lastRunError: string | null;
  runCount: number;
  effected?: number;
  total?: number;
  skipped?: number;
}

export function getEngineStatus(): Promise<ApiEnvelope<EngineStatus>> {
  return request(`/api/ips/engine/status`);
}

/** 触发排产重算：不传 workshopOrderId 为全量；传入则只重算该令号的待生效工卡 */
export function runEngine(workshopOrderId?: string): Promise<ApiEnvelope<EngineStatus>> {
  return request(`/api/ips/engine/run`, {
    method: 'POST',
    ...(workshopOrderId ? { data: { workshopOrderId } } : {}),
  });
}
