/**
 * 品牌信息 store（系统名称 / Logo）
 *
 * 来源：公开接口 GET /api/ips/branding（登录页与顶部导航都需要，不依赖登录态）；
 * 在「基础配置 → 通用设置」修改保存/上传 Logo 后，同步更新本 store，顶部导航无需刷新即可生效。
 */
import { create } from 'zustand';
import {
  DEFAULT_LOGO_URL,
  DEFAULT_SYSTEM_NAME,
  getBranding,
  type BrandingInfo,
} from '@/services/appSettings';

interface BrandingState {
  systemName: string;
  logoUrl: string;
  loaded: boolean;
  load: () => Promise<void>;
  setBranding: (patch: Partial<BrandingInfo>) => void;
}

export const useBrandingStore = create<BrandingState>((set) => ({
  systemName: DEFAULT_SYSTEM_NAME,
  logoUrl: DEFAULT_LOGO_URL,
  loaded: false,
  load: async () => {
    const info = await getBranding();
    set({
      systemName: info.systemName || DEFAULT_SYSTEM_NAME,
      logoUrl: info.logoUrl || DEFAULT_LOGO_URL,
      loaded: true,
    });
  },
  setBranding: (patch) =>
    set((state) => ({
      systemName: patch.systemName ?? state.systemName,
      logoUrl: patch.logoUrl ?? state.logoUrl,
      loaded: true,
    })),
}));
