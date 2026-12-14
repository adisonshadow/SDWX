/**
 * 物料主数据接口 → /api/ips/materials*、/api/ips/material-tags*、/api/ips/material-series*、
 * /api/ips/material-substitutions*
 *
 * 后端聚合检索（标签/关键字在 BFF 内存过滤），失败统一抛 BizError。
 */
import { request } from '@/utils/request';

export interface TagChip {
  tagCode: string;
  tagName: string;
  tagGroup: string;
  color?: string | null;
}

export interface MaterialDto {
  id: string;
  materialNo: string;
  name?: string | null;
  spec?: string | null;
  modelNo?: string | null;
  industryCode?: string | null;
  manufacturer?: string | null;
  unit?: string | null;
  tagCodes?: string | null;
  tags: TagChip[];
  role: 'ROOT' | 'ASSEMBLY' | 'PART';
  isLarge: boolean;
  isCollaboration: boolean;
  seriesId?: string | null;
  enabled?: boolean | null;
  independentRepair?: boolean;
  nodeType?: string | null;
  outsourceType?: string | null;
  outsourceParty?: string | null;
  binCode?: string | null;
  remark?: string | null;
  refCount: { bomNodes: number; operations: number };
  created_at?: string;
  updated_at?: string;
}

export interface MaterialRefInfo {
  bomNodeId: string;
  bomSchemeId: string;
  bomNo?: string | null;
  schemeName?: string | null;
  productModel?: string | null;
  versionStatus?: string | null;
  itemNo?: string | null;
  pathLabel?: string | null;
  quantity?: number | null;
}

export interface OperationRefInfo {
  operationMaterialId: string;
  operationId: string;
  operationNo?: string | null;
  operationName?: string | null;
  quantity?: number | null;
}

export interface MaterialTagDto {
  id: string;
  tagCode: string;
  tagName: string;
  tagGroup: string;
  exclusive?: boolean | null;
  color?: string | null;
  sortOrder?: number | null;
  enabled?: boolean | null;
  usedCount?: number;
}

export interface MaterialSeriesDto {
  id: string;
  seriesCode: string;
  seriesName?: string | null;
  baseNo?: string | null;
  category?: string | null;
  enabled?: boolean | null;
  members?: Array<{
    id?: string;
    materialNo: string;
    name?: string | null;
    modelNo?: string | null;
    unit?: string | null;
    enabled?: boolean;
  }>;
}

export interface SubstitutionDto {
  id: string;
  substitutionNo: string;
  fromMaterialId: string;
  toMaterialId: string;
  relationType: string;
  scopeModel?: string | null;
  scopeBatch?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  approvalNo?: string | null;
  enabled?: boolean | null;
  remark?: string | null;
  fromMaterialNo?: string | null;
  fromMaterialName?: string | null;
  toMaterialNo?: string | null;
  toMaterialName?: string | null;
}

export interface MaterialListParams {
  keyword?: string;
  tagCodes?: string[] | string;
  tagMode?: 'and' | 'or';
  role?: string;
  enabled?: boolean;
  seriesId?: string;
  page?: number;
  pageSize?: number;
  sort?: string;
  withRefs?: boolean;
}

function toQuery(params: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      q.set(k, v.join(','));
      continue;
    }
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

// ============ 物料 ============

export function listMaterialsPage(params: MaterialListParams = {}) {
  return request(`/api/ips/materials${toQuery(params as Record<string, unknown>)}`);
}

export function listMaterialOptions(
  params: { keyword?: string; tagCodes?: string[]; role?: string; limit?: number; includeDisabled?: boolean } = {},
) {
  return request(`/api/ips/materials/options${toQuery(params as Record<string, unknown>)}`);
}

export function getMaterialDetail(id: string) {
  return request(`/api/ips/materials/${id}`);
}

export function createMaterial(body: Record<string, unknown>) {
  return request('/api/ips/materials', { method: 'POST', data: body });
}

export function updateMaterial(id: string, body: Record<string, unknown>) {
  return request(`/api/ips/materials/${id}`, { method: 'PATCH', data: body });
}

export function duplicateMaterial(id: string, body: Record<string, unknown> = {}) {
  return request(`/api/ips/materials/${id}/duplicate`, { method: 'POST', data: body });
}

// ============ 标签字典 ============

export function listMaterialTags() {
  return request('/api/ips/material-tags');
}

export function createMaterialTag(body: Record<string, unknown>) {
  return request('/api/ips/material-tags', { method: 'POST', data: body });
}

export function updateMaterialTag(id: string, body: Record<string, unknown>) {
  return request(`/api/ips/material-tags/${id}`, { method: 'PATCH', data: body });
}

export function deleteMaterialTag(id: string) {
  return request(`/api/ips/material-tags/${id}`, { method: 'DELETE' });
}

// ============ 物料族 ============

export function listMaterialSeries() {
  return request('/api/ips/material-series');
}

export function createMaterialSeries(body: Record<string, unknown>) {
  return request('/api/ips/material-series', { method: 'POST', data: body });
}

export function updateMaterialSeries(id: string, body: Record<string, unknown>) {
  return request(`/api/ips/material-series/${id}`, { method: 'PATCH', data: body });
}

/** 删除物料族（被物料引用时后端返回 400，需先解除归属） */
export function deleteMaterialSeries(id: string) {
  return request(`/api/ips/material-series/${id}`, { method: 'DELETE' });
}

// ============ 替代关系 ============

export function listMaterialSubstitutions(params: { materialId?: string } = {}) {
  return request(`/api/ips/material-substitutions${toQuery(params as Record<string, unknown>)}`);
}

export function createMaterialSubstitution(body: Record<string, unknown>) {
  return request('/api/ips/material-substitutions', { method: 'POST', data: body });
}

export function updateMaterialSubstitution(id: string, body: Record<string, unknown>) {
  return request(`/api/ips/material-substitutions/${id}`, { method: 'PATCH', data: body });
}

export function deleteMaterialSubstitution(id: string) {
  return request(`/api/ips/material-substitutions/${id}`, { method: 'DELETE' });
}
