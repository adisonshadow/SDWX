/**
 * 采集回调用路由 — 测量适配程序（measurement-exe）的提交入口
 *
 * 客户要求这个接口**不做认证**：适配程序只发 JSON，不带任何令牌。
 * 所以这里没有 authenticate，改为三道轻量约束：
 *   1. 来源 IP 白名单（COLLECT_ALLOWED_IPS）。未配置则全部拒绝；
 *   2. 请求体形状校验（必须是对象，必须有 taskId/status）；
 *   3. 全量日志（来源 IP + taskId + 上游结果）。
 *
 * 转发：用 BFF 自己的应用令牌 POST 到 EADAF 采集管道（INGEST_ROUTE）。
 * 适配程序的重试语义：非 2xx 视为未送达，任务保留在面板上可重提；
 * 因此上游失败时要如实返回 502/503，不要吞成 200。
 */
import { Router } from 'express';
import { config } from '../config/env.js';
import { eadafClient, EadafError } from '../eadaf/EADAFClient.js';
import { inspectionItemRepo, saveInspectionResultData } from '../eadaf/repositories.js';
import { DomainError } from '../errors.js';
import { opHub } from '../ws/opHub.js';
import { INGEST_ROUTE, WS_EVENTS } from '@fmms/shared';
import type { InspectionImage, InspectionResultItem } from '@fmms/shared';

export const collectRouter = Router();

/** 适配程序回调体（见 measurement-exe/src/tasks.cpp makeFinishJob） */
interface MeasurementCallback {
  taskId?: string;
  deviceType?: string;
  standardRevision?: string;
  status?: string;
  acceptedAt?: string | null;
  completedAt?: string;
  context?: unknown;
  results?: Array<{
    code?: string;
    name?: string;
    valueType?: string;
    unit?: string | null;
    value?: unknown;
    requirement?: unknown;
  }>;
}

function clientIp(req: import('express').Request): string {
  const raw = req.ip ?? req.socket.remoteAddress ?? '';
  // IPv4-mapped IPv6（::ffff:192.168.1.10）统一成 IPv4，便于和配置比对
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function sourceAllowed(ip: string): boolean {
  const allow = config.collect.allowedIps;
  if (allow.length === 0) return false;
  return allow.includes(ip);
}

/**
 * POST /api/collect/measurement
 * POST /api/collect/measurement-exe
 * 无认证。接收适配程序的测量结果，转发进 EADAF 采集管道。
 */
const handleMeasurementCallback = async (
  req: import('express').Request,
  res: import('express').Response,
) => {
  const ip = clientIp(req);
  const payload = req.body as MeasurementCallback | undefined;

  if (!sourceAllowed(ip)) {
    // eslint-disable-next-line no-console
    console.warn(`[collect] 拒绝来源 ${ip}（COLLECT_ALLOWED_IPS 未放行）`);
    return res.status(403).json({ code: 403, message: '来源未授权', data: null });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ code: 400, message: '请求体须为 JSON 对象', data: null });
  }
  if (!payload.taskId || !payload.status) {
    return res.status(400).json({ code: 400, message: '缺少 taskId 或 status', data: null });
  }

  const raw = JSON.stringify(payload);
  const startedAt = Date.now();
  try {
    // 结构化结果（measurement-exe）直接按 item_code 落检测记录，不再进原始帧管道，
    // 否则 EADAF 采集管道会再生成一条占位 InspectionRecord，页面出现重复记录。
    const structured = Array.isArray(payload.results);
    const mapped = await writeMatchedResults(payload);
    if (!structured) {
      await eadafClient.ingest(INGEST_ROUTE, Buffer.from(raw, 'utf8'), 'text/plain; charset=utf-8');
    }
    // 推送给工位端：点击检测项下发测量后，结果回来可直接填入检测表
    if (payload.status === 'completed' && payload.results?.length) {
      opHub.broadcastAll({
        type: WS_EVENTS.COLLECT_FRAME,
        payload: {
          task_id: payload.taskId,
          work_card_id: workCardIdOf(payload.context),
          device_type: payload.deviceType,
          completed_at: payload.completedAt,
          results: payload.results
            .filter((row) => row.code)
            .map((row) => ({
              item_code: row.code,
              name: row.name,
              // 图片不广播 base64（前端收到后重新拉 detail 取 objectId/描述）
              value: Array.isArray(row.value) ? undefined : row.value,
              image_count: Array.isArray(row.value) ? row.value.length : 0,
              value_type: row.valueType,
              unit: row.unit,
            })),
        },
      });
    }
    // eslint-disable-next-line no-console
    console.log(
      `[collect] ${ip} task=${payload.taskId} device=${payload.deviceType ?? '-'} status=${payload.status} items=${
        payload.results?.length ?? 0
      } matched=${mapped.matched} unmatched=${mapped.unmatched.join('|') || '-'} → EADAF ok (${Date.now() - startedAt}ms)`,
    );
    res.json({
      code: 200,
      message: '已接收',
      data: { task_id: payload.taskId, forwarded: true, matched: mapped.matched, unmatched: mapped.unmatched },
    });
  } catch (e) {
    const message = e instanceof EadafError ? `EADAF ${e.httpStatus}: ${e.message}` : (e as Error).message;
    // eslint-disable-next-line no-console
    console.error(`[collect] ${ip} task=${payload.taskId} 转发失败: ${message}`);
    if (e instanceof DomainError) {
      // 数据不完整（检测项缺工步/工卡无步骤等）属于业务校验失败，不要把适配程序误导成"网络未送达"
      res.status(e.status).json({ code: e.status, error_code: e.code, message: e.message, data: null });
      return;
    }
    // 502：让适配程序保留任务并提示"未送达"，而不是误报成功
    res.status(502).json({ code: 502, message: `转发 EADAF 失败：${message}`, data: null });
  }
};

collectRouter.post('/measurement', handleMeasurementCallback);
// measurement-exe 专用别名：配置到适配程序回调地址用，和 /measurement 同逻辑
collectRouter.post('/measurement-exe', handleMeasurementCallback);

/** 探活：适配程序/运维用，同样不认证，不暴露任何业务数据 */
collectRouter.get('/ping', (_req, res) => {
  res.json({ code: 200, message: 'ok', data: { service: 'fmms-collect', route: INGEST_ROUTE } });
});

function workCardIdOf(context: unknown): string | undefined {
  if (!context || typeof context !== 'object') return undefined;
  const row = context as Record<string, unknown>;
  const id = row.workCardId ?? row.work_card_id;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/** results[].code 对检测项 item_code。数字/布尔/图片结果写入检测记录；对不上的只留在采集报文里。 */
async function writeMatchedResults(payload: MeasurementCallback): Promise<{ matched: number; unmatched: string[] }> {
  const workCardId = workCardIdOf(payload.context);
  if (!workCardId || payload.status !== 'completed' || !payload.results?.length) {
    return { matched: 0, unmatched: [] };
  }
  const items: InspectionResultItem[] = [];
  const unmatched: string[] = [];
  for (const row of payload.results) {
    if (!row.code) continue;
    const found = await inspectionItemRepo.getByCode(row.code);
    if (!found?.id) {
      unmatched.push(row.code);
      continue;
    }
    const images = await uploadImages(row);
    const isNumber = typeof row.value === 'number';
    const isBoolean = typeof row.value === 'boolean';
    const isString = typeof row.value === 'string';
    if (!isNumber && !isBoolean && !isString && images.length === 0) {
      unmatched.push(row.code);
      continue;
    }
    items.push({
      item_code: row.code,
      inspection_item_id: found.id,
      measured_value: typeof row.value === 'number' ? row.value : undefined,
      text_value: isString ? String(row.value) : undefined,
      photo_object_ids: images.length > 0 ? [images[0].object_id] : undefined,
      image_urls: images.length > 0 ? images : undefined,
      // 布尔项（如内窥镜 qualified）直接给出判定；数字/图片仍由工位端判定
      result: isBoolean ? ((row.value as boolean) ? 'PASS' : 'FAIL') : 'PENDING',
      collected_by: 'auto',
      collected_at: payload.completedAt,
    });
  }
  if (items.length > 0) {
    const summary = {
      total: items.length,
      PASS: items.filter((it) => it.result === 'PASS').length,
      FAIL: items.filter((it) => it.result === 'FAIL').length,
      PENDING: items.filter((it) => it.result === 'PENDING').length,
    };
    await saveInspectionResultData(workCardId, { items, summary });
  }
  return { matched: items.length, unmatched };
}

/** 上传回调里的图片（拍照/内窥图），保留文件名、MIME 和每张图的描述 */
async function uploadImages(
  row: NonNullable<MeasurementCallback['results']>[number],
): Promise<InspectionImage[]> {
  if (!Array.isArray(row.value)) return [];
  const images: InspectionImage[] = [];
  for (const image of row.value) {
    if (!image || typeof image !== 'object') continue;
    const file = image as {
      contentBase64?: string;
      fileName?: string;
      mimeType?: string;
      description?: string;
    };
    if (!file.contentBase64) continue;
    const objectId = await eadafClient.uploadObject(
      Buffer.from(file.contentBase64, 'base64'),
      file.fileName ?? 'photo.jpg',
    );
    if (!objectId) continue;
    images.push({
      object_id: objectId,
      file_name: file.fileName,
      mime_type: file.mimeType,
      description: file.description,
    });
  }
  return images;
}
