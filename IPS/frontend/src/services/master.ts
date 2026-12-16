/**
 * 主数据接口 → 后端 /api/ips/* 聚合端点 + 通用 CRUD
 * 产品/物料/工序/BOP 方案/工厂令号。
 */
import { request } from '@/utils/request';
import { crudList, crudCreate, crudUpdate, crudDelete } from './crud';

// 产品
export function listProducts(params: Record<string, unknown> = {}) {
  return crudList('master', 'Product', params);
}
export function createProduct(body: Record<string, unknown>) {
  return crudCreate('master', 'Product', body);
}
export function getProductByNo(productNo: string) {
  return crudList('master', 'Product', { productNo });
}

// 维修资源（修理方法 / 设备 / 工装 / 量具 / 辅料）
export function listRepairResources(params: Record<string, unknown> = {}) {
  return crudList('master', 'RepairResource', params);
}
export function createRepairResource(body: Record<string, unknown>) {
  return crudCreate('master', 'RepairResource', body);
}
export function updateRepairResource(id: string, body: Record<string, unknown>) {
  return crudUpdate('master', 'RepairResource', id, body);
}
export function deleteRepairResource(id: string) {
  return crudDelete('master', 'RepairResource', id);
}

// 物料
export function listMaterials(params: Record<string, unknown> = {}) {
  return crudList('master', 'Material', params);
}

// 工序定义
export function getProcessOperation(id: string) {
  return request(`/api/ips/process-operations/${id}`);
}

// BOP 方案
export function getBopScheme(id: string) {
  return request(`/api/ips/bop-schemes/${id}`);
}
export function listBopSchemes(
  params: { productModel?: string; repairMethod?: string; versionStatus?: string; pageSize?: number } = {},
) {
  // 通过通用代理 + 字段过滤
  return crudList('process', 'BopScheme', params);
}

// 工厂令号
export function listFactoryOrders(params: Record<string, unknown> = {}) {
  return crudList('production', 'FactoryOrder', params);
}
