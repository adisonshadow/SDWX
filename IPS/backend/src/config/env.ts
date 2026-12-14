/**
 * BFF 配置 — 从环境变量读取
 *
 * 加载顺序：
 * 1. NODE_ENV=production → .env.production
 * 2. 其他（开发） → .env.development
 * 3. .env （如有，最低优先级兜底）
 */
import dotenv from 'dotenv';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, '..', '..');

const nodeEnv = process.env.NODE_ENV ?? 'development';
const envFile = nodeEnv === 'production' ? '.env.production' : '.env.development';

dotenv.config({ path: path.join(pkgRoot, envFile) });
// .env.local 覆盖（本机密钥，已 gitignore；不随仓库提交）
dotenv.config({ path: path.join(pkgRoot, '.env.local'), override: true });
dotenv.config({ path: path.join(pkgRoot, '.env'), override: false });

function required(key: string, fallback?: string): string {
  const v = process.env[key] ?? fallback;
  if (v === undefined || v === '') {
    throw new Error(`缺少必需环境变量: ${key}`);
  }
  return v;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

function optionalInt(key: string, fallback: number): number {
  const v = process.env[key];
  return v ? parseInt(v, 10) : fallback;
}

export const config = {
  nodeEnv,
  eadaf: {
    apiBaseUrl: required('EADAF_API_BASE_URL', 'http://localhost:29527').replace(/\/$/, ''),
    frontendUrl: required('EADAF_FRONTEND_URL', 'http://localhost:29527').replace(/\/$/, ''),
    appCode: optional('IPS_APP_CODE', 'IPS'),
    applicationId: required(
      'IPS_APPLICATION_ID',
      '10000000-0001-4000-8000-000000000005',
    ),
    appSecret: required('IPS_APP_SECRET'),
    storageBucket: optional('EADAF_STORAGE_BUCKET', 'fmms'),
  },
  sso: {
    /**
     * SSO 用户 JWT 验签密钥。
     *
     * EADAF 用「应用统一密钥」（app_secret / client_secret）签发 SSO 用户 JWT，
     * 因此这里必须与 IPS_APP_SECRET 相同；未显式配置时自动复用 app_secret。
     * 旧版「签名盐值」只在应用未生成统一密钥时使用，新应用不要单独配。
     */
    jwtSalt: optional('SSO_JWT_SALT', required('IPS_APP_SECRET')),
    redirectMode: optional('SSO_REDIRECT_MODE', 'POST_REDIRECT') as 'POST_REDIRECT' | 'HEADER_REDIRECT',
    callbackUrl: optional('SSO_CALLBACK_URL', 'http://localhost:6081/auth/callback'),
  },
  bff: {
    port: optionalInt('BFF_PORT', 6081),
    corsOrigin: optional('BFF_CORS_ORIGIN', 'http://localhost:6082'),
    frontendUrl: optional('FRONTEND_URL', 'http://localhost:6082').replace(/\/$/, ''),
    /** 可选：部署在反向代理/域名后，显式声明浏览器访问地址（为空则按请求 Host 推断） */
    publicUrl: optional('BFF_PUBLIC_URL', '').replace(/\/$/, ''),
    frontendPublicUrl: optional('FRONTEND_PUBLIC_URL', '').replace(/\/$/, ''),
    wsPath: optional('BFF_WS_PATH', '/ws/ips'),
  },
  integration: {
    /** MES/PCS 同步工厂令号的共享令牌（请求头 x-sync-token）；为空则同步接口只认用户 JWT */
    syncToken: optional('IPS_SYNC_TOKEN', ''),
  },
} as const;

/** 常见误配：SSO_JWT_SALT 与 app_secret 不同会导致本地验签永远失败。启动时提示一次。 */
if (config.sso.jwtSalt !== config.eadaf.appSecret) {
  // eslint-disable-next-line no-console
  console.warn(
    '[config] SSO_JWT_SALT 与 IPS_APP_SECRET 不一致：EADAF 用 app_secret 签发 SSO JWT，' +
      '本地验签会失败（/auth/me、WebSocket 鉴权）。请把 SSO_JWT_SALT 设为与 IPS_APP_SECRET 相同。',
  );
}

export type AppConfig = typeof config;
