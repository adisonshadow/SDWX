/**
 * 排产可视化接口 → /api/ips/gantt*
 */
import { request } from '@/utils/request';
import type { WeekendWorkPeriod } from '@/services/appSettings';

export interface GanttOrderRow {
  id: string;
  no: string;
  status: string;
  productModel: string;
  repairMethod: string;
  planStartDate: string | null;
  planEndDate: string | null;
  cardCount: number;
  scheduledCount: number;
  pendingCount: number;
  minPlannedDate: string | null;
  maxPlannedDate: string | null;
}

export interface GanttCardRow {
  id: string;
  workCardNo: string;
  name: string;
  orderId: string;
  orderNo: string;
  orderStatus: string;
  status: string;
  plannedDate: string;
  plannedHalfDay: string;
  hours: number;
  workstationNo: string;
  workstationName: string;
  /** 真实计划时段（PlanSlot）；待生效占位为空数组 */
  slots?: Array<{ date: string; halfDay: 'AM' | 'PM' }>;
  /** 是否待生效占位（不画成已排） */
  placeholder?: boolean;
}

export interface GanttEdgeRow {
  fromWorkCardId: string;
  toWorkCardId: string;
  isMandatory: boolean;
  edgeType?: string;
}

export interface GanttUnscheduledOrder {
  id: string;
  no: string;
  status: string;
  cardCount: number;
  pendingCount: number;
}

export interface GanttOverview {
  today: string;
  pastDays: number;
  windowStart: string;
  windowEnd: string;
  workCalendar: {
    includeSaturday: boolean;
    includeSunday: boolean;
    holidayDates: string[];
    weekendWorkPeriods: WeekendWorkPeriod[];
  };
  orders: GanttOrderRow[];
  cards: GanttCardRow[];
  edges: GanttEdgeRow[];
  unscheduled: { count: number; orders: GanttUnscheduledOrder[] };
}

/** 甘特总览：时间窗口内的令号/工卡 + 未排产令号统计 */
export function getGanttOverview(pastDays: number) {
  return request<GanttOverview>(`/api/ips/gantt/overview?pastDays=${encodeURIComponent(pastDays)}`);
}

/** 单令号数据（保留给后续按令号钻取用） */
export function getGanttByOrder(workshopOrderId: string) {
  return request<{ workCards: Record<string, any>[]; tasks: Record<string, any>[] }>(
    `/api/ips/gantt/workshop-order/${workshopOrderId}`,
  );
}
