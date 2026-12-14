/**
 * 工厂令号管理（计划排产 → 工厂令号）
 *
 * 管理端（用户 JWT）：
 *   GET    /api/ips/factory-orders?page&pageSize&keyword&source   列表（关键字在内存过滤）
 *   POST   /api/ips/factory-orders                                手工创建（source=MANUAL）
 *   PATCH  /api/ips/factory-orders/:id                            编辑（来源不变）
 *   DELETE /api/ips/factory-orders/:id                            删除（被车间令号引用时拒绝）
 *
 * 外部同步（请求头 x-sync-token 匹配 IPS_SYNC_TOKEN，或用户 JWT）：
 *   POST   /api/ips/factory-orders/sync/mes                       MES 同步（source=MES）
 *   POST   /api/ips/factory-orders/sync/pcs                       PCS 同步（source=PCS）
 *   请求体：单条 { factoryOrderNo, model?, historyBookNo?, historyBookObjectId?, historyBookFileName?,
 *                 name?, aircraftRef?, remark?, extInfo? }
 *           或批量 { items: [ ... ] }；按 factoryOrderNo upsert，记录 syncedAt。
 *
 * 质量履历本（文件上传，替代原「SB 编号」文本口径）：
 *   POST   /api/ips/factory-orders/history-book/upload            multipart file → { object_id, file_name, size, mime_type }
 *   GET    /api/ips/factory-orders/history-book/:objectId?mode=preview|download[&filename=]  代理 EADAF 对象存储
 *   文件 objectId/文件名分别存 FactoryOrder.historyBookObjectId / historyBookFileName；
 *   historyBookNo 保留为履历本编号（旧数据/MES、PCS 同步兼容，页面不再录入）。
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import multer from 'multer';
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { authenticate } from '../middleware/auth.js';
import { config } from '../config/env.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import { fail, handleError, ok } from '../lib/response.js';

type Row = Record<string, unknown>;
type SourceKey = 'MES' | 'PCS' | 'MANUAL';

const SOURCE_SET = new Set<string>(['MES', 'PCS', 'MANUAL']);
const SYNC_SOURCE: Record<string, SourceKey> = { mes: 'MES', pcs: 'PCS' };

export const factoryOrderRouter = Router();

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/** 扩展信息统一存 JSON 字符串；入参可为对象或合法 JSON 字符串 */
function extInfoToString(value: unknown): { ok: boolean; value?: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === '') return { ok: true, value: '' };
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return { ok: true, value: '' };
    try {
      JSON.parse(trimmed);
      return { ok: true, value: trimmed };
    } catch {
      return { ok: false };
    }
  }
  try {
    return { ok: true, value: JSON.stringify(value) };
  } catch {
    return { ok: false };
  }
}

function normalizeSource(value: unknown): SourceKey {
  const raw = str(value).toUpperCase();
  return SOURCE_SET.has(raw) ? (raw as SourceKey) : 'MANUAL';
}

function toItem(row: Row) {
  return {
    id: str(row.id),
    factoryOrderNo: str(row.factoryOrderNo),
    name: str(row.name),
    model: str(row.model),
    historyBookNo: str(row.historyBookNo),
    historyBookObjectId: str(row.historyBookObjectId),
    historyBookFileName: str(row.historyBookFileName),
    aircraftRef: str(row.aircraftRef),
    remark: str(row.remark),
    extInfo: str(row.extInfo),
    source: normalizeSource(row.source),
    syncedAt: row.syncedAt ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/** 质量履历本文件：上传（multipart）与预览/下载 */
const historyBookUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});
const HISTORY_BOOK_EXTS = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff',
  '.doc', '.docx', '.xls', '.xlsx',
]);

/** 修正 multipart 文件名编码（busboy 默认按 latin1 解码，中文名需转 UTF-8） */
function decodeUploadName(name: string): string {
  if (!name) return '';
  if (/[\u4e00-\u9fff]/.test(name)) return name;
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    return decoded.includes('\uFFFD') ? name : decoded;
  } catch {
    return name;
  }
}

async function listAllOrders(): Promise<Row[]> {
  const res = await eadafClient.findAll<Row>(EADAF_ROUTES.factoryOrder);
  return res.items;
}

function sortOrders(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const ua = str(a.updated_at ?? a.created_at);
    const ub = str(b.updated_at ?? b.created_at);
    if (ua !== ub) return ub.localeCompare(ua);
    return str(b.factoryOrderNo).localeCompare(str(a.factoryOrderNo));
  });
}

/** 同步接口鉴权：x-sync-token 匹配共享令牌；否则按用户 JWT 鉴权 */
async function syncOrUserAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const expected = config.integration.syncToken;
  const header = req.headers['x-sync-token'];
  if (expected && typeof header === 'string' && header === expected) {
    next();
    return;
  }
  return authenticate(req, res, next);
}

// ─────────────────────────── 质量履历本文件 ───────────────────────────

/** 上传质量履历本文件（multipart，字段名 file，≤20MB）→ 返回 object_id/file_name */
factoryOrderRouter.post(
  '/factory-orders/history-book/upload',
  authenticate,
  (req, res, next) => {
    historyBookUpload.single('file')(req, res, (err: unknown) => {
      if (!err) return next();
      const code = (err as { code?: string })?.code;
      const message =
        code === 'LIMIT_FILE_SIZE'
          ? '质量履历本文件不能超过 20MB'
          : err instanceof Error
            ? err.message
            : '上传失败';
      return fail(res, 400, message, null);
    });
  },
  async (req, res) => {
    try {
      const file = req.file;
      if (!file) return fail(res, 400, '缺少文件（multipart 字段名 file）', null);
      const fileName = decodeUploadName(file.originalname);
      const ext = path.extname(fileName).toLowerCase();
      if (!HISTORY_BOOK_EXTS.has(ext)) {
        return fail(res, 400, '质量履历本仅支持 PDF / 图片 / Word / Excel 文件', null);
      }
      const objectId = await eadafClient.uploadObject(file.buffer, fileName, {
        mimeType: file.mimetype,
      });
      if (!objectId) return fail(res, 502, 'EADAF 未返回文件编号', null);
      return ok(res, {
        object_id: objectId,
        file_name: fileName,
        size: file.size,
        mime_type: file.mimetype,
      });
    } catch (e) {
      return handleError(res, e);
    }
  },
);

/** 预览/下载质量履历本文件（代理 EADAF 对象存储） */
factoryOrderRouter.get('/factory-orders/history-book/:objectId', authenticate, async (req, res) => {
  try {
    const objectId = str(req.params.objectId).trim();
    if (!objectId) return fail(res, 400, '缺少文件编号', null);
    const download = str(req.query.mode) === 'download';
    let resp = download
      ? await eadafClient.downloadObject(objectId)
      : await eadafClient.previewObject(objectId);
    // 某些 Office 文件不支持在线预览：预览失败时回退下载
    if (!resp.ok && !download) {
      const fallback = await eadafClient.downloadObject(objectId);
      if (fallback.ok) resp = fallback;
    }
    if (!resp.ok) return fail(res, resp.status === 404 ? 404 : 502, '质量履历本文件读取失败', null);
    const contentType = resp.headers.get('content-type') ?? 'application/octet-stream';
    const fileName = str(req.query.filename).trim() || `history-book-${objectId}`;
    res.setHeader('Content-Type', contentType);
    const inline = !download && /^(application\/pdf|image\/)/i.test(contentType);
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.send(Buffer.from(await resp.arrayBuffer()));
  } catch (e) {
    return handleError(res, e);
  }
});

// ─────────────────────────── 管理端 ───────────────────────────

factoryOrderRouter.get('/factory-orders', authenticate, async (req, res) => {
  try {
    const rawPage = Number.parseInt(String(req.query.page ?? '1'), 10);
    const rawPageSize = Number.parseInt(String(req.query.pageSize ?? '20'), 10);
    const page = Math.max(1, Number.isFinite(rawPage) ? rawPage : 1);
    const pageSize = Math.min(200, Math.max(1, Number.isFinite(rawPageSize) ? rawPageSize : 20));
    const keyword = str(req.query.keyword).trim().toLowerCase();
    const source = str(req.query.source).toUpperCase();

    let rows = await listAllOrders();
    if (source && SOURCE_SET.has(source)) {
      rows = rows.filter((row) => normalizeSource(row.source) === source);
    }
    if (keyword) {
      rows = rows.filter((row) =>
        [
          row.factoryOrderNo,
          row.name,
          row.model,
          row.historyBookNo,
          row.historyBookFileName,
          row.aircraftRef,
        ]
          .map((v) => str(v).toLowerCase())
          .some((text) => text.includes(keyword)),
      );
    }
    rows = sortOrders(rows);
    const total = rows.length;
    const items = rows.slice((page - 1) * pageSize, page * pageSize).map(toItem);
    return ok(res, { items, total, page, pageSize });
  } catch (e) {
    return handleError(res, e);
  }
});

factoryOrderRouter.post('/factory-orders', authenticate, async (req, res) => {
  try {
    const body = (req.body ?? {}) as Row;
    const factoryOrderNo = str(body.factoryOrderNo).trim();
    if (!factoryOrderNo) return fail(res, 400, '工厂令号编号不能为空', null);
    const ext = extInfoToString(body.extInfo);
    if (!ext.ok) return fail(res, 400, '扩展信息必须是合法的 JSON', null);

    const existing = await repo.factoryOrderRepo.getByNo(factoryOrderNo);
    if (existing) return fail(res, 409, `工厂令号 ${factoryOrderNo} 已存在`, null);

    const created = await eadafClient.create<Row>(EADAF_ROUTES.factoryOrder, {
      factoryOrderNo,
      name: str(body.name).trim() || undefined,
      model: str(body.model).trim() || undefined,
      historyBookNo: str(body.historyBookNo).trim() || undefined,
      historyBookObjectId: str(body.historyBookObjectId).trim() || undefined,
      historyBookFileName: str(body.historyBookFileName).trim() || undefined,
      aircraftRef: str(body.aircraftRef).trim() || undefined,
      remark: str(body.remark).trim() || undefined,
      extInfo: ext.value !== undefined ? ext.value : undefined,
      source: 'MANUAL',
    });
    return ok(res, toItem(created));
  } catch (e) {
    return handleError(res, e);
  }
});

factoryOrderRouter.patch('/factory-orders/:id', authenticate, async (req, res) => {
  try {
    const id = req.params.id;
    const existing = await repo.factoryOrderRepo.get(id).catch(() => null);
    if (!existing) return fail(res, 404, '工厂令号不存在', null);

    const body = (req.body ?? {}) as Row;
    const patch: Record<string, unknown> = {};
    if ('factoryOrderNo' in body) {
      const no = str(body.factoryOrderNo).trim();
      if (!no) return fail(res, 400, '工厂令号编号不能为空', null);
      if (no !== str(existing.factoryOrderNo)) {
        const dup = await repo.factoryOrderRepo.getByNo(no);
        if (dup) return fail(res, 409, `工厂令号 ${no} 已存在`, null);
      }
      patch.factoryOrderNo = no;
    }
    for (const key of [
      'name',
      'model',
      'historyBookNo',
      'historyBookFileName',
      'aircraftRef',
      'remark',
    ] as const) {
      if (key in body) patch[key] = str(body[key]).trim();
    }
    // historyBookObjectId：Update 接口已省略该字段（passthrough）；空串/null 传 null 才能清空（UUID 列不接受 ''）
    if ('historyBookObjectId' in body) {
      const raw = str(body.historyBookObjectId).trim();
      patch.historyBookObjectId = raw || null;
      // 解除文件时若未显式传文件名，顺带清掉旧文件名，避免列表/表单残留
      if (!raw && !('historyBookFileName' in body)) patch.historyBookFileName = '';
    }
    if ('extInfo' in body) {
      const ext = extInfoToString(body.extInfo);
      if (!ext.ok) return fail(res, 400, '扩展信息必须是合法的 JSON', null);
      patch.extInfo = ext.value ?? '';
    }
    if (!Object.keys(patch).length) return fail(res, 400, '没有可更新的字段', null);

    const updated = await eadafClient.update<Row>(EADAF_ROUTES.factoryOrder, id, patch);
    const fresh = updated?.id ? updated : await repo.factoryOrderRepo.get(id);
    return ok(res, toItem((fresh ?? { ...existing, ...patch }) as Row));
  } catch (e) {
    return handleError(res, e);
  }
});

factoryOrderRouter.delete('/factory-orders/:id', authenticate, async (req, res) => {
  try {
    const id = req.params.id;
    const existing = await repo.factoryOrderRepo.get(id).catch(() => null);
    if (!existing) return fail(res, 404, '工厂令号不存在', null);
    const refs = await eadafClient.findFiltered<Row>(
      EADAF_ROUTES.workshopOrder,
      { factoryOrderId: id },
      { limit: 5 },
    );
    if (refs.items.length > 0 || refs.total > 0) {
      return fail(res, 409, '该工厂令号已被车间令号引用，不能删除', null);
    }
    await eadafClient.deleteOne(EADAF_ROUTES.factoryOrder, id);
    return ok(res, { id, deleted: true });
  } catch (e) {
    return handleError(res, e);
  }
});

// ─────────────────────────── 外部同步 ───────────────────────────

factoryOrderRouter.post('/factory-orders/sync/:source', syncOrUserAuth, async (req, res) => {
  try {
    const source = SYNC_SOURCE[str(req.params.source).toLowerCase()];
    if (!source) return fail(res, 400, '来源只能是 mes 或 pcs', null);

    const payload = (req.body ?? {}) as Row;
    const rawItems = Array.isArray(req.body)
      ? (req.body as Row[])
      : Array.isArray(payload.items)
        ? (payload.items as Row[])
        : [payload];
    if (rawItems.length === 0) return fail(res, 400, '同步内容不能为空', null);
    if (rawItems.length > 500) return fail(res, 400, '单次同步最多 500 条', null);

    const existingRows = await listAllOrders();
    const byNo = new Map(existingRows.map((row) => [str(row.factoryOrderNo), row]));
    const now = new Date().toISOString();
    const failed: Array<{ index: number; factoryOrderNo: string; reason: string }> = [];
    let created = 0;
    let updated = 0;

    for (let index = 0; index < rawItems.length; index += 1) {
      const item = rawItems[index] ?? {};
      const factoryOrderNo = str(item.factoryOrderNo).trim();
      if (!factoryOrderNo) {
        failed.push({ index, factoryOrderNo: '', reason: '缺少 factoryOrderNo' });
        continue;
      }
      const ext = extInfoToString(item.extInfo);
      if (!ext.ok) {
        failed.push({ index, factoryOrderNo, reason: 'extInfo 不是合法 JSON' });
        continue;
      }
      const fields: Record<string, unknown> = {};
      for (const key of [
        'name',
        'model',
        'historyBookNo',
        'historyBookFileName',
        'aircraftRef',
        'remark',
      ] as const) {
        if (key in item) fields[key] = str(item[key]).trim();
      }
      if ('historyBookObjectId' in item) {
        const raw = str(item.historyBookObjectId).trim();
        fields.historyBookObjectId = raw || null;
        if (!raw && !('historyBookFileName' in item)) fields.historyBookFileName = '';
      }
      if (ext.value !== undefined) fields.extInfo = ext.value;

      try {
        const existing = byNo.get(factoryOrderNo);
        if (existing?.id) {
          const saved = await eadafClient.update<Row>(
            EADAF_ROUTES.factoryOrder,
            str(existing.id),
            { ...fields, source, syncedAt: now },
          );
          byNo.set(factoryOrderNo, { ...existing, ...fields, source, syncedAt: now, ...(saved ?? {}) });
          updated += 1;
        } else {
          const createFields = Object.fromEntries(
            Object.entries(fields).filter(([, value]) => value !== null && value !== ''),
          );
          const saved = await eadafClient.create<Row>(EADAF_ROUTES.factoryOrder, {
            factoryOrderNo,
            ...createFields,
            source,
            syncedAt: now,
          });
          byNo.set(factoryOrderNo, saved);
          created += 1;
        }
      } catch (e) {
        failed.push({ index, factoryOrderNo, reason: (e as Error).message });
      }
    }

    return ok(res, {
      source,
      total: rawItems.length,
      created,
      updated,
      failed,
    });
  } catch (e) {
    return handleError(res, e);
  }
});
