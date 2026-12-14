/**
 * 服务端通用配置路由
 *
 * GET  /api/ips/config/app-settings       读取（不存在时返回默认值）
 * PUT  /api/ips/config/app-settings       合并保存
 * POST /api/ips/config/app-settings/reset 恢复默认
 *
 * 配置落盘位置见 lib/appSettings.ts（默认 IPS/backend/data/app-settings.json）。
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { fail, handleError, ok } from '../lib/response.js';
import {
  GANTT_PAST_DAYS_MAX,
  GANTT_PAST_DAYS_MIN,
  isYmd,
  loadAppSettings,
  resetAppSettings,
  saveAppSettings,
} from '../lib/appSettings.js';

export const appSettingsRouter = Router();
appSettingsRouter.use(authenticate);

const UpdateSchema = z.object({
  ganttPastDays: z.number().int().min(GANTT_PAST_DAYS_MIN).max(GANTT_PAST_DAYS_MAX).optional(),
  holidayDates: z.array(z.string()).optional(),
  factoryOrderNoPrefix: z.string().max(32).optional(),
  workshopOrderNoPrefix: z.string().max(32).optional(),
  workCardNoPrefix: z.string().max(32).optional(),
});

appSettingsRouter.get('/config/app-settings', (_req, res) => {
  try {
    return ok(res, loadAppSettings());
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
    return ok(res, saveAppSettings(body));
  } catch (e) {
    return handleError(res, e);
  }
});

appSettingsRouter.post('/config/app-settings/reset', (_req, res) => {
  try {
    return ok(res, resetAppSettings());
  } catch (e) {
    return handleError(res, e);
  }
});
