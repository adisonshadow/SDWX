/**
 * 工厂令号管理接口 → /api/ips/factory-orders*
 */
import instance, { request } from '@/utils/request';

export type FactoryOrderSource = 'MES' | 'PCS' | 'MANUAL';

export interface FactoryOrderRow {
  id: string;
  factoryOrderNo: string;
  name: string;
  model: string;
  /** 旧版/外部同步的履历本编号（页面「质量履历本」为文件上传） */
  historyBookNo: string;
  /** 质量履历本文件（EADAF 对象存储 objectId） */
  historyBookObjectId: string;
  /** 质量履历本文件名 */
  historyBookFileName: string;
  aircraftRef: string;
  remark: string;
  extInfo: string;
  source: FactoryOrderSource;
  syncedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface HistoryBookUploadResult {
  object_id: string;
  file_name: string;
  size?: number;
  mime_type?: string;
}

export interface FactoryOrderListData {
  items: FactoryOrderRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface FactoryOrderListParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  source?: FactoryOrderSource | '';
}

export function listFactoryOrdersAdmin(params: FactoryOrderListParams = {}) {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('pageSize', String(params.pageSize));
  if (params.keyword) query.set('keyword', params.keyword);
  if (params.source) query.set('source', params.source);
  const qs = query.toString();
  return request<FactoryOrderListData>(`/api/ips/factory-orders${qs ? `?${qs}` : ''}`);
}

export function createFactoryOrderAdmin(body: Record<string, unknown>) {
  return request<FactoryOrderRow>('/api/ips/factory-orders', { method: 'POST', data: body });
}

export function updateFactoryOrderAdmin(id: string, body: Record<string, unknown>) {
  return request<FactoryOrderRow>(`/api/ips/factory-orders/${id}`, { method: 'PATCH', data: body });
}

export function deleteFactoryOrderAdmin(id: string) {
  return request<{ id: string; deleted: boolean }>(`/api/ips/factory-orders/${id}`, {
    method: 'DELETE',
  });
}

/** 上传质量履历本文件（multipart 字段名 file，≤20MB） */
export async function uploadFactoryOrderHistoryBook(file: File): Promise<HistoryBookUploadResult> {
  const form = new FormData();
  form.append('file', file);
  const res = await request<HistoryBookUploadResult>('/api/ips/factory-orders/history-book/upload', {
    method: 'POST',
    data: form,
  });
  return res.data;
}

/** 获取质量履历本文件 Blob（BFF 代理 EADAF 对象存储；需带用户令牌） */
export async function fetchFactoryOrderHistoryBookBlob(
  objectId: string,
  fileName?: string,
): Promise<Blob> {
  const res = await instance.get<Blob>(
    `/api/ips/factory-orders/history-book/${encodeURIComponent(objectId)}`,
    { params: fileName ? { filename: fileName } : undefined, responseType: 'blob' },
  );
  return res.data;
}
