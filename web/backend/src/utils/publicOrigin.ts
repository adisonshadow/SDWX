/**
 * 公共访问地址解析（工位 BFF）。
 *
 * SSO 回调 / 登出回跳由浏览器跳转，地址必须按**浏览器当前访问的主机**拼，
 * 不能写死 localhost，否则从局域网 IP 访问时会被带回 localhost。
 *
 * 规则：
 * 1. 显式配置 BFF_PUBLIC_URL / FRONTEND_PUBLIC_URL → 直接用；
 * 2. 配置的 URL 不是 localhost/127.0.0.1 → 用它的 origin；
 * 3. 否则取请求 Host 主机名 + 配置端口，协议沿用请求（支持 X-Forwarded-*）。
 */
import type { Request } from 'express';
import { config } from '../config/env.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function headerValue(req: Request, name: string): string {
  const raw = req.headers[name];
  if (Array.isArray(raw)) return String(raw[0] ?? '');
  return raw ? String(raw) : '';
}

function requestProtocol(req: Request): string {
  const forwarded = headerValue(req, 'x-forwarded-proto').split(',')[0]?.trim();
  if (forwarded === 'http' || forwarded === 'https') return forwarded;
  return req.protocol === 'https' ? 'https' : 'http';
}

function requestHostname(req: Request): string {
  const forwardedHost = headerValue(req, 'x-forwarded-host').split(',')[0]?.trim();
  const host = forwardedHost || req.headers.host || 'localhost';
  return host.replace(/:\d+$/, '') || 'localhost';
}

function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost');
}

function resolveOrigin(req: Request, configuredUrl: string, fallbackPort: string, publicUrl?: string): string {
  const pub = (publicUrl ?? '').trim().replace(/\/$/, '');
  if (pub) return pub;

  let configured: URL | null = null;
  try {
    configured = new URL(configuredUrl);
  } catch {
    configured = null;
  }
  if (configured && !isLocalHostname(configured.hostname)) return configured.origin;

  const proto = requestProtocol(req);
  const hostname = requestHostname(req);
  const port = configured?.port || fallbackPort;
  const defaultPort = proto === 'https' ? '443' : '80';
  return port && port !== defaultPort ? `${proto}://${hostname}:${port}` : `${proto}://${hostname}`;
}

/** 工位前端 origin（SSO 回调落点、登出回跳） */
export function frontendOrigin(req: Request): string {
  return resolveOrigin(req, config.bff.frontendUrl, '5181', config.bff.frontendPublicUrl);
}

/** 工位 BFF origin（登录入口、回调地址） */
export function bffOrigin(req: Request): string {
  return resolveOrigin(req, `http://localhost:${config.bff.port}`, String(config.bff.port), config.bff.publicUrl);
}

/** EADAF 管理台 origin（登录/登出页面） */
export function eadafFrontendOrigin(req: Request): string {
  return resolveOrigin(req, config.eadaf.frontendUrl, '29527');
}
