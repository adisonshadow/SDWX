/**
 * useOpFontScale — 读取用户字体档位偏好
 *
 * 字体档位实际由 setFontScale 直接更新 DOM/CSS 变量，不再通过 React state 订阅；
 * 此 hook 仅提供当前值快照，页面与设置控件的字体切换不依赖重渲染。
 */
import { useLocalHabits } from './useLocalConfig';
import type { OpFontScale } from '@fmms/shared';

export const OP_FONT_SCALES: OpFontScale[] = ['small', 'medium', 'large'];

export const OP_FONT_SCALE_LABELS: Record<OpFontScale, string> = {
  small: '小',
  medium: '中',
  large: '大',
};

export function useOpFontScale(): OpFontScale {
  const { getFontScale } = useLocalHabits();
  return getFontScale();
}
