/**
 * 服务端通用配置路由
 *
 * GET  /api/ips/config/app-settings       读取（不存在时返回默认值）
 * PUT  /api/ips/config/app-settings       合并保存
 * POST /api/ips/config/app-settings/reset 恢复默认
 * POST /api/ips/config/app-settings/logo  上传系统 Logo（multipart 字段 file；PNG/JPG/WebP/SVG ≤2MB）
 * DELETE /api/ips/config/app-settings/logo 移除自定义 Logo（恢复默认）
 *
 * 配置落盘位置见 lib/appSettings.ts（默认 IPS/backend/data/app-settings.json）。
 */
import { Router } from 'express';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { fail, handleError, ok } from '../lib/response.js';
import {
  GANTT_PAST_DAYS_MAX,
  GANTT_PAST_DAYS_MIN,
  SYSTEM_NAME_MAX_LENGTH,
  withBranding,
  isYmd,
  loadAppSettings,
  resetAppSettings,
  saveAppSettings,
  type WeekendWorkPeriod,
} from '../lib/appSettings.js';
import { eadafClient } from '../eadaf/EADAFClient.js';

export const appSettingsRouter = Router();
appSettingsRouter.use(authenticate);

const UpdateSchema = z.object({
  systemName: z.string().max(SYSTEM_NAME_MAX_LENGTH * 2).optional(),
  ganttPastDays: z.number().int().min(GANTT_PAST_DAYS_MIN).max(GANTT_PAST_DAYS_MAX).optional(),
  holidayDates: z.array(z.string()).optional(),
  weekendWorkPeriods: z
    .array(
      z.object({
        startDate: z.string(),
        endDate: z.string().nullable().optional(),
        saturday: z.boolean(),
        sunday: z.boolean(),
      }),
    )
    .max(20)
    .optional(),
  factoryOrderNoPrefix: z.string().max(32).optional(),
  workshopOrderNoPrefix: z.string().max(32).optional(),
  workCardNoPrefix: z.string().max(32).optional(),
});

appSettingsRouter.get('/config/app-settings', (_req, res) => {
  try {
    return ok(res, withBranding(loadAppSettings()));
  } catch (e) {
    return handleError(res, e);
  }
});

appSettingsRouter.put('/config/app-settings', (req, res) => {
  try {
    const parsed = UpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return fail(
        res,
        400,
        `参数校验失败：${parsed.error.issues.map((issue) => issue.message).join('；')}`,
        null,
      );
    }
    const body = parsed.data;
    if (body.holidayDates && body.holidayDates.some((value) => !isYmd(value))) {
      return fail(res, 400, '节假日日期格式应为 YYYY-MM-DD', null);
    }
    let normalizedPeriods: WeekendWorkPeriod[] | undefined;
    if (body.weekendWorkPeriods !== undefined) {
      const periods: WeekendWorkPeriod[] = [];
      for (let i = 0; i < body.weekendWorkPeriods.length; i += 1) {
        const period = body.weekendWorkPeriods[i];
        const start = String(period.startDate ?? '').trim();
        const end = period.endDate ? String(period.endDate).trim() : '';
        if (!isYmd(start)) {
          return fail(res, 400, `第 ${i + 1} 个加班时段开始日期格式应为 YYYY-MM-DD`, null);
        }
        if (end && !isYmd(end)) {
          return fail(res, 400, `第 ${i + 1} 个加班时段结束日期格式应为 YYYY-MM-DD`, null);
        }
        if (end && end < start) {
          return fail(res, 400, `第 ${i + 1} 个加班时段结束日期不能早于开始日期`, null);
        }
        if (!period.saturday && !period.sunday) {
          return fail(res, 400, `第 ${i + 1} 个加班时段至少勾选周六或周日`, null);
        }
        periods.push({
          startDate: start,
          endDate: end || null,
          saturday: Boolean(period.saturday),
          sunday: Boolean(period.sunday),
        });
      }
      normalizedPeriods = periods;
    }
    if (body.systemName !== undefined) {
      const trimmed = body.systemName.trim();
      if (!trimmed) return fail(res, 400, '系统名称不能为空', null);
      if ([...trimmed].length > SYSTEM_NAME_MAX_LENGTH) {
        return fail(res, 400, `系统名称最多 ${SYSTEM_NAME_MAX_LENGTH} 个字符`, null);
      }
      body.systemName = trimmed;
    }
    const { weekendWorkPeriods: _rawPeriods, ...restBody } = body;
    return ok(
      res,
      withBranding(
        saveAppSettings({
          ...restBody,
          ...(normalizedPeriods !== undefined ? { weekendWorkPeriods: normalizedPeriods } : {}),
        }),
      ),
    );
  } catch (e) {
    return handleError(res, e);
  }
});

appSettingsRouter.post('/config/app-settings/reset', (_req, res) => {
  try {
    return ok(res, withBranding(resetAppSettings()));
  } catch (e) {
    return handleError(res, e);
  }
});

// ─────────────────────────── 系统 Logo ───────────────────────────

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
});
const LOGO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);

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

appSettingsRouter.post(
  '/config/app-settings/logo',
  (req, res, next) => {
    logoUpload.single('file')(req, res, (err: unknown) => {
      if (!err) return next();
      const code = (err as { code?: string })?.code;
      const message =
        code === 'LIMIT_FILE_SIZE'
          ? 'Logo 文件不能超过 2MB'
          : err instanceof Error
            ? err.message
            : 'Logo 上传失败';
      return fail(res, 400, message, null);
    });
  },
  async (req, res) => {
    try {
      const file = req.file;
      if (!file) return fail(res, 400, '缺少文件（multipart 字段名 file）', null);
      const fileName = decodeUploadName(file.originalname) || 'logo';
      const ext = path.extname(fileName).toLowerCase();
      if (!LOGO_EXTS.has(ext)) {
        return fail(res, 400, 'Logo 仅支持 PNG / JPG / JPEG / WebP / SVG 图片', null);
      }
      const objectId = await eadafClient.uploadObject(file.buffer, fileName, {
        mimeType: file.mimetype,
      });
      if (!objectId) return fail(res, 502, 'EADAF 未返回文件编号', null);
      const saved = saveAppSettings({ logoObjectId: objectId, logoFileName: fileName });
      return ok(res, withBranding(saved));
    } catch (e) {
      return handleError(res, e);
    }
  },
);

appSettingsRouter.delete('/config/app-settings/logo', (_req, res) => {
  try {
    const saved = saveAppSettings({ logoObjectId: null, logoFileName: null });
    return ok(res, withBranding(saved));
  } catch (e) {
    return handleError(res, e);
  }
});
