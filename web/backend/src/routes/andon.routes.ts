/**
 * measurement-exe 安灯轮询接口（无会话鉴权，供本机测量适配程序定时 GET）。
 *
 * GET /api/andon/status?workstation_code=OP02-1
 * 返回 { status: red|yellow|green|off, message, taskId, updatedAt, ... }
 *
 * 规则：
 *  - 还有未接受（sent）的呼叫：按类型灯色亮灯，红灯优先于黄灯；
 *  - 呼叫全部已接受（accepted）：绿灯，表示有人在处理；
 *  - 没有未结束的呼叫（全部 completed / cancelled）：off，三色全灭；
 *  - 呼叫类型没配 lightColor 时按类型兜底：故障类红灯，其余黄灯。
 */
import { Router } from 'express';
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import type { NotificationLog } from '@fmms/shared';
import { EADAF_ROUTES } from '@fmms/shared';

export const andonRouter = Router();

type LightColor = 'red' | 'yellow';

/** 安灯状态：红/黄=还有未接受的呼叫，绿=已接受处理中，off=全部熄灭 */
type AndonStatus = LightColor | 'green' | 'off';

const FALLBACK_RED = new Set(['tool_fault', 'equipment_fault']);

function colorOf(callType: string, byType: Map<string, LightColor>): LightColor {
  const configured = byType.get(callType);
  if (configured) return configured;
  return FALLBACK_RED.has(callType) ? 'red' : 'yellow';
}

function latestFirst(a: NotificationLog, b: NotificationLog): number {
  return String(b.call_time ?? '').localeCompare(String(a.call_time ?? ''));
}

andonRouter.get('/status', async (req, res) => {
  try {
    const workstationCode = String(
      req.query.workstation_code ?? req.query.workstationCode ?? req.query.station_code ?? '',
    ).trim();
    if (!workstationCode) {
      return res.status(400).json({
        code: 400,
        message: '缺少 workstation_code（工位编号）',
        data: null,
      });
    }

    const workstation = await repo.workstationRepo.getByCode(workstationCode);
    if (!workstation?.id) {
      return res.status(404).json({
        code: 404,
        message: `工位不存在: ${workstationCode}`,
        data: null,
      });
    }

    const [calls, callTypes] = await Promise.all([
      // 不能按 isResponded=false 过滤：accepted 的呼叫 isResponded 已经是 true，但仍未完成
      repo.notificationRepo.list({ workstationId: workstation.id }),
      eadafClient.find<Record<string, unknown>>(EADAF_ROUTES.callType, { limit: 100 }),
    ]);

    const byType = new Map<string, LightColor>();
    for (const row of callTypes.items) {
      const code = String(row.typeCode ?? '');
      if (!code) continue;
      byType.set(code, row.lightColor === 'red' ? 'red' : row.lightColor === 'yellow' ? 'yellow' : 'yellow');
    }

    const active = calls.items
      .filter((call) => call.status === 'sent' || call.status === 'accepted')
      .sort(latestFirst);
    // 未接受的呼叫按类型亮红/黄；只剩已接受时绿灯；一条都没有就全灭。
    const pending = active.filter((call) => call.status === 'sent');
    const red = pending.find((call) => colorOf(call.call_type, byType) === 'red');
    const chosen = red ?? pending[0] ?? active[0];

    res.setHeader('Cache-Control', 'no-store');
    if (!chosen) {
      return res.json({
        code: 200,
        message: 'success',
        data: {
          status: 'off',
          light: 'off',
          message: '正常',
          workstationCode,
          activeCallCount: 0,
          callStatus: null,
        },
      });
    }

    const accepted = chosen.status === 'accepted';
    const color: AndonStatus = accepted ? 'green' : colorOf(chosen.call_type, byType);
    const typeName = callTypes.items.find((row) => String(row.typeCode ?? '') === chosen.call_type);
    const typeLabel = String(typeName?.typeName ?? chosen.call_type);
    const content = String(chosen.call_content ?? '').trim();
    let message = content ? `${typeLabel}：${content}` : typeLabel;
    if (accepted) {
      const who = String(chosen.accepted_by ?? '').trim();
      message += who ? `（${who} 已接受）` : '（已接受）';
    }
    return res.json({
      code: 200,
      message: 'success',
      data: {
        status: color,
        light: color,
        message,
        taskId: chosen.id,
        updatedAt: chosen.call_time,
        workstationCode,
        callType: chosen.call_type,
        callStatus: chosen.status,
        activeCallCount: active.length,
      },
    });
  } catch (e) {
    res.status(500).json({
      code: 500,
      message: (e as Error).message || '安灯状态查询失败',
      data: null,
    });
  }
});
