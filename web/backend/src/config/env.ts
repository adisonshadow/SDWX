/**
 * BFF 配置 — 从环境变量读取
 *
 * 加载顺序：
 * 1. NODE_ENV=production → .env.production
 * 2. 其他（开发） → .env.development
 * 3. .env （如有，最低优先级兜底）
 *
 * 文件相对于本包根目录（web/backend），由 dotenv 显式 path 加载。
 */
import dotenv from 'dotenv';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, '..', '..');

const nodeEnv = process.env.NODE_ENV ?? 'development';
const envFile = nodeEnv === 'production' ? '.env.production' : '.env.development';

// 先加载环境特定文件，再加载 .env.local（本机密钥，已 gitignore），最后 .env 兜底
dotenv.config({ path: path.join(pkgRoot, envFile) });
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
    apiBaseUrl: required('EADAF_API_BASE_URL', 'http://localhost:29526').replace(/\/$/, ''),
    frontendUrl: required('EADAF_FRONTEND_URL', 'http://localhost:29527').replace(/\/$/, ''),
    appCode: optional('FMMS_APP_CODE', 'FMMS'),
    applicationId: required(
      'FMMS_APPLICATION_ID',
      '10000000-0001-4000-8000-000000000006',
    ),
    appSecret: required('FMMS_APP_SECRET'),
    /** EADAF 文件桶编码（拍照/内窥图上传用，默认 fmms） */
    storageBucket: optional('EADAF_STORAGE_BUCKET', 'fmms'),
  },
  sso: {
    callbackUrl: optional('SSO_CALLBACK_URL', 'http://localhost:5181/auth/callback'),
  },
  bff: {
    port: optionalInt('BFF_PORT', 5180),
    corsOrigin: optional('BFF_CORS_ORIGIN', 'http://localhost:5181'),
    frontendUrl: optional('FRONTEND_URL', 'http://localhost:5181').replace(/\/$/, ''),
    /** 可选：部署在反向代理/域名后，显式声明浏览器访问地址（为空则按请求 Host 推断） */
    publicUrl: optional('BFF_PUBLIC_URL', '').replace(/\/$/, ''),
    frontendPublicUrl: optional('FRONTEND_PUBLIC_URL', '').replace(/\/$/, ''),
  },
  /**
   * 采集回调不做登录认证。来源必须落在白名单里；未配置则全部拒绝。
   */
  collect: {
    allowedIps: optional('COLLECT_ALLOWED_IPS', '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  /** 测量适配程序 measurement-exe（本机 3133） */
  measurement: {
    baseUrl: optional('MEASUREMENT_EXE_URL', 'http://127.0.0.1:3133').replace(/\/$/, ''),
    /** 显式指定回调地址；为空时按 BFF 请求 Host 拼 /api/collect/measurement-exe */
    callbackUrl: optional('MEASUREMENT_CALLBACK_URL', ''),
    timeoutMs: optionalInt('MEASUREMENT_EXE_TIMEOUT_MS', 8000),
  },
} as const;

export type AppConfig = typeof config;
