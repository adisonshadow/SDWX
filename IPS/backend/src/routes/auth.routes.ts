/**
 * SSO 认证路由
 *
 * 与 EADAF 的单点登录/单点登出约定（对齐 EADAF SSO 与参考实现 FPCU2）：
 * - 登录：浏览器 → `${EADAF}/auth/login?app=<application_id>`；EADAF 已登录时会话直接换票回跳，
 *   未登录则先在 EADAF 登录，再按 SSO 配置的 redirect_mode 回跳本 BFF `/auth/callback`。
 * - 校验：`/auth/check` 代理 EADAF `GET /api/v1/auth/check?app=`，EADAF 注销会话后这里立即 401。
 * - 登出：前端调用 `POST /auth/logout` 拿到 `sso_logout_url`，浏览器跳到 EADAF `/auth/logout`：
 *   EADAF 页面撤销平台会话 → 清本地令牌 → 302 回 `post_logout_redirect_uri`（本 BFF `/auth/logged-out`）
 *   → 再转前端登录页并带 `logged_out=1`。
 *
 * 注意：EADAF 只允许 `post_logout_redirect_uri` 与应用的 redirect_uri / frontend_url 同源，
 * 所以中转落在 BFF（:6081），不能直接写前端（:6082）。
 */
import type { Request } from 'express';
import { Router } from 'express';
import { config } from '../config/env.js';
import { bffOrigin, eadafFrontendOrigin, frontendOrigin } from '../lib/publicOrigin.js';
import { extractToken, optionalAuth, verifyUserToken } from '../middleware/auth.js';

export const authRouter = Router();

/** SSO 配置（前端构造登录 URL、登出回跳用） */
authRouter.get('/sso-config', (req, res) => {
  res.json({
    code: 200,
    message: 'success',
    data: {
      eadaf_frontend_url: eadafFrontendOrigin(req),
      application_id: config.eadaf.applicationId,
      callback_url: `${bffOrigin(req)}/auth/callback`,
      logout_redirect_url: `${bffOrigin(req)}/auth/logged-out`,
      redirect_mode: config.sso.redirectMode,
      frontend_url: frontendOrigin(req),
    },
  });
});

/** SSO 回调（POST 跳转模式）：EADAF 以表单 POST 到本 BFF */
authRouter.post('/callback', async (req, res) => {
  const { access_token, refresh_token, user_info } = req.body ?? {};
  if (!access_token) {
    return res.status(400).json({ code: 400, message: '回调缺少 access_token', data: null });
  }
  const params = new URLSearchParams({ token: String(access_token) });
  if (refresh_token) params.set('refresh_token', String(refresh_token));
  if (user_info) {
    params.set('user_info', typeof user_info === 'string' ? user_info : JSON.stringify(user_info));
  }
  res.redirect(302, `${frontendOrigin(req)}/auth/callback?${params.toString()}`);
});

/** SSO 回调（HEADER_REDIRECT 模式）：EADAF 以 302 + URL 参数回跳 */
authRouter.get('/callback', (req, res) => {
  const token = (req.query.access_token ?? req.query.token) as string | undefined;
  const refreshToken = req.query.refresh_token as string | undefined;
  const userInfo = req.query.user_info as string | undefined;
  if (!token) {
    return res.status(400).json({ code: 400, message: '回调缺少 token', data: null });
  }
  const params = new URLSearchParams({ token });
  if (refreshToken) params.set('refresh_token', String(refreshToken));
  if (userInfo) params.set('user_info', String(userInfo));
  res.redirect(302, `${frontendOrigin(req)}/auth/callback?${params.toString()}`);
});

/**
 * 检查登录状态 — 代理 EADAF `/api/v1/auth/check?app=`。
 * EADAF 已登出/会话被撤销时返回 401，前端据此清本地令牌并回登录页（单点登出生效）。
 * EADAF 不可达时才退回本地验签（离线容忍），但绝不接受未验签令牌。
 */
authRouter.get('/check', async (req, res) => {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ code: 401, message: '未认证', data: null });

  try {
    const url = new URL('/api/v1/auth/check', config.eadaf.apiBaseUrl);
    url.searchParams.set('app', config.eadaf.applicationId);
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (resp.ok) {
      const json = (await resp.json().catch(() => ({}))) as { data?: unknown };
      return res.json({
        code: 200,
        message: 'success',
        data: { valid: true, local: false, user: compactUser(json.data) },
      });
    }
    if (resp.status === 401 || resp.status === 403) {
      return res.status(401).json({ code: 401, message: '登录已失效，请重新登录', data: null });
    }
    console.warn('[auth/check] EADAF 返回', resp.status, '，退回本地验签');
  } catch (e) {
    console.warn('[auth/check] EADAF 不可达，退回本地验签：', (e as Error).message);
  }

  const user = verifyUserToken(token);
  if (!user) return res.status(401).json({ code: 401, message: 'token 无效', data: null });
  return res.json({ code: 200, message: 'success', data: { valid: true, local: true, user: compactUser(user) } });
});

/** 当前用户信息（本地验签；EADAF 会话撤销由 /auth/check 负责发现） */
authRouter.get('/me', optionalAuth, (req, res) => {
  if (!req.user) {
    return res.status(401).json({ code: 401, message: '未认证', data: null });
  }
  res.json({ code: 200, message: 'success', data: req.user });
});

/**
 * 登出：返回 EADAF 单点登出地址。
 * 浏览器离开本应用前先跳到 EADAF `/auth/logout`，由它撤销平台会话（所有应用一起下线）。
 */
authRouter.post('/logout', (req, res) => {
  const url = new URL('/auth/logout', eadafFrontendOrigin(req));
  url.searchParams.set('app', config.eadaf.applicationId);
  url.searchParams.set('post_logout_redirect_uri', `${bffOrigin(req)}/auth/logged-out`);
  const state = typeof req.body?.state === 'string' ? req.body.state : '';
  if (state) url.searchParams.set('state', state);
  res.json({
    code: 200,
    message: 'success',
    data: { logged_out: true, sso_logout_url: url.toString() },
  });
});

/**
 * EADAF 单点登出回跳中转。
 * EADAF 只允许回到与 redirect_uri 同源的地址（本 BFF），这里再转到前端登录页。
 */
authRouter.get('/logged-out', (req, res) => {
  const url = new URL('/auth/login', frontendOrigin(req));
  url.searchParams.set('logged_out', '1');
  const state = req.query.state;
  if (typeof state === 'string' && state) url.searchParams.set('state', state);
  res.redirect(302, url.toString());
});

/** 回调/校验返回给前端的用户字段（去掉令牌声明等无关内容） */
function compactUser(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of ['user_id', 'id', 'username', 'name', 'avatar', 'email', 'department_id']) {
    const value = source[key];
    if (typeof value === 'string' && value) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** 保留给外部引用的回调地址（与 sso-config 一致） */
export function resolvedSsoCallback(req: Request): string {
  return `${bffOrigin(req)}/auth/callback`;
}
