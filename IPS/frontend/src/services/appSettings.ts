/**
 * 服务端通用配置 → /api/ips/config/app-settings
 *
 * 配置由 BFF 持久化在服务端文件（IPS/backend/data/app-settings.json），所有客户端共用；
 * 前端不再使用 localStorage 保存这些配置。
 */
import { request } from '@/utils/request';

export interface AppSettings {
  ganttPastDays: number;
  holidayDates: string[];
  factoryOrderNoPrefix: string;
  workshopOrderNoPrefix: string;
  workCardNoPrefix: string;
}

export const GANTT_PAST_DAYS_MIN = 1;
export const GANTT_PAST_DAYS_MAX = 90;
export const PREFIX_MAX_LENGTH = 12;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  ganttPastDays: 10,
  holidayDates: [],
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
