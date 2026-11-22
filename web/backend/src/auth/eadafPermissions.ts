/**
 * 用「用户令牌」查询 EADAF 权限（C6 串件审批的两个权限）。
 *
 * EADAF 的 /permissions/check 在本机 500（jsonb && unknown），所以改为：
 *   1) GET /api/v1/auth/check          → 角色（SUPER_ADMIN 直通）
 *   2) GET /api/v1/permissions/users/:id → 权限列表（code + actions）
 * 应用令牌调这两个接口会 401，必须用会话里的用户 access token。
 */
import { config } from '../config/env.js';

export const LINE_ISSUE_REQUEST_PERMISSION = 'line_issue:request';
export const LINE_ISSUE_APPROVE_PERMISSION = 'line_issue:approve';

interface PermissionRow {
  code?: string;
  resource_type?: string;
  actions?: string[];
}

interface CacheEntry {
  at: number;
  roleCodes: string[];
  permissions: PermissionRow[];
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, CacheEntry>();

async function fetchJson<T>(path: string, token: string): Promise<T | null> {
  try {
    const res = await fetch(`${config.eadaf.apiBaseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function load(userId: string, token: string): Promise<CacheEntry | null> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;

  const check = await fetchJson<{ code?: number; data?: { role_codes?: string[] } }>('/api/v1/auth/check', token);
  const perms = await fetchJson<{ code?: number; data?: PermissionRow[] }>(
    `/api/v1/permissions/users/${encodeURIComponent(userId)}`,
    token,
  );
  if (!perms || !Array.isArray(perms.data)) return null;

  const entry: CacheEntry = {
    at: Date.now(),
    roleCodes: check?.data?.role_codes ?? [],
    permissions: perms.data,
  };
  cache.set(userId, entry);
  return entry;
}

export interface PermissionResult {
  allowed: boolean;
  reason?: string;
  roleCodes: string[];
}

/** 校验用户是否拥有某个权限码 + 操作（read/create/update/delete） */
export async function userHasPermission(
  token: string | undefined,
  userId: string | undefined,
  code: string,
  action: 'read' | 'create' | 'update' | 'delete',
): Promise<PermissionResult> {
  if (!token || !userId) {
    return { allowed: false, reason: '缺少用户会话令牌，无法校验权限', roleCodes: [] };
  }
  const entry = await load(userId, token);
  if (!entry) {
    return { allowed: false, reason: '无法读取 EADAF 权限（接口不可用或令牌失效）', roleCodes: [] };
  }
  // 平台超级管理员直通，避免首次配置前无人能审批
  if (entry.roleCodes.includes('SUPER_ADMIN')) {
    return { allowed: true, roleCodes: entry.roleCodes };
  }
  const matched = entry.permissions.some(
    (p) => p.code === code && Array.isArray(p.actions) && p.actions.includes(action),
  );
  return {
    allowed: matched,
    reason: matched ? undefined : `缺少权限 ${code}（${action}）`,
    roleCodes: entry.roleCodes,
  };
}
