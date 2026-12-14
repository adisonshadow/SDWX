/**
 * 单台计划 WBS 规则：可编辑状态、计划时段（半日槽位）比较/平移、汇总状态。
 *
 * 约定：
 * - 「未开工」的工卡才可调整计划时段 / 切换工时 / 批量顺延：
 *   PENDING_EFFECTIVE / PENDING_ACCEPT / PENDING_REPAIR / KIT_SUSPENDED / LOAD_SUSPENDED。
 *   已开工（REPAIRING）及终态（REPAIR_DONE / CANCELLED）只读。
 * - 令号 COMPLETED / CANCELLED（或已取消）时全部只读。
 * - 计划时段以「日期 + 上午/下午」半日槽位表示；AM < PM。
 */

import type { WeekendWorkPeriod } from './appSettings.js';

export const WBS_EDITABLE_CARD_STATUSES = new Set([
  'PENDING_EFFECTIVE',
  'PENDING_ACCEPT',
  'PENDING_REPAIR',
  'KIT_SUSPENDED',
  'LOAD_SUSPENDED',
]);

export const TERMINAL_CARD_STATUSES = new Set(['REPAIR_DONE', 'CANCELLED']);
export const TERMINAL_ORDER_STATUSES = new Set(['COMPLETED', 'CANCELLED']);

export type HalfDay = 'AM' | 'PM';
export interface SlotRef {
  date: string; // YYYY-MM-DD（本地日期）
  half: HalfDay;
}

export function normalizeHalf(value: unknown): HalfDay {
  return String(value ?? 'AM').toUpperCase() === 'PM' ? 'PM' : 'AM';
}

export function localYmd(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 解析 YYYY-MM-DD / ISO 为本地日期 YYYY-MM-DD；非法返回 null */
export function parseYmdLocal(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : localYmd(d);
}

/** 纯日期加自然日（避免 UTC 偏移导致跨天） */
export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  date.setDate(date.getDate() + days);
  return localYmd(date);
}

/** EADAF PlanSlot.slotDate 存的是 +08:00 00:00 的 UTC ISO；按 +08 还原为本地计划日期 */
export function slotFromStoredDate(slotDate: unknown, halfDay: unknown): SlotRef | null {
  if (!slotDate) return null;
  const raw = String(slotDate);
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  // 纯日期字符串按本地日期处理；ISO 按 +08 还原
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : localYmd(new Date(d.getTime() + 8 * 3600 * 1000));
  return { date: ymd, half: normalizeHalf(halfDay) };
}

/** 本地计划日期 → 存库用 ISO（+08:00 当日 00:00 的 UTC 表示） */
export function slotDateToStored(ymd: string): string {
  return new Date(`${ymd}T00:00:00+08:00`).toISOString();
}

export function compareSlot(a: SlotRef, b: SlotRef): number {
  if (a.date !== b.date) return a.date.localeCompare(b.date);
  return (a.half === 'PM' ? 1 : 0) - (b.half === 'PM' ? 1 : 0);
}

export function maxSlot(a: SlotRef | null, b: SlotRef | null): SlotRef | null {
  if (!a) return b;
  if (!b) return a;
  return compareSlot(a, b) >= 0 ? a : b;
}

export function nextSlotAfter(slot: SlotRef): SlotRef {
  if (slot.half === 'AM') return { date: slot.date, half: 'PM' };
  return { date: addDaysYmd(slot.date, 1), half: 'AM' };
}

/** 平移 N 个自然日（保留上/下午） */
export function shiftSlotDays(slot: SlotRef, days: number): SlotRef {
  return { date: addDaysYmd(slot.date, days), half: slot.half };
}

export function isCardEditable(cardStatus: unknown, orderStatus: unknown): boolean {
  if (TERMINAL_ORDER_STATUSES.has(String(orderStatus ?? '').toUpperCase())) return false;
  return WBS_EDITABLE_CARD_STATUSES.has(String(cardStatus ?? '').toUpperCase());
}

/** 不可编辑原因（用于接口/前端提示） */
export function wbsReadonlyReason(
  cardStatus: unknown,
  orderStatus: unknown,
): string | null {
  if (TERMINAL_ORDER_STATUSES.has(String(orderStatus ?? '').toUpperCase())) {
    return `令号状态为 ${String(orderStatus)}，只读`;
  }
  const st = String(cardStatus ?? '').toUpperCase();
  if (st === 'REPAIR_DONE') return '工卡已修理结束，计划与工时只读';
  if (st === 'CANCELLED') return '工卡已取消，计划与工时只读';
  if (st === 'REPAIRING') return '工卡已开工（修理中），计划与工时只读';
  return null;
}

/**
 * 汇总节点状态（PHASE / PACKAGE / GROUP / ROOT）：
 * 取子节点状态按「进行中 > 待修 > 挂起 > 待接受 > 待生效 > 终态」归并。
 * 全部终态时：有 REPAIR_DONE 则 REPAIR_DONE，否则 CANCELLED。
 */
export function rollupWbsStatus(statuses: Array<string | null | undefined>): string | null {
  const list = statuses.map((s) => String(s ?? '').toUpperCase()).filter(Boolean);
  if (list.length === 0) return null;
  if (list.every((s) => s === 'CANCELLED')) return 'CANCELLED';
  if (list.every((s) => TERMINAL_CARD_STATUSES.has(s))) return 'REPAIR_DONE';
  const has = (st: string) => list.includes(st);
  if (has('REPAIRING')) return 'REPAIRING';
  if (has('PENDING_REPAIR')) return 'PENDING_REPAIR';
  if (has('KIT_SUSPENDED')) return 'KIT_SUSPENDED';
  if (has('LOAD_SUSPENDED')) return 'LOAD_SUSPENDED';
  if (has('PENDING_ACCEPT')) return 'PENDING_ACCEPT';
  if (has('PENDING_EFFECTIVE')) return 'PENDING_EFFECTIVE';
  return list[0];
}

// ═══════════════════════════════════════════
// 工作历（周末 + 节假日）：供排产引擎与 WBS 手工调整共用
// ═══════════════════════════════════════════

export interface WorkCalendar {
  includeSaturday: boolean;
  includeSunday: boolean;
  holidayDates: Set<string>;
  /** 后续加班时段：时段内勾选的周六/周日按工作日（节假日优先，仍休息） */
  weekendWorkPeriods?: WeekendWorkPeriod[];
}

/** 判断某周六/周日是否落在「后续加班时段」内且该星期被勾选（节假日由调用方优先判断） */
export function isWeekendWorkday(
  ymd: string,
  dow: number,
  periods: WeekendWorkPeriod[] = [],
): boolean {
  for (const period of periods) {
    if (dow === 6 && !period.saturday) continue;
    if (dow === 0 && !period.sunday) continue;
    if (ymd < period.startDate) continue;
    if (period.endDate && ymd > period.endDate) continue;
    return true;
  }
  return false;
}

/**
 * 日期是否为工作日：
 * - 节假日（AppSettings.holidayDates）一律休息，优先于加班时段；
 * - 周六/周日：ScheduleConfig 全局开关（includeSaturday/includeSunday），或落在「后续加班时段」且对应星期被勾选；
 * - 周一至周五为工作日。
 */
export function isWorkingDate(ymd: string, cal: WorkCalendar): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  if (cal.holidayDates.has(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return false;
  const dow = date.getDay();
  const periods = cal.weekendWorkPeriods ?? [];
  if (dow === 6 && !cal.includeSaturday && !isWeekendWorkday(ymd, 6, periods)) return false;
  if (dow === 0 && !cal.includeSunday && !isWeekendWorkday(ymd, 0, periods)) return false;
  return true;
}

export function isWorkingSlot(slot: SlotRef, cal: WorkCalendar): boolean {
  return isWorkingDate(slot.date, cal);
}

/** 从 nextSlotAfter(ref) 起找下一个工作日半日槽（跳过周末/节假日） */
export function nextWorkingSlotAfter(slot: SlotRef, cal: WorkCalendar): SlotRef {
  let cur = nextSlotAfter(slot);
  for (let i = 0; i < 400; i += 1) {
    if (isWorkingDate(cur.date, cal)) return cur;
    cur = nextSlotAfter(cur);
  }
  return cur;
}

/**
 * 顺延 N 个工作日（保留上/下午）：从 ref 起向后找第 N 个工作日。
 * 用于 WBS 批量顺延（自然日 → 工作日口径统一，跳过周末/节假日）。
 */
export function addWorkingDays(slot: SlotRef, days: number, cal: WorkCalendar): SlotRef {
  let remaining = Math.max(0, Math.floor(days));
  if (remaining === 0) {
    if (isWorkingDate(slot.date, cal)) return slot;
    // 起点本身是非工作日时，向前找最近工作日（保持同一上/下午；若该半日不存在则顺延到下一工作日）
    let cur: SlotRef = { ...slot };
    for (let i = 0; i < 400; i += 1) {
      if (isWorkingDate(cur.date, cal)) return cur;
      cur = nextSlotAfter(cur);
    }
    return cur;
  }
  let date = slot.date;
  for (let i = 0; i < 800 && remaining > 0; i += 1) {
    date = addDaysYmd(date, 1);
    if (isWorkingDate(date, cal)) remaining -= 1;
  }
  return { date, half: slot.half };
}

/**
 * 将一组时段按工作日整体顺延 N 天，保持顺序且不产生重复槽位：
 * 若原时段落在非工作日/因周末压缩导致冲突，则顺延到上一个新时段之后的下一个工作日槽位。
 */
export function shiftSlotRefsWorkingDays(refs: SlotRef[], days: number, cal: WorkCalendar): SlotRef[] {
  const out: SlotRef[] = [];
  for (const ref of refs) {
    let next = addWorkingDays(ref, days, cal);
    const prev = out[out.length - 1];
    if (prev && compareSlot(next, prev) <= 0) {
      next = nextWorkingSlotAfter(prev, cal);
    }
    out.push(next);
  }
  return out;
}
