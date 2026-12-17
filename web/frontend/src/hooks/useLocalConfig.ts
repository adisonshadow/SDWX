/**
 * useLocalConfig — 读写 Electron 本地配置与习惯（全局共享）
 *
 * Electron 环境: window.electronAPI.* (preload 注入)
 * 纯浏览器环境: 降级到 localStorage
 *
 * 必须在 LocalConfigProvider 内使用，避免各组件各自一份 state 导致切换工位不刷新。
 */
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { LocalConfig, OpFontScale, UserHabits, WorkstationType } from '@fmms/shared';

const LS_CONFIG_KEY = 'fmms_local_config';
const LS_HABITS_KEY = 'fmms_user_habits';

// Electron preload 注入的 API 接口
interface ElectronAPI {
  getLocal(): Promise<{ config: LocalConfig; habits: UserHabits }>;
  setLocal(patch: { config?: Partial<LocalConfig>; habits?: Partial<UserHabits> }): Promise<void>;
  openSecondary?(url?: string): Promise<unknown>;
  screenMode?: 'main' | 'secondary';
  closeSecondary?(): Promise<boolean>;
  getSecondaryOpen?(): Promise<boolean>;
  toggleSecondary?(): Promise<boolean>;
  onSecondaryChanged?(callback: (open: boolean) => void): (() => void) | void;
  getMainFullscreen?(): Promise<boolean>;
  setMainFullscreen?(fullscreen: boolean): Promise<boolean>;
  getSecondaryFullscreen?(): Promise<boolean>;
  setSecondaryFullscreen?(fullscreen: boolean): Promise<boolean>;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

const isElectronEnv = (): boolean => Boolean(window.electronAPI);

const defaultHabits: UserHabits = {
  recent_card_ids: [],
  page_size: 20,
  sound_alarm: true,
  last_secondary_tab: undefined,
  font_scale: 'medium',
};

const defaultConfig: LocalConfig = {
  op_base_url: '',
  eadaf_frontend_url: '',
  sso_application_id: '',
  dual_screen: true,
  default_fullscreen: false,
};

interface LocalConfigContextValue {
  config: LocalConfig | null;
  loading: boolean;
  updateConfig: (patch: Partial<LocalConfig>) => Promise<void>;
  isElectron: boolean;
}

interface LocalHabitsContextValue {
  habits: UserHabits;
  updateHabits: (patch: Partial<UserHabits>) => Promise<void>;
  /** 字体档位直接写本地存储并更新 DOM，不触发整页 React 重渲染。 */
  setFontScale: (scale: OpFontScale) => void;
  getFontScale: () => OpFontScale;
}

const LocalConfigContext = createContext<LocalConfigContextValue | null>(null);
const LocalHabitsContext = createContext<LocalHabitsContextValue | null>(null);

export function LocalConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<LocalConfig | null>(null);
  const [habits, setHabits] = useState<UserHabits>(defaultHabits);
  const [loading, setLoading] = useState(true);
  // 更新函数需要稳定的引用；用 ref 保存最新值，避免把写盘/副作用放进 setState updater。
  const configRef = useRef<LocalConfig | null>(null);
  const habitsRef = useRef<UserHabits>(defaultHabits);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (isElectronEnv()) {
          const { config: c, habits: h } = await window.electronAPI!.getLocal();
          if (active) {
            configRef.current = c;
            habitsRef.current = h;
            setConfig(c);
            setHabits(h);
          }
        } else {
          const rawC = localStorage.getItem(LS_CONFIG_KEY);
          const rawH = localStorage.getItem(LS_HABITS_KEY);
          if (active) {
            const nextConfig = rawC ? (JSON.parse(rawC) as LocalConfig) : null;
            const nextHabits = rawH ? (JSON.parse(rawH) as UserHabits) : defaultHabits;
            configRef.current = nextConfig;
            habitsRef.current = nextHabits;
            setConfig(nextConfig);
            setHabits(nextHabits);
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // 浏览器多窗口：同步 localStorage 变更
  useEffect(() => {
    if (isElectronEnv()) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === LS_CONFIG_KEY && e.newValue) {
        try {
          const next = JSON.parse(e.newValue) as LocalConfig;
          configRef.current = next;
          setConfig(next);
        } catch {
          /* ignore */
        }
      }
      if (e.key === LS_HABITS_KEY && e.newValue) {
        try {
          const next = JSON.parse(e.newValue) as UserHabits;
          habitsRef.current = next;
          setHabits(next);
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const updateConfig = useCallback(async (patch: Partial<LocalConfig>) => {
    const current = configRef.current ?? defaultConfig;
    if (Object.keys(patch).every((key) => Object.is(current[key as keyof LocalConfig], patch[key as keyof LocalConfig]))) {
      return;
    }
    const next = { ...current, ...patch } as LocalConfig;
    configRef.current = next;
    setConfig(next);
    if (isElectronEnv()) {
      try {
        await window.electronAPI?.setLocal({ config: patch });
      } catch (e) {
        console.error('保存本地配置失败', e);
      }
    } else {
      try {
        localStorage.setItem(LS_CONFIG_KEY, JSON.stringify(next));
      } catch (e) {
        console.error('保存本地配置失败', e);
      }
    }
  }, []);

  const updateHabits = useCallback(async (patch: Partial<UserHabits>) => {
    const current = habitsRef.current;
    if (Object.keys(patch).every((key) => Object.is(current[key as keyof UserHabits], patch[key as keyof UserHabits]))) {
      return;
    }
    const next = { ...current, ...patch } as UserHabits;
    habitsRef.current = next;
    setHabits(next);
    if (isElectronEnv()) {
      try {
        await window.electronAPI?.setLocal({ habits: patch });
      } catch (e) {
        console.error('保存本地偏好失败', e);
      }
    } else {
      try {
        localStorage.setItem(LS_HABITS_KEY, JSON.stringify(next));
      } catch (e) {
        console.error('保存本地偏好失败', e);
      }
    }
  }, []);

  const getFontScale = useCallback((): OpFontScale => habitsRef.current.font_scale ?? 'medium', []);

  const setFontScale = useCallback((scale: OpFontScale) => {
    // 字体档位变化只影响 CSS 变量，不需要让整个 OPWeb 选择树重渲染。
    for (const app of document.querySelectorAll<HTMLElement>('.op-app')) {
      app.dataset.fontScale = scale;
    }
    const current = habitsRef.current;
    if (current.font_scale === scale) return;
    const next = { ...current, font_scale: scale };
    habitsRef.current = next;
    if (isElectronEnv()) {
      const request = window.electronAPI?.setLocal({ habits: { font_scale: scale } });
      if (request) {
        void request.catch((e) => console.error('保存字体偏好失败', e));
      }
    } else {
      try {
        localStorage.setItem(LS_HABITS_KEY, JSON.stringify(next));
      } catch (e) {
        console.error('保存字体偏好失败', e);
      }
    }
  }, []);

  const value = useMemo<LocalConfigContextValue>(
    () => ({
      config,
      loading,
      updateConfig,
      isElectron: isElectronEnv(),
    }),
    [config, loading, updateConfig],
  );

  const habitsValue = useMemo<LocalHabitsContextValue>(
    () => ({ habits, updateHabits, setFontScale, getFontScale }),
    [habits, updateHabits, setFontScale, getFontScale],
  );

  return createElement(
    LocalConfigContext.Provider,
    { value },
    createElement(LocalHabitsContext.Provider, { value: habitsValue }, children),
  );
}

export function useLocalConfig() {
  const ctx = useContext(LocalConfigContext);
  if (!ctx) {
    throw new Error('useLocalConfig 必须在 LocalConfigProvider 内使用');
  }
  return ctx;
}

/**
 * 用户习惯单独一个 context：字体档位等习惯变化时，只通知真正依赖习惯的组件，
 * 避免所有读取工位配置的页面跟着重渲染。
 */
export function useLocalHabits() {
  const ctx = useContext(LocalHabitsContext);
  if (!ctx) {
    throw new Error('useLocalHabits 必须在 LocalConfigProvider 内使用');
  }
  return ctx;
}

/** 选择/切换工位（写本地） */
export function useSelectWorkstation() {
  const { config, updateConfig } = useLocalConfig();
  const select = useCallback(
    (code: string, type: WorkstationType) => {
      updateConfig({ selected_station_code: code, selected_station_type: type });
    },
    [updateConfig],
  );
  return { selectedCode: config?.selected_station_code, selectedType: config?.selected_station_type, select };
}
