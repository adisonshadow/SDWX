/** 预警类型中文标签（对齐 @fmms/shared/ips AlertTypeEnum） */
import { AlertTypeEnum } from '@fmms/shared/ips';

export const ALERT_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(AlertTypeEnum.items).map(([k, v]) => [k, v.label]),
);
