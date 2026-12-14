/**
 * 用户认证中间件 — 校验 SSO 用户 token
 *
 * 两种 token 模型：
 * - 用户 token（前端携带）：由 EADAF 在 SSO 登录后签发
 * - 应用 token（BFF→EADAF）：由 EADAFClient 管理，与用户 token 无关
 *
 * 重要变更（EADAF 2026-12 起）：
 * 用户 JWT 统一由**平台密钥**（JWT_SECRET）签名，应用密钥（app_secret）不再参与
 * 用户身份验签，因此 BFF 本地无法验签。这里改为调用 EADAF
 * `GET /api/v1/auth/check?app=<applicationId>` 做令牌自省（EADAF 返回 200 即有效），
 * 并做短 TTL 缓存避免每个业务请求都打一次 EADAF。
 * EADAF 不可达时才回退本地验签（兼容旧版应用密钥签发的令牌，离线容忍）。
 */
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import type { SsoUserInfo } from '../types.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SsoUserInfo;
    }
  }
}

/** 从请求中提取 Bearer token */
export function extractToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7);
  return null;
}

/** 本地验签（旧版：应用密钥签发的用户 JWT；仅作 EADAF 不可达时的回退） */
export function verifyUserToken(token: string): SsoUserInfo | null {
  try {
    const decoded = jwt.verify(token, config.sso.jwtSalt) as SsoUserInfo;
    return decoded;
  } catch {
    // 验签失败即未认证：不允许 decode 后放行，否则单点登出失效、也可伪造令牌。
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* EADAF 令牌自省（带缓存）                                                     */
/* -------------------------------------------------------------------------- */

interface CachedUser {
  user: SsoUserInfo | null;
  at: number;
}

const USER_CACHE_TTL_MS = 30_000;
const NEGATIVE_CACHE_TTL_MS = 5_000;
const USER_CACHE_MAX = 500;
const userCache = new Map<string, CachedUser>();
/** 同一 token 的并发自省去重（页面首屏会并发多个业务请求） */
const inflight = new Map<string, Promise<SsoUserInfo | null>>();

function readUserCache(token: string): SsoUserInfo | null | undefined {
  const hit = userCache.get(token);
  if (!hit) return undefined;
  const ttl = hit.user ? USER_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
  if (Date.now() - hit.at > ttl) {
    userCache.delete(token);
    return undefined;
  }
  return hit.user;
}

function writeUserCache(token: string, user: SsoUserInfo | null): void {
  if (userCache.size >= USER_CACHE_MAX) userCache.clear();
  userCache.set(token, { user, at: Date.now() });
}

/**
 * 校验用户令牌（EADAF 自省优先，本地验签兜底）。
 * - EADAF 返回 200 → 有效，返回用户资料（含 user_id/username/name/role_ids...）
 * - EADAF 返回 401/403 → 无效（会话被登出 / 用户禁用 / 应用上下文不符）
 * - EADAF 不可达 → 回退本地验签（旧版应用密钥令牌）
 */
export async function verifyUserTokenWithEadaf(token: string): Promise<SsoUserInfo | null> {
  const cached = readUserCache(token);
  if (cached !== undefined) return cached;

  const pending = inflight.get(token);
  if (pending) return pending;

  const task = (async (): Promise<SsoUserInfo | null> => {
    try {
      const url = new URL('/api/v1/auth/check', config.eadaf.apiBaseUrl);
      url.searchParams.set('app', config.eadaf.applicationId);
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const json = (await res.json().catch(() => ({}))) as { data?: unknown };
        const raw = json.data;
        const user = raw && typeof raw === 'object' ? (raw as SsoUserInfo) : null;
        writeUserCache(token, user);
        return user;
      }
      if (res.status === 401 || res.status === 403) {
        writeUserCache(token, null);
        return null;
      }
      // 5xx 等异常：不缓存，交给本地验签兜底
    } catch {
      // EADAF 不可达：离线容忍，回退本地验签
    }
    return verifyUserToken(token);
  })().finally(() => {
    inflight.delete(token);
  });

  inflight.set(token, task);
  return task;
}

/** 认证中间件 — 保护需登录的 API */
export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ code: 401, message: '未认证：缺少 token', data: null });
    return;
  }
  let user: SsoUserInfo | null = null;
  try {
    user = await verifyUserTokenWithEadaf(token);
  } catch (error) {
    next(error);
    return;
  }
  if (!user) {
    res.status(401).json({ code: 401, message: '未认证：token 无效或已过期', data: null });
    return;
  }
  req.user = user;
  next();
}

/** 可选认证 — 不强制，但带 token 则解析 */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (token) {
    try {
      req.user = (await verifyUserTokenWithEadaf(token)) ?? undefined;
    } catch {
      req.user = undefined;
    }
  }
  next();
}
