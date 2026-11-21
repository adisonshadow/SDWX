/**
 * 公共访问地址解析。
 *
 * 为什么需要：SSO 回调/登出是浏览器跳转，地址必须按**浏览器当前访问的主机**拼，
 * 不能写死 localhost，否则从局域网 IP 访问时会被带回 localhost。
 *
 * 规则（与参考实现 FPCU2 一致）：
 * 1. 显式配置了公网地址（BFF_PUBLIC_URL / FRONTEND_PUBLIC_URL）→ 直接用；
 * 2. 配置的 URL 不是 localhost/127.0.0.1（部署在真实域名）→ 用它的 origin；
 * 3. 否则取请求 Host 的主机名 + 配置里的端口，协议沿用请求（支持 X-Forwarded-*）。
 */
import type { Request } from 'express';
import { config } from '../config/env.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function headerValue(req: Request, name: string): string {
  const raw = req.headers[name];
  if (Array.isArray(raw)) return String(raw[0] ?? '');
  return raw ? String(raw) : '';
}

export function requestProtocol(req: Request): string {
  const forwarded = headerValue(req, 'x-forwarded-proto').split(',')[0]?.trim();
  if (forwarded === 'http' || forwarded === 'https') return forwarded;
  return req.protocol === 'https' ? 'https' : 'http';
}

export function requestHostname(req: Request): string {
  const forwardedHost = headerValue(req, 'x-forwarded-host').split(',')[0]?.trim();
  const host = forwardedHost || req.headers.host || 'localhost';
  return host.replace(/:\d+$/, '') || 'localhost';
}

function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost');
}

function portOf(url: URL, fallback: string): string {
  if (url.port) return url.port;
  if (url.protocol === 'https:') return '443';
  if (url.protocol === 'http:') return '80';
  return fallback;
}

interface ResolveOptions {
  /** 完整公网地址（优先） */
  publicUrl?: string;
  /** 配置里的默认地址（用于取端口 / 判断是否已部署域名） */
  configuredUrl: string;
  /** configuredUrl 没有端口时的兜底端口 */
  fallbackPort: string;
}

function resolveOrigin(req: Request, options: ResolveOptions): string {
  const pub = (options.publicUrl ?? '').trim().replace(/\/$/, '');
  if (pub) return pub;

  let configured: URL | null = null;
  try {
    configured = new URL(options.configuredUrl);
  } catch {
    configured = null;
  }

  if (configured && !isLocalHostname(configured.hostname)) {
    return configured.origin;
  }

  const proto = requestProtocol(req);
  const hostname = requestHostname(req);
  const port = configured ? portOf(configured, options.fallbackPort) : options.fallbackPort;
  const defaultPort = proto === 'https' ? '443' : '80';
  return port && port !== defaultPort ? `${proto}://${hostname}:${port}` : `${proto}://${hostname}`;
}

/** 前端站点 origin（SSO 回调落点、登出后回跳） */
export function frontendOrigin(req: Request): string {
  return resolveOrigin(req, {
    publicUrl: config.bff.frontendPublicUrl,
    configuredUrl: config.bff.frontendUrl,
    fallbackPort: '6082',
  });
}

/** BFF 自身 origin（登出中转 /auth/logged-out、回调地址） */
export function bffOrigin(req: Request): string {
  return resolveOrigin(req, {
    publicUrl: config.bff.publicUrl,
    configuredUrl: `http://localhost:${config.bff.port}`,
    fallbackPort: String(config.bff.port),
  });
}

/** EADAF 管理台 origin（登录/登出页面） */
export function eadafFrontendOrigin(req: Request): string {
  return resolveOrigin(req, {
    configuredUrl: config.eadaf.frontendUrl,
    fallbackPort: '29527',
  });
}
