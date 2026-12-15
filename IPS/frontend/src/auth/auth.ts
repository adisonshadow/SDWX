/**
 * SSO 认证工具（与 EADAF 单点登录/登出一致）
 *
 * 约定：
 * - 用户令牌存 localStorage；用户资料只放 sessionStorage（避免换账号串号）。
 * - 登录：整页跳 EADAF `/auth/login?app=`；EADAF 有会话时直接换票回跳，无需再次登录。
 * - 校验：BFF `/auth/check` 会代理 EADAF，EADAF 注销后返回 401 → 清本地令牌。
 * - 登出：BFF `/auth/logout` 返回 EADAF 单点登出地址 → 浏览器跳过去撤销平台会话。
 */
const TOKEN_KEY = 'ips_token';
const REFRESH_TOKEN_KEY = 'ips_refresh_token';
const USER_INFO_KEY = 'ips_user_info';
const AUTH_RETURN_KEY = 'ips_auth_return';

export interface SsoConfig {
  eadaf_frontend_url?: string;
  application_id?: string;
  callback_url?: string;
  logout_redirect_url?: string;
  redirect_mode?: string;
  frontend_url?: string;
}

let ssoConfigPromise: Promise<SsoConfig | null> | null = null;

/** 读取 BFF 的 SSO 配置（带缓存）。失败返回 null，调用方用本地兜底。 */
export function loadSsoConfig(force = false): Promise<SsoConfig | null> {
  if (!ssoConfigPromise || force) {
    ssoConfigPromise = fetch('/auth/sso-config')
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as { data?: SsoConfig };
        return json.data ?? null;
      })
      .catch(() => null);
  }
  return ssoConfigPromise;
}

function decodeJwtUser(token: string): Record<string, string> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='))) as Record<
      string,
      unknown
    >;
    const out: Record<string, string> = {};
    for (const key of ['user_id', 'id', 'username', 'name', 'avatar', 'email', 'department_id']) {
      const value = payload[key];
      if (typeof value === 'string' && value) out[key] = value;
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

export function saveAuth(token: string, refreshToken?: string, userInfo?: unknown) {
  localStorage.setItem(TOKEN_KEY, token);
  if (refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  // 用户资料只放当前标签页会话：换账号/退出后不会残留上一个人的姓名与头像
  sessionStorage.removeItem(USER_INFO_KEY);
  const fromJwt = decodeJwtUser(token);
  const fromCallback =
    userInfo && typeof userInfo === 'object' ? (userInfo as Record<string, unknown>) : null;
  const merged: Record<string, string> = {};
  for (const source of [fromJwt, fromCallback]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string' && value) merged[key] = value;
    }
  }
  if (Object.keys(merged).length) sessionStorage.setItem(USER_INFO_KEY, JSON.stringify(merged));
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function getUserInfo<T = unknown>(): T | null {
  const raw = sessionStorage.getItem(USER_INFO_KEY) ?? localStorage.getItem(USER_INFO_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as T;
      // 兼容旧版本存在 localStorage 的用户资料，迁移到 sessionStorage
      if (localStorage.getItem(USER_INFO_KEY)) {
        localStorage.removeItem(USER_INFO_KEY);
        sessionStorage.setItem(USER_INFO_KEY, raw);
      }
      return parsed;
    } catch {
      // 损坏的用户资料：继续尝试从令牌解析
    }
  }
  // 新标签页/首次登录时 sessionStorage 为空但 localStorage 仍有令牌：
  // 先从 JWT 解出 user_id/username，避免页面在 /auth/check 完成前把用户显示成兜底文案。
  const token = getToken();
  if (token) {
    const fromJwt = decodeJwtUser(token);
    if (fromJwt) return fromJwt as T;
  }
  return null;
}

export function saveAuthReturnPath(path: string) {
  sessionStorage.setItem(AUTH_RETURN_KEY, path);
  // 同时写一份 localStorage：SSO 跳转/新标签页/会话恢复时仍能找回原页面，避免登录后统一回 /dashboard
  try {
    localStorage.setItem(AUTH_RETURN_KEY, path);
  } catch {
    // ignore
  }
}

export function consumeAuthReturnPath(fallback = '/'): string {
  const saved =
    sessionStorage.getItem(AUTH_RETURN_KEY) ?? localStorage.getItem(AUTH_RETURN_KEY);
  sessionStorage.removeItem(AUTH_RETURN_KEY);
  try {
    localStorage.removeItem(AUTH_RETURN_KEY);
  } catch {
    // ignore
  }
  return saved || fallback;
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(USER_INFO_KEY);
  localStorage.removeItem(AUTH_RETURN_KEY);
  sessionStorage.removeItem(USER_INFO_KEY);
  sessionStorage.removeItem(AUTH_RETURN_KEY);
}

export function isAuthenticated(): boolean {
  return Boolean(getToken());
}

let refreshPromise: Promise<string | null> | null = null;

/**
 * 用刷新令牌换新的访问令牌（单飞：并发 401 只发一次 refresh）。
 * - 成功：写入新 token / refreshToken 并返回新 token；
 * - 无刷新令牌 / 刷新失败（平台会话已撤销）：返回 null，由调用方清登录态并回登录页。
 */
export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return null;
    try {
      const res = await fetch('/api/ips/session/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) return null;
      const json = (await res.json().catch(() => ({}))) as {
        data?: { token?: string; refreshToken?: string };
      };
      const token = json.data?.token;
      if (!token) return null;
      saveAuth(token, json.data?.refreshToken || refreshToken, getUserInfo());
      return token;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

/**
 * 检查登录状态。
 * - 200 → 已登录（同时刷新缓存用户资料）
 * - 401/403 → 先尝试用刷新令牌换新访问令牌并重试；刷新失败（平台会话已撤销/无刷新令牌）才清本地令牌
 * - 网络错误 → 不踢人（离线容忍）
 */
export async function checkAuth(): Promise<boolean> {
  const token = getToken();
  if (!token) return false;
  const verify = async (accessToken: string) => {
    try {
      return await fetch(`/auth/check`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    } catch {
      return null;
    }
  };
  const accept = async (res: Response, accessToken: string) => {
    const json = (await res.json().catch(() => ({}))) as { data?: { user?: unknown } };
    if (json.data?.user) saveAuth(accessToken, getRefreshToken() ?? undefined, json.data.user);
    return true;
  };

  const res = await verify(token);
  if (res === null) return true; // 网络错误：离线容忍
  if (res.ok) return accept(res, token);
  if (res.status === 401 || res.status === 403) {
    const nextToken = await refreshAccessToken();
    if (nextToken) {
      const retry = await verify(nextToken);
      if (retry === null) return true;
      if (retry.ok) return accept(retry, nextToken);
    }
    clearAuth();
    return false;
  }
  return true;
}

/** SSO 完成后浏览器会回到的前端站点。和当前页不同源时，sessionStorage 里的回跳地址带不回去。 */
export async function canonicalFrontendOrigin(): Promise<string | null> {
  const cfg = await loadSsoConfig();
  const url = cfg?.frontend_url?.trim();
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** EADAF 管理台地址：优先 BFF 配置，其次环境变量，最后按当前主机名 + 端口推断。 */
export async function getEadafFrontendUrl(): Promise<string> {
  const cfg = await loadSsoConfig();
  const configured = cfg?.eadaf_frontend_url?.trim();
  if (configured) return configured.replace(/\/$/, '');

  const fromEnv = String(import.meta.env.VITE_SSO_EADAF_FRONTEND || '').trim();
  if (fromEnv) return fromEnv.replace(/\/$/, '');

  const port = String(import.meta.env.VITE_SSO_EADAF_WEB_PORT || '29527').trim();
  const proto = window.location.protocol || 'http:';
  return `${proto}//${window.location.hostname}:${port}`;
}

/** 构造 EADAF SSO 登录 URL（已登录时会自动换票回跳） */
export async function buildSsoLoginUrl(applicationId?: string): Promise<string> {
  const cfg = await loadSsoConfig();
  const appId = applicationId || cfg?.application_id || import.meta.env.VITE_SSO_APPLICATION_ID;
  const eadaf = (cfg?.eadaf_frontend_url || (await getEadafFrontendUrl())).replace(/\/$/, '');
  return `${eadaf}/auth/login?app=${encodeURIComponent(String(appId ?? ''))}`;
}

/**
 * 登出：先让 BFF 生成 EADAF 单点登出地址，再整页跳转。
 * EADAF 会撤销平台会话（所有应用一起失效），再回到本应用登录页（logged_out=1）。
 */
export async function logout(): Promise<void> {
  const token = getToken();
  try {
    const res = await fetch('/auth/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ state: 'logout' }),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: { sso_logout_url?: string } };
      const url = json.data?.sso_logout_url;
      if (url) {
        clearAuth();
        window.location.assign(url);
        return;
      }
    }
  } catch {
    // 网络异常：至少清本地，回登录页
  }
  clearAuth();
  window.location.assign('/auth/login?logged_out=1');
}
