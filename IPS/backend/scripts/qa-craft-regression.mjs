#!/usr/bin/env node
/**
 * qa-craft-regression.mjs — 工艺/主数据未覆盖路径补测
 *
 * 覆盖：BOM REF 展开/影响分析、REF 保存与发布校验、引用环、BOM 升版/克隆/作废、
 *       refs/refresh（缺陷复现）、promote-node、排故免 BOM BOP、BOP 克隆/升版/作废、
 *       工序升版/克隆/结构约束/作废引用旁路、物料标签/族/替代。
 *
 * 用法：node scripts/qa-craft-regression.mjs   （会自动清理测试对象；只读用例不动现有数据）
 * 产物：.tmp/qa-craft-final.json
 */
import fs from 'node:fs';
import path from 'node:path';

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
const FINAL_FILE = path.resolve('.tmp', 'qa-craft-final.json');
const T0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`);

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
const codeOf = (r) => r.code ?? r.status;
const ok = (r) => codeOf(r) === 200;

let H = {};
let AH = {};
async function initAuth() {
  let r = await call('POST', `${EADAF}/api/v1/auth/login`, {
    username: ENV.EADAF_ADMIN_USER || 'admin',
    password: ENV.EADAF_ADMIN_PASSWORD || '123456',
    application_id: ENV.IPS_APPLICATION_ID,
  });
  if (!r.data?.token) throw new Error(`登录失败: ${JSON.stringify(r).slice(0, 200)}`);
  H = { Authorization: `Bearer ${r.data.token}` };
  r = await call('POST', `${EADAF}/api/v1/applications/token`, {
    application_id: ENV.IPS_APPLICATION_ID,
    app_secret: ENV.IPS_APP_SECRET,
  });
  if (!r.data?.token) throw new Error(`应用令牌失败: ${JSON.stringify(r).slice(0, 200)}`);
  AH = { Authorization: `Bearer ${r.data.token}`, 'Content-Type': 'application/json' };
}

async function findRaw(route, filter, limit = 100) {
  // EADAF Find 的 limit 上限为 100，超出会 400
  const lim = Math.min(Math.max(1, Number(limit) || 100), 100);
  const qs = filter ? `?filter=${encodeURIComponent(JSON.stringify(filter))}&limit=${lim}` : `?limit=${lim}`;
  const r = await fetch(`${EADAF}/api/v1/data/${route}Find${qs}`, { headers: AH });
  const j = await r.json().catch(() => ({}));
  return j.data?.items ?? [];
}
async function delRaw(route, id) {
  if (!id) return 0;
  const r = await fetch(`${EADAF}/api/v1/data/${route}Delete/${id}`, { method: 'DELETE', headers: AH });
  return r.status;
}
async function createRaw(route, body) {
  const r = await fetch(`${EADAF}/api/v1/data/${route}Create`, {
    method: 'POST',
    headers: { ...AH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j.data?.item ?? j.data, message: j.message };
}

/** 清理 BOM 方案（节点→方案） */
async function cleanupBom(schemeId) {
  if (!schemeId) return 0;
  const nodes = await findRaw('IPS/bom/BomSchemeNode', { bomSchemeId: schemeId }, 100);
  for (const n of nodes) await delRaw('IPS/bom/BomSchemeNode', n.id);
  return delRaw('IPS/bom/BomScheme', schemeId);
}
/** 清理 BOP 方案（边→节点→方案） */
async function cleanupBop(schemeId) {
  if (!schemeId) return 0;
  const edges = await findRaw('IPS/process/BopOperationEdge', { bopSchemeId: schemeId }, 100);
  for (const e of edges) await delRaw('IPS/process/BopOperationEdge', e.id);
  const nodes = await findRaw('IPS/process/BopOperationNode', { bopSchemeId: schemeId }, 100);
  for (const n of nodes) await delRaw('IPS/process/BopOperationNode', n.id);
  return delRaw('IPS/process/BopScheme', schemeId);
}
/** 清理标准工序（检项→工步边→工步→材料→工序） */
async function cleanupOp(opId) {
  if (!opId) return 0;
  const steps = await findRaw('IPS/process/ProcessStep', { operationId: opId }, 100);
  const stepIds = new Set(steps.map((s) => s.id));
  for (const s of steps) {
    const items = await findRaw('IPS/inspection/InspectionItem', { processStepId: s.id }, 100);
    for (const it of items) await delRaw('IPS/inspection/InspectionItem', it.id);
  }
  const allEdges = await findRaw('IPS/process/ProcessStepEdge', null, 500);
  for (const e of allEdges) {
    if (stepIds.has(e.fromStepId) || stepIds.has(e.toStepId)) await delRaw('IPS/process/ProcessStepEdge', e.id);
  }
  for (const s of steps) await delRaw('IPS/process/ProcessStep', s.id);
  const mats = await findRaw('IPS/process/ProcessOperationMaterial', { operationId: opId }, 100);
  for (const m of mats) await delRaw('IPS/process/ProcessOperationMaterial', m.id);
  return delRaw('IPS/process/ProcessOperation', opId);
}

const checks = [];
const rec = (name, passed, detail) => {
  checks.push({ name, passed: !!passed, detail });
  log(`${passed ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function main() {
  await initAuth();

  // 0) 预清理：上次异常中断可能残留的 QA 工序/BOP（克隆/升版先建主记录再复制子表，失败会留孤儿）
  for (const o of await findRaw('IPS/process/ProcessOperation', null, 300)) {
    const no = String(o.operationNo ?? '');
    if (no.startsWith('QA-') || /^OP-INS-005\.v\d+$/.test(no)) await cleanupOp(o.id);
  }
  for (const b of await findRaw('IPS/process/BopScheme', null, 200)) {
    if (String(b.name ?? '').includes('排故') && !b.bomSchemeId) await cleanupBop(b.id);
  }
  // 清理 QA 主数据残留（物料/标签/物料族）
  for (const m of await findRaw('IPS/master/Material', null, 100)) {
    if (String(m.materialNo ?? '').startsWith('MAT-QA-')) await delRaw('IPS/master/Material', m.id);
  }
  for (const t of await findRaw('IPS/master/MaterialTag', null, 100)) {
    if (String(t.tagCode ?? '').startsWith('QA_')) await delRaw('IPS/master/MaterialTag', t.id);
  }
  for (const s of await findRaw('IPS/master/MaterialSeries', null, 100)) {
    if (String(s.seriesCode ?? '').startsWith('QA-')) await delRaw('IPS/master/MaterialSeries', s.id);
  }

  // 基准数据
  const schemes = await findRaw('IPS/bom/BomScheme', null, 200);
  const bomByNo = (no) => schemes.find((s) => s.bomNo === no);
  const B1 = bomByNo('BOM-A320-STRUT-001');
  const B2 = bomByNo('BOM-A320-MLG-001');
  const B3 = bomByNo('BOM-A320-MLG-REV-001');
  const B4 = bomByNo('BOM-B737NG-MLG-001');
  if (!B1 || !B2 || !B3 || !B4) throw new Error('缺少基准 BOM（B1~B4）');
  const bopList = await findRaw('IPS/process/BopScheme', null, 200);
  const ops = await findRaw('IPS/process/ProcessOperation', null, 200);
  const P1 = ops.find((o) => o.operationNo === 'OP-INS-005');
  const P_ALT = ops.find((o) => o.operationNo === 'OP-NR-002') ?? ops.find((o) => o.versionStatus === 'PUBLISHED' && o.id !== P1?.id);
  const P2 = bopList.find((b) => b.name === 'A320 主起落架排故临时路线' && b.versionStatus === 'PUBLISHED');
  const draftBop = bopList.find((b) => b.versionStatus === 'DRAFT' && b.repairMethod === 'OVERHAUL');
  if (!P1 || !P2 || !P_ALT) throw new Error(`缺基准工序/BOP：P1=${!!P1} P2=${!!P2} P_ALT=${!!P_ALT}`);

  // A. BOM REF 展开 & impact（只读）
  const t0 = (await call('GET', `${API}/bom-schemes/${B2.id}/tree?expand=0`, null, H)).data;
  const t1 = (await call('GET', `${API}/bom-schemes/${B2.id}/tree?expand=1`, null, H)).data;
  const tAll = (await call('GET', `${API}/bom-schemes/${B2.id}/tree?expand=all`, null, H)).data;
  const refNodeTree = (t1?.nodes ?? []).find((n) => n.nodeKind === 'REF');
  const refTree = (t1?.tree ?? []).find?.((n) => n.nodeKind === 'REF' || n.refBomSchemeId);
  const countNodes = (nodes) => (nodes ?? []).reduce((sum, n) => sum + 1 + countNodes(n.children ?? n.refChildren), 0);
  const impactB1 = (await call('GET', `${API}/bom-schemes/${B1.id}/impact`, null, H)).data;
  const impactB2 = (await call('GET', `${API}/bom-schemes/${B2.id}/impact`, null, H)).data;
  rec(
    'A1 BOM REF 展开：expand=0 仅根、expand=1 展开引用子件、all 全深',
    (t0?.nodes ?? []).length === 9 && (t1?.flat ?? []).length > (t0?.flat ?? []).length && (tAll?.flat ?? []).length >= (t1?.flat ?? []).length && !!refNodeTree,
    `nodes=9；flat：expand0=${(t0?.flat ?? []).length}，expand1=${(t1?.flat ?? []).length}，all=${(tAll?.flat ?? []).length}；REF 节点=${refNodeTree?.refBomSchemeId ? '有' : '无'}；tree 根数=${(t1?.tree ?? []).length}`,
  );
  rec(
    'A2 BOM impact：被引用方案与被引用目标（含最新版本探测）',
    (impactB1?.referencedBy ?? []).length >= 2 && (impactB2?.refTargets ?? []).length === 1 && impactB2.refTargets[0].targetBomNo === 'BOM-A320-STRUT-001',
    `B1 referencedBy=${(impactB1?.referencedBy ?? []).map((r) => `${r.bomNo}:${r.versionStatus}`).join(',')}；B2 refTargets=${JSON.stringify(impactB2?.refTargets?.map((r) => ({ no: r.targetBomNo, v: r.targetVersion, latest: r.latestVersion })))}`,
  );

  // B. BOM 克隆 / 升版 / 作废 负向
  let cB4 = null;
  let v2B2 = null;
  let cB3 = null;
  let cPromo = null;
  let promoted = null;
  let revB1 = null;
  let cB2 = null;
  let cBomBop = null;
  let bopRefBopId = null;
  let cKind = null;
  let cDeep = null;
  let deepPromoted = null;
  try {
    const cloneB4 = await call('POST', `${API}/bom-schemes/${B4.id}/clone`, { bomNo: 'QA-B737-CLONE' }, H);
    cB4 = cloneB4.data?.scheme?.id ?? null;
    const cloneB4Tree = cB4 ? (await call('GET', `${API}/bom-schemes/${cB4}/tree?expand=0`, null, H)).data : null;
    rec(
      'B1 BOM 克隆（DRAFT 可克隆，生成 v1 DRAFT 并复制节点）',
      ok(cloneB4) && !!cB4 && (cloneB4Tree?.nodes?.length ?? 0) === 3,
      `clone=${cB4?.slice(0, 8)} nodes=${cloneB4Tree?.nodes?.length} name=${cloneB4.data?.scheme?.name}`,
    );

    const reviseB2 = await call('POST', `${API}/bom-schemes/${B2.id}/revise`, {}, H);
    v2B2 = reviseB2.data?.scheme?.id ?? null;
    const v2Tree = v2B2 ? (await call('GET', `${API}/bom-schemes/${v2B2}/tree?expand=0`, null, H)).data : null;
    rec(
      'B2 BOM 升版（PUBLISHED→v2 DRAFT，沿用 bomNo/name，复制全部节点含 REF）',
      ok(reviseB2) &&
        reviseB2.data?.scheme?.version === 2 &&
        reviseB2.data?.scheme?.versionStatus === 'DRAFT' &&
        reviseB2.data?.scheme?.bomNo === B2.bomNo &&
        (v2Tree?.nodes?.length ?? 0) === 9 &&
        (v2Tree?.nodes ?? []).some((n) => n.nodeKind === 'REF'),
      `v=${reviseB2.data?.scheme?.version} status=${reviseB2.data?.scheme?.versionStatus} nodes=${v2Tree?.nodes?.length} REF=${(v2Tree?.nodes ?? []).some((n) => n.nodeKind === 'REF')}`,
    );
    const reviseDraft = await call('POST', `${API}/bom-schemes/${B4.id}/revise`, {}, H);
    rec('B3 负向：DRAFT 方案不可升版（400）', codeOf(reviseDraft) === 400 && /仅已发布/.test(String(reviseDraft.message ?? '')), `${codeOf(reviseDraft)} ${reviseDraft.message}`);
    const obsDraft = await call('POST', `${API}/bom-schemes/${B3.id}/obsolete`, {}, H);
    rec('B4 负向：DRAFT 方案不可作废（400）', codeOf(obsDraft) === 400 && /仅已发布/.test(String(obsDraft.message ?? '')), `${codeOf(obsDraft)} ${obsDraft.message}`);
    const obsRef = await call('POST', `${API}/bom-schemes/${B1.id}/obsolete`, {}, H);
    rec('B5 负向：被 REF 引用 BOM 不可作废（含 DRAFT 引用方）', codeOf(obsRef) === 400 && /引用/.test(String(obsRef.message ?? '')), `${codeOf(obsRef)} ${obsRef.message}`);

    // B6：被 BOP 关联的 BOM 不可作废
    const cloneBomForBop = await call('POST', `${API}/bom-schemes/${B4.id}/clone`, { bomNo: 'QA-BOM-BOP-REF' }, H);
    cBomBop = cloneBomForBop.data?.scheme?.id ?? null;
    const pubBomForBop = cBomBop ? await call('POST', `${API}/bom-schemes/${cBomBop}/publish`, {}, H) : { code: 0 };
    const bopForBom = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT', bomSchemeId: cBomBop }, H);
    bopRefBopId = bopForBom.data?.scheme?.id ?? null;
    const structForBom = bopRefBopId
      ? await call('PUT', `${API}/bop-schemes/${bopRefBopId}/structure`, { nodes: [{ clientKey: 'n1', nodeNo: 'N01', operationId: P1.id }], edges: [] }, H)
      : { code: 0 };
    const pubBopForBom = bopRefBopId ? await call('POST', `${API}/bop-schemes/${bopRefBopId}/publish`, {}, H) : { code: 0 };
    const obsBomForBop = cBomBop ? await call('POST', `${API}/bom-schemes/${cBomBop}/obsolete`, {}, H) : { code: 0 };
    rec(
      'B6 负向：被 BOP 关联的 BOM 不可作废（400）',
      ok(pubBomForBop) && ok(structForBom) && ok(pubBopForBom) && codeOf(obsBomForBop) === 400 && /BOP/.test(String(obsBomForBop.message ?? '')),
      `BOM 发布=${codeOf(pubBomForBop)}；BOP 发布=${codeOf(pubBopForBom)}；作废=${codeOf(obsBomForBop)} ${obsBomForBop.message}`,
    );

    // B7：有子件的节点统一按「部件」处理（读取/校验/保存口径一致，避免保存后刷新种类跳变）
    const cloneKind = await call('POST', `${API}/bom-schemes/${B2.id}/clone`, { bomNo: 'QA-BOM-KIND' }, H);
    cKind = cloneKind.data?.scheme?.id ?? null;
    const kt1 = cKind ? (await call('GET', `${API}/bom-schemes/${cKind}/tree?expand=0`, null, H)).data : null;
    const kNodes = kt1?.nodes ?? [];
    const kRoot = kNodes.find((n) => !n.parentClientKey);
    const kCand = kNodes.filter(
      (n) => n.nodeKind !== 'REF' && n.clientKey !== kRoot?.clientKey && kNodes.some((c) => c.parentClientKey === n.clientKey),
    );
    const kTarget = kCand[0] ?? kRoot;
    if (kTarget?.id) {
      // 直接改库模拟历史脏数据：有子件的节点被存成 PART
      await fetch(`${EADAF}/api/v1/data/IPS/bom/BomSchemeNodeUpdate/${kTarget.id}`, {
        method: 'PATCH',
        headers: AH,
        body: JSON.stringify({ id: kTarget.id, body: { nodeKind: 'PART' } }),
      });
    }
    const kt2 = cKind ? (await call('GET', `${API}/bom-schemes/${cKind}/tree?expand=0`, null, H)).data : null;
    const kEff = (kt2?.nodes ?? []).find((n) => n.id === kTarget?.id)?.nodeKind;
    const kVal = cKind ? await call('POST', `${API}/bom-schemes/${cKind}/validate?forPublish=0`, {}, H) : { code: 0 };
    const kBad = (kVal.data?.issues ?? []).filter((i) => i.code === 'PART_UNDER_ROOT' && i.nodeId === kTarget?.id);
    const kPayload = (kt2?.nodes ?? []).map((n) => ({
      clientKey: n.clientKey,
      id: n.id,
      parentClientKey: n.parentClientKey,
      nodeKind: n.clientKey === kTarget?.clientKey ? 'PART' : n.nodeKind,
      materialId: n.materialId ?? null,
      refBomSchemeId: n.refBomSchemeId ?? null,
      refBomNodeId: n.refBomNodeId ?? null,
      quantity: n.quantity,
      unit: n.unit ?? null,
      sortOrder: n.sortOrder,
      sourceManufacturer: n.sourceManufacturer ?? null,
      remark: n.remark ?? null,
    }));
    const kPut = cKind ? await call('PUT', `${API}/bom-schemes/${cKind}/tree`, { nodes: kPayload }, H) : { code: 0 };
    const kSaved = (kPut.data?.nodes ?? []).find((n) => n.id === kTarget?.id)?.nodeKind;
    rec(
      'B7 有子件的节点按部件处理：读取/校验/保存口径一致（修复刷新后种类跳变）',
      !!kTarget &&
        kTarget.nodeKind !== 'REF' &&
        kEff === 'ASSEMBLY' &&
        kBad.length === 0 &&
        ok(kPut) &&
        kSaved === 'ASSEMBLY',
      `目标=${kTarget?.itemNo}（原 ${kTarget?.nodeKind}，改库为 PART）→ 读取=${kEff}；PART_UNDER_ROOT=${kBad.length}；保存=${codeOf(kPut)} 保存后=${kSaved}`,
    );

    // C. REF 保存/发布校验
    const cloneB3 = await call('POST', `${API}/bom-schemes/${B3.id}/clone`, { bomNo: 'QA-MLG-REF' }, H);
    cB3 = cloneB3.data?.scheme?.id ?? null;
    const treeC3 = (await call('GET', `${API}/bom-schemes/${cB3}/tree?expand=0`, null, H)).data;
    const editable = treeC3?.nodes ?? [];
    const refNodeC3 = editable.find((n) => n.nodeKind === 'REF');
    const b4Root = editable.length ? (await call('GET', `${API}/bom-schemes/${B4.id}/tree?expand=0`, null, H)).data?.nodes?.find((n) => !n.parentClientKey) : null;
    const b4Leaf = (await call('GET', `${API}/bom-schemes/${B4.id}/tree?expand=0`, null, H)).data?.nodes?.find((n) => !editable.some(() => false) && n.parentClientKey && n.nodeKind !== 'REF' && n.materialId);
    const putWithRef = async (patch) => {
      const nodes = editable.map((n) => (n.id === refNodeC3.id ? { ...n, ...patch } : n));
      return call('PUT', `${API}/bom-schemes/${cB3}/tree`, { nodes }, H);
    };
    const saveDraftTarget = await putWithRef({ refBomSchemeId: B4.id, refBomNodeId: b4Root?.id });
    rec('C1 REF 指向未发布目标方案：保存允许（仅发布拦截）', ok(saveDraftTarget), `${codeOf(saveDraftTarget)} ${saveDraftTarget.message ?? ''}`);
    const publishRef = await call('POST', `${API}/bom-schemes/${cB3}/publish`, {}, H);
    const issues = publishRef.data?.issues ?? [];
    rec(
      'C2 REF 指向未发布目标：发布被拒（REF_TARGET_NOT_PUBLISHED）',
      codeOf(publishRef) === 400 && issues.some((i) => i.code === 'REF_TARGET_NOT_PUBLISHED'),
      `${codeOf(publishRef)} issues=${issues.map((i) => i.code).join(',')}`,
    );
    const saveLeaf = await putWithRef({ refBomSchemeId: B4.id, refBomNodeId: b4Leaf?.id });
    rec('C3 负向：REF 只能指向非叶节点（400）', codeOf(saveLeaf) === 400 && /非叶|部件/.test(String(saveLeaf.message ?? '')), `${codeOf(saveLeaf)} ${saveLeaf.message}`);
    const saveSelf = await putWithRef({ refBomSchemeId: cB3, refBomNodeId: editable[0]?.id });
    rec('C4 负向：REF 不能引用本方案节点（400）', codeOf(saveSelf) === 400 && /本方案/.test(String(saveSelf.message ?? '')), `${codeOf(saveSelf)} ${saveSelf.message}`);
    const saveBad = await putWithRef({ refBomSchemeId: B4.id, refBomNodeId: '00000000-0000-4000-8000-000000000000' });
    rec('C5 负向：REF 目标节点不存在（400）', codeOf(saveBad) === 400, `${codeOf(saveBad)} ${saveBad.message}`);

    // D. refs/refresh 缺陷复现（B1 升版发布 → B2 克隆 → refresh）
    const rev = await call('POST', `${API}/bom-schemes/${B1.id}/revise`, {}, H);
    revB1 = rev.data?.scheme?.id ?? null;
    if (revB1) await call('POST', `${API}/bom-schemes/${revB1}/publish`, {}, H);
    const impactAfter = (await call('GET', `${API}/bom-schemes/${B2.id}/impact`, null, H)).data;
    const latest = impactAfter?.refTargets?.[0];
    const cloneB2 = await call('POST', `${API}/bom-schemes/${B2.id}/clone`, { bomNo: 'QA-MLG-REFRESH' }, H);
    cB2 = cloneB2.data?.scheme?.id ?? null;
    const c2Tree0 = (await call('GET', `${API}/bom-schemes/${cB2}/tree?expand=0`, null, H)).data;
    const refC2 = (c2Tree0?.nodes ?? []).find((n) => n.nodeKind === 'REF');
    const refresh = await call('POST', `${API}/bom-schemes/${cB2}/refs/refresh`, { nodeId: refC2?.id }, H);
    const newTargetRoot = revB1
      ? (await call('GET', `${API}/bom-schemes/${B1.id}/tree?expand=0`, null, H)).data?.nodes?.find((n) => !n.parentClientKey)
      : null;
    const c2Tree2 = (await call('GET', `${API}/bom-schemes/${cB2}/tree?expand=2`, null, H)).data;
    const refAfter = (c2Tree2?.nodes ?? []).find((n) => n.id === refC2?.id);
    const newVersionRoot = revB1
      ? (await call('GET', `${API}/bom-schemes/${revB1}/tree?expand=0`, null, H)).data?.nodes?.find((n) => !n.parentClientKey)
      : null;
    const correctRoot = revB1 && refAfter?.refBomSchemeId === revB1 && refAfter?.refBomNodeId === newVersionRoot?.id;
    rec(
      'D1 BOM 升版后 impact 最新版本探测正确（latestVersion=2）',
      latest?.latestSchemeId === revB1 && latest?.latestVersion === 2,
      `latest=${latest?.latestSchemeId?.slice(0, 8)} v${latest?.latestVersion}`,
    );
    rec(
      'D2 refs/refresh 按物料匹配到新版本根节点（修复：不再按项号错绑）',
      ok(refresh) && !!refAfter && correctRoot && refresh.data?.to?.itemNo === '1',
      `refresh=${codeOf(refresh)}；新版本=${revB1?.slice(0, 8)} 根=${newVersionRoot?.id?.slice(0, 8)}；刷新后 targetNode=${refAfter?.refBomNodeId?.slice(0, 8)} 目标项号=${refresh.data?.to?.itemNo}（${correctRoot ? '正确' : '错绑'}）`,
    );
    const b2RefNode = (await call('GET', `${API}/bom-schemes/${B2.id}/tree?expand=0`, null, H)).data?.nodes?.find((n) => n.nodeKind === 'REF');
    const refreshPublished = await call('POST', `${API}/bom-schemes/${B2.id}/refs/refresh`, { nodeId: b2RefNode?.id }, H);
    rec(
      'D3 负向：已发布方案不可直接刷新引用（400，须先升版）',
      codeOf(refreshPublished) === 400 && /仅编制中/.test(String(refreshPublished.message ?? '')),
      `${codeOf(refreshPublished)} ${refreshPublished.message}`,
    );
    const refreshDraftTarget = await call('POST', `${API}/bom-schemes/${cB2}/refs/refresh`, { nodeId: refC2?.id, targetSchemeId: B3.id }, H);
    rec(
      'D4 负向：刷新目标须为已发布方案（400）',
      codeOf(refreshDraftTarget) === 400 && /已发布方案/.test(String(refreshDraftTarget.message ?? '')),
      `${codeOf(refreshDraftTarget)} ${refreshDraftTarget.message}`,
    );

    // E. promote-node（正常路径）
    const clonePromo = await call('POST', `${API}/bom-schemes/${B4.id}/clone`, { bomNo: 'QA-B737-PROMO' }, H);
    cPromo = clonePromo.data?.scheme?.id ?? null;
    const promoTree = (await call('GET', `${API}/bom-schemes/${cPromo}/tree?expand=0`, null, H)).data;
    const promoRoot = (promoTree?.nodes ?? []).find((n) => !n.parentClientKey);
    const promoLeaf = (promoTree?.nodes ?? []).find((n) => n.parentClientKey && n.nodeKind !== 'REF' && n.materialId);
    const promote = await call('POST', `${API}/bom-schemes/${cPromo}/promote-node`, { nodeId: promoRoot?.id, bomNo: 'QA-B737-SUB' }, H);
    promoted = promote.data?.promoted?.id ?? promote.data?.promoted?.scheme?.id ?? null;
    const promoT = promoted ? (await call('GET', `${API}/bom-schemes/${promoted}/tree?expand=0`, null, H)).data : null;
    const pubPromoted = promoted ? await call('POST', `${API}/bom-schemes/${promoted}/publish`, {}, H) : { code: 0 };
    const pubC4 = promoted ? await call('POST', `${API}/bom-schemes/${cPromo}/publish`, {}, H) : { code: 0 };
    const promoteLeaf = await call('POST', `${API}/bom-schemes/${cPromo}/promote-node`, { nodeId: promoLeaf?.id }, H);
    const promotePub = await call('POST', `${API}/bom-schemes/${B1.id}/promote-node`, { nodeId: (await call('GET', `${API}/bom-schemes/${B1.id}/tree?expand=0`, null, H)).data?.nodes?.[0]?.id }, H);
    const promoteRef = await call('POST', `${API}/bom-schemes/${B3.id}/promote-node`, { nodeId: (await call('GET', `${API}/bom-schemes/${B3.id}/tree?expand=0`, null, H)).data?.nodes?.find((n) => n.nodeKind === 'REF')?.id }, H);
    rec(
      'E1 promote-node 正常路径：节点转 REF、生成部件方案并发布',
      ok(promote) && !!promoted && ok(pubPromoted) && ok(pubC4) && (promoT?.nodes?.length ?? 0) === 3,
      `promoted=${promoted?.slice(0, 8)} nodes=${promoT?.nodes?.length}；发布 promoted=${codeOf(pubPromoted)}，发布原方案=${codeOf(pubC4)}`,
    );
    rec(
      'E2 promote-node 负向：叶节点/已发布方案/已是 REF 节点均被拒（400）',
      codeOf(promoteLeaf) === 400 && codeOf(promotePub) === 400 && codeOf(promoteRef) === 400,
      `叶=${codeOf(promoteLeaf)}/${promoteLeaf.message}；已发布=${codeOf(promotePub)}/${promotePub.message}；REF=${codeOf(promoteRef)}/${promoteRef.message}`,
    );

    // E3：深层子树提升（B2 含 REF 与多层孙节点）——孙节点不残留孤儿、项号重排、两方案可发布
    const cloneDeep = await call('POST', `${API}/bom-schemes/${B2.id}/clone`, { bomNo: 'QA-MLG-DEEP' }, H);
    cDeep = cloneDeep.data?.scheme?.id ?? null;
    const deepTree0 = cDeep ? (await call('GET', `${API}/bom-schemes/${cDeep}/tree?expand=0`, null, H)).data : null;
    const deepRoot = (deepTree0?.nodes ?? []).find((n) => !n.parentClientKey);
    const promoteDeep = await call('POST', `${API}/bom-schemes/${cDeep}/promote-node`, { nodeId: deepRoot?.id, bomNo: 'QA-MLG-DEEP-SUB' }, H);
    deepPromoted = promoteDeep.data?.promoted?.id ?? null;
    const pubDeepPromoted = deepPromoted ? await call('POST', `${API}/bom-schemes/${deepPromoted}/publish`, {}, H) : { code: 0 };
    const deepVal = cDeep ? await call('POST', `${API}/bom-schemes/${cDeep}/validate?forPublish=1`, {}, H) : { code: 0 };
    const deepIssues = deepVal.data?.issues ?? [];
    const parentMissing = deepIssues.filter((i) => i.code === 'PARENT_MISSING');
    const pubDeep = cDeep ? await call('POST', `${API}/bom-schemes/${cDeep}/publish`, {}, H) : { code: 0 };
    const deepPromoT = deepPromoted ? (await call('GET', `${API}/bom-schemes/${deepPromoted}/tree?expand=0`, null, H)).data : null;
    const deepRootItemNo = (deepPromoT?.nodes ?? []).find((n) => !n.parentClientKey)?.itemNo;
    rec(
      'E3 promote-node 深层子树：孙节点不残留孤儿（无 PARENT_MISSING）、项号重排（根=1）、两方案可发布',
      ok(promoteDeep) &&
        !!deepPromoted &&
        (promoteDeep.data?.nodes?.length ?? 0) === 1 &&
        parentMissing.length === 0 &&
        ok(pubDeepPromoted) &&
        ok(pubDeep) &&
        deepRootItemNo === '1',
      `promoted=${deepPromoted?.slice(0, 8)} 复制节点=${deepPromoT?.nodes?.length} 根项号=${deepRootItemNo} 原方案剩余=${promoteDeep.data?.nodes?.length} issues=${parentMissing.length ? 'PARENT_MISSING' : '无 PARENT_MISSING'}；发布 promoted=${codeOf(pubDeepPromoted)} 原方案=${codeOf(pubDeep)}`,
    );
  } finally {
    for (const id of [bopRefBopId]) if (id) await cleanupBop(id);
    for (const id of [cB4, v2B2, cB3, cPromo, promoted, revB1, cB2, cBomBop, cKind, cDeep, deepPromoted]) {
      if (id) await cleanupBom(id);
    }
  }

  // F. 排故免 BOM BOP + 工序约束
  let tsBop = null;
  let tsDraftOp = null;
  let obsBop = null;
  let obsOp = null;
  let opV2 = null;
  let opClone = null;
  let bopCloneId = null;
  let g1RevId = null;
  let gbopId = null;
  try {
    const createTs = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT' }, H);
    tsBop = createTs.data?.scheme?.id ?? createTs.data?.id ?? null;
    const structTs = tsBop
      ? await call('PUT', `${API}/bop-schemes/${tsBop}/structure`, {
          nodes: [
            { clientKey: 'n1', nodeNo: 'N01', operationId: P1.id },
            { clientKey: 'n2', nodeNo: 'N02', operationId: P_ALT.id },
          ],
          edges: [{ fromClientKey: 'n1', toClientKey: 'n2' }],
        }, H)
      : { code: 0 };
    const pubTs = tsBop ? await call('POST', `${API}/bop-schemes/${tsBop}/publish`, {}, H) : { code: 0 };
    rec('F1 排故（TROUBLESHOOT）可免 BOM 关联并发布', ok(createTs) && ok(structTs) && ok(pubTs), `bop=${tsBop?.slice(0, 8)} create=${codeOf(createTs)} struct=${codeOf(structTs)} publish=${codeOf(pubTs)}`);

    const createCheck = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'CHECK' }, H);
    const checkId = createCheck.data?.scheme?.id ?? createCheck.data?.id ?? null;
    const pubCheck = checkId ? await call('POST', `${API}/bop-schemes/${checkId}/publish`, {}, H) : { code: 0 };
    if (checkId) await cleanupBop(checkId);
    rec('F2 负向：非排故方案无 BOM 不可发布（400）', codeOf(pubCheck) === 400 && /BOM/.test(String(pubCheck.message ?? '')), `${codeOf(pubCheck)} ${pubCheck.message}`);

    // 引用 DRAFT 工序保存结构 → 400
    const cloneOp = await call('POST', `${API}/process-operations/${P1.id}/clone`, { operationNo: 'QA-OP-DRAFT-01' }, H);
    tsDraftOp = cloneOp.data?.operation?.id ?? null;
    const tsBop2 = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT' }, H);
    const tsBop2Id = tsBop2.data?.scheme?.id ?? tsBop2.data?.id ?? null;
    const structDraftOp = tsBop2Id
      ? await call('PUT', `${API}/bop-schemes/${tsBop2Id}/structure`, { nodes: [{ clientKey: 'n1', nodeNo: 'N01', operationId: tsDraftOp }], edges: [] }, H)
      : { code: 0 };
    if (tsBop2Id) await cleanupBop(tsBop2Id);
    rec('F3 负向：BOP 结构引用 DRAFT 工序被拒（400）', codeOf(structDraftOp) === 400 && /已发布/.test(String(structDraftOp.message ?? '')), `${codeOf(structDraftOp)} ${structDraftOp.message}`);

    // F4：关联 DRAFT BOM 的 BOP 不可发布
    const f4bop = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT', bomSchemeId: B3.id }, H);
    const f4bopId = f4bop.data?.scheme?.id ?? null;
    if (f4bopId) await call('PUT', `${API}/bop-schemes/${f4bopId}/structure`, { nodes: [{ clientKey: 'n1', nodeNo: 'N01', operationId: P1.id }], edges: [] }, H);
    const f4pub = f4bopId ? await call('POST', `${API}/bop-schemes/${f4bopId}/publish`, {}, H) : { code: 0 };
    if (f4bopId) await cleanupBop(f4bopId);
    rec(
      'F4 负向：关联未发布 BOM 的 BOP 不可发布（400）',
      codeOf(f4pub) === 400 && /BOM/.test(String(f4pub.message ?? '')),
      `${codeOf(f4pub)} ${f4pub.message}`,
    );

    // G. BOP clone/revise/obsolete（P2 克隆）
    const bopClone = await call('POST', `${API}/bop-schemes/${P2.id}/clone`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT', bomSchemeId: null }, H);
    bopCloneId = bopClone.data?.scheme?.id ?? null;
    obsBop = bopCloneId;
    const bopCloneNodes = bopClone.data?.nodes?.length ?? 0;
    const pubClone = bopCloneId ? await call('POST', `${API}/bop-schemes/${bopCloneId}/publish`, {}, H) : { code: 0 };
    const revClone = bopCloneId ? await call('POST', `${API}/bop-schemes/${bopCloneId}/revise`, {}, H) : { code: 0 };
    const revId = revClone.data?.scheme?.id ?? null;
    g1RevId = revId;
    if (revId) obsBop = revId;
    const pubRev = revId ? await call('POST', `${API}/bop-schemes/${revId}/publish`, {}, H) : { code: 0 };
    const obsClone = revId ? await call('POST', `${API}/bop-schemes/${revId}/obsolete`, {}, H) : { code: 0 };
    const obsAgain = revId ? await call('POST', `${API}/bop-schemes/${revId}/obsolete`, {}, H) : { code: 0 };
    rec(
      'G1 BOP 克隆（排故免 BOM）/发布/升版/发布/作废 全链路',
      ok(bopClone) && ok(pubClone) && ok(revClone) && revClone.data?.scheme?.version === 2 && revClone.data?.scheme?.clonedFromId === bopCloneId && ok(pubRev) && ok(obsClone) && codeOf(obsAgain) === 400,
      `clone=${bopCloneId?.slice(0, 8)} nodes=${bopCloneNodes} publish=${codeOf(pubClone)}${pubClone.message ? `(${pubClone.message})` : ''} revise=v${revClone.data?.scheme?.version} clonedFrom=${revClone.data?.scheme?.clonedFromId?.slice(0, 8)} 发布v2=${codeOf(pubRev)} obsolete=${codeOf(obsClone)} 再作废=${codeOf(obsAgain)}`,
    );
    if (draftBop) {
      const revDraft = await call('POST', `${API}/bop-schemes/${draftBop.id}/revise`, {}, H);
      const obsDraft = await call('POST', `${API}/bop-schemes/${draftBop.id}/obsolete`, {}, H);
      rec('G2 负向：DRAFT BOP 不可升版/作废（400）', codeOf(revDraft) === 400 && codeOf(obsDraft) === 400, `revise=${codeOf(revDraft)}/${revDraft.message}；obsolete=${codeOf(obsDraft)}/${obsDraft.message}`);
    }

    // H. 工序 revise / clone / obsolete / 引用旁路
    const srcSteps = await findRaw('IPS/process/ProcessStep', { operationId: P1.id }, 100);
    const countItemsOfSteps = async (steps) => {
      let n = 0;
      for (const s of steps ?? []) {
        if (!s?.id) continue;
        n += (await findRaw('IPS/inspection/InspectionItem', { processStepId: s.id }, 100)).length;
      }
      return n;
    };
    const srcItemCount = await countItemsOfSteps(srcSteps);
    const srcMatCount = (await findRaw('IPS/process/ProcessOperationMaterial', { operationId: P1.id }, 100)).length;
    const opRev = await call('POST', `${API}/process-operations/${P1.id}/revise`, {}, H);
    opV2 = opRev.data?.operation?.id ?? null;
    const revItemCount = await countItemsOfSteps(opRev.data?.steps);
    rec(
      'H1 工序升版（PUBLISHED→v2 DRAFT，复制工步/边/检验项/材料）',
      ok(opRev) &&
        opRev.data?.operation?.versionStatus === 'DRAFT' &&
        /\.v2$/.test(String(opRev.data?.operation?.operationNo ?? '')) &&
        (opRev.data?.steps?.length ?? 0) > 0 &&
        revItemCount === srcItemCount &&
        (opRev.data?.materials?.length ?? 0) === srcMatCount,
      `code=${codeOf(opRev)} keys=${Object.keys(opRev.data ?? {}).join('+')} no=${opRev.data?.operation?.operationNo} steps=${opRev.data?.steps?.length} items=${revItemCount}/${srcItemCount} materials=${opRev.data?.materials?.length}/${srcMatCount}${opRev.message ? ` msg=${opRev.message}` : ''}`,
    );
    const clone = await call('POST', `${API}/process-operations/${P1.id}/clone`, { operationNo: 'QA-OP-CLONE-01' }, H);
    opClone = clone.data?.operation?.id ?? null;
    const cloneItemCount = await countItemsOfSteps(clone.data?.steps);
    rec(
      'H2 工序克隆：复制工步/边/检验项/材料，且保留工序名称',
      ok(clone) &&
        clone.data?.operation?.versionStatus === 'DRAFT' &&
        clone.data?.operation?.name === P1.name &&
        (clone.data?.steps?.length ?? 0) > 0 &&
        cloneItemCount === srcItemCount &&
        (clone.data?.materials?.length ?? 0) === srcMatCount,
      `code=${codeOf(clone)} keys=${Object.keys(clone.data ?? {}).join('+')} name=${clone.data?.operation?.name ?? '空'}（源=${P1.name ?? '空'}）steps=${clone.data?.steps?.length} items=${cloneItemCount}/${srcItemCount} materials=${clone.data?.materials?.length}/${srcMatCount}${clone.message ? ` msg=${clone.message}` : ''}`,
    );
    const revDraftOp = await call('POST', `${API}/process-operations/${opClone}/revise`, {}, H);
    const obsDraftOp = await call('POST', `${API}/process-operations/${opClone}/obsolete`, {}, H);
    const structPubOp = await call('PUT', `${API}/process-operations/${P1.id}/structure`, { steps: [], edges: [] }, H);
    rec(
      'H3 负向：DRAFT 工序不可升版/作废；已发布工序改结构被拒（400）',
      codeOf(revDraftOp) === 400 && codeOf(obsDraftOp) === 400 && codeOf(structPubOp) === 400 && /仅编制中/.test(String(structPubOp.message ?? '')),
      `revise=${codeOf(revDraftOp)}；obsolete=${codeOf(obsDraftOp)}；structure=${codeOf(structPubOp)}/${structPubOp.message}`,
    );

    // H4：工序被 BOP 引用时不可作废；先作废 BOP 后可作废工序；新 BOP 引用已作废工序被拒
    const pclone = await call('POST', `${API}/process-operations/${P1.id}/clone`, { operationNo: 'QA-OP-OBS-01' }, H);
    obsOp = pclone.data?.operation?.id ?? null;
    await call('POST', `${API}/process-operations/${obsOp}/publish`, {}, H);
    const pbop = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT' }, H);
    obsBop = pbop.data?.scheme?.id ?? null;
    await call('PUT', `${API}/bop-schemes/${obsBop}/structure`, { nodes: [{ clientKey: 'n1', nodeNo: 'N01', operationId: obsOp }], edges: [] }, H);
    const pubRefBop = await call('POST', `${API}/bop-schemes/${obsBop}/publish`, {}, H);
    const obsBlocked = await call('POST', `${API}/process-operations/${obsOp}/obsolete`, {}, H);
    const obsBopRes = await call('POST', `${API}/bop-schemes/${obsBop}/obsolete`, {}, H);
    const obsRefOp = await call('POST', `${API}/process-operations/${obsOp}/obsolete`, {}, H);
    const newBop = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT' }, H);
    const newBopId = newBop.data?.scheme?.id ?? null;
    const newBopStruct = newBopId
      ? await call('PUT', `${API}/bop-schemes/${newBopId}/structure`, { nodes: [{ clientKey: 'n1', nodeNo: 'N01', operationId: obsOp }], edges: [] }, H)
      : { code: 0 };
    if (newBopId) await cleanupBop(newBopId);
    rec(
      'H4 工序被 BOP 引用不可作废；先作废 BOP 后可作废工序；新 BOP 引用已作废工序被拒',
      ok(pubRefBop) &&
        codeOf(obsBlocked) === 400 &&
        /BOP/.test(String(obsBlocked.message ?? '')) &&
        codeOf(obsBopRes) === 200 &&
        codeOf(obsRefOp) === 200 &&
        codeOf(newBopStruct) === 400 &&
        /已发布/.test(String(newBopStruct.message ?? '')),
      `BOP 发布=${codeOf(pubRefBop)}；作废工序（有引用）=${codeOf(obsBlocked)}/${obsBlocked.message}；作废 BOP=${codeOf(obsBopRes)}；再作废工序=${codeOf(obsRefOp)}；新 BOP 引用=${codeOf(newBopStruct)}/${newBopStruct.message}`,
    );

    // H5：BOP 发布前复核工序状态（模拟结构保存后工序被绕过作废）
    const pclone2 = await call('POST', `${API}/process-operations/${P1.id}/clone`, { operationNo: 'QA-OP-PUB-01' }, H);
    const opPubGuard = pclone2.data?.operation?.id ?? null;
    if (opPubGuard) await call('POST', `${API}/process-operations/${opPubGuard}/publish`, {}, H);
    const gbop = await call('POST', `${API}/bop-schemes`, { productModel: 'A320', repairMethod: 'TROUBLESHOOT' }, H);
    gbopId = gbop.data?.scheme?.id ?? null;
    if (gbopId) await call('PUT', `${API}/bop-schemes/${gbopId}/structure`, { nodes: [{ clientKey: 'n1', nodeNo: 'N01', operationId: opPubGuard }], edges: [] }, H);
    if (opPubGuard) {
      // 绕过 BFF 直接把工序置为 OBSOLETE（模拟历史脏数据/并发），验证发布复核
      await fetch(`${EADAF}/api/v1/data/IPS/process/ProcessOperationUpdate/${opPubGuard}`, {
        method: 'PATCH',
        headers: AH,
        body: JSON.stringify({ id: opPubGuard, body: { versionStatus: 'OBSOLETE' } }),
      });
    }
    const pubGuard = gbopId ? await call('POST', `${API}/bop-schemes/${gbopId}/publish`, {}, H) : { code: 0 };
    if (gbopId) await cleanupBop(gbopId);
    if (opPubGuard) {
      await cleanupOp(opPubGuard);
    }
    rec(
      'H5 BOP 发布前复核：所引用工序已作废时发布被拒（400）',
      codeOf(pubGuard) === 400 && /仅可引用已发布工序/.test(String(pubGuard.message ?? '')),
      `code=${codeOf(pubGuard)} message=${pubGuard.message}`,
    );
  } finally {
    for (const id of [tsBop, obsBop, bopCloneId, g1RevId, gbopId]) if (id) await cleanupBop(id);
    for (const id of [tsDraftOp, obsOp, opV2, opClone]) if (id) await cleanupOp(id);
  }

  // I. 物料标签
  let qaTagId = null;
  let qaMatId = null;
  try {
    const tagCreate = await call('POST', `${API}/material-tags`, { tagCode: 'QA_TMP', tagName: 'QA 测试标签', tagGroup: 'OTHER' }, H);
    qaTagId = tagCreate.data?.id ?? tagCreate.data?.tag?.id ?? (await call('GET', `${API}/material-tags`, null, H)).data?.items?.find((t) => t.tagCode === 'QA_TMP')?.id ?? null;
    const tagPatch = qaTagId ? await call('PATCH', `${API}/material-tags/${qaTagId}`, { tagName: 'QA 测试标签2', enabled: true, sortOrder: 99 }, H) : { code: 0 };
    const tagDup = await call('POST', `${API}/material-tags`, { tagCode: 'ROLE_PART', tagName: 'x', tagGroup: 'ROLE' }, H);
    const allTags = (await call('GET', `${API}/material-tags`, null, H)).data?.items ?? [];
    const rolePartTag = allTags.find((t) => t.tagCode === 'ROLE_PART');
    const tagDelBuiltin = rolePartTag ? await call('DELETE', `${API}/material-tags/${rolePartTag.id}`, undefined, H) : { code: 0 };

    // 自定义标签赋给物料 + 停用标签拦截 + 互斥/必选 ROLE
    const matCreate = await call('POST', `${API}/materials`, {
      materialNo: 'MAT-QA-TAG-01',
      name: 'QA 标签测试物料',
      tagCodes: ['ROLE_PART', 'QA_TMP'],
      seriesId: null,
    }, H);
    qaMatId = matCreate.data?.material?.id ?? null;
    const matDetail = qaMatId ? await call('GET', `${API}/materials/${qaMatId}`, null, H) : { code: 0 };
    const tagsOn = String(matDetail.data?.material?.tagCodes ?? '');
    const disabledTag = allTags.find((t) => t.enabled === false && t.tagCode);
    const disAssign = disabledTag && qaMatId
      ? await call('PATCH', `${API}/materials/${qaMatId}`, { tagCodes: ['ROLE_PART', disabledTag.tagCode] }, H)
      : { code: 0 };
    const exclAssign = qaMatId ? await call('PATCH', `${API}/materials/${qaMatId}`, { tagCodes: ['ROLE_PART', 'ROLE_ROOT'] }, H) : { code: 0 };
    const roleAssign = qaMatId ? await call('PATCH', `${API}/materials/${qaMatId}`, { tagCodes: ['SIZE_SMALL'] }, H) : { code: 0 };
    // 被物料引用的标签不可删除
    const tagDelInUse = qaTagId ? await call('DELETE', `${API}/material-tags/${qaTagId}`, undefined, H) : { code: 0 };
    if (qaMatId) {
      await delRaw('IPS/master/Material', qaMatId);
      qaMatId = null;
    }
    const tagDel = qaTagId ? await call('DELETE', `${API}/material-tags/${qaTagId}`, undefined, H) : { code: 0 };
    qaTagId = null;
    rec(
      'I1 物料标签：新建/修改/删除 + 内置重复/删除保护 + 互斥/必选 ROLE/被引用保护',
      ok(tagCreate) &&
        ok(tagPatch) &&
        codeOf(tagDup) === 400 &&
        codeOf(tagDelBuiltin) === 400 &&
        codeOf(exclAssign) === 400 &&
        codeOf(roleAssign) === 400 &&
        codeOf(tagDelInUse) === 400 &&
        ok(tagDel),
      `create=${codeOf(tagCreate)} patch=${codeOf(tagPatch)} 内置重复=${codeOf(tagDup)} 内置删除=${codeOf(tagDelBuiltin)} 互斥=${codeOf(exclAssign)} 缺ROLE=${codeOf(roleAssign)} 被引用删除=${codeOf(tagDelInUse)} 解除后删除=${codeOf(tagDel)}`,
    );
    rec(
      'I2 自定义标签可赋给物料并持久化；停用标签不可赋给物料（修复）',
      ok(matCreate) &&
        tagsOn.includes('QA_TMP') &&
        (!disabledTag || (codeOf(disAssign) === 400 && /停用/.test(String(disAssign.message ?? '')))),
      `新建=${codeOf(matCreate)} 标签=${tagsOn || '空'}；停用标签=${disabledTag?.tagCode ?? '无'} 赋给结果=${codeOf(disAssign)}${disAssign.message ? `/${disAssign.message}` : ''}`,
    );
  } finally {
    if (qaMatId) await delRaw('IPS/master/Material', qaMatId);
    if (qaTagId) await delRaw('IPS/master/MaterialTag', qaTagId);
  }

  // J. 物料族 & 替代
  let serId = null;
  let ser2Id = null;
  let memMatId = null;
  let subId = null;
  let eq23Id = null;
  try {
    const serCreate = await call('POST', `${API}/material-series`, { seriesCode: 'QA-SER-01', seriesName: 'QA 测试族' }, H);
    const serList = (await call('GET', `${API}/material-series`, null, H)).data?.items ?? [];
    serId = serCreate.data?.id ?? serList.find((s) => s.seriesCode === 'QA-SER-01')?.id ?? null;
    const serPatch = serId ? await call('PATCH', `${API}/material-series/${serId}`, { seriesName: 'QA 测试族2' }, H) : { code: 0 };
    const serDup = await call('POST', `${API}/material-series`, { seriesCode: 'QA-SER-01', seriesName: '重复' }, H);
    const serDel = await call('DELETE', `${API}/material-series/${serId}`, undefined, H);
    if (ok(serDel)) serId = null;
    rec(
      'J1 物料族：新建/修改/重码拒绝/空族可删除（修复）',
      ok(serCreate) && ok(serPatch) && codeOf(serDup) === 400 && ok(serDel),
      `create=${codeOf(serCreate)} patch=${codeOf(serPatch)} 重码=${codeOf(serDup)} delete=${codeOf(serDel)}`,
    );

    const materials = (await call('GET', `${API}/materials?page=1&pageSize=100`, null, H)).data?.items ?? [];
    const M1 = materials.find((m) => m.materialNo === 'MAT-TK-SEAL-2021');
    const M2 = materials.find((m) => m.materialNo === 'MAT-TK-SEAL-2024');
    const M3 = materials.find((m) => m.materialNo === 'MAT-SIM-SEAL');
    // 清理上次中断可能残留的测试替代关系（QA 审批号 / M2⇄M3 等价）
    for (const s of await findRaw('IPS/master/MaterialSubstitution', null, 200)) {
      const pair = new Set([s.fromMaterialId, s.toMaterialId]);
      if (String(s.approvalNo ?? '').startsWith('QA-') || (s.relationType === 'EQUIVALENT' && pair.has(M2.id) && pair.has(M3.id))) {
        await delRaw('IPS/master/MaterialSubstitution', s.id);
      }
    }
    const subCreate = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M1.id, toMaterialId: M2.id, relationType: 'UPGRADE', approvalNo: 'QA-001' }, H);
    subId = subCreate.data?.id ?? subCreate.data?.substitution?.id ?? null;
    // 重复关系：原记录仍启用时再建同 from/to/type 应被拒
    const subDup = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M1.id, toMaterialId: M2.id, relationType: 'UPGRADE', approvalNo: 'QA-001b' }, H);
    const subList = (await call('GET', `${API}/material-substitutions?materialId=${M1.id}`, null, H)).data?.items ?? [];
    const subPatch = subId ? await call('PATCH', `${API}/material-substitutions/${subId}`, { enabled: false }, H) : { code: 0 };
    const subSame = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M1.id, toMaterialId: M1.id, relationType: 'UPGRADE' }, H);
    const subTemp = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M1.id, toMaterialId: M3.id, relationType: 'TEMPORARY' }, H);
    // 等价关系重复/闭环：现有 M1⇄M2 EQUIVALENT，再建 M1→M2 EQUIVALENT 应被拒
    const subEqDup = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M1.id, toMaterialId: M2.id, relationType: 'EQUIVALENT' }, H);
    const beforeEqIds = new Set((await findRaw('IPS/master/MaterialSubstitution', null, 200)).map((s) => s.id));
    const eq23 = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M2.id, toMaterialId: M3.id, relationType: 'EQUIVALENT' }, H);
    const afterEq = await findRaw('IPS/master/MaterialSubstitution', null, 200);
    eq23Id = afterEq.find((s) => !beforeEqIds.has(s.id))?.id ?? null;
    const eq13 = await call('POST', `${API}/material-substitutions`, { fromMaterialId: M1.id, toMaterialId: M3.id, relationType: 'EQUIVALENT' }, H);
    if (eq23Id) {
      await call('DELETE', `${API}/material-substitutions/${eq23Id}`, undefined, H);
      eq23Id = null;
    }
    const subDel = subId ? await call('DELETE', `${API}/material-substitutions/${subId}`, undefined, H) : { code: 0 };
    subId = null;
    rec(
      'J2 物料替代：新建/查询/修改/删除 + 同物料/临时无日期/重复/成环校验',
      ok(subCreate) &&
        subList.some((s) => s.id === (subCreate.data?.id ?? subCreate.data?.substitution?.id)) &&
        ok(subPatch) &&
        codeOf(subSame) === 400 &&
        codeOf(subTemp) === 400 &&
        codeOf(subDup) === 400 &&
        codeOf(subEqDup) === 400 &&
        ok(eq23) &&
        codeOf(eq13) === 400 &&
        ok(subDel),
      `create=${codeOf(subCreate)} dup=${codeOf(subDup)} list=${subList.length} patch=${codeOf(subPatch)} 同物料=${codeOf(subSame)} 临时无日期=${codeOf(subTemp)} 重复等价=${codeOf(subEqDup)} eq23=${codeOf(eq23)} 成环=${codeOf(eq13)} delete=${codeOf(subDel)}`,
    );

    // J3：物料族成员引用保护 + 解除物料族归属（seriesId=null 清空）+ 解除后可删除
    const ser2Create = await call('POST', `${API}/material-series`, { seriesCode: 'QA-SER-02', seriesName: 'QA 族成员测试' }, H);
    ser2Id = ser2Create.data?.id ?? (await call('GET', `${API}/material-series`, null, H)).data?.items?.find((s) => s.seriesCode === 'QA-SER-02')?.id ?? null;
    const memCreate = await call('POST', `${API}/materials`, {
      materialNo: 'MAT-QA-SER-01',
      name: 'QA 族成员物料',
      tagCodes: ['ROLE_PART'],
      seriesId: ser2Id,
    }, H);
    memMatId = memCreate.data?.material?.id ?? null;
    const delInUse = ser2Id ? await call('DELETE', `${API}/material-series/${ser2Id}`, undefined, H) : { code: 0 };
    const clearSeries = memMatId ? await call('PATCH', `${API}/materials/${memMatId}`, { seriesId: null }, H) : { code: 0 };
    const memDetail = memMatId ? await call('GET', `${API}/materials/${memMatId}`, null, H) : { code: 0 };
    const seriesAfterClear = memDetail.data?.material?.seriesId ?? null;
    const delAfterClear = ser2Id ? await call('DELETE', `${API}/material-series/${ser2Id}`, undefined, H) : { code: 0 };
    if (ok(delAfterClear)) ser2Id = null;
    if (memMatId) {
      await delRaw('IPS/master/Material', memMatId);
      memMatId = null;
    }
    rec(
      'J3 物料族：被物料引用不可删；物料可解除归属（seriesId=null 清空）；解除后可删（修复）',
      ok(ser2Create) &&
        ok(memCreate) &&
        codeOf(delInUse) === 400 &&
        /引用/.test(String(delInUse.message ?? '')) &&
        ok(clearSeries) &&
        seriesAfterClear === null &&
        ok(delAfterClear),
      `建族=${codeOf(ser2Create)} 建物料=${codeOf(memCreate)} 引用删除=${codeOf(delInUse)}/${delInUse.message}；清空归属=${codeOf(clearSeries)} 清空后 seriesId=${String(seriesAfterClear)}；解除后删除=${codeOf(delAfterClear)}`,
    );
  } finally {
    if (memMatId) await delRaw('IPS/master/Material', memMatId);
    if (subId) await delRaw('IPS/master/MaterialSubstitution', subId);
    if (eq23Id) await delRaw('IPS/master/MaterialSubstitution', eq23Id);
    if (serId) await delRaw('IPS/master/MaterialSeries', serId);
    if (ser2Id) await delRaw('IPS/master/MaterialSeries', ser2Id);
    // 兜底清理 QA 前缀残留
    for (const s of await findRaw('IPS/master/MaterialSeries', null, 100)) {
      if (String(s.seriesCode ?? '').startsWith('QA-')) await delRaw('IPS/master/MaterialSeries', s.id);
    }
    for (const s of await findRaw('IPS/master/MaterialSubstitution', { approvalNo: 'QA-001' }, 100)) await delRaw('IPS/master/MaterialSubstitution', s.id);
  }

  const failed = checks.filter((c) => !c.passed);
  const summary = { at: new Date().toISOString(), checks, passed: checks.length - failed.length, failed: failed.length };
  fs.mkdirSync(path.dirname(FINAL_FILE), { recursive: true });
  fs.writeFileSync(FINAL_FILE, JSON.stringify(summary, null, 2), 'utf8');
  log(`\n==== 工艺/主数据补测汇总：${checks.length - failed.length}/${checks.length} 通过 ====`);
  for (const f of failed) log(`✗ ${f.name} — ${f.detail}`);
  log(`结果已写入 ${FINAL_FILE}`);
  if (failed.length) process.exitCode = 2;
}

main().catch((e) => {
  console.error('工艺补测失败：', e);
  process.exitCode = 1;
});
