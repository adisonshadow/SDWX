/**
 * IPS 侧权限校验（按 EADAF 角色 → 权限）
 *
 * 背景：
 * - EADAF `/api/v1/auth/check` 返回用户 `role_codes`（含组织绑定继承的角色），但普通用户令牌
 *   无法读取 `/api/v1/roles` 等内置 API；`/api/v1/permissions/users/:id` 在当前平台返回范围偏大
 *   （实测会把未授予的权限一起返回），不能作为权限判定依据。
 * - 因此这里以「`auth/check` 的 role_codes + 应用令牌读取角色详情」为准；同时用本地
 *   `ipsOrgModel` 的 `ROLE_PERMISSIONS` 兜底，保证 EADAF 抖动时已知角色仍可判定。
 * - SUPER_ADMIN 直通（与 OPWeb 串件权限口径一致）。
 */
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config/env.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import {
  IPS_SUPER_ADMIN_CODE,
  IPS_WBS_WRITE_PERMISSION,
  PERMISSIONS,
  ROLE_PERMISSIONS,
} from '../lib/ipsOrgModel.js';

export type IpsAction = 'read' | 'create' | 'update' | 'delete';

interface RolePermission {
  code: string;
  actions: string[];
}

export interface IpsPermissionResult {
  allowed: boolean;
  reason?: string;
  roleCodes: string[];
}

const ROLE_CACHE_TTL_MS = 60_000;
const ROLE_LIST_TTL_MS = 60_000;
let roleListCache: { at: number; byCode: Map<string, string> } | null = null;
const rolePermCache = new Map<string, { at: number; permissions: RolePermission[] }>();

/** 取当前用户角色编码（auth/check 已把组织继承角色计入 role_codes） */
export function roleCodesOf(req: Request): string[] {
  const user = req.user as Record<string, unknown> | undefined;
  const codes = new Set<string>();
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) codes.add(v.trim());
  };
  const rawCodes = user?.role_codes;
  if (Array.isArray(rawCodes)) rawCodes.forEach(push);
  for (const key of ['Roles', 'roles', 'department_roles', 'departmentRoles']) {
    const list = user?.[key];
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (typeof row === 'string') push(row);
      else if (row && typeof row === 'object') {
        const r = row as Record<string, unknown>;
        push(r.code);
        push(r.role_code);
      }
    }
  }
  return [...codes];
}

/** 当前操作人显示名（写入 WBS 操作记录/审计备注） */
export function operatorLabel(req: Request): string {
  const user = req.user as Record<string, unknown> | undefined;
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  const username = typeof user?.username === 'string' ? user.username.trim() : '';
  const id = typeof user?.user_id === 'string' ? user.user_id : '';
  if (name && username && name !== username) return `${name}（${username}）`;
  return name || username || id || '未知用户';
}

function localPermissionsOf(roleCodes: string[]): RolePermission[] {
  const out: RolePermission[] = [];
  for (const rc of roleCodes) {
    for (const code of ROLE_PERMISSIONS[rc] ?? []) {
      const def = PERMISSIONS.find((p) => p.code === code);
      out.push({ code, actions: def ? [...def.actions] : ['read'] });
    }
  }
  return out;
}

async function fetchJson<T>(path: string, token: string): Promise<T | null> {
  try {
    const res = await fetch(`${config.eadaf.apiBaseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function roleIdByCode(): Promise<Map<string, string>> {
  if (roleListCache && Date.now() - roleListCache.at < ROLE_LIST_TTL_MS) return roleListCache.byCode;
  const token = await eadafClient.getToken();
  const json = await fetchJson<{ data?: { items?: Array<{ role_id?: string; code?: string }> } }>(
    '/api/v1/roles?page=1&size=200',
    token,
  );
  const byCode = new Map<string, string>();
  for (const row of json?.data?.items ?? []) {
    if (row.code && row.role_id) byCode.set(row.code, row.role_id);
  }
  if (byCode.size > 0) roleListCache = { at: Date.now(), byCode };
  return byCode;
}

async function rolePermissionsViaEadaf(roleCodes: string[]): Promise<RolePermission[]> {
  if (roleCodes.length === 0) return [];
  let ids: Map<string, string>;
  try {
    ids = await roleIdByCode();
  } catch {
    return [];
  }
  const out: RolePermission[] = [];
  for (const code of roleCodes) {
    const roleId = ids.get(code);
    if (!roleId) continue;
    const hit = rolePermCache.get(roleId);
    if (hit && Date.now() - hit.at < ROLE_CACHE_TTL_MS) {
      out.push(...hit.permissions);
      continue;
    }
    const token = await eadafClient.getToken().catch(() => null);
    if (!token) continue;
    const detail = await fetchJson<{ data?: { Permissions?: Array<{ code?: string; actions?: string[] }> } }>(
      `/api/v1/roles/${encodeURIComponent(roleId)}`,
      token,
    );
    const perms: RolePermission[] = (detail?.data?.Permissions ?? [])
      .filter((p) => p.code)
      .map((p) => ({ code: String(p.code), actions: (p.actions ?? []).map(String) }));
    if (detail?.data) rolePermCache.set(roleId, { at: Date.now(), permissions: perms });
    out.push(...perms);
  }
  return out;
}

/** 判定当前用户是否拥有某权限码 + 操作 */
export async function userHasIpsPermission(
  req: Request,
  code: string,
  action: IpsAction,
): Promise<IpsPermissionResult> {
  const roleCodes = roleCodesOf(req);
  if (roleCodes.length === 0) {
    return { allowed: false, reason: '当前账号未分配任何角色', roleCodes };
  }
  if (roleCodes.includes(IPS_SUPER_ADMIN_CODE)) {
    return { allowed: true, roleCodes };
  }
  // 本地映射 + EADAF 角色详情并集（兼容后续在 EADAF 控制台给自定义角色加权限）
  const local = localPermissionsOf(roleCodes);
  let remote: RolePermission[] = [];
  try {
    remote = await rolePermissionsViaEadaf(roleCodes);
  } catch {
    remote = [];
  }
  const all = [...local, ...remote];
  const matched = all.find((p) => p.code === code && p.actions.includes(action));
  if (matched) return { allowed: true, roleCodes };
  return {
    allowed: false,
    reason: `当前角色（${roleCodes.join(', ')}）缺少权限 ${code}（${action}）；请联系生产准备技术员/管理员在 EADAF 授予`,
    roleCodes,
  };
}

/** Express 中间件：无权限返回 403（统一响应格式） */
export function requireIpsPermission(code: string, action: IpsAction) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await userHasIpsPermission(req, code, action);
      if (!result.allowed) {
        res.status(403).json({
          code: 403,
          message: `无权操作：${result.reason ?? `需要权限 ${code}`}`,
          data: null,
        });
        return;
      }
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** 单台计划（WBS）写操作权限：调整时段 / 工时切换 / 批量顺延 / 结构维护 */
export const requireWbsWrite = requireIpsPermission(IPS_WBS_WRITE_PERMISSION, 'update');
