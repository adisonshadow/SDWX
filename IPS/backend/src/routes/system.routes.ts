/**
 * IPS 系统管理 → 组织与用户（移植自 naili PCS `/system/org` 页面能力，按 IPS/故检修理线适配）
 *
 * 数据源：EADAF 平台 IAM 内置 API（组织 / 用户 / 角色 / 应用绑定角色）；
 * 通过 IPS 应用令牌调用（需在 EADAF 应用 builtin_api_scope 开通组织/用户/角色相关权限码，
 * 由 `pnpm run org:setup --apply` 幂等写入）。
 *
 * 可见范围：只显示绑定到 IPS 的组织（故检修理线）及其所有下级；观察者组织只读、隐藏人员；
 * 角色：仅 IPS 应用「可绑定角色」（8 个 ips:* 角色）；权限由 `ips:user:manage`（生产准备技术员/超管）控制。
 * 不提供「权限映射」矩阵（按用户要求不显示）。
 */
import { Router } from 'express';
import crypto from 'node:crypto';
import { authenticate } from '../middleware/auth.js';
import { requireIpsPermission } from '../auth/ipsPermissions.js';
import { IPS_USER_MANAGE_PERMISSION } from '../lib/ipsOrgModel.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { config } from '../config/env.js';
import { ok, fail } from '../lib/response.js';

export const systemRouter = Router();
systemRouter.use(authenticate, requireIpsPermission(IPS_USER_MANAGE_PERMISSION, 'update'));

const APP_ID = config.eadaf.applicationId;
const APP_CODE = config.eadaf.appCode;

interface Row {
  [key: string]: any;
}
interface SystemDepartmentNode {
  department_id: string;
  name: string;
  parent_id?: string | null;
  description?: string | null;
  status?: string;
  department_type?: 'BUSINESS' | 'OBSERVER' | string;
  applications?: Array<{ application_id?: string; code?: string; name?: string }>;
  application_ids?: string[];
  children?: SystemDepartmentNode[];
  is_observer?: boolean;
  is_bound?: boolean;
  is_bound_root?: boolean;
}

function sendError(res: Parameters<typeof fail>[0], e: unknown): void {
  const err = e as { status?: number; message?: string };
  const raw = Number(err?.status);
  const status = raw >= 400 && raw < 600 ? raw : 502;
  fail(res, status, err?.message || 'EADAF 调用失败', null);
}

function hasOwn(obj: Row, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isSuperAdminUser(user: Row): boolean {
  const lists = [user?.role_codes, user?.Roles, user?.roles, user?.effective_roles];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const code = typeof item === 'string' ? item : item?.code;
      if (String(code || '').toUpperCase() === 'SUPER_ADMIN') return true;
    }
  }
  return false;
}

function isObserverDepartment(node: SystemDepartmentNode): boolean {
  return String(node?.department_type || '').toUpperCase() === 'OBSERVER';
}

function isDepartmentBoundToApp(node: SystemDepartmentNode): boolean {
  if (Array.isArray(node.application_ids) && node.application_ids.some((id) => String(id) === String(APP_ID))) {
    return true;
  }
  for (const app of node.applications ?? []) {
    if (app?.application_id && String(app.application_id) === String(APP_ID)) return true;
    if (app?.code && String(app.code).toUpperCase() === String(APP_CODE).toUpperCase()) return true;
  }
  return false;
}

/** 只保留绑定到 IPS 的组织及其下级；观察者组织只保留自身一层 */
function pruneDepartmentTree(nodes: SystemDepartmentNode[], insideBound = false): SystemDepartmentNode[] {
  const out: SystemDepartmentNode[] = [];
  for (const raw of nodes ?? []) {
    if (!raw?.department_id) continue;
    const bound = isDepartmentBoundToApp(raw);
    const observer = isObserverDepartment(raw);
    if (insideBound || bound) {
      if (observer) {
        out.push({ ...raw, children: undefined, is_observer: true, is_bound: bound, is_bound_root: bound && !insideBound });
        continue;
      }
      const children = pruneDepartmentTree(raw.children ?? [], true);
      out.push({
        ...raw,
        children: children.length ? children : undefined,
        is_observer: false,
        is_bound: bound,
        is_bound_root: bound && !insideBound,
      });
    } else if (!observer) {
      out.push(...pruneDepartmentTree(raw.children ?? [], false));
    }
  }
  return out;
}

function flattenDepartmentTree(nodes: SystemDepartmentNode[]): SystemDepartmentNode[] {
  return nodes.flatMap((node) => [node, ...flattenDepartmentTree(node.children ?? [])]);
}

/** 观察者组织及其下级 ID（用于隐藏人员、禁止编辑/新增） */
function collectObserverIds(nodes: SystemDepartmentNode[]): Set<string> {
  const ids = new Set<string>();
  const walk = (list: SystemDepartmentNode[]) => {
    for (const node of list) {
      if (!node?.department_id) continue;
      if (isObserverDepartment(node)) {
        for (const item of flattenDepartmentTree([node])) ids.add(String(item.department_id));
        continue;
      }
      walk(node.children ?? []);
    }
  };
  walk(nodes);
  return ids;
}

async function fetchVisibleDepartmentTree(): Promise<{
  items: SystemDepartmentNode[];
  observerIds: Set<string>;
  flat: SystemDepartmentNode[];
}> {
  const data = await eadafClient.builtin<{ items?: SystemDepartmentNode[] }>('GET', '/api/v1/departments/tree');
  const raw = Array.isArray(data?.items) ? data.items : [];
  const items = pruneDepartmentTree(raw);
  return { items, observerIds: collectObserverIds(raw), flat: flattenDepartmentTree(items) };
}

async function resolveVisibleDepartment(departmentId: string): Promise<SystemDepartmentNode | null> {
  if (!departmentId) return null;
  const { observerIds, flat } = await fetchVisibleDepartmentTree();
  if (observerIds.has(String(departmentId))) return null;
  return flat.find((n) => String(n.department_id) === String(departmentId)) ?? null;
}

async function loadBoundRoles(): Promise<{ ids: Set<string>; items: Row[] }> {
  const [all, app] = await Promise.all([
    eadafClient.builtin<{ items?: Row[] }>('GET', '/api/v1/roles?page=1&size=200'),
    eadafClient.builtin<{ role_ids?: string[]; roles?: Array<{ role_id?: string }> }>(
      'GET',
      `/api/v1/applications/${encodeURIComponent(APP_ID)}`,
    ),
  ]);
  const allItems = all?.items ?? [];
  let ids = Array.isArray(app?.role_ids) ? app.role_ids.map(String) : [];
  if (ids.length === 0) {
    // 兜底：应用尚未绑定角色时，使用 IPS 业务角色（ips:*）避免页面不可用
    ids = allItems.filter((r) => String(r.code || '').startsWith('ips:')).map((r) => String(r.role_id));
  }
  const idSet = new Set(ids.filter(Boolean));
  return { ids: idSet, items: allItems.filter((r) => r.role_id && idSet.has(String(r.role_id))) };
}

function normalizeRoleIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => String(v || '').trim()).filter(Boolean))];
}

async function fetchAllUsers(): Promise<Row[]> {
  const out: Row[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const data = await eadafClient.builtin<{ items?: Row[]; total?: number }>(
      'GET',
      `/api/v1/users?page=${page}&size=100`,
    );
    const items = data?.items ?? [];
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

function generateTemporaryPassword(): string {
  return String(crypto.randomInt(100000, 1000000));
}

// ── 组织 ──

systemRouter.get('/departments/tree', async (_req, res) => {
  try {
    const { items, flat } = await fetchVisibleDepartmentTree();
    return ok(res, {
      items,
      total: flat.length,
      app_id: APP_ID,
      app_code: APP_CODE,
    });
  } catch (e) {
    return sendError(res, e);
  }
});

systemRouter.post('/departments', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Row;
    const parentId = body.parent_id ? String(body.parent_id) : '';
    if (!parentId) return fail(res, 400, '必须在某个组织下新增下一级组织', null);
    const name = String(body.name ?? '').trim();
    if (!name) return fail(res, 400, '组织名称不能为空', null);
    if (name.length > 100) return fail(res, 400, '组织名称不能超过 100 个字符', null);

    const parent = await resolveVisibleDepartment(parentId);
    if (!parent) {
      return fail(res, 403, '只能在本应用绑定组织（故检修理线）及其下级组织下新增', null);
    }

    const payload: Row = { name, parent_id: parentId };
    if (hasOwn(body, 'status')) {
      const status = String(body.status || '').toUpperCase();
      if (!['ACTIVE', 'DISABLED'].includes(status)) {
        return fail(res, 400, '组织状态只能是 ACTIVE / DISABLED', null);
      }
      payload.status = status;
    }
    if (hasOwn(body, 'description')) {
      payload.description = body.description == null ? '' : String(body.description);
    }
    const created = await eadafClient.builtin<Row>('POST', '/api/v1/departments', payload);
    return ok(res, created);
  } catch (e) {
    return sendError(res, e);
  }
});

systemRouter.put('/departments/:departmentId', async (req, res) => {
  try {
    const departmentId = String(req.params.departmentId || '');
    if (!departmentId) return fail(res, 400, '缺少组织 ID', null);

    const { items: visible, observerIds, flat } = await fetchVisibleDepartmentTree();
    const target = flat.find((n) => String(n.department_id) === departmentId);
    if (!target) return fail(res, 403, '只能编辑绑定到本应用的组织及其下级组织', null);
    if (observerIds.has(departmentId)) return fail(res, 403, '观察者组织由 EADAF 管理，IPS 不可编辑', null);

    const body = (req.body ?? {}) as Row;
    const patch: Row = {};
    if (hasOwn(body, 'name')) {
      const name = String(body.name ?? '').trim();
      if (!name) return fail(res, 400, '组织名称不能为空', null);
      if (name.length > 100) return fail(res, 400, '组织名称不能超过 100 个字符', null);
      patch.name = name;
    }
    if (hasOwn(body, 'status')) {
      const status = String(body.status || '').toUpperCase();
      if (!['ACTIVE', 'DISABLED'].includes(status)) {
        return fail(res, 400, '组织状态只能是 ACTIVE / DISABLED', null);
      }
      patch.status = status;
    }
    if (hasOwn(body, 'description')) {
      patch.description = body.description == null ? '' : String(body.description);
    }
    if (hasOwn(body, 'parent_id')) {
      const parentId = body.parent_id ? String(body.parent_id) : null;
      if (target.is_bound_root) {
        return fail(res, 400, '顶级组织（故检修理线）由本应用绑定关系决定，不能修改上级组织', null);
      }
      if (!parentId) {
        return fail(res, 400, '下级组织必须有上级组织；如需调整顶级组织，请在 EADAF 组织架构中改绑定', null);
      }
      if (parentId === departmentId) return fail(res, 400, '不能选择自己作为上级组织', null);
      if (observerIds.has(parentId)) return fail(res, 400, '观察者组织下不能挂载 IPS 组织', null);
      const parent = flat.find((n) => String(n.department_id) === parentId);
      if (!parent) return fail(res, 400, '上级组织必须在当前应用的组织范围内', null);
      const descendants = new Set<string>();
      const stack = [...(target.children ?? [])];
      while (stack.length) {
        const node = stack.pop()!;
        descendants.add(String(node.department_id));
        stack.push(...(node.children ?? []));
      }
      if (descendants.has(parentId)) return fail(res, 400, '不能把组织移动到自己的下级组织', null);
      patch.parent_id = parentId;
    }
    if (!Object.keys(patch).length) return fail(res, 400, '没有可更新的字段', null);

    const updated = await eadafClient.builtin<Row>(
      'PUT',
      `/api/v1/departments/${encodeURIComponent(departmentId)}`,
      patch,
    );
    return ok(res, updated);
  } catch (e) {
    return sendError(res, e);
  }
});

// ── 角色 ──

systemRouter.get('/roles', async (_req, res) => {
  try {
    const { items } = await loadBoundRoles();
    return ok(res, { items, total: items.length });
  } catch (e) {
    return sendError(res, e);
  }
});

// ── 用户 ──

systemRouter.get('/users', async (_req, res) => {
  try {
    const [allUsers, tree] = await Promise.all([fetchAllUsers(), fetchVisibleDepartmentTree()]);
    const allowedDeptIds = new Set(tree.flat.map((n) => String(n.department_id)));
    const items = allUsers.filter((user) => {
      if (isSuperAdminUser(user)) return true;
      const deptId = String(user?.department_id || '');
      if (deptId && tree.observerIds.has(deptId)) return false;
      return deptId ? allowedDeptIds.has(deptId) : false;
    });
    return ok(res, { items, total: items.length });
  } catch (e) {
    return sendError(res, e);
  }
});

systemRouter.post('/users', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Row;
    const username = String(body.username ?? '').trim();
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(username)) {
      return fail(res, 400, '用户名须为 3-16 位字母、数字或下划线', null);
    }
    const name = String(body.name ?? '').trim();
    if (!name) return fail(res, 400, '姓名不能为空', null);
    if (name.length > 100) return fail(res, 400, '姓名最多 100 个字符', null);
    const departmentId = String(body.department_id ?? '').trim();
    if (!departmentId) return fail(res, 400, '请选择所属组织', null);

    const roleIds = normalizeRoleIds(body.role_ids);
    if (!roleIds.length) return fail(res, 400, '至少选择一个 IPS 角色', null);

    const department = await resolveVisibleDepartment(departmentId);
    if (!department) return fail(res, 403, '只能把用户添加到本应用的普通组织下', null);

    const { ids: boundIds } = await loadBoundRoles();
    const invalidRoles = roleIds.filter((id) => !boundIds.has(id));
    if (invalidRoles.length) return fail(res, 400, '包含未绑定到本应用的角色', null);

    const password = generateTemporaryPassword();
    const created = await eadafClient.builtin<Row>('POST', '/api/v1/users', {
      username,
      password,
      name,
      department_id: departmentId,
      role_ids: roleIds,
      email: body.email ? String(body.email).trim() : null,
      phone: body.phone ? String(body.phone).trim() : null,
    });
    return ok(res, { user: created, password });
  } catch (e) {
    return sendError(res, e);
  }
});

systemRouter.put('/users/:userId', async (req, res) => {
  try {
    const userId = String(req.params.userId || '');
    if (!userId) return fail(res, 400, '缺少用户 ID', null);

    const current = await eadafClient.builtin<Row>('GET', `/api/v1/users/${encodeURIComponent(userId)}`);
    if (!current?.user_id) return fail(res, 404, '用户不存在', null);
    if (isSuperAdminUser(current)) {
      return fail(res, 403, '超级管理员账号请由 EADAF 平台管理，IPS 不可编辑', null);
    }
    const currentDept = await resolveVisibleDepartment(String(current.department_id || ''));
    if (!currentDept) {
      return fail(res, 403, '该用户不在本应用组织范围内，IPS 不可编辑', null);
    }

    const body = (req.body ?? {}) as Row;
    const patch: Row = {};
    if (hasOwn(body, 'name')) {
      const name = String(body.name ?? '').trim();
      if (!name) return fail(res, 400, '姓名不能为空', null);
      if (name.length > 100) return fail(res, 400, '姓名最多 100 个字符', null);
      patch.name = name;
    }
    if (hasOwn(body, 'email')) patch.email = body.email ? String(body.email).trim() : null;
    if (hasOwn(body, 'phone')) patch.phone = body.phone ? String(body.phone).trim() : null;
    if (hasOwn(body, 'status')) {
      const status = String(body.status || '').toUpperCase();
      if (!['ACTIVE', 'DISABLED', 'ARCHIVED'].includes(status)) {
        return fail(res, 400, '无效的用户状态', null);
      }
      patch.status = status;
    }
    let roleIds: string[] | null = null;
    if (hasOwn(body, 'role_ids')) {
      roleIds = normalizeRoleIds(body.role_ids);
      if (!roleIds.length) return fail(res, 400, '至少选择一个 IPS 角色', null);
      const { ids: boundIds } = await loadBoundRoles();
      if (roleIds.some((id) => !boundIds.has(id))) return fail(res, 400, '包含未绑定到本应用的角色', null);
    }
    if (hasOwn(body, 'department_id')) {
      const departmentId = String(body.department_id || '').trim();
      const department = await resolveVisibleDepartment(departmentId);
      if (!department) return fail(res, 403, '只能把用户调整到本应用的普通组织下', null);
      patch.department_id = departmentId;
    }
    if (!Object.keys(patch).length && !roleIds) return fail(res, 400, '没有可更新的字段', null);

    let updated: Row = current;
    if (Object.keys(patch).length) {
      updated = await eadafClient.builtin<Row>('PUT', `/api/v1/users/${encodeURIComponent(userId)}`, patch);
    }
    if (roleIds) {
      updated = await eadafClient.builtin<Row>('PUT', `/api/v1/users/${encodeURIComponent(userId)}/roles`, {
        role_ids: roleIds,
      });
    }
    return ok(res, updated);
  } catch (e) {
    return sendError(res, e);
  }
});
