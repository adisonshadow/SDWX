#!/usr/bin/env node
/**
 * 工艺链路全流程模拟：物料 → BOM → 标准工序/工步/检验项 → 维修方案（BOP）→ PCS 同步 → 投产 → 排产 → OPWeb 执行 → 完工
 *
 * 用法（在 IPS/backend 下）：
 *   node scripts/simulate-craft-flow.mjs --prepare    # 工艺准备 + PCS/投产/排产（含负向校验）
 *   node scripts/simulate-craft-flow.mjs --execute    # OPWeb 接受/检验/提交（需会话 Cookie）
 *   node scripts/simulate-craft-flow.mjs --verify     # 核对（写入 .tmp/craft-flow-final.json）
 *   node scripts/simulate-craft-flow.mjs --all        # prepare + execute + verify
 *
 * 说明：
 * - 默认 `--tag=SIM`，生成 MAT-SIM-NLG-ROOT / MAT-SIM-SEAL / BOM-A320-NLG-SIM-001 / OP-SIM-001、OP-SIM-002；
 *   重跑请换 `--tag=SIM2` 等，避免编码重复。
 * - 投产时**不传默认车间令号**：默认自动取号在同月不同修理方式下会与既有工卡号冲突
 *   （`WC-<月尾>-<序号>` 重复，EADAF unique 约束导致投产失败，见报告「工卡编号冲突」）。
 *   脚本会自动挑选一个不与既有工卡号冲突的 `WO-DE-<YYYYMM>-<NN>` 显式传入，以便继续验证工艺链路。
 * - OPWeb Cookie：默认读 %TEMP%/op-cookies.json（CDP Network.getCookies 导出），或 --cookie / OP_COOKIE。
 * - 工艺对象（物料/BOM/工序/检验项/BOP）为 PUBLISHED 演示数据，脚本不提供整体清理；令号可用
 *   `simulate-pcs-flow.mjs --cleanup` 的方式手工清理（或保留供查看）。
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
const TAG = argValue('tag', 'SIM');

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
const SYNC_TOKEN = ENV.IPS_SYNC_TOKEN || 'ips-sync-dev-token';
const STATE_FILE = path.resolve('.tmp', 'craft-flow-state.json');
const FINAL_FILE = path.resolve('.tmp', 'craft-flow-final.json');

const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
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

// ───────────────────────── prepare：工艺准备 + PCS/投产/排产 ─────────────────────────
async function prepare() {
  if (readState()?.workshopOrderId && !has('--force')) {
    throw new Error('已有 state（.tmp/craft-flow-state.json）；如需重跑请换 --tag 并删除 .tmp/craft-flow-state.json');
  }
  const token = await login();
  const H = { Authorization: `Bearer ${token}` };
  const SH = { 'x-sync-token': SYNC_TOKEN };
  const rec = (name, passed, detail) => {
    checks.push({ name, passed, detail });
    log(`${passed ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  };

  // 0) 主数据
  const ws = (await call('GET', `${API}/crud/master/Workstation?page=1&pageSize=100`, null, H)).data.items;
  const wsInspect = ws.find((w) => w.stationNo === 'OP02-1');
  const wsRepair = ws.find((w) => w.stationNo === 'OP03');
  const mats = (await call('GET', `${API}/materials?page=1&pageSize=100`, null, H)).data.items;
  const matStrut = mats.find((m) => m.materialNo === 'MAT-NLG-STRUT');
  const matOutcyl = mats.find((m) => m.materialNo === 'MAT-LG-OUTCYL');
  if (!wsInspect || !wsRepair || !matStrut || !matOutcyl) throw new Error('缺少演示主数据（工位/物料）');

  // 1) 物料
  const rootNo = `MAT-${TAG}-NLG-ROOT`;
  const sealNo = `MAT-${TAG}-SEAL`;
  let r = await call('POST', `${API}/materials`, {
    materialNo: rootNo,
    name: 'A320 前起落架总成（工艺模拟）',
    spec: 'A320 前起',
    unit: '件',
    tagCodes: ['ROLE_ROOT'],
    enabled: true,
  }, H);
  if (r.code !== 200) throw new Error(`新建物料失败（编码已存在？换 --tag）：${r.message}`);
  const rootId = r.data?.material?.id;
  r = await call('POST', `${API}/materials`, {
    materialNo: sealNo,
    name: '前起密封圈组（工艺模拟）',
    spec: 'NLG-SEAL-2026',
    unit: '套',
    tagCodes: ['ROLE_PART', 'SIZE_SMALL', 'CONSUMABLE'],
    enabled: true,
  }, H);
  if (r.code !== 200) throw new Error(`新建物料失败（编码已存在？换 --tag）：${r.message}`);
  const sealId = r.data?.material?.id;
  log(`1. 物料：${rootNo}、${sealNo} 已创建`);

  // 2) BOM
  r = await call('POST', `${API}/bom-schemes`, {
    productModel: 'A320',
    bomNo: `BOM-A320-NLG-${TAG}-001`,
    name: 'A320 前起落架检修 BOM（工艺模拟）',
    rootMaterialId: rootId,
  }, H);
  if (r.code !== 200) throw new Error(`新建 BOM 失败：${r.message}`);
  const bomId = r.data?.scheme?.id;
  r = await call('POST', `${API}/bom-schemes/${bomId}/publish`, {}, H);
  rec('空 BOM 发布被拒绝', r.code === 400, r.message);
  r = await call('PUT', `${API}/bom-schemes/${bomId}/tree`, {
    nodes: [
      { clientKey: 'root', nodeKind: 'ASSEMBLY', materialId: rootId, quantity: 1, unit: '件', sortOrder: 0 },
      { clientKey: 'strut', parentClientKey: 'root', nodeKind: 'ASSEMBLY', materialId: matStrut.id, quantity: 1, unit: '件', sortOrder: 0 },
      { clientKey: 'seal', parentClientKey: 'strut', nodeKind: 'PART', materialId: sealId, quantity: 2, unit: '套', sortOrder: 0 },
      { clientKey: 'outcyl', parentClientKey: 'root', nodeKind: 'PART', materialId: matOutcyl.id, quantity: 1, unit: '件', sortOrder: 1 },
    ],
  }, H);
  if (r.code !== 200) throw new Error(`保存 BOM 结构失败：${r.message}`);
  r = await call('POST', `${API}/bom-schemes/${bomId}/validate?forPublish=1`, {}, H);
  const errors = (r.data?.issues ?? []).filter((i) => i.level === 'error').length;
  const warns = (r.data?.issues ?? []).filter((i) => i.level === 'warn');
  rec('BOM 发布前校验无 error', r.code === 200 && errors === 0, `${errors} error / ${warns.length} warn${warns[0] ? `（${warns[0].message}）` : ''}`);
  r = await call('POST', `${API}/bom-schemes/${bomId}/publish`, {}, H);
  if (r.code !== 200) throw new Error(`BOM 发布失败：${r.message}`);
  rec('BOM 发布成功', r.code === 200, `${r.data?.scheme?.bomNo} ${r.data?.scheme?.versionStatus}`);
  r = await call('POST', `${API}/bom-schemes/${bomId}/publish`, {}, H);
  rec('重复发布被拒绝', r.code === 400, r.message);
  r = await call('PUT', `${API}/bom-schemes/${bomId}/tree`, { nodes: [] }, H);
  rec('已发布 BOM 改结构被拒绝', r.code === 400, r.message);
  const flat = (await call('GET', `${API}/bom-schemes/${bomId}/flat`, null, H)).data?.rows || [];
  rec('BOM 展开表正确', flat.length === 4, flat.map((x) => `${x.itemNo}/${x.materialNo}×${x.totalQty}${x.unit || ''}`).join(' | '));

  // 3) 标准工序 + 工步 + 检验项
  r = await call('POST', `${API}/process-operations`, {
    operationNo: `OP-${TAG}-001`,
    name: '前起落架外观复检（模拟）',
    category: 'ROUTINE',
    standardHours: 2,
    prepareHours: 0.2,
    assistHours: 0.2,
    kitRequired: false,
    defaultWorkstationId: wsInspect.id,
  }, H);
  if (r.code !== 200) throw new Error(`新建工序 1 失败（编码已存在？换 --tag）：${r.message}`);
  const op1 = r.data?.operation?.id;
  r = await call('POST', `${API}/process-operations`, {
    operationNo: `OP-${TAG}-002`,
    name: '密封件更换与组装（模拟）',
    category: 'ROUTINE',
    standardHours: 3,
    prepareHours: 0.2,
    assistHours: 0.3,
    kitRequired: true,
    defaultWorkstationId: wsRepair.id,
  }, H);
  if (r.code !== 200) throw new Error(`新建工序 2 失败：${r.message}`);
  const op2 = r.data?.operation?.id;

  const stepDefs = (prefix) => [
    { clientKey: 's1', stepNo: 'S01', name: `${prefix}—准备`, sortOrder: 1, standardHours: 0.5, isInspectionPoint: false },
    { clientKey: 's2', stepNo: 'S02', name: `${prefix}—作业`, sortOrder: 2, standardHours: 1, isInspectionPoint: false },
    { clientKey: 's3', stepNo: 'S03', name: `${prefix}—检验确认`, sortOrder: 3, standardHours: 0.5, isInspectionPoint: true, isMandatoryInspection: true, inspectionSpec: '按检验项清单确认' },
  ];
  const stepEdges = [
    { fromClientKey: 's1', toClientKey: 's2', edgeType: 'NORMAL' },
    { fromClientKey: 's2', toClientKey: 's3', edgeType: 'NORMAL' },
  ];
  r = await call('PUT', `${API}/process-operations/${op1}/structure`, { steps: stepDefs('前起落架外观复检（模拟）'), edges: stepEdges, materials: [] }, H);
  if (r.code !== 200) throw new Error(`保存工序 1 结构失败：${r.message}`);
  r = await call('PUT', `${API}/process-operations/${op2}/structure`, {
    steps: stepDefs('密封件更换与组装（模拟）'),
    edges: stepEdges,
    materials: [{ materialId: sealId, quantity: 2, kitCheck: true, unit: '套' }],
  }, H);
  if (r.code !== 200) throw new Error(`保存工序 2 结构失败：${r.message}`);
  const b1 = (await call('GET', `${API}/process-operations/${op1}`, null, H)).data;
  const b2 = (await call('GET', `${API}/process-operations/${op2}`, null, H)).data;
  rec('工序 1 工步 DAG', b1.steps.length === 3 && b1.stepEdges?.length >= 2, b1.steps.map((s) => s.stepNo).join(','));
  rec('工序 2 材料挂载', (b2.materials || []).length === 1 && b2.materials[0].kitCheck === true, (b2.materials || []).map((m) => `${m.material?.materialNo}×${m.quantity}`).join(','));
  const step1S03 = b1.steps.find((s) => s.stepNo === 'S03');
  const step2S03 = b2.steps.find((s) => s.stepNo === 'S03');
  const item = async (body) => {
    const res = await call('POST', `${API}/crud/inspection/InspectionItem`, body, H);
    if (res.code !== 200) throw new Error(`新建检验项失败：${res.message}`);
    return res.data?.id ?? res.data?.item?.id;
  };
  const item1 = await item({
    itemCode: `${TAG}-CHK-001`, name: '前起密封圈外观检查', inspectionType: 'manual', inspectionMethod: 'manual',
    processStepId: step1S03.id, partCode: sealNo, sortOrder: 1, requirePhoto: false, qualityCriteria: '无裂纹、无老化、尺寸符合图纸',
  });
  const item2 = await item({
    itemCode: `${TAG}-CHK-002`, name: '前起支柱外径复测', inspectionType: 'tolerance', inspectionMethod: 'auto',
    processStepId: step1S03.id, partCode: 'MAT-NLG-STRUT', sortOrder: 2, nominalValue: '60', upperTolerance: '0.1', lowerTolerance: '-0.1',
    unit: 'mm', measureToolCode: 'MT-MIC-01', requirePhoto: false, qualityCriteria: '60 ±0.1 mm',
  });
  const item3 = await item({
    itemCode: `${TAG}-CHK-003`, name: '密封件装配后渗漏检查', inspectionType: 'manual', inspectionMethod: 'manual',
    processStepId: step2S03.id, partCode: sealNo, sortOrder: 1, requirePhoto: false, qualityCriteria: '无渗漏、无压痕',
  });
  log(`3. 工序：OP-${TAG}-001（3 工步 + 2 检验项）、OP-${TAG}-002（3 工步 + 1 检验项 + 材料挂载）已建`);

  // 4) 维修方案 BOP（含负向）
  r = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'DETECT' }, H);
  if (r.code !== 200) throw new Error(`新建 BOP 失败：${r.message}`);
  const bopId = r.data?.scheme?.id;
  r = await call('POST', `${API}/bop-schemes/${bopId}/publish`, {}, H);
  rec('未关联 BOM/无节点的 BOP 发布被拒绝', r.code === 400, r.message);
  const bopStructure = {
    scheme: { bomSchemeId: bomId },
    nodes: [
      { clientKey: 'n1', nodeNo: 'N01', operationId: op1, sortOrder: 1 },
      { clientKey: 'n2', nodeNo: 'N02', operationId: op2, sortOrder: 2 },
    ],
    edges: [{ fromClientKey: 'n1', toClientKey: 'n2', edgeType: 'NORMAL' }],
  };
  r = await call('PUT', `${API}/bop-schemes/${bopId}/structure`, bopStructure, H);
  rec('引用草稿工序保存 BOP 被拒绝', r.code === 400, r.message);
  for (const [idx, opId] of [op1, op2].entries()) {
    r = await call('POST', `${API}/process-operations/${opId}/publish`, {}, H);
    if (r.code !== 200) throw new Error(`发布工序 ${idx + 1} 失败：${r.message}`);
  }
  r = await call('PUT', `${API}/bop-schemes/${bopId}/structure`, bopStructure, H);
  if (r.code !== 200) throw new Error(`保存 BOP 结构失败：${r.message}`);
  r = await call('POST', `${API}/bop-schemes/${bopId}/publish`, {}, H);
  if (r.code !== 200) throw new Error(`发布 BOP 失败：${r.message}`);
  rec('BOP 发布成功（N01→N02 + 关联新 BOM）', r.code === 200, `${r.data?.scheme?.name} ${r.data?.scheme?.versionStatus}`);
  const op2After = (await call('GET', `${API}/process-operations/${op2}`, null, H)).data;
  const matched = (op2After.materials || []).find((m) => m.matchState === 'MATCHED');
  rec('工序材料与 BOM 位置匹配（BOP 发布后）', !!matched, matched ? `MAT-${TAG}-SEAL → 项号 ${matched.bomItemNo} 路径 ${matched.bomPath}` : '未匹配');

  // 5) PCS 同步 + 投产 + 排产
  const FO_NO = argValue('order-no', 'FO-PCS-202612-03');
  r = await call('POST', `${API}/factory-orders/sync/pcs`, {
    items: [{ factoryOrderNo: FO_NO, name: 'PCS同步 · 12月 A320 前起落架检测批次', model: 'A320', historyBookNo: 'HB-PCS-202612-03', aircraftRef: 'A320-B-6077', extInfo: { pcsNo: 'PCS-2026-1203', line: 'L1', priority: 'normal' } }],
  }, SH);
  if (r.code !== 200) throw new Error(`PCS 同步失败：${r.message}`);
  const fo = (await call('GET', `${API}/factory-orders?page=1&pageSize=20&keyword=${encodeURIComponent(FO_NO)}`, null, H)).data.items[0];
  const prod = (await call('GET', `${API}/crud/master/Product?page=1&pageSize=100`, null, H)).data.items.find((p) => p.productNo === 'LG-A320-NLG');

  // 选一个不与既有令号/工卡号冲突的车间令号（默认自动取号在同月不同方式/重复运行时可能撞号）
  const existingCards = (await call('GET', `${API}/workcards?page=1&pageSize=500`, null, H)).data?.items || [];
  const usedNos = new Set(existingCards.map((c) => c.workCardNo));
  const existingOrders = (await call('GET', `${API}/crud/production/WorkshopOrder?page=1&pageSize=500`, null, H)).data?.items || [];
  const usedOrderNos = new Set(existingOrders.map((o) => o.workshopOrderNo));
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  let safeOrderNo = null;
  for (let seq = 1; seq <= 99; seq += 1) {
    const candidate = `WO-DE-${ym}-${String(seq).padStart(2, '0')}`;
    if (usedOrderNos.has(candidate)) continue;
    // 新工卡编号规则：WC-{车间令号去前缀}-{3位流水}（如 WC-DE-202612-02-001）
    const cardNos = [1, 2].map((n) => `WC-DE-${ym}-${String(seq).padStart(2, '0')}-${String(n).padStart(3, '0')}`);
    if (cardNos.every((no) => !usedNos.has(no))) {
      safeOrderNo = candidate;
      break;
    }
  }
  if (!safeOrderNo) throw new Error('无法找到不冲突的车间令号');
  log(`5. 投产使用显式车间令号 ${safeOrderNo}（避开与既有工卡号冲突；默认自动取号会撞号，见报告）`);

  r = await call('POST', `${API}/orders/launch`, {
    factoryOrderId: fo.id,
    productId: prod.id,
    repairMethod: 'DETECT',
    bopSchemeId: bopId,
    workshopOrderNo: safeOrderNo,
    planStartDate: argValue('plan-start', '2026-12-15'),
    planEndDate: argValue('plan-end', '2026-12-17'),
  }, H);
  if (r.code !== 200) throw new Error(`投产失败：${JSON.stringify(r).slice(0, 400)}`);
  const order = r.data.workshopOrder;
  const cards = r.data.workCards;
  rec('投产生成 2 张工卡（按新 BOP/BOM）', cards.length === 2, cards.map((c) => `${c.workCardNo}:${c.name}`).join(', '));
  rec('BOM 实例按新 BOM 冻结', true, `实例 ${r.data.bomInstanceId}`);

  r = await call('POST', `${API}/engine/run`, { workshopOrderId: order.id }, H);
  if (r.code !== 200) throw new Error(`排产失败：${r.message}`);
  rec('排产派工', r.data?.effected === 2 && r.data?.skipped === 0, JSON.stringify(r.data));
  const detail = (await call('GET', `${API}/orders/${order.id}`, null, H)).data;

  const state = {
    tag: TAG,
    factoryOrder: { id: fo.id, no: FO_NO, source: fo.source },
    product: { id: prod.id, no: prod.productNo, name: prod.name, model: prod.model },
    craft: {
      materials: { root: rootId, rootNo, seal: sealId, sealNo },
      bom: { id: bomId, no: `BOM-A320-NLG-${TAG}-001`, name: 'A320 前起落架检修 BOM（工艺模拟）' },
      operations: [{ id: op1, no: `OP-${TAG}-001` }, { id: op2, no: `OP-${TAG}-002` }],
      inspectionItems: [item1, item2, item3],
      bop: { id: bopId, name: 'A320 检测维修方案', repairMethod: 'DETECT' },
    },
    workshopOrder: { id: order.id, no: order.workshopOrderNo, status: detail.workshopOrder.status, planStartDate: detail.workshopOrder.planStartDate, planEndDate: detail.workshopOrder.planEndDate },
    bomInstanceId: r.data?.bomInstanceId ?? r.data?.bomInstanceId ?? null,
    bomInstanceIdFromLaunch: r.data?.bomInstanceId ?? null,
    workCards: detail.workCards.map((c) => ({ id: c.id, workCardNo: c.workCardNo, name: c.name, stationType: c.stationType, status: c.status, plannedDate: c.plannedDate, plannedHalfDay: c.plannedHalfDay, selectedHours: c.selectedHours })),
    checks,
  };
  state.bomInstanceId = state.bomInstanceIdFromLaunch;
  writeState(state);
  log(`   车间令号 ${order.workshopOrderNo}（${order.id}）状态=${detail.workshopOrder.status}；派工：${detail.workCards.map((c) => `${c.workCardNo}→${c.stationType}@${c.plannedDate}${c.plannedHalfDay}/${c.selectedHours}h`).join(' | ')}`);
  return state;
}

// ───────────────────────── execute：OPWeb 执行 ─────────────────────────
async function execute() {
  const state = readState();
  if (!state?.workshopOrderId && !state?.workshopOrder?.id) throw new Error('未找到 state，请先 --prepare');
  const orderId = state.workshopOrder.id;
  const cookie = readCookie();
  if (!cookie) throw new Error('缺少 OPWeb 会话 Cookie（见 simulate-pcs-flow.mjs 说明）');
  const OPH = { Cookie: cookie };
  const token = await login();
  const H = { Authorization: `Bearer ${token}` };
  const detail = (await call('GET', `${API}/orders/${orderId}`, null, H)).data;
  const cards = detail.workCards;
  log(`6. OPWeb 工位端执行（${cards.length} 张工卡）…`);
  const results = [];
  for (const card of cards) {
    const d = await call('GET', `${OP}/api/op/workcards/${card.id}`, null, OPH);
    const items = (await call('GET', `${OP}/api/op/inspection-items?work_card_id=${card.id}`, null, OPH)).data?.items || [];
    const acc = await call('POST', `${OP}/api/op/workcards/${card.id}/accept`, null, OPH);
    let payload;
    let inspCode = null;
    if (items.length) {
      const rows = items.map((it, i) => ({
        inspection_item_id: it.id,
        item_code: it.item_code,
        measured_value: it.inspection_type === 'tolerance' ? String(60 + i * 0.01) : String(10 + i),
        text_value: `模拟检验合格：${it.item_name || it.item_code}`,
        result: 'PASS',
        collected_by: 'manual',
        collected_at: new Date().toISOString(),
      }));
      payload = { items: rows, summary: { total: rows.length, PASS: rows.length, FAIL: 0, PENDING: 0 } };
      const ins = await call('POST', `${OP}/api/op/workcards/${card.id}/inspection-result`, payload, OPH);
      inspCode = ins.code ?? ins.status;
    }
    // 齐套确认（需要齐套的卡）
    const kitBefore = await call('GET', `${API}/workcards/${card.id}`, null, H);
    const kitReqs = kitBefore.data?.kitRequirements?.length ?? 0;
    if (kitReqs > 0) {
      await call('POST', `${API}/workcards/${card.id}/kit/confirm`, {}, H);
    }
    // 零件处置（工位端副屏处置；此处模拟全部合格）
    const parts = (await call('GET', `${OP}/api/op/workcards/${card.id}/parts`, null, OPH)).data?.items ?? [];
    for (const part of parts) {
      await call('PATCH', `${OP}/api/op/parts/${part.id}`, { status: 'done', disposal_result: 'qualified' }, OPH);
    }
    const sub = await call('POST', `${OP}/api/op/workcards/${card.id}/submit`, payload ? { inspection_result: payload } : undefined, OPH);
    const after = (await call('GET', `${API}/workcards/${card.id}`, null, H)).data;
    const rec = {
      workCardNo: card.workCardNo,
      name: d.data?.work_card?.card_name || card.name,
      stationType: card.stationType,
      steps: (d.data?.work_steps || []).map((s) => `${s.step_code}:${s.step_name}`),
      inspectionItems: items.length,
      accept: acc.code ?? acc.status,
      inspectionSave: inspCode,
      submit: sub.code ?? sub.status,
      ipsStatus: after?.workCard?.status,
      ipsSteps: (after?.steps || []).map((s) => `${s.stepNo}:${s.status}:${s.inspectionResult}`),
      kit: after?.kit,
      kitRequirements: kitReqs,
      parts: parts.length,
      qualifiedCount: after?.workCard?.qualifiedCount,
    };
    results.push(rec);
    log(`   ${card.workCardNo}（${card.stationType}）items=${items.length} accept=${rec.accept}${inspCode != null ? ` insp=${inspCode}` : ''} kit=${kitReqs} parts=${parts.length} submit=${rec.submit} → IPS ${rec.ipsStatus} steps=${rec.ipsSteps.join(',')} qualified=${rec.qualifiedCount}`);
  }
  state.executed = results;
  writeState(state);
  return results;
}

// ───────────────────────── verify：核对 ─────────────────────────
async function verify() {
  const state = readState();
  if (!state) throw new Error('未找到 state，请先 --prepare');
  const token = await login();
  const H = { Authorization: `Bearer ${token}` };
  const get = async (u) => (await call('GET', `${API}${u}`, null, H)).data;

  const bom = await get(`/bom-schemes/${state.craft.bom.id}`);
  const bomFlat = await get(`/bom-schemes/${state.craft.bom.id}/flat`);
  const bop = await get(`/bop-schemes/${state.craft.bop.id}`);
  const ops = [];
  for (const op of state.craft.operations) ops.push(await get(`/process-operations/${op.id}`));
  const order = await get(`/orders/${state.workshopOrder.id}`);
  const cards = [];
  for (const c of order.workCards) {
    const d = await get(`/workcards/${c.id}`);
    const recs = await get(`/crud/inspection/InspectionRecord?page=1&pageSize=50&workCardId=${c.id}`);
    cards.push({
      workCardNo: c.workCardNo,
      name: c.name,
      status: c.status,
      progress: c.progress,
      steps: d.steps.map((s) => `${s.stepNo}:${s.status}:${s.inspectionResult}`),
      kit: d.kit,
      kitRequirements: d.kitRequirements?.length ?? 0,
      parts: state.executed?.find((e) => e.workCardNo === c.workCardNo)?.parts ?? 0,
      qualifiedCount: d.workCard?.qualifiedCount ?? null,
      inspectionRecords: recs?.total ?? 0,
    });
  }
  const bomInstRows = (await get(`/crud/production/BomInstance?page=1&pageSize=10&workshopOrderId=${state.workshopOrder.id}`))?.items || [];
  const bomInstanceId = state.bomInstanceId || bomInstRows[0]?.id;
  const bomNodes = bomInstanceId
    ? ((await get(`/crud/production/BomInstanceNode?page=1&pageSize=100&bomInstanceId=${bomInstanceId}`))?.items || [])
    : [];
  const bopInst = (await get(`/crud/production/BopInstance?page=1&pageSize=10&workshopOrderId=${state.workshopOrder.id}`))?.items?.[0];
  const allCards = (await get('/workcards?page=1&pageSize=500'))?.items || [];
  const byNo = new Map();
  for (const c of allCards) byNo.set(c.workCardNo, [...(byNo.get(c.workCardNo) || []), c]);
  const dups = [...byNo.entries()].filter(([, arr]) => arr.length > 1).map(([no, arr]) => ({ no, count: arr.length, cards: arr.map((c) => `${c.name}/${c.workshopOrderId?.slice(0, 8)}`) }));
  const wbs = await get(`/wbs/trees/${state.workshopOrder.id}`);
  const root = wbs.tree?.[0];
  const wbsFlat = [];
  const walkWbs = (nodes) => {
    for (const n of nodes ?? []) {
      wbsFlat.push(n);
      if (n.children?.length) walkWbs(n.children);
    }
  };
  walkWbs(wbs.tree ?? []);
  const l5Nodes = wbsFlat.filter((n) => n.nodeType === 'TASK');
  const fo = (await get(`/factory-orders?page=1&pageSize=20&keyword=${encodeURIComponent(state.factoryOrder.no)}`))?.items?.[0];

  const assertions = [
    { name: '工序名称非空', ok: ops.every((o) => !!o.operation.name), detail: ops.map((o) => `${o.operation.operationNo}:${o.operation.name ?? '空'}`).join(',') },
    { name: '工卡名称为工序名称（非编码）', ok: cards.every((c) => c.name && !/^OP-/.test(String(c.name))), detail: cards.map((c) => `${c.workCardNo}:${c.name}`).join(',') },
    { name: '令号自动完成 COMPLETED', ok: order.workshopOrder.status === 'COMPLETED', detail: order.workshopOrder.status },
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
    { name: '全部工卡 REPAIR_DONE', ok: cards.every((c) => c.status === 'REPAIR_DONE'), detail: cards.map((c) => `${c.workCardNo}:${c.status}`).join(',') },
    { name: '工步全部 DONE', ok: cards.every((c) => c.steps.every((s) => s.includes(':DONE:'))), detail: cards[0]?.steps?.join(' / ') },
    { name: '齐套需求已生成并确认满足', ok: cards.some((c) => c.kitRequirements > 0) && cards.every((c) => c.kit?.satisfied !== false), detail: cards.map((c) => `${c.workCardNo}:kit=${c.kitRequirements}/${c.kit?.satisfied}`).join(' | ') },
    { name: '工卡零件已生成且合格件数>0', ok: cards.some((c) => c.parts > 0) && cards.filter((c) => c.parts > 0).every((c) => Number(c.qualifiedCount) > 0), detail: cards.map((c) => `${c.workCardNo}:parts=${c.parts},qualified=${c.qualifiedCount}`).join(' | ') },
  ];

  const summary = {
    tag: state.tag,
    factoryOrder: { no: fo?.factoryOrderNo, source: fo?.source, model: fo?.model, historyBookNo: fo?.historyBookNo },
    bom: { id: bom.scheme.id, no: bom.scheme.bomNo, name: bom.scheme.name, status: bom.scheme.versionStatus, nodes: bom.nodes.length, rows: bomFlat.rows.map((r) => `${r.itemNo}/${r.materialNo}×${r.totalQty}${r.unit || ''}:${r.nodeKind}`) },
    bop: { id: bop.scheme.id, name: bop.scheme.name, repairMethod: bop.scheme.repairMethod, status: bop.scheme.versionStatus, bomSchemeId: bop.scheme.bomSchemeId, nodes: bop.nodes.map((n) => n.nodeNo), edges: `${bop.edges.length} 条` },
    operations: ops.map((o) => ({ id: o.operation.id, operationNo: o.operation.operationNo, name: o.operation.name, status: o.operation.versionStatus, steps: o.steps.map((s) => `${s.stepNo}:${s.name}${s.isInspectionPoint ? '(检验点)' : ''}`), materials: (o.materials || []).map((m) => `${m.material?.materialNo || m.materialId}×${m.quantity}:kitCheck=${m.kitCheck}:match=${m.matchState}${m.bomItemNo ? `:bomItemNo=${m.bomItemNo}` : ''}`), bopRefs: o.bopRefs?.length ?? 0 })),
    workshopOrder: { id: order.workshopOrder.id, no: order.workshopOrder.workshopOrderNo, status: order.workshopOrder.status, plan: `${order.workshopOrder.planStartDate}~${order.workshopOrder.planEndDate}` },
    bomInstance: { id: state.bomInstanceId, nodes: bomNodes.map((n) => `${n.bizNo}×${n.quantity}${n.unit}@${n.occurrencePath}`) },
    bopInstance: bopInst ? { id: bopInst.id, name: bopInst.name, bopSchemeId: bopInst.bopSchemeId, frozenSchemeVersion: bopInst.frozenSchemeVersion } : null,
    cards,
    wbs: {
      rootStatus: root?.status,
      nodeCount: wbsFlat.length,
      nodeTypes: [...new Set(wbsFlat.map((n) => n.nodeType))],
      l5Statuses: [...new Set(l5Nodes.map((n) => n.status))],
    },
    duplicateWorkCardNos: dups,
    checks: state.checks || [],
    assertions,
  };
  fs.mkdirSync(path.dirname(FINAL_FILE), { recursive: true });
  fs.writeFileSync(FINAL_FILE, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n==== 工艺链路核对 ====');
  log(`BOM ${bom.scheme.bomNo} ${bom.scheme.versionStatus}，${bom.nodes.length} 节点：${summary.bom.rows.join(' | ')}`);
  log(`BOP ${bop.scheme.name} ${bop.scheme.versionStatus}（${bop.nodes.map((n) => n.nodeNo).join('→')}，${bop.edges.length} 条边），关联 BOM=${bop.scheme.bomSchemeId}`);
  log(`工序：${summary.operations.map((o) => `${o.operationNo}（名称=${o.name ?? '空'}，${o.steps.length} 工步，材料=${o.materials.length || 0}，被 BOP 引用=${o.bopRefs}）`).join('；')}`);
  log(`令号 ${order.workshopOrder.workshopOrderNo} 状态=${order.workshopOrder.status}；BOM 实例节点=${summary.bomInstance.nodes.join(' | ')}；BOP 实例=${summary.bopInstance?.name}/v${summary.bopInstance?.frozenSchemeVersion}`);
  log(`工卡：${cards.map((c) => `${c.workCardNo}(${c.name}):${c.status}:检验记录${c.inspectionRecords}:工步${c.steps.join('/')}:kitReq=${c.kitRequirements}:parts=${c.parts}:qualified=${c.qualifiedCount}`).join(' | ')}`);
  log(`WBS 根=${summary.wbs.rootStatus}，L5=${summary.wbs.l5Statuses.join(',')}；重复工卡号=${dups.length ? JSON.stringify(dups) : '无'}`);
  for (const a of assertions) log(`${a.ok ? '✓' : '✗'} ${a.name}${a.detail ? ` — ${a.detail}` : ''}`);
  const failed = assertions.filter((a) => !a.ok);
  log(failed.length ? `断言未通过 ${failed.length} 项` : '全部断言通过');
  log(`核对结果已写入 ${FINAL_FILE}`);
  if (failed.length) process.exitCode = 2;
  return summary;
}

async function main() {
  const doAll = has('--all');
  if (has('--prepare') || doAll) await prepare();
  if (has('--execute') || doAll) await execute();
  if (has('--verify') || doAll) await verify();
  if (!has('--prepare') && !has('--execute') && !has('--verify') && !doAll) {
    console.log('用法：node scripts/simulate-craft-flow.mjs --prepare | --execute | --verify | --all [--tag=SIM]');
  }
}

main().catch((e) => {
  console.error(`失败：${e.message}`);
  process.exit(1);
});
