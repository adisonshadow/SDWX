/**
 * 业务编号生成（服务端唯一口径）
 *
 * 车间令号：前缀 + 修理方式缩写 + YYYYMM + "-" + 2 位流水
 *   如 WO-UL-202612-01（大修 OVERHAUL→UL、检修 CHECK→CH、检测 DETECT→DE、油封 OIL_SEAL→OI、排故 TROUBLESHOOT→TR）
 *   流水按「前缀 + 修理方式 + 月份」递增。
 */
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { eadafClient } from '../eadaf/EADAFClient.js';

const REPAIR_METHOD_SHORT: Record<string, string> = {
  OVERHAUL: 'UL',
  CHECK: 'CH',
  DETECT: 'DE',
  OIL_SEAL: 'OI',
  TROUBLESHOOT: 'TR',
};

export function repairMethodShort(repairMethod: string): string {
  return REPAIR_METHOD_SHORT[repairMethod] ?? repairMethod.slice(0, 2).toUpperCase();
}

export function currentYearMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** 生成下一个车间令号：按 前缀+修理方式+月份 查已有最大流水 +1 */
export async function nextWorkshopOrderNo(
  prefix: string,
  repairMethod: string,
): Promise<string> {
  const code = repairMethodShort(repairMethod);
  const base = `${prefix}${code}-${currentYearMonth()}-`;
  const orders = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.workshopOrder);
  const seqs = orders.items
    .map((order) => String(order.workshopOrderNo ?? ''))
    .filter((no) => no.startsWith(base))
    .map((no) => Number.parseInt(no.slice(base.length), 10))
    .filter((n) => Number.isFinite(n));
  const next = (seqs.length ? Math.max(...seqs) : 0) + 1;
  return `${base}${String(next).padStart(2, '0')}`;
}
