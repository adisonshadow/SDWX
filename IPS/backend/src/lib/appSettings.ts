/**
 * 服务端通用配置（后续所有全局配置都放这里，不再用浏览器 localStorage）
 *
 * 存储：`IPS/backend/data/app-settings.json`（BFF 单实例本地文件，可用 IPS_SETTINGS_DIR 覆盖目录）。
 * 访问：`GET/PUT /api/ips/config/app-settings`。
 * 使用方：甘特图（回看天数）、WBS/排产引擎（节假日 + 后续加班时段）、令号投产（工卡编号前缀）、手工创建工厂令号（工厂令号前缀）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  /** 自定义 Logo 的 EADAF 对象存储 objectId；为空使用默认 /images/sdlogo.svg */
  logoObjectId: string | null;
  logoFileName: string | null;
  /** 节假日（不排产日期，YYYY-MM-DD） */
  holidayDates: string[];
  /**
   * 后续加班时段：时段内可把周六/周日按工作日处理（厂内临时加班）。
   * 周六、周日独立开关；endDate 为 null 表示从 startDate 起长期有效；节假日优先（仍休息）。
   */
  weekendWorkPeriods: WeekendWorkPeriod[];
  /** 甘特图默认回看天数（今天往前推） */
  ganttPastDays: number;
  /** 工厂令号前缀，如 FO- */
  factoryOrderNoPrefix: string;
  /** 车间令号前缀，如 WO- */
  workshopOrderNoPrefix: string;
  /** 工卡编号前缀，如 WC- */
  workCardNoPrefix: string;
}

export const GANTT_PAST_DAYS_MIN = 1;
export const GANTT_PAST_DAYS_MAX = 90;
export const PREFIX_MAX_LENGTH = 12;
export const SYSTEM_NAME_MAX_LENGTH = 60;
export const DEFAULT_SYSTEM_NAME = 'IPS 智能排产系统';
export const DEFAULT_LOGO_URL = '/images/sdlogo.svg';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  systemName: DEFAULT_SYSTEM_NAME,
  logoObjectId: null,
  logoFileName: null,
  ganttPastDays: 10,
  holidayDates: [],
  weekendWorkPeriods: [],
  factoryOrderNoPrefix: 'FO-',
  workshopOrderNoPrefix: 'WO-',
  workCardNoPrefix: 'WC-',
};

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_DIR = process.env.IPS_SETTINGS_DIR
  ? path.resolve(process.env.IPS_SETTINGS_DIR)
  : path.resolve(MODULE_DIR, '../../data');
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'app-settings.json');

export function isYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

/** 前缀：大写字母/数字/连字符，最长 12 位，自动补齐结尾 "-" */
export function normalizePrefix(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '') : '';
  const cleaned = raw.replace(/[^A-Z0-9-]/g, '').slice(0, PREFIX_MAX_LENGTH);
  if (!cleaned) return fallback;
  return cleaned.endsWith('-') ? cleaned : `${cleaned}-`;
}

function clampPastDays(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_APP_SETTINGS.ganttPastDays;
  return Math.min(GANTT_PAST_DAYS_MAX, Math.max(GANTT_PAST_DAYS_MIN, Math.round(n)));
}

function normalizeHolidays(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.filter(isYmd))).sort();
}

function normalizeWeekendWorkPeriods(value: unknown): WeekendWorkPeriod[] {
  if (!Array.isArray(value)) return [];
  const out: WeekendWorkPeriod[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const startDate = typeof item.startDate === 'string' ? item.startDate.trim() : '';
    const endRaw = typeof item.endDate === 'string' ? item.endDate.trim() : '';
    const endDate = endRaw || null;
    const saturday = item.saturday === true;
    const sunday = item.sunday === true;
    if (!isYmd(startDate)) continue;
    if (endDate && (!isYmd(endDate) || endDate < startDate)) continue;
    if (!saturday && !sunday) continue;
    out.push({ startDate, endDate, saturday, sunday });
  }
  return out.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

function normalizeSystemName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return raw ? raw.slice(0, SYSTEM_NAME_MAX_LENGTH) : DEFAULT_SYSTEM_NAME;
}

function normalizeOptionalText(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw || null;
}

function normalize(raw: Partial<AppSettings> | null | undefined): AppSettings {
  return {
    systemName: normalizeSystemName(raw?.systemName),
    logoObjectId: normalizeOptionalText(raw?.logoObjectId),
    logoFileName: normalizeOptionalText(raw?.logoFileName),
    ganttPastDays: clampPastDays(raw?.ganttPastDays),
    holidayDates: normalizeHolidays(raw?.holidayDates),
    weekendWorkPeriods: normalizeWeekendWorkPeriods(raw?.weekendWorkPeriods),
    factoryOrderNoPrefix: normalizePrefix(
      raw?.factoryOrderNoPrefix,
      DEFAULT_APP_SETTINGS.factoryOrderNoPrefix,
    ),
    workshopOrderNoPrefix: normalizePrefix(
      raw?.workshopOrderNoPrefix,
      DEFAULT_APP_SETTINGS.workshopOrderNoPrefix,
    ),
    workCardNoPrefix: normalizePrefix(
      raw?.workCardNoPrefix,
      DEFAULT_APP_SETTINGS.workCardNoPrefix,
    ),
  };
}

/** 当前生效的 logo 访问地址（自定义走公开代理 /api/ips/branding/logo；否则默认静态图） */
export function logoUrlOf(settings: AppSettings): string {
  return settings.logoObjectId
    ? `/api/ips/branding/logo?v=${encodeURIComponent(settings.logoObjectId)}`
    : DEFAULT_LOGO_URL;
}

/** 对外返回的配置：附带计算字段 logoUrl（不落盘） */
export function withBranding(settings: AppSettings): AppSettings & { logoUrl: string } {
  return { ...settings, logoUrl: logoUrlOf(settings) };
}

export function getSettingsFilePath(): string {
  return SETTINGS_FILE;
}

export function loadAppSettings(): AppSettings {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return { ...DEFAULT_APP_SETTINGS };
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Partial<AppSettings>;
    return normalize(raw);
  } catch (e) {
    console.warn(`[settings] 读取 ${SETTINGS_FILE} 失败，使用默认配置：${(e as Error).message}`);
    return { ...DEFAULT_APP_SETTINGS };
  }
}

/** 原子写入：先写临时文件再 rename，避免读到半截文件 */
export function saveAppSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadAppSettings();
  const next = normalize({ ...current, ...patch });
  fs.mkdirSync(SETTINGS_DIR, { recursive: true });
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, SETTINGS_FILE);
  return next;
}

/** 恢复默认（不删除文件，写回默认值便于页面继续读取） */
export function resetAppSettings(): AppSettings {
  return saveAppSettings({ ...DEFAULT_APP_SETTINGS });
}
