/**
 * WBS 接口 → 后端 /api/ips/wbs*
 */
import { request } from '@/utils/request';

/** WBS 多级树（按令号；同时返回令号信息与工卡/计划时段，避免 >100 截断） */
export function getWbsTree(workshopOrderId: string) {
  return request<WbsTreeData>(`/api/ips/wbs/trees/${workshopOrderId}`);
}

export interface WbsNodeUpdateBody {
  code?: string;
  name?: string;
  level?: number;
  nodeType?: 'ROOT' | 'TASK' | 'GROUP' | 'PHASE' | 'PACKAGE';
  parentId?: string | null;
  sortOrder?: number;
  workstationId?: string | null;
  status?: string;
  remark?: string | null;
}

/** 更新 WBS 节点（后端做编码唯一/父节点同令号/不成环/层级一致校验） */
export function updateWbsNode(id: string, body: WbsNodeUpdateBody) {
  return request(`/api/ips/wbs/nodes/${id}`, { method: 'PATCH', data: body });
}

export interface WbsPlanSlotDto {
  id?: string | null;
  date: string;
  halfDay: 'AM' | 'PM' | string;
  hours: number;
  seq: number;
  workstationId?: string | null;
}

export interface WbsOrderInfo {
  id?: string;
  workshopOrderNo?: string;
  name?: string;
  status?: string;
  repairMethod?: string;
  planStartDate?: string | null;
  planEndDate?: string | null;
}

export interface WbsTreeData {
  tree: Array<Record<string, any>>;
  total: number;
  order?: WbsOrderInfo | null;
  cards?: Array<Record<string, any>>;
  editableStatuses?: string[];
  /** 当前用户是否具备单台计划写权限（ips:wbs:write：产品技术员/生产准备技术员；超管直通） */
  canWrite?: boolean;
  writeDeniedReason?: string | null;
}

/** 调整任务计划时段（后端校验只读/日期/DAG，并同步工卡、单台任务、计划时段） */
export function adjustWbsNodePlan(
  nodeId: string,
  body: { plannedDate: string; plannedHalfDay: 'AM' | 'PM' },
) {
  return request<{ warnings?: string[] }>(`/api/ips/wbs/nodes/${nodeId}/plan`, {
    method: 'PATCH',
    data: body,
  });
}

/** 切换工时（仅未开工且未生成计划时段的任务可切换；同步 WBS 预计工时） */
export function switchWbsNodeHours(nodeId: string, hours: number) {
  return request(`/api/ips/wbs/nodes/${nodeId}/hours`, { method: 'PATCH', data: { hours } });
}

/** 批量顺延（仅未开工 TASK；后端做只读/DAG 校验；返回 shifted/skipped/warnings） */
export function postponeWbsNodes(nodeIds: string[], days: number) {
  return request<{
    postponed: number;
    shiftedTasks: number;
    shiftedSlots: number;
    skipped?: Array<{ nodeId: string; code?: string; reason: string }>;
    warnings?: string[];
  }>('/api/ips/wbs/nodes/postpone', { method: 'POST', data: { nodeIds, days } });
}
