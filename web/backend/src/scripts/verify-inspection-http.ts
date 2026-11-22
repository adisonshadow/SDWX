/**
 * 故检接口层验证：进程内启动真实 BFF（随机端口）+ 真实 EADAF，走会话鉴权。
 *
 * 覆盖：
 *  - GET /inspection-items?work_card_id= 走 IPS 工步实例 → ProcessStep → InspectionItem，且只返回本卡零件
 *  - 检测结果只接受 PASS/FAIL/PENDING（小写返回 400）
 *  - POST /workcards/:id/inspection-result 写入真实 StepInstance（不再是占位 id）
 *
 * 会临时写一条检测记录，结束（含失败）删除。
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/verify-inspection-http.ts
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../app.js';
import * as repo from '../eadaf/repositories.js';
import { deleteSession, saveSession } from '../auth/session.js';

const PLACEHOLDER_STEP = '00000000-0000-4000-8000-0000000000bb';

async function main(): Promise<void> {
  // 找一张有检测项的故检工卡
  const cards = await repo.workCardRepo.list({});
  const inspectionCards = cards.items.filter(
    (c) => c.id && String(c.station_type).startsWith('inspection') && c.status !== 'cancelled',
  );
  let cardId = '';
  let cardCode = '';
  let probeItems: Awaited<ReturnType<typeof repo.inspectionItemRepo.listByWorkCard>> | null = null;
  for (const card of inspectionCards) {
    const items = await repo.inspectionItemRepo.listByWorkCard(card.id as string);
    if (items.items.length > 0) {
      cardId = card.id as string;
      cardCode = card.card_code;
      probeItems = items;
      break;
    }
  }
  assert.ok(probeItems && probeItems.items.length > 0, '没有可用于验证的故检工卡/检测项');
  console.log(`验证工卡: ${cardCode}，检测项 ${probeItems.items.length}`);

  const sessionId = saveSession({
    accessToken: 'verify-token',
    expiresAt: Date.now() + 3600_000,
    sid: null,
    user: { user_id: 'verify', name: '自动验证' },
  });
  const app = createApp();
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}/api/op`;
  const headers = { 'Content-Type': 'application/json', Cookie: `fmms_session=${sessionId}` };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as {
      code?: number;
      message?: string;
      error_code?: string;
      data?: Record<string, unknown>;
    } | null;
    return { status: res.status, json };
  };

  const createdRecordIds: string[] = [];
  const startedAt = new Date().toISOString();
  try {
    // 1) 检测项加载：IPS 工步 + 本卡零件过滤
    const itemsRes = await call('GET', `/inspection-items?work_card_id=${cardId}`);
    assert.equal(itemsRes.status, 200);
    const items = (itemsRes.json?.data?.items ?? []) as Array<{
      id?: string;
      item_code: string;
      part_code?: string;
      process_step_id?: string;
    }>;
    assert.ok(items.length > 0, '接口未返回检测项');
    assert.ok(items.every((i) => !!i.process_step_id), '检测项缺 process_step_id');
    const partsRes = await call('GET', `/workcards/${cardId}/parts`);
    const partCodes = new Set(
      ((partsRes.json?.data?.items ?? []) as Array<{ part_code?: string }>).map((p) => p.part_code).filter(Boolean),
    );
    assert.ok(
      items.every((i) => !i.part_code || partCodes.has(i.part_code)),
      '返回了非本卡零件的检测项',
    );
    console.log(`✓ GET /inspection-items：${items.length} 项，全部带 process_step_id，且 partCode 均属本卡零件`);

    // 2) 工步实例：每个检测项的 processStepId 都能在本卡 work_steps 中找到
    const detailBefore = await call('GET', `/workcards/${cardId}`);
    const steps = (detailBefore.json?.data?.work_steps ?? []) as Array<{ id?: string; process_step_id?: string }>;
    const stepMap = new Map(steps.filter((s) => s.process_step_id).map((s) => [s.process_step_id as string, s.id as string]));
    assert.ok(items.every((i) => stepMap.has(i.process_step_id as string)), '检测项的工步在本卡工步实例中不存在');
    console.log(`✓ 工步实例：${steps.length} 个，检测项均可定位到本卡 StepInstance`);

    // 3) 小写结果应被拒绝（IPS-012）
    const first = items[0];
    const lower = await call('POST', `/workcards/${cardId}/inspection-result`, {
      items: [{ item_code: first.item_code, inspection_item_id: first.id, result: 'qualified' }],
      summary: { total: 1, PASS: 0, FAIL: 0, PENDING: 0 },
    });
    assert.equal(lower.status, 400);
    assert.equal(lower.json?.error_code, 'INSPECTION_RESULT_INVALID');
    console.log('✓ 小写结果 qualified 被拒绝（400 INSPECTION_RESULT_INVALID）');

    // 4) 选一个还没有记录的检测项，写一条 PENDING，验证落库的是真实工步
    const existing = await repo.inspectionRecordRepo.listByWorkCard(cardId);
    const usedItemIds = new Set(existing.items.map((r) => r.inspection_item_id).filter(Boolean));
    const target = items.find((i) => i.id && !usedItemIds.has(i.id));
    if (!target) {
      console.log('! 该卡所有检测项都已有记录，跳过「写入新记录」验证（不影响其余断言）');
      console.log('\n全部通过（部分跳过）。');
      return;
    }
    const save = await call('POST', `/workcards/${cardId}/inspection-result`, {
      items: [
        {
          item_code: target.item_code,
          inspection_item_id: target.id,
          result: 'PENDING',
          collected_by: 'manual',
        },
      ],
      summary: { total: 1, PASS: 0, FAIL: 0, PENDING: 1 },
    });
    assert.equal(save.status, 200);
    const after = await repo.inspectionRecordRepo.listByWorkCard(cardId);
    const created = after.items.find(
      (r) => r.inspection_item_id === target.id && (r.inspect_time ?? '') >= startedAt && r.result === 'PENDING',
    );
    assert.ok(created?.id, '未找到刚写入的检测记录');
    createdRecordIds.push(created.id as string);
    assert.notEqual(created.step_instance_id, PLACEHOLDER_STEP);
    assert.ok(created.step_instance_id && stepMap.get(target.process_step_id as string) === created.step_instance_id);
    console.log(`✓ POST /inspection-result：200，记录 stepInstanceId=${created.step_instance_id?.slice(0, 8)}…（真实工步）`);

    // 5) 回读：工卡详情汇总的 PASS/FAIL/PENDING 口径
    const detailAfter = await call('GET', `/workcards/${cardId}`);
    const result = (detailAfter.json?.data?.work_card as { inspection_result?: { summary?: Record<string, number> } })
      ?.inspection_result;
    assert.ok(result?.summary, '工卡详情未返回 inspection_result.summary');
    const { total = 0, PASS = 0, FAIL = 0, PENDING = 0 } = result.summary;
    assert.equal(PASS + FAIL + PENDING, total);
    console.log(`✓ 工卡详情汇总：total=${total} PASS=${PASS} FAIL=${FAIL} PENDING=${PENDING}`);
    console.log('\n全部通过。');
  } finally {
    for (const id of createdRecordIds) {
      await repo.inspectionRecordRepo.remove(id).catch((e: Error) => console.warn(`清理检测记录失败 ${id}: ${e.message}`));
    }
    deleteSession(sessionId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    console.log('清理完成（会话/检测记录）。');
  }
}

main().catch((e: unknown) => {
  console.error(`\n验证失败: ${(e as Error).message}`);
  process.exit(1);
});
