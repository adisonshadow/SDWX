#!/usr/bin/env node
/**
 * qa-regression.mjs — 主流程修复回归 + 补测（编号/预检/回滚前置/排产 DAG+计划窗口/工位端校验/齐套/零件/完工闭环/专机工位）
 *
 * 用法：
 *   node scripts/qa-regression.mjs            # 跑全部（含清理测试令号）
 *   node scripts/qa-regression.mjs --keep     # 保留测试令号
 *   node scripts/qa-regression.mjs --cleanup  # 仅清理上次测试令号
 *
 * 前置：EADAF 29526/29527、IPS BFF 6081、OPWeb BFF 5180 在线；OPWeb Cookie 见 %TEMP%/op-cookies.json
 * 产物：.tmp/qa-regression-final.json、.tmp/qa-regression-state.json
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';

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
const API = `${ENV.BFF_BASE_URL || 'http://127.0.0.1:6081'}/api/ips`;
const OP = ENV.OP_BFF_BASE_URL || 'http://127.0.0.1:5180';
const STATE_FILE = path.resolve('.tmp', 'qa-regression-state.json');
const FINAL_FILE = path.resolve('.tmp', 'qa-regression-final.json');
const T0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : null);
const writeState = (s) => {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2), 'utf8');
};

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

async function login() {
  const res = await call('POST', `${EADAF}/api/v1/auth/login`, {
    username: ENV.EADAF_ADMIN_USER || 'admin',
    password: ENV.EADAF_ADMIN_PASSWORD || '123456',
    application_id: ENV.IPS_APPLICATION_ID,
  });
  if (!res.data?.token) throw new Error(`EADAF 登录失败: ${JSON.stringify(res).slice(0, 200)}`);
  return res.data.token;
}
async function appToken() {
  const res = await call('POST', `${EADAF}/api/v1/applications/token`, {
    application_id: ENV.IPS_APPLICATION_ID,
    app_secret: ENV.IPS_APP_SECRET,
  });
  if (!res.data?.token) throw new Error(`应用令牌获取失败: ${JSON.stringify(res).slice(0, 200)}`);
  return res.data.token;
}
function readCookie() {
  const direct = argValue('cookie', process.env.OP_COOKIE || '');
  if (direct) return direct.includes('=') ? direct : `fmms_session=${direct}`;
  const file = process.env.OP_COOKIE_FILE || path.join(os.tmpdir(), 'op-cookies.json');
  if (!fs.existsSync(file)) return null;
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return list.filter((c) => c.name === 'fmms_session').map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return null;
  }
}
const checks = [];
const rec = (name, passed, detail) => {
  checks.push({ name, passed: !!passed, detail });
  log(`${passed ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};
/** PCS 回调 Mock 清理钩子（异常退出也恢复配置文件，避免 BFF 继续向死端口重试） */
let pcsCleanup = null;
const codeOf = (r) => r.code ?? r.status;
const ok = (r) => codeOf(r) === 200;

/** EADAF 直连辅助（清理/造数用应用令牌） */
function rawHelpers(AH) {
  const find = async (route, filter, limit = 100) => {
    const qs = filter ? `?filter=${encodeURIComponent(JSON.stringify(filter))}&limit=${limit}` : `?limit=${limit}`;
    const r = await fetch(`${EADAF}/api/v1/data/${route}Find${qs}`, { headers: AH });
    return (await r.json()).data?.items ?? [];
  };
  const del = async (route, id) => {
    const r = await fetch(`${EADAF}/api/v1/data/${route}Delete/${id}`, { method: 'DELETE', headers: AH });
    return r.status;
  };
  const create = async (route, body) => {
    const r = await fetch(`${EADAF}/api/v1/data/${route}Create`, {
      method: 'POST',
      headers: { ...AH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, data: j.data?.item ?? j.data, message: j.message };
  };
  return { find, del, create };
}

function slotRef(slot) {
  const d = new Date(String(slot.slotDate));
  const local = new Date(d.getTime() + 8 * 3600 * 1000);
  const ymd = `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}-${String(local.getUTCDate()).padStart(2, '0')}`;
  return { date: ymd, half: String(slot.halfDay ?? 'AM') === 'PM' ? 'PM' : 'AM' };
}
const cmpSlot = (a, b) => (a.date === b.date ? (a.half === b.half ? 0 : a.half === 'AM' ? -1 : 1) : a.date.localeCompare(b.date));
const addDaysYmd = (ymd, days) => {
  const d = new Date(`${ymd}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** 扁平化 WBS 树（支持 ROOT→PHASE→PACKAGE→GROUP→TASK 五层与历史平铺） */
const flattenWbs = (nodes, out = []) => {
  for (const n of nodes ?? []) {
    out.push(n);
    if (n.children?.length) flattenWbs(n.children, out);
  }
  return out;
};
const wbsNodeById = (tree, id) => flattenWbs(tree).find((n) => n.id === id) ?? null;
const wbsAncestors = (tree, nodeId) => {
  const flat = flattenWbs(tree);
  const byId = new Map(flat.map((n) => [n.id, n]));
  const chain = [];
  let cur = byId.get(nodeId);
  while (cur?.parentId && byId.has(cur.parentId)) {
    cur = byId.get(cur.parentId);
    chain.push(cur);
  }
  return chain;
};

async function cleanupOrder(orderId) {
  if (!orderId) return null;
  const AH = { Authorization: `Bearer ${await appToken()}` };
  const { find, del } = rawHelpers(AH);
  const purge = async (route, rows) => {
    let n = 0;
    for (const row of rows) {
      if (!row.id) continue;
      const st = await del(route, row.id);
      if (st < 400) n += 1;
    }
    return n;
  };
  const cards = await find('IPS/production/WorkCard', { workshopOrderId: orderId });
  const bopInstances = await find('IPS/production/BopInstance', { workshopOrderId: orderId });
  const bomInstances = await find('IPS/production/BomInstance', { workshopOrderId: orderId });
  const records = [];
  const edges = [];
  const slots = [];
  const tasks = [];
  const parts = [];
  const kits = [];
  const steps = [];
  for (const c of cards) {
    records.push(...(await find('IPS/inspection/InspectionRecord', { workCardId: c.id })));
    edges.push(...(await find('IPS/production/WorkCardEdge', { fromWorkCardId: c.id })));
    edges.push(...(await find('IPS/production/WorkCardEdge', { toWorkCardId: c.id })));
    slots.push(...(await find('IPS/schedule/WorkCardPlanSlot', { workCardId: c.id })));
    tasks.push(...(await find('IPS/production/WorkCardTask', { workCardId: c.id })));
    parts.push(...(await find('IPS/production/WorkCardPart', { workCardId: c.id })));
    kits.push(...(await find('IPS/production/WorkCardKitRequirement', { workCardId: c.id })));
    if (c.operationInstanceId) steps.push(...(await find('IPS/production/StepInstance', { operationInstanceId: c.operationInstanceId })));
  }
  const uniqueEdges = [...new Map(edges.filter((e) => e.id).map((e) => [e.id, e])).values()];
  const opInstances = [];
  for (const b of bopInstances) opInstances.push(...(await find('IPS/production/OperationInstance', { bopInstanceId: b.id })));
  const wbsNodes = await find('IPS/wbs/WbsNode', { workshopOrderId: orderId });
  const plans = await find('IPS/production/SingleUnitPlan', { workshopOrderId: orderId });
  const bomNodes = [];
  for (const b of bomInstances) bomNodes.push(...(await find('IPS/production/BomInstanceNode', { bomInstanceId: b.id })));
  const counts = {
    inspectionRecords: await purge('IPS/inspection/InspectionRecord', records),
    workCardEdges: await purge('IPS/production/WorkCardEdge', uniqueEdges),
    planSlots: await purge('IPS/schedule/WorkCardPlanSlot', slots),
    workCardTasks: await purge('IPS/production/WorkCardTask', tasks),
    workCardParts: await purge('IPS/production/WorkCardPart', parts),
    workCardKitRequirements: await purge('IPS/production/WorkCardKitRequirement', kits),
    stepInstances: await purge('IPS/production/StepInstance', steps),
    workCards: await purge('IPS/production/WorkCard', cards),
    operationInstances: await purge('IPS/production/OperationInstance', opInstances),
    wbsNodes: await purge('IPS/wbs/WbsNode', wbsNodes),
    singleUnitPlans: await purge('IPS/production/SingleUnitPlan', plans),
    bomInstanceNodes: await purge('IPS/production/BomInstanceNode', bomNodes),
    bomInstances: await purge('IPS/production/BomInstance', bomInstances),
    bopInstances: await purge('IPS/production/BopInstance', bopInstances),
    workshopOrders: await purge('IPS/production/WorkshopOrder', [{ id: orderId }]),
  };
  return counts;
}

async function launchWith(body, H) {
  return call('POST', `${API}/orders/launch`, body, H);
}

async function main() {
  const token = await login();
  const H = { Authorization: `Bearer ${token}` };
  const cookie = readCookie();
  if (!cookie) throw new Error('缺少 OPWeb Cookie（%TEMP%/op-cookies.json）');
  const OPH = { Cookie: cookie };
  const AH = { Authorization: `Bearer ${await appToken()}` };
  const { find, del } = rawHelpers(AH);

  // ───────────────────────── PCS 回调 Mock（验证 BFF 主动上报；IPS-077） ─────────────────────────
  const pcsEvents = [];
  const pcsServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(raw || '{}');
        pcsEvents.push({ token: req.headers['x-pcs-token'] ?? null, ...parsed });
      } catch {
        // 忽略非 JSON
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"code":200,"message":"ok"}');
    });
  });
  await new Promise((resolve) => pcsServer.listen(0, '127.0.0.1', resolve));
  const pcsPort = pcsServer.address().port;
  const pcsUrl = `http://127.0.0.1:${pcsPort}/pcs/report`;
  const pcsCfgFiles = [
    path.resolve('data', 'pcs-callback.json'),
    path.resolve('..', '..', 'web', 'backend', 'data', 'pcs-callback.json'),
  ];
  const pcsCfgBackups = pcsCfgFiles.map((f) => ({
    file: f,
    existed: fs.existsSync(f),
    content: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null,
  }));
  for (const f of pcsCfgFiles) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ url: pcsUrl, token: 'qa-pcs-token' }), 'utf8');
  }
  pcsCleanup = () => {
    try {
      pcsServer.close();
    } catch {
      // ignore
    }
    for (const b of pcsCfgBackups) {
      try {
        if (b.existed && b.content != null) fs.writeFileSync(b.file, b.content, 'utf8');
        else if (fs.existsSync(b.file)) fs.rmSync(b.file, { force: true });
      } catch {
        // ignore
      }
    }
  };
  log(`PCS 回调 Mock 已启动：${pcsUrl}（写入 IPS/web BFF data/pcs-callback.json）`);

  // ───────────────────────── A. 编号规则与并存（现状核对） ─────────────────────────
  const allCards = (await call('GET', `${API}/workcards?page=1&pageSize=500`, null, H)).data?.items ?? [];
  const byNo = new Map();
  for (const c of allCards) byNo.set(c.workCardNo, [...(byNo.get(c.workCardNo) || []), c]);
  const dups = [...byNo.entries()].filter(([, list]) => list.length > 1);
  rec('A1 全量工卡号无重复', dups.length === 0, `共 ${allCards.length} 张${dups.length ? `，重复=${JSON.stringify(dups.map(([k]) => k))}` : ''}`);
  const newRuleCards = allCards.filter((c) => /^WC-(CH|DE|UL|OH|TR|SE|OS)-\d{6}-\d{2}-\d{3}$/.test(String(c.workCardNo)));
  rec('A2 新编号规则已落地（前缀+令号编码+3位流水）', newRuleCards.length > 0, `新规则工卡 ${newRuleCards.length} 张，示例=${newRuleCards.slice(0, 4).map((c) => c.workCardNo).join(',')}`);
  const chOrder = (await call('GET', `${API}/crud/production/WorkshopOrder?page=1&pageSize=200`, null, H)).data?.items?.find((o) => o.workshopOrderNo === 'WO-CH-202612-02');
  const deOrder = (await call('GET', `${API}/crud/production/WorkshopOrder?page=1&pageSize=200`, null, H)).data?.items?.find((o) => o.workshopOrderNo === 'WO-DE-202612-01');
  rec(
    'A3 同月 CH/DE 两种修理方式并存且工卡号不冲突',
    !!chOrder && !!deOrder && !dups.length,
    `WO-CH-202612-02=${chOrder ? '存在' : '缺失'}，WO-DE-202612-01=${deOrder ? '存在' : '缺失'}`,
  );

  // ───────────────────────── B. 主数据准备 ─────────────────────────
  const product = (await call('GET', `${API}/crud/master/Product?page=1&pageSize=100`, null, H)).data?.items?.find((p) => p.productNo === 'LG-A320-NLG');
  const fo = (await call('GET', `${API}/crud/production/FactoryOrder?page=1&pageSize=100`, null, H)).data?.items?.find((f) => f.factoryOrderNo === 'FO-PCS-202612-02');
  const bops = (await call('GET', `${API}/crud/process/BopScheme?page=1&pageSize=100`, null, H)).data?.items ?? [];
  const detectBop = bops.find((b) => b.id === 'f78b8ca3-b90b-4172-b823-a061eb347591') ?? bops.find((b) => b.name === 'A320 检测维修方案' && b.versionStatus === 'PUBLISHED' && b.bomSchemeId === 'cb2b10e1-9171-467c-9e3c-2e7d776aebb2');
  const overhaulBop = bops.find((b) => b.repairMethod === 'OVERHAUL' && b.versionStatus === 'PUBLISHED');
  if (!product || !fo || !detectBop) throw new Error(`缺主数据：product=${!!product} fo=${!!fo} detectBop=${!!detectBop}`);

  // 清理旧 state（上次异常中断的测试令号）
  const oldState = readState();
  if (oldState?.orderIds?.length && !has('--keep')) {
    for (const oid of oldState.orderIds) {
      const c = await cleanupOrder(oid);
      log(`清理上次测试令号 ${oid.slice(0, 8)}：${JSON.stringify(c)}`);
    }
  }

  const state = { orderIds: [], startedAt: new Date().toISOString() };
  writeState(state);

  // ───────────────────────── C. 投产自动取号 + 计划窗口 + 排产 DAG ─────────────────────────
  log('C. 投产（自动取号、计划窗口 2026-12-20~2026-12-22）…');
  const launch1 = await launchWith(
    {
      factoryOrderId: fo.id,
      productId: product.id,
      repairMethod: 'DETECT',
      bopSchemeId: detectBop.id,
      planStartDate: '2026-12-20',
      planEndDate: '2026-12-22',
    },
    H,
  );
  if (codeOf(launch1) !== 200) throw new Error(`投产失败: ${JSON.stringify(launch1).slice(0, 400)}`);
  const order1 = launch1.data.workshopOrder;
  state.orderIds.push(order1.id);
  state.order1 = { id: order1.id, no: order1.workshopOrderNo };
  writeState(state);
  const cards1 = launch1.data.workCards ?? [];
  rec(
    'C1 默认取号投产成功，工卡按新规则编号且不冲突',
    cards1.length === 2 && cards1.every((c) => String(c.workCardNo).startsWith(`WC-${order1.workshopOrderNo.replace(/^WO-/, '')}-`)),
    `${order1.workshopOrderNo} → ${cards1.map((c) => c.workCardNo).join(', ')}`,
  );

  // 重复令号预检：再次用同一车间令号投产 → 400，且无残留
  const beforeOrders = (await call('GET', `${API}/crud/production/WorkshopOrder?page=1&pageSize=200`, null, H)).data?.total;
  const beforeCards = (await call('GET', `${API}/workcards?page=1&pageSize=500`, null, H)).data?.total;
  const dupLaunch = await launchWith(
    {
      factoryOrderId: fo.id,
      productId: product.id,
      repairMethod: 'DETECT',
      bopSchemeId: detectBop.id,
      workshopOrderNo: order1.workshopOrderNo,
      planStartDate: '2026-12-20',
      planEndDate: '2026-12-22',
    },
    H,
  );
  await sleep(300);
  const afterOrders = (await call('GET', `${API}/crud/production/WorkshopOrder?page=1&pageSize=200`, null, H)).data?.total;
  const afterCards = (await call('GET', `${API}/workcards?page=1&pageSize=500`, null, H)).data?.total;
  rec(
    'C2 重复车间令号投产被预检拒绝且无残留',
    codeOf(dupLaunch) === 400 && /已存在|重复/.test(String(dupLaunch.message)) && afterOrders === beforeOrders && afterCards === beforeCards,
    `code=${codeOf(dupLaunch)} message=${dupLaunch.message}；令号 ${beforeOrders}→${afterOrders}，工卡 ${beforeCards}→${afterCards}`,
  );

  // 工卡编号冲突预检：先造一张与预测工卡号同号的占位工卡，再投产 → 400 且无残留
  let dummyCardId = null;
  let dummyOpInstanceId = null;
  let conflictOrderId = null;
  try {
    const refCard = (await find('IPS/production/WorkCard', { workshopOrderId: order1.id }, 1))[0];
    const bopInst = (await find('IPS/production/BopInstance', { workshopOrderId: order1.id }, 1))[0];
    const opInsts = await find('IPS/production/OperationInstance', { bopInstanceId: bopInst.id });
    const refOpInst = opInsts.find((o) => o.id === refCard.operationInstanceId);
    const dummyOp = await rawHelpers(AH).create('IPS/production/OperationInstance', {
      name: 'QA 占位工序实例',
      bopInstanceId: bopInst.id,
      processOperationId: refOpInst.processOperationId,
      isRoutine: false,
    });
    dummyOpInstanceId = dummyOp.data?.id ?? null;
    const dummyNo = 'WC-DE-202612-98-001';
    const dummy = await rawHelpers(AH).create('IPS/production/WorkCard', {
      workCardNo: dummyNo,
      name: 'QA 占位工卡（编号冲突预检用）',
      workshopOrderId: order1.id,
      operationInstanceId: dummyOpInstanceId,
      status: 'CANCELLED',
      isRoutine: false,
      kitRequired: false,
      priority: 'ROUTINE',
      occupiesPipeline: false,
    });
    dummyCardId = dummy.data?.id ?? null;
    if (!dummyCardId) {
      rec('C3 预测工卡号冲突被预检拒绝且未创建令号', false, `占位工卡创建失败: ${JSON.stringify(dummy).slice(0, 300)}`);
    } else {
      const launchConflict = await launchWith(
        {
          factoryOrderId: fo.id,
          productId: product.id,
          repairMethod: 'DETECT',
          bopSchemeId: detectBop.id,
          workshopOrderNo: 'WO-DE-202612-98',
          planStartDate: '2026-12-20',
          planEndDate: '2026-12-22',
        },
        H,
      );
      const conflictOrders = await find('IPS/production/WorkshopOrder', { workshopOrderNo: 'WO-DE-202612-98' });
      conflictOrderId = conflictOrders[0]?.id ?? null;
      rec(
        'C3 预测工卡号冲突被预检拒绝且未创建令号',
        codeOf(launchConflict) === 400 && /工卡编号.*已存在/.test(String(launchConflict.message)) && conflictOrders.length === 0,
        `code=${codeOf(launchConflict)} message=${launchConflict.message}；令号残留=${conflictOrders.length}`,
      );
    }
  } finally {
    if (dummyCardId) await del('IPS/production/WorkCard', dummyCardId);
    if (dummyOpInstanceId) await del('IPS/production/OperationInstance', dummyOpInstanceId);
    if (conflictOrderId) {
      const c = await cleanupOrder(conflictOrderId);
      log(`清理冲突测试残留令号：${JSON.stringify(c)}`);
    }
  }

  // 排产
  const bopObsoleteActive = await call('POST', `${API}/bop-schemes/${detectBop.id}/obsolete`, {}, H);
  rec(
    'C7 仍有未完工令号使用中的 BOP 不可作废（400）',
    codeOf(bopObsoleteActive) === 400 && /未完工令号/.test(String(bopObsoleteActive.message ?? '')),
    `code=${codeOf(bopObsoleteActive)} message=${bopObsoleteActive.message}`,
  );
  const engine1 = await call('POST', `${API}/engine/run`, { workshopOrderId: order1.id }, H);
  rec('C4 排产引擎执行成功', ok(engine1), JSON.stringify(engine1.data ?? engine1.message));
  const slots1 = [];
  for (const c of cards1) {
    const list = await find('IPS/schedule/WorkCardPlanSlot', { workCardId: c.id });
    slots1.push({ card: c, slots: list.map(slotRef).sort(cmpSlot) });
  }
  const minStart = '2026-12-20';
  rec(
    'C5 排产不早于令号计划开始日期',
    slots1.every((x) => x.slots.length > 0 && x.slots[0].date >= minStart),
    slots1.map((x) => `${x.card.workCardNo}:${x.slots.map((s) => `${s.date}${s.half}`).join(',')}`).join(' | '),
  );
  const edges1 = await find('IPS/production/WorkCardEdge', { fromWorkCardId: cards1[0].id });
  const edge = edges1.find((e) => e.toWorkCardId === cards1[1].id);
  const s1 = slots1.find((x) => x.card.id === cards1[0].id);
  const s2 = slots1.find((x) => x.card.id === cards1[1].id);
  const dagOk = !!edge && s1.slots.length > 0 && s2.slots.length > 0 && cmpSlot(s2.slots[0], s1.slots[s1.slots.length - 1]) > 0;
  rec(
    'C6 排产遵循 WorkCardEdge DAG（后序工卡排在前序结束之后）',
    dagOk,
    `edge=${cards1[0].workCardNo}→${cards1[1].workCardNo}；前序结束=${s1.slots.at(-1)?.date}${s1.slots.at(-1)?.half}，后序开始=${s2.slots[0]?.date}${s2.slots[0]?.half}`,
  );

  // WBS 五层：ROOT → PHASE → PACKAGE → GROUP → TASK（任务挂在工位组下；历史平铺数据除外）
  const tree1 = await call('GET', `${API}/wbs/trees/${order1.id}`, null, H);
  const flat1 = flattenWbs(tree1.data?.tree ?? []);
  const types1 = new Set(flat1.map((n) => n.nodeType));
  const task1 = flat1.filter((n) => n.nodeType === 'TASK');
  const task1AncestorsOk = task1.every((n) => {
    const chain = wbsAncestors(tree1.data?.tree ?? [], n.id).map((x) => x.nodeType);
    return chain[0] === 'GROUP' && chain[1] === 'PACKAGE' && chain[2] === 'PHASE' && chain[3] === 'ROOT';
  });
  rec(
    'C8 WBS 五层结构完整（ROOT→PHASE→PACKAGE→GROUP→TASK，且 TASK 挂在工位组下）',
    ['ROOT', 'PHASE', 'PACKAGE', 'GROUP', 'TASK'].every((t) => types1.has(t)) &&
      task1.length === 2 &&
      task1AncestorsOk &&
      tree1.data?.cards?.length === 2 &&
      tree1.data?.order?.status === 'IN_PROGRESS',
    `类型=${[...types1].join(',')}；TASK=${task1.length}；层级链=${task1AncestorsOk ? '正确' : '异常'}；cards=${tree1.data?.cards?.length}；order=${tree1.data?.order?.status}`,
  );
  rec(
    'C8b 排产引擎派工后 WBS 状态同步：TASK 与汇总节点均为 PENDING_ACCEPT',
    flat1.length > 0 && flat1.every((n) => n.status === 'PENDING_ACCEPT'),
    `节点状态=${flat1.map((n) => `${n.nodeType}:${n.status}`).join(',')}`,
  );
  // C9：只顺延前序卡（后序未顺延）会破坏 DAG → 400，且不落库
  const c1Node1 = flat1.find((n) => n.operationInstanceId === cards1[0].operationInstanceId);
  const c2Node1 = flat1.find((n) => n.operationInstanceId === cards1[1].operationInstanceId);
  const c1NodeId = c1Node1?.id;
  const postponeConflict = await call('POST', `${API}/wbs/nodes/postpone`, { nodeIds: [c1NodeId], days: 1 }, H);
  const treeAfterConflict = await call('GET', `${API}/wbs/trees/${order1.id}`, null, H);
  const c1AfterConflict = treeAfterConflict.data?.cards?.find((c) => c.id === cards1[0].id);
  const c1BeforeConflict = (tree1.data?.cards ?? []).find((c) => c.id === cards1[0].id) ?? {};
  rec(
    'C9 批量顺延 DAG 冲突校验：仅顺延前序卡被拒（400）且不落库',
    codeOf(postponeConflict) === 400 &&
      /破坏工卡先后顺序|后续工卡/.test(String(postponeConflict.message ?? '')) &&
      c1AfterConflict?.plannedDate === c1BeforeConflict.plannedDate &&
      c1AfterConflict?.plannedHalfDay === c1BeforeConflict.plannedHalfDay,
    `code=${codeOf(postponeConflict)} message=${postponeConflict.message}；原计划 ${c1BeforeConflict.plannedDate} ${c1BeforeConflict.plannedHalfDay} → 冲突后 ${c1AfterConflict?.plannedDate} ${c1AfterConflict?.plannedHalfDay}`,
  );
  // C10：通用 CRUD 禁止绕过工卡/WBS 状态机（否则可跳过 DAG/齐套/必检与状态同步）
  const crudCardBypass = await call('PATCH', `${API}/crud/production/WorkCard/${cards1[0].id}`, { status: 'REPAIR_DONE' }, H);
  const crudWbsBypass = await call('PATCH', `${API}/crud/wbs/WbsNode/${c1Node1?.id}`, { status: 'REPAIR_DONE' }, H);
  rec(
    'C10 通用 CRUD 禁止绕过工卡/WBS 写入（403）',
    codeOf(crudCardBypass) === 403 && codeOf(crudWbsBypass) === 403,
    `WorkCard=${codeOf(crudCardBypass)}/${crudCardBypass.message}；WbsNode=${codeOf(crudWbsBypass)}/${crudWbsBypass.message}`,
  );

  // ───────────────────────── D. 工位端校验 + 齐套/零件/完工闭环 ─────────────────────────
  const c1 = cards1[0];
  const c2 = cards1[1];
  const detailBefore = await call('GET', `${OP}/api/op/workcards/${c1.id}`, null, OPH);
  const parts1 = detailBefore.data?.parts ?? [];
  rec(
    'D1 投产已生成工卡零件与齐套需求',
    parts1.length > 0 && ((await call('GET', `${API}/workcards/${c2.id}`, null, H)).data?.kitRequirements?.length ?? 0) > 0,
    `${c1.workCardNo} parts=${parts1.length}；${c2.workCardNo} kitReq=${(await call('GET', `${API}/workcards/${c2.id}`, null, H)).data?.kitRequirements?.length ?? 0}`,
  );

  // 未接受直接提交 → 409
  const submitPending = await call('POST', `${OP}/api/op/workcards/${c1.id}/submit`, undefined, OPH);
  rec('D2 未接受直接提交被拒绝（409）', submitPending.status === 409 || codeOf(submitPending) === 409, `code=${codeOf(submitPending)} ${submitPending.message ?? ''}`);

  // 前序未完成时接受后序 → 409（OPWeb 与 IPS 两端口径）
  const opAcceptEarly = await call('POST', `${OP}/api/op/workcards/${c2.id}/accept`, undefined, OPH);
  const ipsAcceptEarly = await call('POST', `${API}/workcards/${c2.id}/accept`, undefined, H);
  rec(
    'D3 前序工卡未完成时接受后序被拒绝（OPWeb + IPS 均 409）',
    (opAcceptEarly.status === 409 || codeOf(opAcceptEarly) === 409) && (codeOf(ipsAcceptEarly) === 409) && /前序/.test(String(opAcceptEarly.message ?? '')) && /前序/.test(String(ipsAcceptEarly.message ?? '')),
    `OPWeb=${opAcceptEarly.status}/${opAcceptEarly.message}；IPS=${codeOf(ipsAcceptEarly)}/${ipsAcceptEarly.message}`,
  );

  // 接受首卡
  const accept1 = await call('POST', `${OP}/api/op/workcards/${c1.id}/accept`, undefined, OPH);
  rec('D4 接受首卡成功（OPWeb → IPS REPAIRING）', ok(accept1), `code=${codeOf(accept1)}`);
  const cardAfterAccept = await call('GET', `${API}/workcards/${c1.id}`, null, H);
  const wbsAfterAccept = await call('GET', `${API}/wbs/trees/${order1.id}`, null, H);
  const rootAfterAccept = wbsAfterAccept.data?.tree?.[0];
  const l5AfterAccept = wbsNodeById(wbsAfterAccept.data?.tree, cardAfterAccept.data?.workCard?.wbsNodeId);
  const ancestorsAfterAccept = wbsAncestors(wbsAfterAccept.data?.tree, l5AfterAccept?.id).map((n) => `${n.nodeType}:${n.status}`);
  rec(
    'D5 接受后 WBS 任务节点同步为 REPAIRING，汇总节点（GROUP/PACKAGE/PHASE/ROOT）向上归并',
    cardAfterAccept.data?.workCard?.status === 'REPAIRING' &&
      l5AfterAccept?.status === 'REPAIRING' &&
      ancestorsAfterAccept.length === 4 &&
      ancestorsAfterAccept.every((x) => x.endsWith(':REPAIRING')),
    `卡=${cardAfterAccept.data?.workCard?.status}；WBS TASK=${l5AfterAccept?.status}；祖先=${ancestorsAfterAccept.join(' > ') || '无'}（根=${rootAfterAccept?.status}）`,
  );

  // ───────── WBS 操作校验（只读/日期/DAG/同步） ─────────
  const flatAfterAccept = flattenWbs(wbsAfterAccept.data?.tree ?? []);
  const c1Node = flatAfterAccept.find((n) => n.operationInstanceId === c1.operationInstanceId);
  const c2Node = flatAfterAccept.find((n) => n.operationInstanceId === c2.operationInstanceId);
  const c2Before = (wbsAfterAccept.data?.cards ?? []).find((c) => c.id === c2.id) ?? {};
  const c1CardBefore = (wbsAfterAccept.data?.cards ?? []).find((c) => c.id === c1.id) ?? {};
  let planAdjustOk = false;
  let hourSwitchOk = false;
  let postponeOk = false;
  let terminalReadonlyOk = false;
  let planDetail = '';
  let hourDetail = '';
  let postponeDetail = '';
  try {
    // D5a：已开工卡只读；前序约束校验（把后序卡调到前序同日同半日 → 400）
    const planRepairing = await call('PATCH', `${API}/wbs/nodes/${c1Node?.id}/plan`, { plannedDate: c1CardBefore.plannedDate, plannedHalfDay: c1CardBefore.plannedHalfDay }, H);
    const planBeforePred = await call('PATCH', `${API}/wbs/nodes/${c2Node?.id}/plan`, { plannedDate: c1CardBefore.plannedDate, plannedHalfDay: c1CardBefore.plannedHalfDay }, H);
    rec(
      'D5a WBS 调整时段：已开工卡被拒；后序卡早于前序结束被拒（400）',
      codeOf(planRepairing) === 400 && /开工|只读/.test(String(planRepairing.message ?? '')) &&
        codeOf(planBeforePred) === 400 && /前序|不能早于/.test(String(planBeforePred.message ?? '')),
      `已开工=${codeOf(planRepairing)}/${planRepairing.message}；后序早于前序=${codeOf(planBeforePred)}/${planBeforePred.message}`,
    );

    // D5b：调整后序卡 +1 天 → 工卡/任务/计划时段同步，再还原
    const origDate = c2Before.plannedDate;
    const origHalf = c2Before.plannedHalfDay;
    const newDate = addDaysYmd(origDate, 1);
    const planOk = await call('PATCH', `${API}/wbs/nodes/${c2Node?.id}/plan`, { plannedDate: newDate, plannedHalfDay: origHalf }, H);
    const treeAfterPlan = (await call('GET', `${API}/wbs/trees/${order1.id}`, null, H)).data;
    const c2AfterPlan = (treeAfterPlan?.cards ?? []).find((c) => c.id === c2.id) ?? {};
    const taskAfterPlan = (await find('IPS/production/WorkCardTask', { workCardId: c2.id }, 5))[0] ?? {};
    const planSlotsAfter = c2AfterPlan.planSlots ?? [];
    const planSyncOk = c2AfterPlan.plannedDate === newDate && c2AfterPlan.plannedHalfDay === origHalf &&
      planSlotsAfter.length === (c2Before.planSlots?.length ?? 0) &&
      planSlotsAfter[0]?.date === newDate && planSlotsAfter[0]?.halfDay === origHalf &&
      taskAfterPlan.plannedDate === newDate;
    const planRestore = await call('PATCH', `${API}/wbs/nodes/${c2Node?.id}/plan`, { plannedDate: origDate, plannedHalfDay: origHalf }, H);
    const treeAfterRestore = (await call('GET', `${API}/wbs/trees/${order1.id}`, null, H)).data;
    const c2Restored = (treeAfterRestore?.cards ?? []).find((c) => c.id === c2.id) ?? {};
    planAdjustOk = ok(planOk) && planSyncOk && ok(planRestore) && c2Restored.plannedDate === origDate && c2Restored.plannedHalfDay === origHalf;
    planDetail = `调整=${codeOf(planOk)} ${origDate}${origHalf}→${newDate}${origHalf}；同步(card/首个时段/task)=${planSyncOk}（slots=${planSlotsAfter.length}，task=${taskAfterPlan.plannedDate}）；还原=${codeOf(planRestore)}→${c2Restored.plannedDate}${c2Restored.plannedHalfDay}`;
    rec('D5b WBS 调整时段：工卡/单台任务/计划时段同步平移并可还原', planAdjustOk, planDetail);

    // D5c：工时切换（未开工）→ 选用工时/计划时段/WBS 预计工时同步；再还原
    const origSel = Number(c2Before.selectedHours ?? c2Before.standardHours ?? 4);
    const newSel = origSel > 0.5 ? Math.round((origSel - 0.5) * 100) / 100 : origSel;
    const hourOk = await call('PATCH', `${API}/wbs/nodes/${c2Node?.id}/hours`, { hours: newSel }, H);
    const treeAfterHour = (await call('GET', `${API}/wbs/trees/${order1.id}`, null, H)).data;
    const c2AfterHour = (treeAfterHour?.cards ?? []).find((c) => c.id === c2.id) ?? {};
    const hourSlots = c2AfterHour.planSlots ?? [];
    const sumHour = hourSlots.reduce((s, x) => s + Number(x.hours ?? 0), 0);
    const nodeAfterHour = wbsNodeById(treeAfterHour?.tree, c2Node?.id);
    const hourSyncOk = Number(c2AfterHour.selectedHours) === newSel && Math.abs(sumHour - newSel) < 0.001 &&
      Number(nodeAfterHour?.estimatedMinutes) === Math.round(newSel * 60);
    const hourRestore = await call('PATCH', `${API}/wbs/nodes/${c2Node?.id}/hours`, { hours: origSel }, H);
    const treeAfterHourRestore = (await call('GET', `${API}/wbs/trees/${order1.id}`, null, H)).data;
    const c2HourRestored = (treeAfterHourRestore?.cards ?? []).find((c) => c.id === c2.id) ?? {};
    const sumRestored = (c2HourRestored.planSlots ?? []).reduce((s, x) => s + Number(x.hours ?? 0), 0);
    hourSwitchOk = ok(hourOk) && hourSyncOk && ok(hourRestore) && Number(c2HourRestored.selectedHours) === origSel && Math.abs(sumRestored - origSel) < 0.001;
    hourDetail = `切换=${codeOf(hourOk)} ${origSel}h→${newSel}h；同步(selected/slots=${sumHour}/estimated=${nodeAfterHour?.estimatedMinutes})=${hourSyncOk}；还原=${codeOf(hourRestore)}→${c2HourRestored.selectedHours}h/${sumRestored}h`;
    rec('D5c WBS 工时切换：选用工时、计划时段、WBS 预计工时同步并可还原', hourSwitchOk, hourDetail);

    // D5d：顺延后序卡 +1 天 → 工卡/任务/时段/备注同步；再还原
    const poOk = await call('POST', `${API}/wbs/nodes/postpone`, { nodeIds: [c2Node?.id], days: 1 }, H);
    const treeAfterPo = (await call('GET', `${API}/wbs/trees/${order1.id}`, null, H)).data;
    const c2AfterPo = (treeAfterPo?.cards ?? []).find((c) => c.id === c2.id) ?? {};
    const taskAfterPo = (await find('IPS/production/WorkCardTask', { workCardId: c2.id }, 5))[0] ?? {};
    const nodeAfterPo = wbsNodeById(treeAfterPo?.tree, c2Node?.id);
    const poSyncOk = c2AfterPo.plannedDate === newDate && c2AfterPo.planSlots?.[0]?.date === newDate &&
      taskAfterPo.plannedDate === newDate && /顺延 1 个工作日/.test(String(nodeAfterPo?.remark ?? '')) &&
      /操作人：/.test(String(nodeAfterPo?.remark ?? ''));
    const poRestore = await call('PATCH', `${API}/wbs/nodes/${c2Node?.id}/plan`, { plannedDate: origDate, plannedHalfDay: origHalf }, H);
    const treeAfterPoRestore = (await call('GET', `${API}/wbs/trees/${order1.id}`, null, H)).data;
    const c2PoRestored = (treeAfterPoRestore?.cards ?? []).find((c) => c.id === c2.id) ?? {};
    postponeOk = ok(poOk) && poSyncOk && ok(poRestore) && c2PoRestored.plannedDate === origDate;
    postponeDetail = `顺延=${codeOf(poOk)} ${origDate}→${newDate}；同步(card/slot/task/remark)=${poSyncOk}；还原=${codeOf(poRestore)}→${c2PoRestored.plannedDate}`;
    rec('D5d WBS 批量顺延：工卡/任务/时段/备注同步并可还原', postponeOk, postponeDetail);
  } catch (e) {
    rec('D5 WBS 操作校验', false, `异常: ${e.message}`);
  }

  // 必检项：保存 FAIL 结果 → 提交被拒；且失败不落检验记录/不改工步 DONE
  const items1 = (await call('GET', `${OP}/api/op/inspection-items?work_card_id=${c1.id}`, null, OPH)).data?.items ?? [];
  const failPayload = {
    items: items1.map((it) => ({
      inspection_item_id: it.id,
      item_code: it.item_code,
      measured_value: '0',
      text_value: 'QA 模拟不合格',
      result: 'FAIL',
      collected_by: 'manual',
      collected_at: new Date().toISOString(),
    })),
    summary: { total: items1.length, PASS: 0, FAIL: items1.length, PENDING: 0 },
  };
  const submitFail = await call('POST', `${OP}/api/op/workcards/${c1.id}/submit`, { inspection_result: failPayload }, OPH);
  await sleep(300);
  const recsAfterFail = await find('IPS/inspection/InspectionRecord', { workCardId: c1.id });
  const detailAfterFail = await call('GET', `${API}/workcards/${c1.id}`, null, H);
  rec(
    'D6 强制检验点 FAIL 时提交被拒，且不落检验记录/不置工步 DONE',
    codeOf(submitFail) === 400 && /强制检验/.test(String(submitFail.message ?? '')) && recsAfterFail.length === 0 && detailAfterFail.data?.workCard?.status === 'REPAIRING',
    `code=${codeOf(submitFail)} message=${submitFail.message}；记录=${recsAfterFail.length}；状态=${detailAfterFail.data?.workCard?.status}`,
  );

  // 保存 PASS 结果 → 提交成功
  const items1b = (await call('GET', `${OP}/api/op/inspection-items?work_card_id=${c1.id}`, null, OPH)).data?.items ?? [];
  const passPayload = {
    items: items1b.map((it) => ({
      inspection_item_id: it.id,
      item_code: it.item_code,
      measured_value: '10',
      text_value: 'QA 模拟合格',
      result: 'PASS',
      collected_by: 'manual',
      collected_at: new Date().toISOString(),
    })),
    summary: { total: items1b.length, PASS: items1b.length, FAIL: 0, PENDING: 0 },
  };
  for (const p of parts1) await call('PATCH', `${OP}/api/op/parts/${p.id}`, { status: 'done', disposal_result: 'qualified' }, OPH);
  const submit1 = await call('POST', `${OP}/api/op/workcards/${c1.id}/submit`, { inspection_result: passPayload }, OPH);
  const after1 = await call('GET', `${API}/workcards/${c1.id}`, null, H);
  rec(
    'D7 检验合格+零件处置后提交成功，工步收口 DONE、检验结果回写 PASS',
    ok(submit1) && after1.data?.workCard?.status === 'REPAIR_DONE' && (after1.data?.steps ?? []).every((s) => s.status === 'DONE') && (after1.data?.steps ?? []).some((s) => s.inspectionResult === 'PASS'),
    `提交=${codeOf(submit1)} 状态=${after1.data?.workCard?.status} steps=${(after1.data?.steps ?? []).map((s) => `${s.stepNo}:${s.status}:${s.inspectionResult}`).join(',')}`,
  );

  // 后序卡：齐套未满足 → 提交被拒；确认齐套后缺必检 → 提交被拒；检验合格+零件处置 → 提交成功
  const accept2 = await call('POST', `${OP}/api/op/workcards/${c2.id}/accept`, undefined, OPH);
  rec('D8 前序完成后接受后序成功', ok(accept2), `code=${codeOf(accept2)}`);
  const kitBefore = await call('GET', `${API}/workcards/${c2.id}`, null, H);
  const kitReqs = kitBefore.data?.kitRequirements ?? [];
  const submitKitBlock = await call('POST', `${OP}/api/op/workcards/${c2.id}/submit`, undefined, OPH);
  rec(
    'D9 齐套未满足时提交被拒（OPWeb 与 IPS 齐套校验同口径）',
    kitReqs.length > 0 && codeOf(submitKitBlock) === 400 && /齐套未满足/.test(String(submitKitBlock.message ?? '')),
    `kitReq=${kitReqs.length}（satisfied=${kitReqs.map((r) => r.satisfied).join(',')}）；code=${codeOf(submitKitBlock)} message=${submitKitBlock.message}`,
  );
  const confirmKit = await call('POST', `${API}/workcards/${c2.id}/kit/confirm`, {}, H);
  const submitNoInsp = await call('POST', `${OP}/api/op/workcards/${c2.id}/submit`, undefined, OPH);
  rec(
    'D10 确认齐套后缺必检结果时提交被拒（400）',
    ok(confirmKit) && codeOf(submitNoInsp) === 400 && /强制检验/.test(String(submitNoInsp.message ?? '')),
    `confirm=${codeOf(confirmKit)}；code=${codeOf(submitNoInsp)} message=${submitNoInsp.message}`,
  );
  const items2 = (await call('GET', `${OP}/api/op/inspection-items?work_card_id=${c2.id}`, null, OPH)).data?.items ?? [];
  const passPayload2 = {
    items: items2.map((it) => ({
      inspection_item_id: it.id,
      item_code: it.item_code,
      measured_value: '10',
      text_value: 'QA 模拟合格',
      result: 'PASS',
      collected_by: 'manual',
      collected_at: new Date().toISOString(),
    })),
    summary: { total: items2.length, PASS: items2.length, FAIL: 0, PENDING: 0 },
  };
  await call('POST', `${OP}/api/op/workcards/${c2.id}/inspection-result`, passPayload2, OPH);
  const parts2 = (await call('GET', `${OP}/api/op/workcards/${c2.id}/parts`, null, OPH)).data?.items ?? [];
  for (const p of parts2) await call('PATCH', `${OP}/api/op/parts/${p.id}`, { status: 'done', disposal_result: 'qualified' }, OPH);
  const submit2 = await call('POST', `${OP}/api/op/workcards/${c2.id}/submit`, undefined, OPH);
  const after2 = await call('GET', `${API}/workcards/${c2.id}`, null, H);
  const orderAfterSubmit = await call('GET', `${API}/orders/${order1.id}`, null, H);
  const wbsAfterSubmit = await call('GET', `${API}/wbs/trees/${order1.id}`, null, H);
  rec(
    'D11 检验合格+零件处置后提交成功，令号/WBS 自动收口 COMPLETED/REPAIR_DONE',
    ok(submit2) &&
      after2.data?.workCard?.status === 'REPAIR_DONE' &&
      orderAfterSubmit.data?.workshopOrder?.status === 'COMPLETED' &&
      wbsAfterSubmit.data?.tree?.[0]?.status === 'REPAIR_DONE',
    `submit=${codeOf(submit2)} 卡=${after2.data?.workCard?.status} 令号=${orderAfterSubmit.data?.workshopOrder?.status} WBS=${wbsAfterSubmit.data?.tree?.[0]?.status}`,
  );
  const orderAfter = await call('GET', `${API}/orders/${order1.id}`, null, H);
  const wbsAfter = await call('GET', `${API}/wbs/trees/${order1.id}`, null, H);
  const wbsFlatAfter = flattenWbs(wbsAfter.data?.tree ?? []);
  const wbsTasksAfter = wbsFlatAfter.filter((n) => n.nodeType === 'TASK');
  const wbsSummaryAfter = wbsFlatAfter.filter((n) => n.nodeType !== 'TASK');
  rec(
    'D12 完工后：令号 COMPLETED、WBS 全部节点（含汇总层）均为 REPAIR_DONE、合格件数>0',
    orderAfter.data?.workshopOrder?.status === 'COMPLETED' &&
      wbsAfter.data?.tree?.[0]?.status === 'REPAIR_DONE' &&
      wbsTasksAfter.length > 0 &&
      wbsTasksAfter.every((n) => n.status === 'REPAIR_DONE') &&
      wbsSummaryAfter.every((n) => n.status === 'REPAIR_DONE') &&
      Number(after1.data?.workCard?.qualifiedCount) === parts1.length &&
      Number(after2.data?.workCard?.qualifiedCount) === parts2.length,
    `令号=${orderAfter.data?.workshopOrder?.status}；WBS 根=${wbsAfter.data?.tree?.[0]?.status}，TASK=${wbsTasksAfter.map((n) => n.status).join(',')}，汇总层=${wbsSummaryAfter.map((n) => `${n.nodeType}:${n.status}`).join(',')}；qualified=${after1.data?.workCard?.qualifiedCount}/${parts1.length}、${after2.data?.workCard?.qualifiedCount}/${parts2.length}`,
  );
  // 已完成卡再次接受/提交 → 409
  const acceptDone = await call('POST', `${OP}/api/op/workcards/${c1.id}/accept`, undefined, OPH);
  const submitDone = await call('POST', `${OP}/api/op/workcards/${c1.id}/submit`, undefined, OPH);
  rec('D13 已完成工卡再次接受/提交被拒（409）', acceptDone.status === 409 && submitDone.status === 409, `accept=${acceptDone.status} submit=${submitDone.status}`);
  // D13b：完工/终态后 WBS 操作只读
  const c1NodeDone = wbsNodeById(wbsAfter.data?.tree, c1Node?.id);
  const planDone = await call('PATCH', `${API}/wbs/nodes/${c1NodeDone?.id}/plan`, { plannedDate: '2026-12-25', plannedHalfDay: 'AM' }, H);
  const hourDone = await call('PATCH', `${API}/wbs/nodes/${c1NodeDone?.id}/hours`, { hours: 2 }, H);
  const poDone = await call('POST', `${API}/wbs/nodes/postpone`, { nodeIds: [c1NodeDone?.id], days: 1 }, H);
  rec(
    'D13b 已完工令号/WBS 操作只读：调整时段、工时切换、批量顺延均被拒（400）',
    codeOf(planDone) === 400 && codeOf(hourDone) === 400 && codeOf(poDone) === 400 &&
      /只读|结束|不可顺延/.test(String(planDone.message ?? '')) &&
      /只读|结束/.test(String(hourDone.message ?? '')) &&
      /不可顺延|只读/.test(String(poDone.message ?? '')),
    `plan=${codeOf(planDone)}/${planDone.message}；hours=${codeOf(hourDone)}/${hourDone.message}；postpone=${codeOf(poDone)}/${poDone.message}`,
  );

  // ───────────────────────── D14. PCS 上报（Mock 接收验证） ─────────────────────────
  await sleep(1800);
  const pcNames = pcsEvents.map((e) => String(e.event ?? ''));
  const cnt = (name) => pcNames.filter((n) => n === name).length;
  const tokenOk = pcsEvents.length > 0 && pcsEvents.every((e) => e.token === 'qa-pcs-token');
  rec(
    'D14 PCS 回调：工卡接受/完工、零件处置事件已由 BFF 推送到 Mock（含 token 头）',
    cnt('workcard.accepted') > 0 && cnt('workcard.completed') > 0 && cnt('part.disposed') > 0 && tokenOk,
    `接收 ${pcsEvents.length} 条：accepted=${cnt('workcard.accepted')} completed=${cnt('workcard.completed')} part.disposed=${cnt('part.disposed')} tokenOk=${tokenOk}；事件=${[...new Set(pcNames)].join(',')}`,
  );

  // ───────────────────────── E. 专机工位（OVERHAUL）在 OPWeb 可见 ─────────────────────────
  let overhaulOrderId = null;
  if (overhaulBop) {
    log(`E. 专机工位验证（OVERHAUL BOP ${overhaulBop.id.slice(0, 8)}）…`);
    const launchUl = await launchWith(
      {
        factoryOrderId: fo.id,
        productId: product.id,
        repairMethod: 'OVERHAUL',
        bopSchemeId: overhaulBop.id,
        planStartDate: '2026-12-15',
        planEndDate: '2026-12-25',
      },
      H,
    );
    if (codeOf(launchUl) === 200) {
      overhaulOrderId = launchUl.data.workshopOrder.id;
      state.orderIds.push(overhaulOrderId);
      writeState(state);
      await call('POST', `${API}/engine/run`, { workshopOrderId: overhaulOrderId }, H);
      const ulCards = (await call('GET', `${API}/orders/${overhaulOrderId}`, null, H)).data?.workCards ?? [];
      const ipsWs = (await call('GET', `${API}/crud/master/Workstation?page=1&pageSize=100`, null, H)).data?.items ?? [];
      const wsById = new Map(ipsWs.map((w) => [w.id, w]));
      const wsRepair = (await call('GET', `${OP}/api/op/workstations?type=repair`, null, OPH)).data?.items ?? [];
      const wsSpecial = (await call('GET', `${OP}/api/op/workstations?type=special`, null, OPH)).data?.items ?? [];
      const opCardsSpecial = (await call('GET', `${OP}/api/op/workcards?station_type=special`, null, OPH)).data?.items ?? [];
      const specialCards = ulCards.filter((c) => /WS-(DIS|WASH|ASM|TEST)/.test(String(wsById.get(c.workstationId)?.stationNo ?? '')));
      const specialCardNos = specialCards.map((c) => c.workCardNo);
      const visible = specialCardNos.filter((no) => opCardsSpecial.some((c) => c.card_code === no));
      const specialCodes = wsSpecial.map((w) => w.station_code);
      rec(
        'E1 专机工位独立入口：WS-* 归入 special，OPWeb 工位/工卡列表可见且不混入五类',
        ['WS-DIS-01', 'WS-WASH-01', 'WS-ASM-01', 'WS-TEST-01'].every((c) => specialCodes.includes(c)) &&
          specialCards.length > 0 &&
          specialCards.every((c) => c.stationType === 'special') &&
          visible.length === specialCardNos.length &&
          wsRepair.every((w) => !/^WS-/.test(String(w.station_code ?? ''))),
        `special 工位=${specialCodes.join(',') || '无'}；专机卡=${specialCardNos.join(',') || '无'}；OPWeb 可见=${visible.join(',') || '无'}；repair 工位=${wsRepair.map((w) => w.station_code).join(',')}`,
      );
    } else {
      rec('E1 专机工位验证', false, `OVERHAUL 投产失败: ${JSON.stringify(launchUl).slice(0, 300)}`);
    }
  } else {
    rec('E1 专机工位验证', false, '未找到已发布 OVERHAUL BOP');
  }

  // ───────────────────────── F. 非例行插单纳入 WBS（1.09 异常返工分支） ─────────────────────────
  log('F. 非例行插单（1.09 异常返工分支）…');
  const launchNr = await launchWith(
    {
      factoryOrderId: fo.id,
      productId: product.id,
      repairMethod: 'DETECT',
      bopSchemeId: detectBop.id,
      planStartDate: '2027-01-10',
      planEndDate: '2027-01-12',
    },
    H,
  );
  if (codeOf(launchNr) === 200) {
    const nrOrder = launchNr.data.workshopOrder;
    state.orderIds.push(nrOrder.id);
    state.nrOrderId = nrOrder.id;
    writeState(state);
    const nrBaseCards = launchNr.data.workCards ?? [];
    const template = nrBaseCards[0];
    const nrCreate = await call(
      'POST',
      `${API}/workcards/non-routine`,
      {
        workshopOrderId: nrOrder.id,
        operationInstanceId: template.operationInstanceId,
        workstationId: template.workstationId,
        priority: 'URGENT',
        pipelineOrder: 1,
        operationName: 'QA 非例行探伤返修',
        standardHours: 3,
      },
      H,
    );
    const nrCard = nrCreate.data ?? {};
    const nrTree = (await call('GET', `${API}/wbs/trees/${nrOrder.id}`, null, H)).data;
    const nrFlat = flattenWbs(nrTree?.tree ?? []);
    const nrTask = nrFlat.find((n) => n.id === nrCard.wbsNodeId);
    const nrAncestors = nrTask ? wbsAncestors(nrTree?.tree, nrTask.id) : [];
    const nrPhase = nrAncestors.find((n) => n.nodeType === 'PHASE');
    const nrPkg = nrAncestors.find((n) => n.nodeType === 'PACKAGE');
    const nrGroup = nrAncestors.find((n) => n.nodeType === 'GROUP');
    const nrRoot = nrAncestors.find((n) => n.nodeType === 'ROOT');
    const nrTaskCard = (nrTree?.cards ?? []).find((c) => c.id === nrCard.id);
    const nrTaskRows = await find('IPS/production/WorkCardTask', { workCardId: nrCard.id }, 5);
    const nrPlanSlots = await find('IPS/schedule/WorkCardPlanSlot', { workCardId: nrCard.id }, 20);
    const nrChainOk =
      nrTask?.nodeType === 'TASK' &&
      nrAncestors.map((n) => n.nodeType).join('>') === 'GROUP>PACKAGE>PHASE>ROOT' &&
      /-L2-04$/.test(String(nrPhase?.code ?? '')) &&
      /1\.09/.test(String(nrPhase?.name ?? '')) &&
      /-L3-08$/.test(String(nrPkg?.code ?? ''));
    rec(
      'F1 非例行插单生成 1.09 异常返工 WBS 分支（独立工序/任务/卡关联，直接待接受）',
      ok(nrCreate) &&
        !!nrTask &&
        nrChainOk &&
        nrTask.isRoutine === false &&
        nrTask.status === 'PENDING_ACCEPT' &&
        nrPhase?.status === 'PENDING_ACCEPT' &&
        nrPkg?.status === 'PENDING_ACCEPT' &&
        nrGroup?.status === 'PENDING_ACCEPT' &&
        nrRoot?.status === 'PENDING_ACCEPT' &&
        nrCard.operationInstanceId &&
        nrCard.operationInstanceId !== template.operationInstanceId &&
        nrTaskRows.length === 1 &&
        nrTaskRows[0]?.plannedDate === nrCard.plannedDate &&
        nrTaskCard?.wbsNodeId === nrTask.id &&
        nrTaskCard?.status === 'PENDING_ACCEPT' &&
        nrTaskCard?.isRoutine === false &&
        nrCard.plannedDate === '2027-01-11' &&
        nrCard.plannedHalfDay === 'AM' &&
        nrPlanSlots.length === 0,
      `create=${codeOf(nrCreate)}/${nrCreate.message ?? ''}；task=${nrTask?.code}(${nrTask?.status})；链=${nrAncestors.map((n) => `${n.nodeType}:${n.status}`).join('>')}；新工序=${nrCard.operationInstanceId && nrCard.operationInstanceId !== template.operationInstanceId}；taskRows=${nrTaskRows.length}；card start=${nrCard.plannedDate} ${nrCard.plannedHalfDay}；planSlots=${nrPlanSlots.length}`,
    );
    // 负向：参照工序实例不属于该令号 / 终态令号 → 400
    const order1Template = cards1[0]?.operationInstanceId;
    const nrForeign = await call(
      'POST',
      `${API}/workcards/non-routine`,
      {
        workshopOrderId: nrOrder.id,
        operationInstanceId: order1Template,
        workstationId: template.workstationId,
      },
      H,
    );
    const completedOrder = (await call('GET', `${API}/crud/production/WorkshopOrder?page=1&pageSize=200`, null, H)).data?.items?.find(
      (o) => o.status === 'COMPLETED',
    );
    const nrTerminal = completedOrder
      ? await call(
          'POST',
          `${API}/workcards/non-routine`,
          {
            workshopOrderId: completedOrder.id,
            operationInstanceId: template.operationInstanceId,
            workstationId: template.workstationId,
          },
          H,
        )
      : { status: 0, message: 'no completed order' };
    rec(
      'F2 非例行插单负向：越令号参照工序、终态令号均被拒（400）',
      codeOf(nrForeign) === 400 && /不属于该令号/.test(String(nrForeign.message ?? '')) &&
        codeOf(nrTerminal) === 400 && /终态/.test(String(nrTerminal.message ?? '')),
      `越令号=${codeOf(nrForeign)}/${nrForeign.message}；终态=${codeOf(nrTerminal)}/${nrTerminal.message}`,
    );
    // 非例行 TASK 可正常纳入 WBS 操作（调整时段/工时切换）
    const origNrDate = nrCard.plannedDate;
    const origNrHalf = nrCard.plannedHalfDay;
    const nrNodeId = nrTask?.id;
    const nrPlanOk = await call('PATCH', `${API}/wbs/nodes/${nrNodeId}/plan`, { plannedDate: '2027-01-12', plannedHalfDay: 'AM' }, H);
    const nrTreeAfterPlan = (await call('GET', `${API}/wbs/trees/${nrOrder.id}`, null, H)).data;
    const nrCardAfterPlan = (nrTreeAfterPlan?.cards ?? []).find((c) => c.id === nrCard.id) ?? {};
    const nrTaskAfterPlan = (await find('IPS/production/WorkCardTask', { workCardId: nrCard.id }, 5))[0] ?? {};
    const nrRestore = await call('PATCH', `${API}/wbs/nodes/${nrNodeId}/plan`, { plannedDate: origNrDate, plannedHalfDay: origNrHalf }, H);
    const nrHourOk = await call('PATCH', `${API}/wbs/nodes/${nrNodeId}/hours`, { hours: 2.5 }, H);
    const nrTreeAfterHour = (await call('GET', `${API}/wbs/trees/${nrOrder.id}`, null, H)).data;
    const nrCardAfterHour = (nrTreeAfterHour?.cards ?? []).find((c) => c.id === nrCard.id) ?? {};
    const nrNodeAfterHour = wbsNodeById(nrTreeAfterHour?.tree, nrNodeId);
    const nrHourRestore = await call('PATCH', `${API}/wbs/nodes/${nrNodeId}/hours`, { hours: 3 }, H);
    rec(
      'F3 非例行 WBS 任务可调整时段/切换工时（同步卡/任务/时段/预计工时）',
      ok(nrPlanOk) && nrCardAfterPlan.plannedDate === '2027-01-12' && nrTaskAfterPlan.plannedDate === '2027-01-12' &&
        ok(nrRestore) && ok(nrHourOk) && Number(nrCardAfterHour.selectedHours) === 2.5 &&
        Number(nrNodeAfterHour?.estimatedMinutes) === 150 &&
        (nrCardAfterHour.planSlots ?? []).length === 1 && ok(nrHourRestore),
      `plan=${codeOf(nrPlanOk)}→${nrCardAfterPlan.plannedDate}/${nrTaskAfterPlan.plannedDate}；restore=${codeOf(nrRestore)}；hours=${codeOf(nrHourOk)}→sel=${nrCardAfterHour.selectedHours},est=${nrNodeAfterHour?.estimatedMinutes},slots=${(nrCardAfterHour.planSlots ?? []).length}；restoreHour=${codeOf(nrHourRestore)}`,
    );
    // F4：工作历（按当前配置：排产规则周六/周日开关 + 通用设置节假日/后续加班时段）与工位半日产能校验
    // 注意：不能把周六/周日写死为休息日——厂内可通过「通用设置 → 假期与加班设置」临时把周六/周日设为工作日。
    const calSettings = (await call('GET', `${API}/config/app-settings`, null, H)).data ?? {};
    const calSched =
      (await call('GET', `${API}/crud/schedule/ScheduleConfig?page=1&pageSize=20`, null, H)).data?.items?.find(
        (c) => c.configKey === 'DEFAULT',
      ) ?? {};
    const calHolidays = new Set(calSettings.holidayDates ?? []);
    const calPeriods = calSettings.weekendWorkPeriods ?? [];
    const isWorkingDate = (ymd) => {
      if (calHolidays.has(ymd)) return false;
      const dow = new Date(`${ymd}T00:00:00`).getDay();
      const inPeriod = calPeriods.some((p) => {
        if (dow === 6 && !p.saturday) return false;
        if (dow === 0 && !p.sunday) return false;
        if (ymd < p.startDate) return false;
        if (p.endDate && ymd > p.endDate) return false;
        return true;
      });
      if (dow === 6) return Boolean(calSched.includeSaturday) || inPeriod;
      if (dow === 0) return Boolean(calSched.includeSunday) || inPeriod;
      return true;
    };
    const addDays = (ymd, n) => {
      const d = new Date(`${ymd}T00:00:00`);
      d.setDate(d.getDate() + n);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    // 取 2027-01-10 起第一个「按当前日历确实不工作」的日期，用于验证非工作日计划被拒
    let restDate = null;
    for (let i = 0; i < 60; i += 1) {
      const ymd = addDays('2027-01-10', i);
      if (!isWorkingDate(ymd)) {
        restDate = ymd;
        break;
      }
    }
    const weekendPlan = restDate
      ? await call(
          'PATCH',
          `${API}/wbs/nodes/${nrNodeId}/plan`,
          { plannedDate: restDate, plannedHalfDay: 'AM' },
          H,
        )
      : { status: 0, message: '当前日历 60 天内无非工作日' };
    const bigHours = await call('PATCH', `${API}/wbs/nodes/${nrNodeId}/hours`, { hours: 120 }, H);
    const nrTreeBig = (await call('GET', `${API}/wbs/trees/${nrOrder.id}`, null, H)).data;
    const nrCardBig = (nrTreeBig?.cards ?? []).find((c) => c.id === nrCard.id) ?? {};
    const bigSlots = nrCardBig.planSlots ?? [];
    const bigSlotsWeekday = bigSlots.length > 0 && bigSlots.every((s) => isWorkingDate(s.date));
    const bigRangeStart = bigSlots[0]?.date;
    const bigRangeEnd = bigSlots[bigSlots.length - 1]?.date;
    const restDaysInRange = [];
    if (bigRangeStart && bigRangeEnd) {
      let cur = bigRangeStart;
      for (let i = 0; i < 400 && cur <= bigRangeEnd; i += 1) {
        if (!isWorkingDate(cur)) restDaysInRange.push(cur);
        cur = addDays(cur, 1);
      }
    }
    const skippedWeekend =
      bigSlotsWeekday && restDaysInRange.every((d) => !bigSlots.some((s) => s.date === d));
    // 同工位再建一张非例行卡（无预占时段），切工时到已占满的 2027-01-11 AM → 产能不足 400
    const nrCreate2 = await call(
      'POST',
      `${API}/workcards/non-routine`,
      {
        workshopOrderId: nrOrder.id,
        operationInstanceId: template.operationInstanceId,
        workstationId: template.workstationId,
        priority: 'URGENT',
        pipelineOrder: 2,
        operationName: 'QA 非例行产能校验',
        standardHours: 4,
      },
      H,
    );
    const nrCard2 = nrCreate2.data ?? {};
    const capacityErr = nrCard2.wbsNodeId
      ? await call('PATCH', `${API}/wbs/nodes/${nrCard2.wbsNodeId}/hours`, { hours: 4 }, H)
      : { status: 0, message: 'second non-routine failed' };
    const bigRestore = await call('PATCH', `${API}/wbs/nodes/${nrNodeId}/hours`, { hours: 3 }, H);
    rec(
      'F4 工作历与产能：非工作日计划被拒；工时重排跳过非工作日；同工位满产能时段切换被拒（400）',
      !!restDate && codeOf(weekendPlan) === 400 && /非工作日/.test(String(weekendPlan.message ?? '')) &&
        ok(bigHours) && skippedWeekend && codeOf(capacityErr) === 400 && /产能不足/.test(String(capacityErr.message ?? '')) &&
        ok(bigRestore),
      `当前日历：休息日候选=${restDate}（节假日=${JSON.stringify([...calHolidays])}，加班时段=${JSON.stringify(calPeriods)}）；非工作日计划=${codeOf(weekendPlan)}/${weekendPlan.message}；120h 时段=${bigSlots.length} 段，全工作日=${bigSlotsWeekday}，跳过非工作日=${skippedWeekend}（区间内休息日 ${restDaysInRange.length} 天）；产能=${codeOf(capacityErr)}/${capacityErr.message}；restore=${codeOf(bigRestore)}`,
    );
  } else {
    rec('F1 非例行插单生成 1.09 异常返工 WBS 分支', false, `临时令号投产失败: ${JSON.stringify(launchNr).slice(0, 300)}`);
  }

  // ───────────────────────── 清理 & 输出 ─────────────────────────
  if (!has('--keep')) {
    for (const oid of state.orderIds) {
      const c = await cleanupOrder(oid);
      log(`清理测试令号 ${oid.slice(0, 8)}：${JSON.stringify(c)}`);
    }
    state.cleaned = true;
    writeState(state);
  }
  if (pcsCleanup) {
    pcsCleanup();
    pcsCleanup = null;
  }
  const failed = checks.filter((c) => !c.passed);
  const summary = {
    at: new Date().toISOString(),
    env: { eadaf: EADAF, api: API, op: OP },
    checks,
    passed: checks.length - failed.length,
    failed: failed.length,
    state,
  };
  fs.mkdirSync(path.dirname(FINAL_FILE), { recursive: true });
  fs.writeFileSync(FINAL_FILE, JSON.stringify(summary, null, 2), 'utf8');
  log(`\n==== QA 回归汇总：${checks.length - failed.length}/${checks.length} 通过 ====`);
  for (const f of failed) log(`✗ ${f.name} — ${f.detail}`);
  log(`结果已写入 ${FINAL_FILE}`);
  if (failed.length) process.exitCode = 2;
}

async function cleanupOnly() {
  const state = readState();
  if (!state?.orderIds?.length) {
    log('无 state，无需清理');
    return;
  }
  for (const oid of state.orderIds) {
    const c = await cleanupOrder(oid);
    log(`清理测试令号 ${oid.slice(0, 8)}：${JSON.stringify(c)}`);
  }
  state.cleaned = true;
  writeState(state);
}

if (has('--cleanup')) {
  cleanupOnly().catch((e) => {
    console.error('清理失败：', e);
    process.exitCode = 1;
  });
} else {
  main().catch((e) => {
    try {
      pcsCleanup?.();
    } catch {
      // ignore
    }
    console.error('QA 回归失败：', e);
    process.exitCode = 1;
  });
}
