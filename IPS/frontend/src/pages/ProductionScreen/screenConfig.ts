/**
 * 生产大屏配置（浏览器本地保存）
 *
 * - `/line/screen` 配置页读写这里；`/line/screen/display` 只读。
 * - 配置存在 localStorage，换浏览器/机器需要重新配；默认值见 DEFAULT_SCREEN_CONFIG。
 */

export type ScreenSectionKey =
  | 'orders'
  | 'trend'
  | 'issues'
  | 'stations'
  | 'quality'
  | 'kit'
  | 'ticker';

export interface ScreenConfig {
  title: string;
  subtitle: string;
  refreshSeconds: number;
  /** 顶部指标卡：按顺序取这些 code，空数组表示全部 */
  kpis: string[];
  sections: Record<ScreenSectionKey, boolean>;
}

export const SCREEN_KPI_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'wip_orders', label: '在制令号' },
  { code: 'wip_cards', label: '在制工卡' },
  { code: 'done_cards', label: '今日完工' },
  { code: 'fpy', label: '一次合格率' },
  { code: 'kit_rate', label: '齐套率' },
  { code: 'open_issues', label: '未闭环异常' },
];

export const SCREEN_SECTION_OPTIONS: Array<{
  key: ScreenSectionKey;
  label: string;
  description: string;
}> = [
  { key: 'orders', label: '令号 / 工卡状态', description: '令号状态分布、在制令号、工卡状态分布' },
  { key: 'trend', label: '完工趋势', description: '近 7 日完工曲线、在制汇总、区站分布' },
  { key: 'issues', label: '异常与呼叫', description: '未闭环呼叫、预警、等待时长' },
  { key: 'stations', label: '工位负荷', description: '在用工位工卡数与工时、空闲工位' },
  { key: 'quality', label: '质量', description: '合格/不合格/待检、一次合格率 FPY' },
  { key: 'kit', label: '齐套', description: '齐套率与未齐套工卡' },
  { key: 'ticker', label: '底部滚动信息', description: '未闭环异常轮播与刷新时间' },
];

export const SCREEN_REFRESH_OPTIONS = [10, 15, 30, 60].map((value) => ({
  value,
  label: `每 ${value} 秒`,
}));

export const DEFAULT_SCREEN_CONFIG: ScreenConfig = {
  title: '故检修理线 · 生产大屏',
  subtitle: 'SDWX MRO · 高级产线业务 · 生产执行',
  refreshSeconds: 30,
  kpis: SCREEN_KPI_OPTIONS.map((item) => item.code),
  sections: {
    orders: true,
    trend: true,
    issues: true,
    stations: true,
    quality: true,
    kit: true,
    ticker: true,
  },
};

const STORAGE_KEY = 'ips.screen.config.v1';

export function loadScreenConfig(): ScreenConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SCREEN_CONFIG;
    const parsed = JSON.parse(raw) as Partial<ScreenConfig>;
    return {
      ...DEFAULT_SCREEN_CONFIG,
      ...parsed,
      kpis: Array.isArray(parsed.kpis) ? parsed.kpis : DEFAULT_SCREEN_CONFIG.kpis,
      sections: { ...DEFAULT_SCREEN_CONFIG.sections, ...(parsed.sections ?? {}) },
    };
  } catch {
    return DEFAULT_SCREEN_CONFIG;
  }
}

export function saveScreenConfig(config: ScreenConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
}

/** 供大屏监听其它标签页的配置修改 */
export const SCREEN_CONFIG_STORAGE_KEY = STORAGE_KEY;

export function screenDisplayPath(): string {
  return '/line/screen/display';
}
