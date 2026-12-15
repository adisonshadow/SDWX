/**
 * 齐套 / 委外接口 → 后端 /api/ips/kit* + CRUD
 */
import { request } from '@/utils/request';
import type { ApiEnvelope } from '@/utils/request';
import { crudList, crudUpdate } from './crud';

export interface KitCheckResult {
  satisfied: boolean;
  total: number;
  satisfiedCount: number;
  missing: number;
}

export interface KitRequirementMaterial {
  materialNo?: string | null;
  name?: string | null;
  spec?: string | null;
  modelNo?: string | null;
  unit?: string | null;
  tagCodes?: string | null;
  binCode?: string | null;
  outsourceType?: string | null;
}

export interface KitRequirementOutsourcing {
  id?: string;
  orderNo?: string | null;
  partCode?: string | null;
  partName?: string | null;
  status?: string | null;
  issuedAt?: string | null;
  returnedAt?: string | null;
  outsourceParty?: string | null;
}

export interface KitRequirementRow {
  id?: string;
  name?: string | null;
  remark?: string | null;
  dimension?: string | null;
  materialId?: string | null;
  materialLabel?: string | null;
  material?: KitRequirementMaterial | null;
  outsourcingId?: string | null;
  outsourcing?: KitRequirementOutsourcing | null;
  satisfied?: boolean;
}

export interface KitCardSummary {
  id?: string;
  workCardNo?: string;
  name?: string | null;
  status?: string | null;
  priority?: string | null;
  plannedDate?: string | null;
  plannedHalfDay?: string | null;
  standardHours?: string | number | null;
  workshopOrderId?: string | null;
  workshopOrderNo?: string | null;
  workstationId?: string | null;
  workstationName?: string | null;
  operationName?: string | null;
}

export interface KitRequirementDetail {
  items: KitRequirementRow[];
  total?: number;
  workCard?: KitCardSummary | null;
  outsourcing?: KitRequirementOutsourcing[];
}

/** 某工卡齐套需求列表 */
export function getKitRequirements(workCardId: string) {
  return request<KitRequirementDetail>(`/api/ips/kit/requirements/${workCardId}`);
}

/** 齐套校验 */
export function checkKit(workCardId: string): Promise<ApiEnvelope<KitCheckResult>> {
  return request(`/api/ips/kit/check/${workCardId}`, { method: 'POST' });
}

/** 确认齐套满足（requirementIds 缺省 = 该工卡全部未满足项） */
export function confirmKit(workCardId: string, requirementIds?: string[]) {
  return request<{ updated: number; kit: KitCheckResult }>(`/api/ips/workcards/${workCardId}/kit/confirm`, {
    method: 'POST',
    data: requirementIds ? { requirementIds } : {},
  });
}

/** 全量齐套需求（缺项追踪） */
export function listKitRequirements(params: Record<string, unknown> = {}) {
  return crudList('production', 'WorkCardKitRequirement', params);
}

/** 委外记录列表 */
export function listOutsourcing(params: Record<string, unknown> = {}) {
  return crudList('production', 'WorkCardOutsourcing', params);
}

/** 更新委外记录（如标记返回） */
export function updateOutsourcing(id: string, body: Record<string, unknown>) {
  return crudUpdate('production', 'WorkCardOutsourcing', id, body);
}
