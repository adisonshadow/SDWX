/**
 * 通用 CRUD 代理路由 (/api/ips/crud/:module/:entity)
 *
 * 以一套路由覆盖全部实体，透传到 EADAF 的 *Find/*Create/*Update/*Delete。
 * Find 分页/过滤对齐 EADAF Skill ≥1.1.2：limit+skip → items+pagination；字段过滤走 filter。
 *
 * 全部经 authenticate 中间件保护。
 */
import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { resolveEntity } from '../eadaf/entities.js';
import { ENTITY_SCHEMA_META } from '../eadaf/schemaMeta.js';
import { opHub } from '../ws/opHub.js';
import { parsePageParams, toListPayload } from '../lib/paging.js';
import { ok, fail, handleError } from '../lib/response.js';
import { WS_EVENTS } from '@fmms/shared/ips';

export const crudRouter = Router();
crudRouter.use(authenticate);

/** 分页/过滤保留字段（不下发到 EADAF 过滤） */
const RESERVED_QUERY = new Set(['limit', 'skip', 'page', 'pageSize']);

/**
 * 受保护实体：只能通过业务编排端点（WBS / 工卡作业 / 排产 / 派工）写入，
 * 禁止通用 CRUD 的 POST/PATCH/DELETE 绕过状态机、DAG、齐套/必检与 WBS 状态同步。
 * 读（GET）不受影响。
 */
const CRUD_WRITE_PROTECTED = new Set([
  'production/WorkCard',
  'production/WorkCardTask',
  'schedule/WorkCardPlanSlot',
  'wbs/WbsNode',
]);
function rejectProtectedWrite(
  res: Parameters<typeof fail>[0],
  meta: { module: string; entity: string },
): boolean {
  if (!CRUD_WRITE_PROTECTED.has(`${meta.module}/${meta.entity}`)) return false;
  fail(
    res,
    403,
    `实体 ${meta.module}/${meta.entity} 禁止通过通用 CRUD 写入，请使用业务端点（工卡作业/WBS/排产/派工）`,
    null,
  );
  return true;
}

/** 把 query 字符串转成实体字段类型（布尔是最常见的“筛不出数据”原因） */
function coerceFilterValue(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * 平台不校验枚举/必填（IPS-010）：写 EADAF 前在 BFF 做一层 schema 校验。
 * 必填只校验创建；枚举在创建/更新都校验（且只校验实际传入的字段）。
 */
function validateEntityWrite(
  routePath: string,
  body: Record<string, unknown>,
  creating: boolean,
): string[] {
  const meta = ENTITY_SCHEMA_META[routePath];
  if (!meta) return [];
  const errors: string[] = [];
  if (creating) {
    for (const field of meta.required) {
      const value = body[field];
      if (value === undefined || value === null || value === '') {
        errors.push(`缺少必填字段 ${field}`);
      }
    }
  }
  for (const [field, allowed] of Object.entries(meta.enums)) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    if (!allowed.map(String).includes(String(value))) {
      errors.push(`字段 ${field} 的值 ${String(value)} 不在允许枚举 [${allowed.join(', ')}] 内`);
    }
  }
  return errors;
}

/** 查询保留参数；其余 query 视为字段级等值过滤 */
function buildFilter(query: Record<string, unknown>): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query)) {
    if (RESERVED_QUERY.has(k)) continue;
    if (v === undefined || v === null || v === '') continue;
    filter[k] = coerceFilterValue(v);
  }
  return filter;
}

/**
 * GET /:module/:entity — 列表
 * Query：page/pageSize（前端）或 limit/skip（EADAF 原生）+ 字段过滤
 */
crudRouter.get('/:module/:entity', async (req, res) => {
  try {
    const meta = resolveEntity(req.params.module, req.params.entity);
    if (!meta) return fail(res, 404, `未知实体: ${req.params.module}/${req.params.entity}`, null);

    const q = req.query as Record<string, unknown>;
    const pageParams = parsePageParams(q);
    const filter = buildFilter(q);
    const status = typeof q.status === 'string' ? q.status : undefined;

    const result = await eadafClient.find(meta.routePath, {
      limit: pageParams.limit,
      skip: pageParams.skip,
      filter: Object.keys(filter).length > 0 ? filter : undefined,
      status,
    });
    return ok(res, toListPayload(result, pageParams));
  } catch (e) {
    return handleError(res, e);
  }
});

/** POST /:module/:entity — 创建，body 透传为实体字段 */
crudRouter.post('/:module/:entity', async (req, res) => {
  try {
    const meta = resolveEntity(req.params.module, req.params.entity);
    if (!meta) return fail(res, 404, `未知实体: ${req.params.module}/${req.params.entity}`, null);
    if (rejectProtectedWrite(res, meta)) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const errors = validateEntityWrite(meta.routePath, body, true);
    if (errors.length > 0) return fail(res, 400, `数据校验失败：${errors.join('；')}`, null);
    const item = await eadafClient.create(meta.routePath, body);
    // 预警新增后实时推送，引擎监控/工作台无需轮询（配合前端 ALERT 事件订阅）
    if (meta.module === 'monitor' && meta.entity === 'AlertRecord') {
      opHub.broadcastAll({ type: WS_EVENTS.ALERT, payload: item });
    }
    return ok(res, item);
  } catch (e) {
    return handleError(res, e);
  }
});

/** PATCH /:module/:entity/:id — 更新，body 透传为待更新字段 */
crudRouter.patch('/:module/:entity/:id', async (req, res) => {
  try {
    const meta = resolveEntity(req.params.module, req.params.entity);
    if (!meta) return fail(res, 404, `未知实体: ${req.params.module}/${req.params.entity}`, null);
    if (rejectProtectedWrite(res, meta)) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const errors = validateEntityWrite(meta.routePath, body, false);
    if (errors.length > 0) return fail(res, 400, `数据校验失败：${errors.join('；')}`, null);
    const item = await eadafClient.update(meta.routePath, req.params.id, body);
    return ok(res, item);
  } catch (e) {
    return handleError(res, e);
  }
});

/** DELETE /:module/:entity/:id — 删除 */
crudRouter.delete('/:module/:entity/:id', async (req, res) => {
  try {
    const meta = resolveEntity(req.params.module, req.params.entity);
    if (!meta) return fail(res, 404, `未知实体: ${req.params.module}/${req.params.entity}`, null);
    if (rejectProtectedWrite(res, meta)) return;

    await eadafClient.deleteOne(meta.routePath, req.params.id);
    return ok(res, { id: req.params.id, deleted: true });
  } catch (e) {
    return handleError(res, e);
  }
});
