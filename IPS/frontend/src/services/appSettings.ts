/**
 * 服务端通用配置 → /api/ips/config/app-settings
 *
 * 配置由 BFF 持久化在服务端文件（IPS/backend/data/app-settings.json），所有客户端共用；
 * 前端不再使用 localStorage 保存这些配置。
 */
import { request } from '@/utils/request';

export interface WeekendWorkPeriod {
  /** 开始日期 YYYY-MM-DD（含） */
  startDate: string;
  /** 结束日期 YYYY-MM-DD（含）；null 表示从开始日期起长期有效 */
  endDate: string | null;
  /** 时段内周六是否按工作日 */
  saturday: boolean;
  /** 时段内周日是否按工作日 */
  sunday: boolean;
}

export interface AppSettings {
  /** 系统名称（顶部导航、登录页、浏览器标题） */
  systemName: string;
  /** 自定义 Logo 对象 id / 文件名（为空使用默认 /images/sdlogo.svg） */
  logoObjectId?: string | null;
  logoFileName?: string | null;
  /** 当前生效 Logo 地址（服务端计算：自定义走 /api/ips/branding/logo，否则默认静态图） */
  logoUrl?: string;
  /** 节假日（不排产日期，YYYY-MM-DD） */
  holidayDates: string[];
  /** 后续加班时段：时段内可把周六/周日按工作日处理（周六/周日独立，默认都不勾选） */
  weekendWorkPeriods: WeekendWorkPeriod[];
  ganttPastDays: number;
  factoryOrderNoPrefix: string;
  workshopOrderNoPrefix: string;
  workCardNoPrefix: string;
}

export const GANTT_PAST_DAYS_MIN = 1;
export const GANTT_PAST_DAYS_MAX = 90;
export const PREFIX_MAX_LENGTH = 12;
export const SYSTEM_NAME_MAX_LENGTH = 60;
export const DEFAULT_SYSTEM_NAME = 'IPS 智能排产系统';
export const DEFAULT_LOGO_URL = '/images/sdlogo.svg';
export const LOGO_MAX_SIZE_MB = 2;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  systemName: DEFAULT_SYSTEM_NAME,
  logoObjectId: null,
  logoFileName: null,
  logoUrl: DEFAULT_LOGO_URL,
  ganttPastDays: 10,
  holidayDates: [],
  weekendWorkPeriods: [],
  factoryOrderNoPrefix: 'FO-',
  workshopOrderNoPrefix: 'WO-',
  workCardNoPrefix: 'WC-',
};

/** 仅用于输入框展示/校验：大写字母、数字、连字符，自动补结尾 "-"（最终以服务端规范化结果为准） */
export function normalizePrefix(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '') : '';
  const cleaned = raw.replace(/[^A-Z0-9-]/g, '').slice(0, PREFIX_MAX_LENGTH);
  if (!cleaned) return fallback;
  return cleaned.endsWith('-') ? cleaned : `${cleaned}-`;
}

/** 读取服务端通用配置 */
export function getAppSettings() {
  return request<AppSettings>('/api/ips/config/app-settings');
}

/** 保存服务端通用配置（后端会做规范化并返回保存后的值） */
export function saveAppSettings(settings: AppSettings) {
  return request<AppSettings>('/api/ips/config/app-settings', {
    method: 'PUT',
    data: settings,
  });
}

/** 恢复默认配置 */
export function resetAppSettings() {
  return request<AppSettings>('/api/ips/config/app-settings/reset', { method: 'POST' });
}

/** 上传系统 Logo（PNG/JPG/WebP/SVG，≤2MB；立即保存并生效） */
export function uploadSystemLogo(file: File) {
  const form = new FormData();
  form.append('file', file, file.name);
  return request<AppSettings>('/api/ips/config/app-settings/logo', {
    method: 'POST',
    data: form,
  });
}

/** 移除自定义 Logo（恢复默认 /images/sdlogo.svg） */
export function removeSystemLogo() {
  return request<AppSettings>('/api/ips/config/app-settings/logo', { method: 'DELETE' });
}

export interface BrandingInfo {
  systemName: string;
  logoUrl: string;
}

/** 公开品牌信息（登录页/顶部导航；无需登录；失败回退默认值） */
export async function getBranding(): Promise<BrandingInfo> {
  try {
    const res = await fetch('/api/ips/branding', { cache: 'no-store' });
    if (!res.ok) return { systemName: DEFAULT_SYSTEM_NAME, logoUrl: DEFAULT_LOGO_URL };
    const json = (await res.json()) as { data?: Partial<BrandingInfo> };
    return {
      systemName: String(json.data?.systemName || DEFAULT_SYSTEM_NAME),
      logoUrl: String(json.data?.logoUrl || DEFAULT_LOGO_URL),
    };
  } catch {
    return { systemName: DEFAULT_SYSTEM_NAME, logoUrl: DEFAULT_LOGO_URL };
  }
}
