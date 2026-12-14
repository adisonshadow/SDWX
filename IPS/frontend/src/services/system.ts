/**
 * 基础配置 → 组织与用户（代理 EADAF IAM）
 */
import { request } from '@/utils/request';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';

export interface SystemDepartmentNode {
  department_id: string;
  name: string;
  parent_id?: string | null;
  description?: string | null;
  status?: string;
  department_type?: string;
  applications?: Array<{ application_id?: string; code?: string; name?: string }>;
  application_ids?: string[];
  children?: SystemDepartmentNode[];
  is_observer?: boolean;
  is_bound?: boolean;
  is_bound_root?: boolean;
}

export interface SystemRoleRow {
  role_id: string;
  role_name?: string;
  code?: string;
  status?: string;
  description?: string | null;
}

export interface SystemUserRow {
  user_id?: string;
  username?: string;
  name?: string;
  email?: string | null;
  phone?: string | null;
  status?: string;
  department_id?: string | null;
  Roles?: SystemRoleRow[];
  roles?: SystemRoleRow[];
  effective_roles?: SystemRoleRow[];
  role_codes?: string[];
}

async function unwrap<T>(res: unknown, fallback: string): Promise<T> {
  if (!isApiSuccess(res)) throw new Error(getApiErrorMessage(res, fallback));
  return (getApiData<T>(res) ?? ({} as T)) as T;
}

export function getSystemDepartments(): Promise<{
  items: SystemDepartmentNode[];
  total: number;
  app_id?: string | null;
  app_code?: string;
}> {
  return request('/api/ips/system/departments/tree').then((res) => unwrap(res, '读取组织架构失败'));
}

export function getSystemRoles(): Promise<{ items: SystemRoleRow[]; total: number }> {
  return request('/api/ips/system/roles').then((res) => unwrap(res, '读取角色失败'));
}

export function getSystemUsers(): Promise<{ items: SystemUserRow[]; total: number }> {
  return request('/api/ips/system/users').then((res) => unwrap(res, '读取用户失败'));
}

export function createSystemUser(body: {
  username: string;
  name: string;
  department_id: string;
  role_ids: string[];
  email?: string | null;
  phone?: string | null;
}): Promise<{ user: SystemUserRow; password: string }> {
  return request('/api/ips/system/users', { method: 'POST', data: body }).then((res) =>
    unwrap(res, '创建用户失败'),
  );
}

export function updateSystemUser(
  userId: string,
  body: {
    name?: string;
    department_id?: string;
    role_ids?: string[];
    email?: string | null;
    phone?: string | null;
    status?: string;
  },
): Promise<SystemUserRow> {
  return request(`/api/ips/system/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    data: body,
  }).then((res) => unwrap(res, '更新用户失败'));
}

export function createSystemDepartment(body: {
  parent_id: string;
  name: string;
  status?: string;
  description?: string;
}): Promise<SystemDepartmentNode> {
  return request('/api/ips/system/departments', { method: 'POST', data: body }).then((res) =>
    unwrap(res, '创建组织失败'),
  );
}

export function updateSystemDepartment(
  departmentId: string,
  body: {
    name?: string;
    status?: string;
    description?: string;
    parent_id?: string | null;
  },
): Promise<SystemDepartmentNode> {
  return request(`/api/ips/system/departments/${encodeURIComponent(departmentId)}`, {
    method: 'PUT',
    data: body,
  }).then((res) => unwrap(res, '更新组织失败'));
}
