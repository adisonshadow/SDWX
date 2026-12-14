#!/usr/bin/env node
/**
 * 全流程模拟：PCS 同步工厂令号 → IPS 投产 → 排产引擎派工 → 工位端（OPWeb）接受/检验/提交 → 完成态核对
 *
 * 用法（在 IPS/backend 下）：
 *   node scripts/simulate-pcs-flow.mjs --prepare    # 1–3：PCS 同步 + 投产 + 排产派工
 *   node scripts/simulate-pcs-flow.mjs --execute    # 4–6：通过 OPWeb BFF（5180）执行工卡（需会话 Cookie）
 *   node scripts/simulate-pcs-flow.mjs --verify     # 7：核对最终数据
 *   node scripts/simulate-pcs-flow.mjs --cleanup    # 清理本次产生的令号/工卡（保留工厂令号）
 *   node scripts/simulate-pcs-flow.mjs --all        # prepare + execute + verify
 *
 * OPWeb 会话 Cookie（工位端 SSO 登录后才有）：
 *   - 默认读取系统临时目录下 op-cookies.json（Chrome DevTools Protocol Network.getCookies 导出）
 *   - 或传 --cookie "fmms_session=..." / 环境变量 OP_COOKIE
 *   获取方式见 docs/IPS-PCS到完工全流程模拟测试报告.md「复现步骤」。
 *
 * 环境（自动读取 IPS/backend 下 .env.development + .env.local）：
 *   EADAF_API_BASE_URL / IPS_APPLICATION_ID / IPS_APP_SECRET / IPS_SYNC_TOKEN；本地 BFF 默认 6081，OPWeb BFF 5180。
 *   EADAF_ADMIN_USER / EADAF_ADMIN_PASSWORD（默认 admin/123456，仅本地开发）。
 *
 * 可选参数：--order-no=FO-PCS-202612-02  --product=LG-A320-NLG  --bop="A320 前起落架检修方案"
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const argValue = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const ENV = {};
for (const file of ['.env.development', '.env.local']) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (m) ENV[m[1]] = m[2].trim();
  }
}
const EADAF = (ENV.EADAF_API_BASE_URL || 'http://localhost:29527').replace(/\/$/, '');
const IPS = ENV.BFF_BASE_URL || 'http://127.0.0.1:6081';
const OP = ENV.OP_BFF_BASE_URL || 'http://127.0.0.1:5180';
const API = `${IPS}/api/ips`;
const SYNC_TOKEN = ENV.IPS_SYNC_TOKEN || 'ips-sync-dev-token';
const STATE_FILE = path.resolve('.tmp', 'pcs-flow-state.json');
const FINAL_FILE = path.resolve('.tmp', 'pcs-flow-final.json');

const FO_NO = argValue('order-no', 'FO-PCS-202612-02');
const PRODUCT_NO = argValue('product', 'LG-A320-NLG');
const BOP_NAME = argValue('bop', 'A320 前起落架检修方案');
const REPAIR_METHOD = argValue('method', 'CHECK');

const t0 = Date.now();
const log = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 400) };
  }
  return { status: res.status, ...json };
}

function readState() {
  return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : null;
}
function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}
function readCookie() {
  const direct = argValue('cookie', process.env.OP_COOKIE || '');
  if (direct) return direct.includes('=') ? direct : `fmms_session=${direct}`;
  const file = process.env.OP_COOKIE_FILE || path.join(os.tmpdir(), 'op-cookies.json');
  if (!fs.existsSync(file)) return null;
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return list
      .filter((c) => c.name === 'fmms_session')
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  } catch {
    return null;
  }
}

async function login() {
  const res = await call('POST', `${EADAF}/api/v1/auth/login`, {
    username: ENV.EADAF_ADMIN_USER || 'admin',
    password: ENV.EADAF_ADMIN_PASSWORD || '123456',
    application_id: ENV.IPS_APPLICATION_ID,
  });
  if (!res.data?.token) throw new Error(`EADAF 登录失败: ${JSON.stringify(res).slice(0, 200)}`);
  return res.data.token;
}

// ───────────────────────── 1–3：PCS 同步 → 投产 → 排产派工 ─────────────────────────
async function prepare() {
  const state = readState();
  if (state?.workshopOrderId && has('--reuse')) {
    log(`复用已有令号 ${state.workshopOrderNo}（${state.workshopOrderId}）`);
    return state;
  }
  const token = await login();
  const H = { Authorization: `Bearer ${token}` };
  const SH = { 'x-sync-token': SYNC_TOKEN };

  // 1. PCS 同步工厂令号
  const sync = await call(
    'POST',
    `${API}/factory-orders/sync/pcs`,
    {
      items: [
        {
          factoryOrderNo: FO_NO,
          name: 'PCS同步 · 12月 A320 前起落架检修批次',
          model: 'A320',
          historyBookNo: 'HB-PCS-202612-02',
          aircraftRef: 'A320-B-6088',
          extInfo: {
            pcsNo: 'PCS-2026-1202',
            line: 'L1',
            priority: 'normal',
            vendor: { name: '总厂 PCS', code: 'PCS' },
          },
        },
      ],
    },
    SH,
  );
  if (sync.code !== 200) throw new Error(`PCS 同步失败: ${JSON.stringify(sync).slice(0, 300)}`);
  log(`1. PCS 同步：${JSON.stringify(sync.data)}`);

  const foList = await call('GET', `${API}/factory-orders?page=1&pageSize=50&keyword=${encodeURIComponent(FO_NO)}`, null, H);
  const fo = foList.data?.items?.[0];
  if (!fo?.id) throw new Error('同步后未找到工厂令号');
  log(`   工厂令号 ${fo.factoryOrderNo} 来源=${fo.source} 型号=${fo.model} 履历本=${fo.historyBookNo} id=${fo.id}`);

  // 产品 & 已发布 BOP
  const prodRes = await call('GET', `${API}/crud/master/Product?page=1&pageSize=100`, null, H);
  const product = (prodRes.data?.items ?? []).find((p) => p.productNo === PRODUCT_NO);
  const bopRes = await call('GET', `${API}/crud/process/BopScheme?page=1&pageSize=100`, null, H);
  const bop = (bopRes.data?.items ?? []).find((b) => b.name === BOP_NAME && b.versionStatus === 'PUBLISHED');
  if (!product || !bop) throw new Error(`主数据缺失：product=${PRODUCT_NO} bop=${BOP_NAME}`);
  log(`   产品 ${product.productNo}/${product.model}，BOP ${bop.name}（${bop.versionStatus}）`);

  // 2. 投产
  const launchRes = await call(
    'POST',
    `${API}/orders/launch`,
    {
      factoryOrderId: fo.id,
      productId: product.id,
      repairMethod: REPAIR_METHOD,
      bopSchemeId: bop.id,
      planStartDate: argValue('plan-start', '2026-12-15'),
      planEndDate: argValue('plan-end', '2026-12-20'),
    },
    H,
  );
  if (launchRes.code !== 200) throw new Error(`投产失败: ${JSON.stringify(launchRes).slice(0, 400)}`);
  const order = launchRes.data.workshopOrder;
  const cards = launchRes.data.workCards ?? [];
  log(
    `2. 投产：车间令号 ${order.workshopOrderNo}（${order.id}）状态=${order.status}，工卡 ${cards.length} 张：${cards
      .map((c) => `${c.workCardNo}`)
      .join(', ')}`,
  );
  log(`   BOM 实例=${launchRes.data.bomInstanceId ?? '-'} WBS 根=${launchRes.data.wbsRootId ?? '-'} 单台计划=${launchRes.data.singleUnitPlanId ?? '-'}`);

  // 3. 排产引擎（派工）
  const engineRes = await call('POST', `${API}/engine/run`, { workshopOrderId: order.id }, H);
  if (engineRes.code !== 200) throw new Error(`排产失败: ${JSON.stringify(engineRes).slice(0, 300)}`);
  log(`3. 排产引擎：${JSON.stringify(engineRes.data)}`);
  const detail = await call('GET', `${API}/orders/${order.id}`, null, H);
  const cardsAfter = detail.data?.workCards ?? [];
  log(
    `   令号状态=${detail.data?.workshopOrder?.status}；派工：${cardsAfter
      .map((c) => `${c.workCardNo}→${c.stationType}@${c.plannedDate}${c.plannedHalfDay}/${c.selectedHours}h`)
      .join(' | ')}`,
  );

  const next = {
    factoryOrderId: fo.id,
    factoryOrderNo: FO_NO,
    productId: product.id,
    bopSchemeId: bop.id,
    workshopOrderId: order.id,
    workshopOrderNo: order.workshopOrderNo,
    workCards: cardsAfter.map((c) => ({
      id: c.id,
      workCardNo: c.workCardNo,
      name: c.name,
      stationType: c.stationType,
      status: c.status,
    })),
  };
  writeState(next);
  return next;
}

// ───────────────────────── 4–6：OPWeb 工位端执行 ─────────────────────────
async function execute() {
  const state = readState();
  if (!state?.workshopOrderId) throw new Error('未找到 state，请先执行 --prepare');
  const cookie = readCookie();
  if (!cookie) {
    throw new Error(
      '缺少 OPWeb 会话 Cookie：请先用浏览器登录 OPWeb（http://localhost:5181）并导出 Cookie 到 %TEMP%/op-cookies.json，或传 --cookie / OP_COOKIE',
    );
  }
  const OPH = { Cookie: cookie };
  const token = await login();
  const IPSH = { Authorization: `Bearer ${token}` };
  log(`4–6. OPWeb 工位端执行（${state.workCards.length} 张工卡）…`);

  const results = [];
  for (const card of state.workCards) {
    const detail = await call('GET', `${OP}/api/op/workcards/${card.id}`, null, OPH);
    const itemsRes = await call('GET', `${OP}/api/op/inspection-items?work_card_id=${card.id}`, null, OPH);
    const items = itemsRes.data?.items ?? [];
    if (detail.code !== 200 && detail.status !== 200) {
      results.push({ workCardNo: card.workCardNo, error: `读取工卡失败: ${JSON.stringify(detail).slice(0, 200)}` });
      continue;
    }
    const acceptRes = await call('POST', `${OP}/api/op/workcards/${card.id}/accept`, null, OPH);
    let inspectionResult;
    let inspCode = null;
    if (items.length) {
      const resultItems = items.map((item, index) => ({
        inspection_item_id: item.id,
        item_code: item.item_code,
        measured_value: String(10 + index),
        text_value: `模拟检验合格：${item.item_name ?? item.item_code}`,
        result: 'PASS',
        collected_by: 'manual',
        collected_at: new Date().toISOString(),
      }));
      inspectionResult = {
        items: resultItems,
        summary: { total: resultItems.length, PASS: resultItems.length, FAIL: 0, PENDING: 0 },
      };
      const inspRes = await call('POST', `${OP}/api/op/workcards/${card.id}/inspection-result`, inspectionResult, OPH);
      inspCode = inspRes.code ?? inspRes.status;
    }
    // 齐套确认（需要齐套的卡：先确认满足，再提交）
    const kitBefore = await call('GET', `${IPS}/api/ips/workcards/${card.id}`, null, IPSH);
    const kitReqs = kitBefore.data?.kitRequirements?.length ?? 0;
    if (kitReqs > 0) {
      await call('POST', `${IPS}/api/ips/workcards/${card.id}/kit/confirm`, {}, IPSH);
    }
    // 零件处置（实际由工位端副屏填写处置结果；此处模拟全部合格，供结卡统计合格件数）
    const parts = (await call('GET', `${OP}/api/op/workcards/${card.id}/parts`, null, OPH)).data?.items ?? [];
    for (const part of parts) {
      await call('PATCH', `${OP}/api/op/parts/${part.id}`, { status: 'done', disposal_result: 'qualified' }, OPH);
    }
    const submitRes = await call(
      'POST',
      `${OP}/api/op/workcards/${card.id}/submit`,
      inspectionResult ? { inspection_result: inspectionResult } : undefined,
      OPH,
    );
    const after = await call('GET', `${IPS}/api/ips/workcards/${card.id}`, null, IPSH);
    const rec = {
      workCardNo: card.workCardNo,
      stationType: card.stationType,
      accept: acceptRes.code ?? acceptRes.status,
      inspectionItems: items.length,
      inspectionSave: inspCode,
      kitRequirements: kitReqs,
      parts: parts.length,
      submit: submitRes.code ?? submitRes.status,
      ipsStatus: after.data?.workCard?.status,
      ipsProgress: after.data?.workCard?.progress,
      steps: (after.data?.steps ?? []).map((s) => `${s.stepNo}:${s.status}:${s.inspectionResult}`),
    };
    results.push(rec);
    log(
      `   ${card.workCardNo}（${card.stationType}）接受=${rec.accept} 检验项=${items.length}${inspCode != null ? `(保存=${inspCode})` : ''} 齐套=${kitReqs} 零件=${parts.length} 提交=${rec.submit} → IPS ${rec.ipsStatus} progress=${rec.ipsProgress}`,
    );
  }
  state.executed = results;
  writeState(state);
  return results;
}

// ───────────────────────── 7：核对 ─────────────────────────
async function verify() {
  const state = readState();
  if (!state?.workshopOrderId) throw new Error('未找到 state，请先执行 --prepare');
  const token = await login();
  const H = { Authorization: `Bearer ${token}` };
  const overview = await call('GET', `${API}/orders/${state.workshopOrderId}`, null, H);
  const order = overview.data.workshopOrder;
  const cards = overview.data.workCards ?? [];

  const cardDetails = [];
  let inspectionCount = 0;
  for (const c of cards) {
    const d = await call('GET', `${API}/workcards/${c.id}`, null, H);
    const recs = await call('GET', `${API}/crud/inspection/InspectionRecord?page=1&pageSize=100&workCardId=${c.id}`, null, H);
    inspectionCount += recs.data?.total ?? 0;
    cardDetails.push({
      workCardNo: c.workCardNo,
      name: c.name,
      status: c.status,
      progress: c.progress,
      acceptedAt: c.acceptedAt,
      repairFinishedAt: c.repairFinishedAt,
      acceptOperatorName: c.acceptOperatorName,
      qualifiedCount: c.qualifiedCount,
      unqualifiedCount: c.unqualifiedCount,
      kit: d.data?.kit,
      kitRequirements: d.data?.kitRequirements?.length ?? 0,
      parts: state.executed?.find((e) => e.workCardNo === c.workCardNo)?.parts ?? 0,
      steps: (d.data?.steps ?? []).map((s) => `${s.stepNo}:${s.status}:${s.inspectionResult}`),
      inspectionRecords: recs.data?.total ?? 0,
    });
  }
  const wbs = await call('GET', `${API}/wbs/trees/${state.workshopOrderId}`, null, H);
  const root = wbs.data?.tree?.[0];
  const wbsFlat = [];
  const walkWbs = (nodes) => {
    for (const n of nodes ?? []) {
      wbsFlat.push(n);
      if (n.children?.length) walkWbs(n.children);
    }
  };
  walkWbs(wbs.data?.tree ?? []);
  const l5Nodes = wbsFlat.filter((n) => n.nodeType === 'TASK');
  const gantt = await call('GET', `${API}/gantt/overview?pastDays=10`, null, H);
  const ganttCards = (gantt.data?.cards ?? [])
    .filter((c) => c.orderId === state.workshopOrderId)
    .map((c) => `${c.workCardNo}:${c.plannedDate}${c.plannedHalfDay}:${c.status}`);
  const fo = (await call('GET', `${API}/factory-orders?page=1&pageSize=20&keyword=${encodeURIComponent(state.factoryOrderNo)}`, null, H)).data?.items?.[0];

  const assertions = [
    { name: '令号自动完成 COMPLETED', ok: order.status === 'COMPLETED', detail: order.status },
    { name: 'WBS 根 REPAIR_DONE', ok: root?.status === 'REPAIR_DONE', detail: root?.status },
    {
      name: 'WBS 五层结构完整',
      ok: ['ROOT', 'PHASE', 'PACKAGE', 'GROUP', 'TASK'].every((t) => wbsFlat.some((n) => n.nodeType === t)),
      detail: `类型=${[...new Set(wbsFlat.map((n) => n.nodeType))].join(',')}，节点 ${wbsFlat.length} 个`,
    },
    {
      name: 'WBS 全部节点（含汇总层）REPAIR_DONE',
      ok: wbsFlat.length > 0 && wbsFlat.every((n) => n.status === 'REPAIR_DONE'),
      detail: wbsFlat.map((n) => `${n.nodeType}:${n.status}`).join(','),
    },
    {
      name: '全部工卡 REPAIR_DONE',
      ok: cardDetails.length > 0 && cardDetails.every((c) => c.status === 'REPAIR_DONE'),
      detail: cardDetails.map((c) => `${c.workCardNo}:${c.status}`).join(','),
    },
    {
      name: '工步全部 DONE',
      ok: cardDetails.length > 0 && cardDetails.every((c) => c.steps.length > 0 && c.steps.every((s) => s.includes(':DONE:'))),
      detail: cardDetails[0]?.steps?.join(' / '),
    },
    {
      name: '齐套满足',
      ok: cardDetails.every((c) => c.kit?.satisfied !== false),
      detail: cardDetails.map((c) => `${c.kitRequirements}/${c.parts}`).join(','),
    },
    {
      name: '有零件且合格件数>0',
      ok:
        cardDetails.some((c) => c.parts > 0) &&
        cardDetails.filter((c) => c.parts > 0).every((c) => Number(c.qualifiedCount) > 0),
      detail: cardDetails.map((c) => `${c.workCardNo}:parts=${c.parts},qualified=${c.qualifiedCount}`).join(' | '),
    },
  ];
  const summary = {
    factoryOrder: { no: fo?.factoryOrderNo, source: fo?.source, model: fo?.model, historyBookNo: fo?.historyBookNo, extInfo: fo?.extInfo },
    workshopOrder: { id: order.id, no: order.workshopOrderNo, status: order.status, planStartDate: order.planStartDate, planEndDate: order.planEndDate },
    cards: cardDetails,
    inspectionCount,
    wbs: {
      rootStatus: root?.status,
      nodeCount: wbsFlat.length,
      nodeTypes: [...new Set(wbsFlat.map((n) => n.nodeType))],
      l5Statuses: [...new Set(l5Nodes.map((n) => n.status))],
      l5Order: l5Nodes.map((n) => `${n.sortOrder}:${n.processName}`),
    },
    ganttCards,
    assertions,
  };
  fs.mkdirSync(path.dirname(FINAL_FILE), { recursive: true });
  fs.writeFileSync(FINAL_FILE, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n==== 完成态核对 ====');
  log(`工厂令号 ${fo?.factoryOrderNo}（来源 ${fo?.source}，型号 ${fo?.model}，履历本 ${fo?.historyBookNo}）`);
  log(`车间令号 ${order.workshopOrderNo} 状态=${order.status}（计划 ${order.planStartDate}~${order.planEndDate}）`);
  log(`工卡：${cardDetails.map((c) => `${c.workCardNo}:${c.status}`).join(', ')}`);
  log(`检验记录 ${inspectionCount} 条；WBS 根=${summary.wbs.rootStatus}，L5=${summary.wbs.l5Statuses.join(',')}`);
  log(`工步实例：${cardDetails[0]?.steps?.join(' / ')}`);
  log(`齐套需求=${cardDetails[0]?.kitRequirements}、工卡零件=${cardDetails[0]?.parts}、合格件数=${cardDetails[0]?.qualifiedCount}`);
  log(`甘特：${ganttCards.join(' | ')}`);
  for (const a of assertions) log(`${a.ok ? '✓' : '✗'} ${a.name}${a.detail ? ` — ${a.detail}` : ''}`);
  const failed = assertions.filter((a) => !a.ok);
  log(failed.length ? `断言未通过 ${failed.length} 项` : '全部断言通过');
  log(`核对结果已写入 ${FINAL_FILE}`);
  if (failed.length) process.exitCode = 2;
  return summary;
}

// ───────────────────────── 清理 ─────────────────────────
async function cleanup() {
  const state = readState();
  if (!state?.workshopOrderId) throw new Error('未找到 state，无法清理');
  const app = await call('POST', `${EADAF}/api/v1/applications/token`, {
    application_id: ENV.IPS_APPLICATION_ID,
    app_secret: ENV.IPS_APP_SECRET,
  });
  const H = { Authorization: `Bearer ${app.data.token}` };
  const find = async (route, filter) => {
    const qs = filter ? `?filter=${encodeURIComponent(JSON.stringify(filter))}&limit=100` : '?limit=100';
    const r = await fetch(`${EADAF}/api/v1/data/${route}Find${qs}`, { headers: H });
    return (await r.json()).data?.items ?? [];
  };
  const del = async (route, id) => {
    const r = await fetch(`${EADAF}/api/v1/data/${route}Delete/${id}`, { method: 'DELETE', headers: H });
    if (r.status >= 400) console.log(`  ! 删除失败 ${route}/${id}: HTTP ${r.status}`);
  };
  const purge = async (route, rows) => {
    for (const row of rows) await del(route, row.id);
    return rows.length;
  };

  const cards = await find('IPS/production/WorkCard', { workshopOrderId: state.workshopOrderId });
  const bopInstances = await find('IPS/production/BopInstance', { workshopOrderId: state.workshopOrderId });
  const bomInstances = await find('IPS/production/BomInstance', { workshopOrderId: state.workshopOrderId });
  const records = [];
  const edges = [];
  const slots = [];
  const tasks = [];
  const parts = [];
  const kits = [];
  const stepInstances = [];
  for (const c of cards) {
    records.push(...(await find('IPS/inspection/InspectionRecord', { workCardId: c.id })));
    edges.push(...(await find('IPS/production/WorkCardEdge', { fromWorkCardId: c.id })));
    slots.push(...(await find('IPS/schedule/WorkCardPlanSlot', { workCardId: c.id })));
    tasks.push(...(await find('IPS/production/WorkCardTask', { workCardId: c.id })));
    parts.push(...(await find('IPS/production/WorkCardPart', { workCardId: c.id })));
    kits.push(...(await find('IPS/production/WorkCardKitRequirement', { workCardId: c.id })));
    if (c.operationInstanceId) {
      stepInstances.push(...(await find('IPS/production/StepInstance', { operationInstanceId: c.operationInstanceId })));
    }
  }
  const opInstances = [];
  for (const b of bopInstances) opInstances.push(...(await find('IPS/production/OperationInstance', { bopInstanceId: b.id })));
  const wbsNodes = await find('IPS/wbs/WbsNode', { workshopOrderId: state.workshopOrderId });
  const plans = await find('IPS/production/SingleUnitPlan', { workshopOrderId: state.workshopOrderId });
  const bomNodes = [];
  for (const b of bomInstances) bomNodes.push(...(await find('IPS/production/BomInstanceNode', { bomInstanceId: b.id })));

  const counts = {
    inspectionRecords: await purge('IPS/inspection/InspectionRecord', records),
    workCardEdges: await purge('IPS/production/WorkCardEdge', edges),
    planSlots: await purge('IPS/schedule/WorkCardPlanSlot', slots),
    workCardTasks: await purge('IPS/production/WorkCardTask', tasks),
    workCardParts: await purge('IPS/production/WorkCardPart', parts),
    workCardKitRequirements: await purge('IPS/production/WorkCardKitRequirement', kits),
    stepInstances: await purge('IPS/production/StepInstance', stepInstances),
    workCards: await purge('IPS/production/WorkCard', cards),
    operationInstances: await purge('IPS/production/OperationInstance', opInstances),
    wbsNodes: await purge('IPS/wbs/WbsNode', wbsNodes),
    singleUnitPlans: await purge('IPS/production/SingleUnitPlan', plans),
    bomInstanceNodes: await purge('IPS/production/BomInstanceNode', bomNodes),
    bomInstances: await purge('IPS/production/BomInstance', bomInstances),
    bopInstances: await purge('IPS/production/BopInstance', bopInstances),
    workshopOrders: await purge('IPS/production/WorkshopOrder', [{ id: state.workshopOrderId }]),
  };
  if (has('--delete-factory-order') && state.factoryOrderId) {
    counts.factoryOrders = await purge('IPS/production/FactoryOrder', [{ id: state.factoryOrderId }]);
  }
  fs.rmSync(STATE_FILE, { force: true });
  console.log(`清理完成（令号 ${state.workshopOrderNo}）：`, JSON.stringify(counts));
}

async function main() {
  if (has('--cleanup')) {
    await cleanup();
    return;
  }
  const doAll = has('--all');
  if (has('--prepare') || doAll) await prepare();
  if (has('--execute') || doAll) await execute();
  if (has('--verify') || doAll) await verify();
  if (!has('--prepare') && !has('--execute') && !has('--verify') && !doAll && !has('--cleanup')) {
    console.log('用法：node scripts/simulate-pcs-flow.mjs --prepare | --execute | --verify | --cleanup | --all');
  }
}

main().catch((e) => {
  console.error(`失败：${e.message}`);
  process.exit(1);
});
