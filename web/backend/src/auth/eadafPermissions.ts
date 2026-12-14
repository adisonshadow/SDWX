/**
 * 用「用户令牌 + EADAF 角色权限」校验 OPWeb 权限（如 C6 串件申请/审批）。
 *
 * 重要修复（2026-12-15）：
 * - EADAF `/api/v1/permissions/users/:id` 当前返回范围偏大（实测普通用户会拿到未授予的权限，
 *   如 ips:prep-tech 也能读到 line_issue:*），不能再用它做授权判定——否则任何登录用户都能串件审批。
 * - 改为：`GET /api/v1/auth/check` 取用户 `role_codes`（含组织继承角色）→ 用应用令牌读 `/api/v1/roles/:id`
 *   的 Permissions；SUPER_ADMIN 直通。失败时 fail-closed（拒绝），不再回退到宽松接口。
 */
import { config } from '../config/env.js';
import { eadafClient } from '../eadaf/EADAFClient.js';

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
let roleListCache: { at: number; byCode: Map<string, string> } | null = null;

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

async function roleIdByCode(): Promise<Map<string, string>> {
  if (roleListCache && Date.now() - roleListCache.at < CACHE_TTL_MS) return roleListCache.byCode;
  const appToken = await eadafClient.getToken();
  const json = await fetchJson<{ data?: { items?: Array<{ role_id?: string; code?: string }> } }>(
    '/api/v1/roles?page=1&size=200',
    appToken,
  );
  const byCode = new Map<string, string>();
  for (const row of json?.data?.items ?? []) {
    if (row.code && row.role_id) byCode.set(row.code, row.role_id);
  }
  if (byCode.size > 0) roleListCache = { at: Date.now(), byCode };
  return byCode;
}

async function load(userId: string, token: string): Promise<CacheEntry | null> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;

  // 1) 用户令牌自省：拿 role_codes（含组织绑定继承）
  const check = await fetchJson<{
    code?: number;
    data?: {
      role_codes?: string[];
      Roles?: Array<{ code?: string }>;
      roles?: Array<{ code?: string }>;
    };
  }>('/api/v1/auth/check', token);
  if (!check) return null;
  const roleCodes = new Set<string>();
  for (const c of check.data?.role_codes ?? []) if (c) roleCodes.add(String(c));
  for (const list of [check.data?.Roles, check.data?.roles]) {
    for (const r of list ?? []) if (r?.code) roleCodes.add(String(r.code));
  }
  const codes = [...roleCodes];
  if (codes.length === 0) {
    const entry: CacheEntry = { at: Date.now(), roleCodes: [], permissions: [] };
    cache.set(userId, entry);
    return entry;
  }
  if (codes.includes('SUPER_ADMIN')) {
    const entry: CacheEntry = { at: Date.now(), roleCodes: codes, permissions: [] };
    cache.set(userId, entry);
    return entry;
  }

  // 2) 应用令牌读角色详情 → 合并权限
  const permissions: PermissionRow[] = [];
  try {
    const ids = await roleIdByCode();
    const appToken = await eadafClient.getToken();
    for (const code of codes) {
      const roleId = ids.get(code);
      if (!roleId) continue;
      const detail = await fetchJson<{ data?: { Permissions?: PermissionRow[] } }>(
        `/api/v1/roles/${encodeURIComponent(roleId)}`,
        appToken,
      );
      for (const p of detail?.data?.Permissions ?? []) {
        if (p.code) permissions.push({ code: String(p.code), resource_type: p.resource_type, actions: (p.actions ?? []).map(String) });
      }
    }
  } catch {
    // 读取失败 → 返回空权限（fail-closed）
  }
  const entry: CacheEntry = { at: Date.now(), roleCodes: codes, permissions };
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
    return { allowed: false, reason: '无法读取 EADAF 角色/权限（令牌失效或平台不可用）', roleCodes: [] };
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
    reason: matched
      ? undefined
      : `缺少权限 ${code}（${action}）；当前角色：${entry.roleCodes.join(', ') || '无'}`,
    roleCodes: entry.roleCodes,
  };
}
