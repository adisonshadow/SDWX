/**
 * 线边库 HTTP 层验证（进程内真实 BFF + 真实 EADAF + 真实用户令牌）。
 *
 * 覆盖：
 *  - 总览/收发流水/立库交接
 *  - AGV action/carrierInfo 持久化
 *  - C2 委外状态回写：发运→IN_PROGRESS、返回→RETURNED、复检记录（PASS/FAIL）门禁→ACCEPTED
 *  - C6 串件审批：申请→未审批出库 409→审批→出库；发起/审批走 EADAF 权限（admin 为 SUPER_ADMIN 直通）
 *
 * 会临时建 5 个验证零件与相关流水/委外单/复检记录/AGV 任务，结束（含失败）全部清理。
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/verify-inventory-http.ts
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../app.js';
import * as repo from '../eadaf/repositories.js';
import { deleteSession, saveSession } from '../auth/session.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { EADAF_ROUTES } from '@fmms/shared';

const ts = Date.now();
const codes = {
  staging: `VERIFY-HTTP-${ts}`,
  handover: `VERIFY-HTTP-WH-${ts}`,
  outsource: `VERIFY-HTTP-OS-${ts}`,
  scrap: `VERIFY-HTTP-SC-${ts}`,
  bin: 'MAT-LG-AXLE',
};

async function adminLogin(): Promise<{ token: string; userId: string }> {
  const base = process.env.EADAF_API_BASE_URL ?? 'http://localhost:29526';
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: process.env.EADAF_ADMIN_USER ?? 'admin',
      password: process.env.EADAF_ADMIN_PASSWORD ?? '123456',
      dev: true,
    }),
  });
  const json = (await res.json()) as { data?: { token?: string; user_id?: string } };
  if (!res.ok || !json.data?.token || !json.data.user_id) {
    throw new Error('EADAF 管理员登录失败：验证 C6 权限需要真实用户令牌（开发模式 admin/123456）');
  }
  return { token: json.data.token, userId: json.data.user_id };
}

async function main(): Promise<void> {
  const cards = await repo.workCardRepo.list({ stationType: 'receive_send' });
  const card = cards.items.find((c) => c.id && c.status !== 'cancelled');
  assert.ok(card?.id, '没有可用于验证的收发工卡');
  const cardId = card.id as string;

  const createPart = async (code: string, name: string, disposal?: 'qualified' | 'outsource' | 'scrap') => {
    const row = await repo.workCardPartRepo.create({
      work_card_id: cardId,
      part_code: code,
      part_name: name,
      quantity: 1,
      barcode: `BAR-${code}`,
      status: 'pending',
      disposal_result: disposal,
    });
    assert.ok(row?.id, `创建验证零件失败: ${code}`);
    return row.id as string;
  };
  const stagingPartId = await createPart(codes.staging, '验证件-串件（自动清理）');
  const handoverPartId = await createPart(codes.handover, '验证件-立库（自动清理）', 'qualified');
  const outsourcePartId = await createPart(codes.outsource, '验证件-委外（自动清理）', 'outsource');
  const scrapPartId = await createPart(codes.scrap, '验证件-报废（自动清理）', 'scrap');
  const binPartId = await createPart(codes.bin, '验证件-货位（自动清理）');
  const partIds = [stagingPartId, handoverPartId, outsourcePartId, scrapPartId, binPartId];

  const admin = await adminLogin();
  const sessionId = saveSession({
    accessToken: admin.token,
    expiresAt: Date.now() + 3600_000,
    sid: null,
    user: { user_id: admin.userId, name: 'admin' },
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
  const txId = (res: { json: { data?: Record<string, unknown> } | null }) =>
    (res.json?.data?.transaction as { id?: string } | undefined)?.id;

  const createdTx: string[] = [];
  const createdTasks: string[] = [];
  const createdOrders: string[] = [];
  const createdScraps: string[] = [];
  const overviewParts = async () => {
    const res = await call('GET', `/inventory/overview?card_id=${cardId}`);
    assert.equal(res.status, 200);
    return (
      (res.json?.data?.parts ?? []) as Array<{
        id?: string;
        part_code?: string;
        in_stock?: boolean;
        last_action?: string;
        logistics_status?: string;
      }>
    );
  };
  const overviewOrders = async () => {
    const res = await call('GET', `/inventory/overview?card_id=${cardId}`);
    return (
      (res.json?.data?.outsource_orders ?? []) as Array<{ id?: string; part_code?: string; status?: string }>
    );
  };
  const partOf = async (id: string) => (await overviewParts()).find((p) => p.id === id);

  try {
    const overview1 = await call('GET', `/inventory/overview?card_id=${cardId}`);
    assert.equal(overview1.status, 200);
    assert.ok(Array.isArray(overview1.json?.data?.parts), 'overview.parts 缺失');
    const perms = overview1.json?.data?.permissions as
      | { line_issue_request?: boolean; line_issue_approve?: boolean }
      | undefined;
    assert.equal(perms?.line_issue_request, true);
    assert.equal(perms?.line_issue_approve, true);
    console.log('✓ overview：零件/库区正常，admin 的串件申请/审批权限均为 true');

    // ---- 入库 + 重复拦截 ----
    const inbound = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: stagingPartId,
      action: 'STAGING_IN',
    });
    assert.equal(inbound.status, 200);
    if (txId(inbound)) createdTx.push(txId(inbound) as string);
    const dup = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: stagingPartId,
      action: 'STAGING_IN',
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.json?.error_code, 'INVENTORY_DUPLICATE');
    console.log('✓ 入库 200 / 重复入库 409');

    // ---- C6：申请 → 未审批出库 409 → 审批 → 出库 ----
    const req = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: stagingPartId,
      action: 'LINE_ISSUE_REQUEST',
      note: '装配急需串件',
    });
    assert.equal(req.status, 200);
    if (txId(req)) createdTx.push(txId(req) as string);
    assert.equal((await partOf(stagingPartId))?.logistics_status, 'ISSUE_PENDING');
    assert.equal((await partOf(stagingPartId))?.in_stock, true);
    const early = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: stagingPartId,
      action: 'LINE_ISSUE',
    });
    assert.equal(early.status, 409);
    assert.equal(early.json?.error_code, 'INVENTORY_NOT_APPROVED');
    const approve = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: stagingPartId,
      action: 'LINE_ISSUE_APPROVE',
      note: '同意',
    });
    assert.equal(approve.status, 200);
    if (txId(approve)) createdTx.push(txId(approve) as string);
    const issue = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: stagingPartId,
      action: 'LINE_ISSUE',
      note: '串件出库',
    });
    assert.equal(issue.status, 200);
    if (txId(issue)) createdTx.push(txId(issue) as string);
    const afterIssue = await partOf(stagingPartId);
    assert.equal(afterIssue?.in_stock, false);
    assert.equal(afterIssue?.last_action, 'LINE_ISSUE');
    console.log('✓ C6：申请→未审批出库 409（不允许先出后补账）→审批→出库');

    // ---- C2：委外状态回写 + 复检记录门禁 ----
    const cacheIn = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: outsourcePartId,
      action: 'OUTSOURCE_CACHE_IN',
    });
    assert.equal(cacheIn.status, 200);
    if (txId(cacheIn)) createdTx.push(txId(cacheIn) as string);
    assert.equal(
      (await overviewOrders()).some((o) => o.part_code === codes.outsource),
      false,
      '未发运前不应生成委外单',
    );
    const ship = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: outsourcePartId,
      action: 'OUTSOURCE_SHIP',
      note: '验证发运',
    });
    assert.equal(ship.status, 200, `OUTSOURCE_SHIP 失败: ${ship.json?.message}`);
    if (txId(ship)) createdTx.push(txId(ship) as string);
    let order = (await overviewOrders()).find((o) => o.part_code === codes.outsource);
    assert.ok(order, '发运后未找到委外单');
    if (order.id && !createdOrders.includes(order.id)) createdOrders.push(order.id);
    assert.equal(order.status, 'IN_PROGRESS');

    const returned = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: outsourcePartId,
      action: 'OUTSOURCE_RETURN',
      note: '验证返回',
    });
    assert.equal(returned.status, 200, `OUTSOURCE_RETURN 失败: ${returned.json?.message}`);
    if (txId(returned)) createdTx.push(txId(returned) as string);
    order = (await overviewOrders()).find((o) => o.part_code === codes.outsource);
    assert.equal(order?.status, 'RETURNED');

    const noReinspection = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: outsourcePartId,
      action: 'OUTSOURCE_ACCEPT',
    });
    assert.equal(noReinspection.status, 409);
    assert.equal(noReinspection.json?.error_code, 'INVENTORY_REINSPECTION_REQUIRED');

    const failReinspection = await call('POST', '/inventory/reinspection', {
      card_id: cardId,
      part_id: outsourcePartId,
      result: 'FAIL',
      remark: '验证复检不合格',
    });
    assert.equal(failReinspection.status, 200, failReinspection.json?.message);
    assert.equal((failReinspection.json?.data as { result?: string } | undefined)?.result, 'FAIL');
    const acceptAfterFail = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: outsourcePartId,
      action: 'OUTSOURCE_ACCEPT',
    });
    assert.equal(acceptAfterFail.status, 409);
    assert.equal(acceptAfterFail.json?.error_code, 'INVENTORY_REINSPECTION_FAILED');

    const passReinspection = await call('POST', '/inventory/reinspection', {
      card_id: cardId,
      part_id: outsourcePartId,
      result: 'PASS',
      remark: '验证复检合格',
    });
    assert.equal(passReinspection.status, 200, passReinspection.json?.message);
    assert.equal((passReinspection.json?.data as { result?: string } | undefined)?.result, 'PASS');
    const overviewWithReinspection = await call('GET', `/inventory/overview?card_id=${cardId}`);
    const records = (overviewWithReinspection.json?.data?.reinspection_records ?? []) as Array<{
      work_card_part_id?: string;
      result?: string;
    }>;
    assert.ok(
      records.filter((r) => r.work_card_part_id === outsourcePartId).length >= 2,
      'overview 应返回复检记录',
    );

    const accept = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: outsourcePartId,
      action: 'OUTSOURCE_ACCEPT',
      note: '复检合格（自动验证）',
    });
    assert.equal(accept.status, 200, `OUTSOURCE_ACCEPT 失败: ${accept.json?.message}`);
    if (txId(accept)) createdTx.push(txId(accept) as string);
    order = (await overviewOrders()).find((o) => o.part_code === codes.outsource);
    assert.equal(order?.status, 'ACCEPTED');
    console.log('✓ C2：发运→IN_PROGRESS、返回→RETURNED、INVENTORY_REINSPECTION_REQUIRED/FAILED 拦截、复检 PASS 后接受→ACCEPTED');

    // ---- C9：大件取 IPS 物料 nodeType ----
    const allParts = await repo.workCardPartRepo.listAll();
    const largePart = allParts.items.find((p) => p.part_code === 'MAT-LG-TORQUE' && p.work_card_id);
    if (largePart?.id && largePart.work_card_id) {
      const res = await call('GET', `/inventory/overview?card_id=${largePart.work_card_id}`);
      const row = ((res.json?.data?.parts ?? []) as Array<{ id?: string; is_large?: boolean }>).find(
        (p) => p.id === largePart.id,
      );
      assert.equal(row?.is_large, true, 'PART_LARGE 物料应判定为大件');
      console.log('✓ C9 大件：Material.nodeType=PART_LARGE → is_large=true');
    }

    // ---- C9：货位默认取 Material.binCode ----
    const binIn = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: binPartId,
      action: 'STAGING_IN',
    });
    assert.equal(binIn.status, 200);
    if (txId(binIn)) createdTx.push(txId(binIn) as string);
    const binOverview = await call('GET', `/inventory/overview?card_id=${cardId}`);
    const lot = ((binOverview.json?.data?.stock_items ?? []) as Array<{
      source_part_id?: string;
      bin_code?: string;
    }>).find((i) => i.source_part_id === binPartId);
    assert.equal(lot?.bin_code, 'D-04', '入库应写入物料默认货位');
    console.log('✓ C9 货位：入库明细带 Material.binCode（D-04）');

    // ---- C1：报废入账由收发确认，并回填报废单号 ----
    const scrapNo = `SC-VERIFY-${ts}`;
    const scrap = await repo.scrapRepo.create({
      scrap_no: scrapNo,
      work_card_id: cardId,
      part_code: codes.scrap,
      part_name: '验证件-报废（自动清理）',
      quantity: 1,
      scrap_time: new Date().toISOString(),
    });
    if (scrap.id) createdScraps.push(scrap.id);
    const scrapIn = await call('POST', '/inventory/transaction', {
      card_id: cardId,
      part_id: scrapPartId,
      action: 'SCRAP_IN',
      note: '收发实物确认',
    });
    assert.equal(scrapIn.status, 200);
    if (txId(scrapIn)) createdTx.push(txId(scrapIn) as string);
    const txList = await call('GET', `/inventory/transactions?card_id=${cardId}`);
    const txItems = (txList.json?.data?.items ?? []) as Array<{
      work_card_part_id?: string;
      action?: string;
      source_doc_no?: string;
      operator?: string;
    }>;
    const scrapTx = txItems.find((t) => t.work_card_part_id === scrapPartId && t.action === 'SCRAP_IN');
    assert.equal(scrapTx?.source_doc_no, scrapNo, '报废入库应回填报废单号');
    assert.equal(scrapTx?.operator, 'admin', '出库/入库应记录经办人');
    console.log('✓ C1：报废入账在收发确认，流水回填报废单号与经办人');

    // ---- 立库交接 ----
    const handover = await call('POST', '/inventory/handover', {
      card_id: cardId,
      part_ids: [handoverPartId],
      station_code: 'OP04',
      note: 'HTTP 验证交接',
    });
    assert.equal(handover.status, 200);
    const task = handover.json?.data?.task as { id?: string; taskNo?: string } | undefined;
    assert.ok(task?.taskNo, '交接未返回 AGV 任务号');
    if (task.id) createdTasks.push(task.id);
    const handoverTx = (handover.json?.data?.transactions ?? []) as Array<{ id?: string; source_doc_no?: string }>;
    assert.equal(handoverTx[0]?.source_doc_no, task.taskNo);
    for (const t of handoverTx) if (t.id) createdTx.push(t.id);
    assert.equal((await partOf(handoverPartId))?.logistics_status, 'TO_WAREHOUSE');
    console.log(`✓ 立库交接：AGV ${task.taskNo}，流水带交接单号`);

    // ---- AGV：action / carrierInfo 落库（2026-12-17 模型补齐） ----
    const agv = await call('POST', '/agv', {
      action: 'in',
      from_station: 'OP04',
      to_station: 'WS-STORE-01',
      card_id: cardId,
      carrier_info: '自动验证载具',
    });
    assert.equal(agv.status, 200, agv.json?.message);
    const agvTask = (agv.json?.data ?? {}) as {
      id?: string;
      action?: string;
      carrierInfo?: string;
      status?: string;
    };
    assert.equal(agvTask.action, 'in');
    assert.equal(agvTask.carrierInfo, '自动验证载具');
    assert.equal(agvTask.status, 'PENDING');
    if (agvTask.id) createdTasks.push(agvTask.id);
    const missingAction = await call('POST', '/agv', { from_station: 'OP04', card_id: cardId });
    assert.equal(missingAction.status, 400);
    console.log('✓ AGV：action=in、carrierInfo 持久化且返回，缺 action 400');

    console.log('\n全部通过。');
  } finally {
    for (const id of createdTx) {
      await repo.inventoryTxRepo.remove(id).catch(() => undefined);
    }
    const stocks = await repo.lineStockRepo.list();
    for (const stock of stocks.items) {
      if (!stock.id) continue;
      const lots = await repo.lineStockItemRepo.listByStock(stock.id);
      for (const lot of lots.items) {
        if (lot.source_part_id && partIds.includes(lot.source_part_id)) {
          await repo.lineStockItemRepo.remove(lot.id as string).catch(() => undefined);
        }
      }
    }
    for (const id of createdOrders) {
      await eadafClient.deleteOne(EADAF_ROUTES.outsourceOrder, id).catch(() => undefined);
    }
    const reinspections = await repo.reinspectionRepo.listByCard(cardId).catch(() => ({ items: [] }));
    for (const record of reinspections.items) {
      if (record.id && record.work_card_part_id && partIds.includes(record.work_card_part_id)) {
        await repo.reinspectionRepo.remove(record.id).catch(() => undefined);
      }
    }
    for (const id of createdScraps) {
      await repo.scrapRepo.remove(id).catch(() => undefined);
    }
    for (const id of createdTasks) {
      await repo.agvTaskRepo.remove(id).catch(() => undefined);
    }
    for (const id of partIds) {
      await eadafClient.deleteOne(EADAF_ROUTES.workCardPart, id).catch((e: Error) => {
        console.warn(`清理验证零件失败（请手工删除 ${id}）: ${e.message}`);
      });
    }
    deleteSession(sessionId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    console.log('清理完成（会话/零件/流水/委外单/复检记录/任务）。');
  }
}

main().catch((e: unknown) => {
  console.error(`\n验证失败: ${(e as Error).message}`);
  process.exit(1);
});
