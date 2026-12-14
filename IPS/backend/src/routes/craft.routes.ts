/**
 * 工艺管理编排路由 (/api/ips/*)
 * BOM / 标准工序 / BOP：聚合读、新建、发布/作废/升版/克隆、结构保存。
 */
import { Router } from 'express';
import { z } from 'zod';
import { RepairMethodEnum } from '@fmms/shared/ips';
import { authenticate } from '../middleware/auth.js';
import * as repo from '../eadaf/repositories.js';
import { hasDagCycle } from '../lib/dag.js';
import {
  MAX_REF_DEPTH,
  buildItemNos,
  buildSchemeGraph,
  deriveNodeType,
  expandScheme,
  findLatestPublishedScheme,
  loadMaterialsMap,
  loadSchemesMap,
  refChainDepth,
  resolveSchemeTree,
  toResolvedMaterial,
  validateBomTree,
  validateIncomingNodes,
  wouldCreateRefCycle,
  type BomIssue,
} from '../lib/bomTree.js';
import { invalidateRefIndex, loadTagDict } from '../lib/materialService.js';
import { ok, fail, handleError } from '../lib/response.js';
import { parseOr400 } from '../lib/validate.js';

export const craftRouter = Router();
craftRouter.use(authenticate);

function assertDraft(status: string | undefined): string | null {
  if (status !== 'DRAFT') return '仅编制中版本可修改结构';
  return null;
}

/** EADAF 部分字段拒 null：创建/更新前剔除 */
function omitNullish(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * 工序 operationNo 在 EADAF 上唯一；升版/克隆须换编号。
 * 基码去掉已有 .vN 后缀，从 startVersion 起找第一个未占用的 `{base}.v{n}`。
 */
function operationNoBase(operationNo: string): string {
  return String(operationNo || 'OP')
    .replace(/\.v\d+$/i, '')
    .replace(/@v?\d+$/i, '')
    .replace(/-COPY(-\d+)?$/i, '');
}

async function allocUniqueOperationNo(
  operationNo: string,
  startVersion: number,
): Promise<{ operationNo: string; version: number }> {
  const base = operationNoBase(operationNo);
  let version = Math.max(1, startVersion);
  for (let i = 0; i < 100; i++) {
    const candidate = `${base}.v${version}`;
    const hit = await repo.processOperationRepo.list({ operationNo: candidate });
    if (!hit.items.some((it) => it.operationNo === candidate)) {
      return { operationNo: candidate, version };
    }
    version += 1;
  }
  const fallback = `${base}.v${Date.now()}`;
  return { operationNo: fallback, version: startVersion };
}

async function deleteAll(ids: (string | undefined)[], del: (id: string) => Promise<void>) {
  for (const id of ids) {
    if (id) await del(id);
  }
}

// ─── BOM 方案与结构 ───────────────────────────────────────

/** BOM 聚合读（保留旧形状：方案 + 原始节点，供旧调用方/脚本使用） */
craftRouter.get('/bom-schemes/:id', async (req, res) => {
  try {
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme) return fail(res, 404, 'BOM 方案不存在', null);
    const nodes = await repo.bomSchemeNodeRepo.listAllByScheme(req.params.id);
    return ok(res, { scheme, nodes: nodes.items });
  } catch (e) {
    return handleError(res, e);
  }
});

function parseExpand(raw: unknown): 0 | 1 | 2 | 99 {
  const text = String(raw ?? '1');
  if (text === 'all' || text === '99') return 99;
  const n = parseInt(text, 10);
  if (Number.isNaN(n) || n <= 0) return 0;
  if (n >= 2) return 2;
  return 1;
}

/** 兼容旧形状：把 resolveSchemeTree 的 editable 转成响应（保留字段） */
function editableNodesOf(data: { editable?: unknown[] } | null): unknown[] {
  return data?.editable ?? [];
}

craftRouter.get('/bom-schemes/:id/tree', async (req, res) => {
  try {
    const expand = parseExpand(req.query.expand);
    const data = await resolveSchemeTree(req.params.id, { expand });
    if (!data) return fail(res, 404, 'BOM 方案不存在', null);
    return ok(res, {
      scheme: data.scheme,
      tree: data.nodes,
      nodes: editableNodesOf(data),
      issues: data.issues,
      flat: expand > 0 ? data.flat : [],
    });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/bom-schemes/:id/validate', async (req, res) => {
  try {
    const forPublish = String(req.query.forPublish ?? '0') === '1' || Boolean(req.body?.forPublish);
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    const [materials, schemes, dict] = await Promise.all([
      loadMaterialsMap(),
      loadSchemesMap(),
      loadTagDict(),
    ]);
    const nodesCache = new Map<string, Awaited<ReturnType<typeof repo.bomSchemeNodeRepo.listAllByScheme>>['items']>();
    for (const s of schemes.values()) {
      if (!s.id) continue;
      const r = await repo.bomSchemeNodeRepo.listAllByScheme(s.id);
      nodesCache.set(s.id, r.items);
    }
    const nodes = nodesCache.get(scheme.id) ?? [];
    const graph = buildSchemeGraph(nodesCache);
    const issues = validateBomTree({
      scheme,
      nodes,
      materials,
      schemes,
      nodesByScheme: nodesCache,
      graph,
      dict: new Map(dict.map((t) => [t.tagCode, t])),
      forPublish,
    });
    return ok(res, { issues, issuesSummary: summarizeIssues(issues) });
  } catch (e) {
    return handleError(res, e);
  }
});

function summarizeIssues(issues: BomIssue[]) {
  return {
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length,
  };
}

craftRouter.get('/bom-schemes/:id/flat', async (req, res) => {
  try {
    const data = await resolveSchemeTree(req.params.id, { expand: 1 });
    if (!data) return fail(res, 404, 'BOM 方案不存在', null);
    return ok(res, { scheme: data.scheme, rows: data.flat });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 被引用 / 引用他人 / 是否有新版 */
craftRouter.get('/bom-schemes/:id/impact', async (req, res) => {
  try {
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    const schemes = await loadSchemesMap();
    const all = [...schemes.values()].filter((s) => !!s.id);

    const referencedBy: Array<Record<string, unknown>> = [];
    for (const other of all) {
      if (!other.id || other.id === scheme.id) continue;
      const nodes = await repo.bomSchemeNodeRepo.listAllByScheme(other.id);
      for (const node of nodes.items) {
        if (node.nodeKind !== 'REF' || node.refBomSchemeId !== scheme.id) continue;
        referencedBy.push({
          bomSchemeId: other.id,
          bomNo: other.bomNo ?? null,
          schemeName: other.name ?? null,
          productModel: other.productModel,
          versionStatus: other.versionStatus,
          bomNodeId: node.id,
          itemNo: node.bizNo ?? null,
          materialId: node.materialId ?? null,
        });
      }
    }

    const nodes = await repo.bomSchemeNodeRepo.listAllByScheme(scheme.id);
    const refTargets: Array<Record<string, unknown>> = [];
    for (const node of nodes.items) {
      if (node.nodeKind !== 'REF' || !node.refBomSchemeId) continue;
      const target = schemes.get(node.refBomSchemeId);
      const latest = target
        ? findLatestPublishedScheme(all, target.rootMaterialId, target.id)
        : null;
      refTargets.push({
        bomNodeId: node.id,
        itemNo: node.bizNo ?? null,
        materialId: node.materialId ?? null,
        refBomSchemeId: node.refBomSchemeId,
        refBomNodeId: node.refBomNodeId,
        targetBomNo: target?.bomNo ?? null,
        targetName: target?.name ?? null,
        targetVersion: target?.version ?? null,
        targetStatus: target?.versionStatus ?? null,
        latestSchemeId: latest?.id ?? null,
        latestVersion: latest?.version ?? null,
      });
    }

    return ok(res, { referencedBy, refTargets });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 引用更新到最新版本（按项号或物料匹配目标节点） */
craftRouter.post('/bom-schemes/:id/refs/refresh', async (req, res) => {
  try {
    const body = (req.body ?? {}) as { nodeId?: string; targetSchemeId?: string };
    if (!body.nodeId) return fail(res, 400, '缺少 nodeId', null);
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    const draftErr = assertDraft(scheme.versionStatus);
    if (draftErr) return fail(res, 400, draftErr, null);
    const node = await repo.bomSchemeNodeRepo.get(body.nodeId);
    if (!node?.id) return fail(res, 404, '节点不存在', null);
    if (node.bomSchemeId !== scheme.id) return fail(res, 400, '节点不属于该方案', null);
    if (node.nodeKind !== 'REF' || !node.refBomSchemeId) {
      return fail(res, 400, '该节点不是部件引用', null);
    }
    const schemes = await loadSchemesMap();
    const currentTarget = schemes.get(node.refBomSchemeId);
    if (!currentTarget?.id) return fail(res, 400, '引用的方案不存在', null);

    const all = [...schemes.values()];
    const nextScheme = body.targetSchemeId
      ? schemes.get(body.targetSchemeId)
      : findLatestPublishedScheme(all, currentTarget.rootMaterialId, currentTarget.id);
    if (!nextScheme?.id) return fail(res, 400, '没有可用的更新版本', null);
    if (nextScheme.id === scheme.id) {
      return fail(res, 400, '不能引用本方案内的节点', null);
    }
    if (nextScheme.versionStatus !== 'PUBLISHED') {
      return fail(res, 400, '只能刷新到已发布方案', null);
    }

    const nextNodes = (await repo.bomSchemeNodeRepo.listAllByScheme(nextScheme.id)).items;
    // 目标节点定位（2026-12-14 修复）：优先按「物料一致的非叶节点」匹配，
    // 不再按 bizNo（引用节点项号 1.1 与目标根项号 1 不同，旧逻辑会错绑到 1.1）
    const nonLeaf = nextNodes.filter((n) => nextNodes.some((c) => c.parentId === n.id));
    const rootNode = nextNodes.find((n) => !n.parentId);
    let matched = node.materialId
      ? nonLeaf.find((n) => n.materialId && n.materialId === node.materialId)
      : undefined;
    if (!matched && !node.materialId) matched = rootNode;
    if (!matched) {
      return fail(res, 400, '目标版本中未找到与引用节点物料一致的部件节点（非叶）', null);
    }
    if (!nextNodes.some((c) => c.parentId === matched!.id)) {
      return fail(res, 400, '只能引用目标方案中的非叶节点（部件）', null);
    }

    // 刷新后同样校验引用环与链深
    const nodesCache = new Map<string, Awaited<ReturnType<typeof repo.bomSchemeNodeRepo.listAllByScheme>>['items']>();
    for (const s of schemes.values()) {
      if (!s.id) continue;
      nodesCache.set(s.id, (await repo.bomSchemeNodeRepo.listAllByScheme(s.id)).items);
    }
    const graph = buildGraphWithIncoming(nodesCache, scheme.id, [
      { nodeKind: 'REF', refBomSchemeId: nextScheme.id },
    ]);
    if (wouldCreateRefCycle(graph, scheme.id, nextScheme.id)) {
      return fail(res, 400, '引用关系形成环，请调整引用目标', null);
    }
    if (refChainDepth(graph, scheme.id) > MAX_REF_DEPTH) {
      return fail(res, 400, `引用链深度超过上限 ${MAX_REF_DEPTH}`, null);
    }

    const updated = await repo.bomSchemeNodeRepo.update(node.id, {
      refBomSchemeId: nextScheme.id,
      refBomNodeId: matched.id,
      materialId: matched.materialId ?? node.materialId,
      name: matched.name ?? node.name,
    });
    invalidateRefIndex();
    return ok(res, {
      node: updated,
      from: { schemeId: currentTarget.id, bomNo: currentTarget.bomNo, version: currentTarget.version },
      to: {
        schemeId: nextScheme.id,
        bomNo: nextScheme.bomNo,
        version: nextScheme.version,
        nodeId: matched.id,
        itemNo: matched.bizNo ?? null,
      },
    });
  } catch (e) {
    return handleError(res, e);
  }
});

const CreateBomSchema = z.object({
  productModel: z.string().min(1),
  version: z.number().optional(),
  bomNo: z.string().max(64).nullable().optional(),
  rootMaterialId: z.string().uuid().nullable().optional(),
  name: z.string().max(256).nullable().optional(),
  remark: z.string().nullable().optional(),
});

function sanitizeBomNo(input: string): string {
  return input.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase();
}

async function allocBomNo(base: string): Promise<string> {
  let candidate = sanitizeBomNo(base) || `BOM-${Date.now()}`;
  for (let i = 1; i <= 50; i += 1) {
    const hit = await repo.bomSchemeRepo.getByBomNo(candidate);
    if (!hit) return candidate;
    candidate = `${sanitizeBomNo(base)}-${i + 1}`;
  }
  return `${sanitizeBomNo(base)}-${Date.now()}`;
}

craftRouter.post('/bom-schemes', async (req, res) => {
  try {
    const body = parseOr400(req, res, CreateBomSchema);
    if (!body) return;
    const version = body.version ?? 1;
    const bomNo =
      body.bomNo?.trim() ||
      (await allocBomNo(`BOM-${body.productModel}-${String(version).padStart(3, '0')}`));
    const scheme = await repo.bomSchemeRepo.create(
      omitNullish({
        productModel: body.productModel,
        version,
        versionStatus: 'DRAFT',
        bomNo,
        name: body.name ?? `${body.productModel} BOM V${version}`,
        rootMaterialId: body.rootMaterialId ?? null,
        remark: body.remark ?? null,
      }),
    );
    return ok(res, { scheme });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/bom-schemes/:id/publish', async (req, res) => {
  try {
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    if (scheme.versionStatus !== 'DRAFT') return fail(res, 400, '仅编制中可发布', null);

    const [materials, schemes, dict] = await Promise.all([
      loadMaterialsMap(),
      loadSchemesMap(),
      loadTagDict(),
    ]);
    const nodesCache = new Map<string, Awaited<ReturnType<typeof repo.bomSchemeNodeRepo.listAllByScheme>>['items']>();
    for (const s of schemes.values()) {
      if (!s.id) continue;
      const r = await repo.bomSchemeNodeRepo.listAllByScheme(s.id);
      nodesCache.set(s.id, r.items);
    }
    const nodes = nodesCache.get(scheme.id) ?? [];
    if (nodes.length === 0) return fail(res, 400, 'BOM 结构为空，无法发布', null);

    const root = nodes.find((n) => !n.parentId);
    if (!scheme.rootMaterialId && root?.materialId) {
      await repo.bomSchemeRepo.update(scheme.id, { rootMaterialId: root.materialId });
    }
    const issues = validateBomTree({
      scheme: { ...scheme, rootMaterialId: scheme.rootMaterialId ?? root?.materialId ?? null },
      nodes,
      materials,
      schemes,
      nodesByScheme: nodesCache,
      graph: buildSchemeGraph(nodesCache),
      dict: new Map(dict.map((t) => [t.tagCode, t])),
      forPublish: true,
    });
    const errors = issues.filter((i) => i.level === 'error');
    if (errors.length > 0) {
      return fail(res, 400, `发布校验未通过（${errors.length} 项）：${errors[0].message}`, {
        issues,
      });
    }

    const updated = await repo.bomSchemeRepo.update(scheme.id, { versionStatus: 'PUBLISHED' });
    return ok(res, { scheme: updated, issues });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/bom-schemes/:id/obsolete', async (req, res) => {
  try {
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    if (scheme.versionStatus !== 'PUBLISHED') return fail(res, 400, '仅已发布可作废', null);

    const schemes = await loadSchemesMap();
    const referencedBy: string[] = [];
    for (const other of schemes.values()) {
      if (!other.id || other.id === scheme.id) continue;
      const nodes = await repo.bomSchemeNodeRepo.listAllByScheme(other.id);
      if (nodes.items.some((n) => n.nodeKind === 'REF' && n.refBomSchemeId === scheme.id)) {
        referencedBy.push(other.bomNo || other.name || other.id);
      }
    }
    if (referencedBy.length > 0) {
      return fail(
        res,
        400,
        `该方案被 ${referencedBy.length} 个方案引用，请先解除引用：${referencedBy.join(', ')}`,
        null,
      );
    }
    // 下游 BOP 引用检查：仍被非作废 BOP 方案关联时不允许作废
    const bopRefs = (
      await repo.bopSchemeRepo.listAll().catch(() => ({
        items: [] as Array<{ bomSchemeId?: string; name?: string; versionStatus?: string }>,
      }))
    ).items
      .filter((b) => b.bomSchemeId === scheme.id && b.versionStatus !== 'OBSOLETE')
      .map((b) => `${b.name ?? b.bomSchemeId}${b.versionStatus ? `（${b.versionStatus}）` : ''}`);
    if (bopRefs.length > 0) {
      return fail(
        res,
        400,
        `该方案被 ${bopRefs.length} 个 BOP 方案引用，请先调整或作废 BOP：${bopRefs.slice(0, 6).join('、')}`,
        null,
      );
    }

    const updated = await repo.bomSchemeRepo.update(scheme.id, { versionStatus: 'OBSOLETE' });
    return ok(res, { scheme: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

async function copyBomNodes(fromSchemeId: string, toSchemeId: string) {
  const nodes = await repo.bomSchemeNodeRepo.listAllByScheme(fromSchemeId);
  const idMap = new Map<string, string>();
  // 先按无 parent → 有 parent 顺序创建；多轮直到全部创建
  const pending = [...nodes.items];
  let guard = pending.length + 2;
  while (pending.length && guard-- > 0) {
    const next: typeof pending = [];
    for (const n of pending) {
      if (n.parentId && !idMap.has(n.parentId) && nodes.items.some((x) => x.id === n.parentId)) {
        next.push(n);
        continue;
      }
      const created = await repo.bomSchemeNodeRepo.create(
        omitNullish({
          bomSchemeId: toSchemeId,
          materialId: n.materialId ?? null,
          nodeType: n.nodeType,
          nodeKind: n.nodeKind ?? null,
          quantity: n.quantity ?? 1,
          unit: n.unit ?? null,
          sortOrder: n.sortOrder ?? 0,
          sourceManufacturer: n.sourceManufacturer ?? null,
          refBomSchemeId: n.refBomSchemeId ?? null,
          refBomNodeId: n.refBomNodeId ?? null,
          bizNo: n.bizNo ?? null,
          name: n.name ?? null,
          remark: n.remark ?? null,
          parentId: n.parentId ? (idMap.get(n.parentId) ?? null) : null,
        }),
      );
      if (n.id && created.id) idMap.set(n.id, created.id);
    }
    if (next.length === pending.length) {
      // 无法推进：剩余节点强制挂根
      for (const n of next) {
        const created = await repo.bomSchemeNodeRepo.create(
          omitNullish({
            bomSchemeId: toSchemeId,
            materialId: n.materialId ?? null,
            nodeType: n.nodeType,
            nodeKind: n.nodeKind ?? null,
            quantity: n.quantity ?? 1,
            unit: n.unit ?? null,
            sortOrder: n.sortOrder ?? 0,
            refBomSchemeId: n.refBomSchemeId ?? null,
            refBomNodeId: n.refBomNodeId ?? null,
            parentId: null,
          }),
        );
        if (n.id && created.id) idMap.set(n.id, created.id);
      }
      break;
    }
    pending.length = 0;
    pending.push(...next);
  }
}

craftRouter.post('/bom-schemes/:id/revise', async (req, res) => {
  try {
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    if (scheme.versionStatus !== 'PUBLISHED') return fail(res, 400, '仅已发布可升版', null);
    const nextVersion = (Number(scheme.version) || 1) + 1;
    const draft = await repo.bomSchemeRepo.create(
      omitNullish({
        productModel: scheme.productModel,
        version: nextVersion,
        versionStatus: 'DRAFT',
        bomNo: scheme.bomNo ?? null,
        rootMaterialId: scheme.rootMaterialId ?? null,
        name: scheme.name ?? null,
        remark: scheme.remark ?? null,
      }),
    );
    if (!draft.id) return fail(res, 500, '升版创建失败', null);
    await copyBomNodes(scheme.id, draft.id);
    const data = await resolveSchemeTree(draft.id, { expand: 1 });
    return ok(res, { scheme: draft, nodes: data?.nodes ?? [], issues: data?.issues ?? [] });
  } catch (e) {
    return handleError(res, e);
  }
});

const CloneBomSchema = z.object({
  productModel: z.string().min(1).optional(),
  bomNo: z.string().max(64).optional(),
  name: z.string().max(256).optional(),
});

craftRouter.post('/bom-schemes/:id/clone', async (req, res) => {
  try {
    const body = parseOr400(req, res, CloneBomSchema);
    if (!body) return;
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    const productModel = body.productModel ?? scheme.productModel;
    const bomNo = body.bomNo?.trim() || (await allocBomNo(`${scheme.bomNo || `BOM-${productModel}`}-C`));
    const draft = await repo.bomSchemeRepo.create(
      omitNullish({
        productModel,
        version: 1,
        versionStatus: 'DRAFT',
        bomNo,
        rootMaterialId: scheme.rootMaterialId ?? null,
        name: body.name ?? `${scheme.name ?? productModel}（副本）`,
        remark: scheme.remark ?? null,
      }),
    );
    if (!draft.id) return fail(res, 500, '克隆创建失败', null);
    await copyBomNodes(scheme.id, draft.id);
    const data = await resolveSchemeTree(draft.id, { expand: 1 });
    return ok(res, { scheme: draft, nodes: data?.nodes ?? [], issues: data?.issues ?? [] });
  } catch (e) {
    return handleError(res, e);
  }
});

const BomTreeNodeSchema = z.object({
  /** 前端本地 key；已存在节点传 id */
  clientKey: z.string().min(1),
  /** 已落库节点 id（有则 update，无则 create） */
  id: z.string().optional(),
  parentClientKey: z.string().nullable().optional(),
  nodeKind: z.enum(['PART', 'ASSEMBLY', 'REF']).optional(),
  materialId: z.string().nullable().optional(),
  refBomSchemeId: z.string().nullable().optional(),
  refBomNodeId: z.string().nullable().optional(),
  quantity: z.union([z.string(), z.number()]).optional(),
  unit: z.string().nullable().optional(),
  sortOrder: z.number().optional(),
  sourceManufacturer: z.string().nullable().optional(),
  remark: z.string().nullable().optional(),
});

const BomTreeSchema = z.object({
  nodes: z.array(BomTreeNodeSchema),
});

/** 用「其它方案 + 本次提交」重建引用图（排除本方案旧边） */
function buildGraphWithIncoming(
  nodesCache: Map<string, Awaited<ReturnType<typeof repo.bomSchemeNodeRepo.listAllByScheme>>['items']>,
  selfSchemeId: string,
  incoming: Array<{ nodeKind?: string; refBomSchemeId?: string | null }>,
): ReturnType<typeof buildSchemeGraph> {
  const edges = new Map<string, Set<string>>();
  const nodeRefs = new Map<string, { schemeId: string; nodeId: string }>();
  for (const [schemeId, nodes] of nodesCache) {
    if (schemeId === selfSchemeId) continue;
    for (const node of nodes) {
      if (node.nodeKind !== 'REF' || !node.refBomSchemeId || !node.refBomNodeId) continue;
      const set = edges.get(schemeId) ?? new Set<string>();
      set.add(node.refBomSchemeId);
      edges.set(schemeId, set);
      if (node.id) nodeRefs.set(node.id, { schemeId: node.refBomSchemeId, nodeId: node.refBomNodeId });
    }
  }
  for (const node of incoming) {
    if (node.nodeKind !== 'REF' || !node.refBomSchemeId) continue;
    const set = edges.get(selfSchemeId) ?? new Set<string>();
    set.add(node.refBomSchemeId);
    edges.set(selfSchemeId, set);
  }
  return { edges, nodeRefs };
}

craftRouter.put('/bom-schemes/:id/tree', async (req, res) => {
  try {
    const body = parseOr400(req, res, BomTreeSchema);
    if (!body) return;
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    const err = assertDraft(scheme.versionStatus);
    if (err) return fail(res, 400, err, null);

    const incoming = body.nodes;
    const localIssues = validateIncomingNodes(incoming);
    if (localIssues.some((i) => i.level === 'error')) {
      return fail(res, 400, localIssues.find((i) => i.level === 'error')!.message, {
        issues: localIssues,
      });
    }

    const [materials, schemes, dict] = await Promise.all([
      loadMaterialsMap(),
      loadSchemesMap(),
      loadTagDict(),
    ]);
    const nodesCache = new Map<string, Awaited<ReturnType<typeof repo.bomSchemeNodeRepo.listAllByScheme>>['items']>();
    for (const s of schemes.values()) {
      if (!s.id) continue;
      const r = await repo.bomSchemeNodeRepo.listAllByScheme(s.id);
      nodesCache.set(s.id, r.items);
    }
    const tagMap = new Map(dict.map((t) => [t.tagCode, t]));

    // REF 目标校验（存在、非叶、非本方案、无环、深度）
    const graph = buildGraphWithIncoming(nodesCache, scheme.id, incoming);
    for (const node of incoming) {
      if (node.nodeKind !== 'REF') continue;
      const targetSchemeId = node.refBomSchemeId;
      const targetNodeId = node.refBomNodeId;
      if (!targetSchemeId || !targetNodeId) {
        return fail(res, 400, '引用部件必须指定目标方案与目标节点', null);
      }
      if (targetSchemeId === scheme.id) {
        return fail(res, 400, '不能引用本方案内的节点', null);
      }
      const targetScheme = schemes.get(targetSchemeId);
      if (!targetScheme) return fail(res, 400, '引用的方案不存在', null);
      const targetNodes = nodesCache.get(targetSchemeId) ?? [];
      const target = targetNodes.find((n) => n.id === targetNodeId);
      if (!target) return fail(res, 400, '引用的节点在目标方案中不存在', null);
      if (!targetNodes.some((n) => n.parentId === target.id)) {
        return fail(res, 400, '只能引用目标方案中的非叶节点（部件）', null);
      }
      if (wouldCreateRefCycle(graph, scheme.id, targetSchemeId)) {
        return fail(res, 400, '引用关系形成环，请调整引用目标', null);
      }
      if (refChainDepth(graph, scheme.id) > MAX_REF_DEPTH) {
        return fail(res, 400, `引用链深度超过上限 ${MAX_REF_DEPTH}`, null);
      }
    }

    const existing = nodesCache.get(scheme.id) ?? [];
    const existingById = new Map(existing.filter((n) => n.id).map((n) => [n.id as string, n]));
    const keepIds = new Set<string>();

    // 1) 更新既有 / 新建
    const idByClientKey = new Map<string, string>();
    const incomingParentKeys = new Set(incoming.map((n) => n.parentClientKey).filter(Boolean));
    for (const node of incoming) {
      const targetSchemeId = node.nodeKind === 'REF' ? node.refBomSchemeId ?? null : null;
      const targetNodeId = node.nodeKind === 'REF' ? node.refBomNodeId ?? null : null;
      const targetMaterialId =
        node.nodeKind === 'REF' && targetSchemeId && targetNodeId
          ? (nodesCache.get(targetSchemeId) ?? []).find((n) => n.id === targetNodeId)?.materialId ?? null
          : null;
      const materialId = node.nodeKind === 'REF' ? targetMaterialId ?? node.materialId ?? null : node.materialId ?? null;
      const material = materialId ? materials.get(materialId) : undefined;
      // 有子件的节点统一按「部件」落库（避免保存后刷新种类跳变 / 误导性 PART_UNDER_ROOT）
      const rawKind = node.nodeKind ?? 'PART';
      const nodeKind = rawKind === 'PART' && incomingParentKeys.has(node.clientKey) ? 'ASSEMBLY' : rawKind;
      const payload = omitNullish({
        materialId: materialId ?? null,
        nodeKind,
        quantity: node.quantity ?? 1,
        unit: node.unit ?? material?.unit ?? '件',
        sortOrder: node.sortOrder ?? 0,
        sourceManufacturer: node.sourceManufacturer ?? null,
        refBomSchemeId: targetSchemeId,
        refBomNodeId: targetNodeId,
        remark: node.remark ?? null,
        nodeType: deriveNodeType(nodeKind, material),
        name: material?.name ?? null,
      });

      const currentId = node.id && existingById.has(node.id) ? node.id : undefined;
      if (currentId) {
        await repo.bomSchemeNodeRepo.update(currentId, payload);
        idByClientKey.set(node.clientKey, currentId);
        keepIds.add(currentId);
      } else {
        const created = await repo.bomSchemeNodeRepo.create(
          omitNullish({ ...payload, bomSchemeId: scheme.id }),
        );
        if (created.id) {
          idByClientKey.set(node.clientKey, created.id);
          keepIds.add(created.id);
        }
      }
    }

    // 2) 父节点（可能引用了新建节点）
    //    注意：EADAF Gateway 不接受 null，根节点本身无需清空 parentId，故 parentId 为空时跳过
    for (const node of incoming) {
      const id = idByClientKey.get(node.clientKey);
      if (!id) continue;
      const parentId = node.parentClientKey ? idByClientKey.get(node.parentClientKey) ?? null : null;
      if (parentId) await repo.bomSchemeNodeRepo.update(id, { parentId });
    }

    // 3) 删除未保留节点
    for (const node of existing) {
      if (!node.id || keepIds.has(node.id)) continue;
      await repo.bomSchemeNodeRepo.delete(node.id);
    }

    // 4) 重算项号
    const fresh = (await repo.bomSchemeNodeRepo.listAllByScheme(scheme.id)).items;
    const itemNos = buildItemNos(fresh);
    for (const node of fresh) {
      const itemNo = node.id ? itemNos.get(node.id) : undefined;
      if (itemNo && itemNo !== node.bizNo) {
        await repo.bomSchemeNodeRepo.update(node.id!, { bizNo: itemNo });
      }
    }

    // 5) 根物料 = 方案适用主体（缺失时补）
    const refreshed = (await repo.bomSchemeNodeRepo.listAllByScheme(scheme.id)).items;
    const root = refreshed.find((n) => !n.parentId);
    if (root?.materialId && root.materialId !== scheme.rootMaterialId) {
      await repo.bomSchemeRepo.update(scheme.id, { rootMaterialId: root.materialId });
    }

    invalidateRefIndex();
    const data = await resolveSchemeTree(scheme.id, {
      expand: 1,
      materials,
      schemes,
      nodesCache,
      dict: tagMap,
    });
    return ok(res, {
      scheme: data?.scheme ?? scheme,
      tree: data?.nodes ?? [],
      nodes: data?.editable ?? [],
      issues: data?.issues ?? [],
      flat: data?.flat ?? [],
    });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 把子树提升为独立部件方案，原节点改为 REF（演进路径） */
craftRouter.post('/bom-schemes/:id/promote-node', async (req, res) => {
  try {
    const body = (req.body ?? {}) as { nodeId?: string; bomNo?: string; name?: string };
    if (!body.nodeId) return fail(res, 400, '缺少 nodeId', null);
    const scheme = await repo.bomSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOM 方案不存在', null);
    const err = assertDraft(scheme.versionStatus);
    if (err) return fail(res, 400, err, null);

    const nodes = (await repo.bomSchemeNodeRepo.listAllByScheme(scheme.id)).items;
    const node = nodes.find((n) => n.id === body.nodeId);
    if (!node?.id) return fail(res, 404, '节点不存在', null);
    if (node.nodeKind === 'REF') return fail(res, 400, '该节点已是部件引用', null);
    const children = nodes.filter((n) => n.parentId === node.id);
    if (children.length === 0) return fail(res, 400, '该节点没有子件，无需提升为部件方案', null);
    // 整棵子树（含深层孙节点）：提升后需全部从原方案移除，否则孙节点会变成孤儿（PARENT_MISSING）
    const descendants: typeof nodes = [];
    const collectDescendants = (parentId: string) => {
      for (const child of nodes.filter((n) => n.parentId === parentId)) {
        descendants.push(child);
        if (child.id) collectDescendants(child.id);
      }
    };
    collectDescendants(String(node.id));

    const bomNo = body.bomNo?.trim() || (await allocBomNo(`BOM-${node.materialId ? 'SUB' : 'PART'}-${Date.now()}`));
    const subScheme = await repo.bomSchemeRepo.create(
      omitNullish({
        productModel: scheme.productModel,
        version: 1,
        versionStatus: 'DRAFT',
        bomNo,
        rootMaterialId: node.materialId ?? null,
        name: body.name ?? `${node.name ?? '部件'} BOM`,
        remark: `由 ${scheme.bomNo ?? scheme.id} 节点 ${node.bizNo ?? node.id} 提升`,
      }),
    );
    if (!subScheme.id) return fail(res, 500, '创建部件方案失败', null);

    // 复制子树（含根节点）；不复制原项号 bizNo，由新方案重新编号（根 1、子 1.1…）
    const createNode = async (
      source: Awaited<ReturnType<typeof repo.bomSchemeNodeRepo.listAllByScheme>>['items'][number],
      parentId: string | null,
    ): Promise<string | undefined> => {
      const created = await repo.bomSchemeNodeRepo.create(
        omitNullish({
          bomSchemeId: subScheme.id,
          materialId: source.materialId ?? null,
          nodeKind: source.nodeKind ?? null,
          nodeType: source.nodeType,
          quantity: source.quantity ?? 1,
          unit: source.unit ?? null,
          sortOrder: source.sortOrder ?? 0,
          sourceManufacturer: source.sourceManufacturer ?? null,
          refBomSchemeId: source.refBomSchemeId ?? null,
          refBomNodeId: source.refBomNodeId ?? null,
          name: source.name ?? null,
          remark: source.remark ?? null,
          parentId,
        }),
      );
      if (!created.id) return undefined;
      for (const child of nodes.filter((n) => n.parentId === source.id)) {
        await createNode(child, created.id);
      }
      return created.id;
    };
    const newRootId = await createNode(node, null);
    if (!newRootId) return fail(res, 500, '复制子树失败', null);

    // 原节点改 REF，删除整棵子树（含深层孙节点）
    await repo.bomSchemeNodeRepo.update(node.id, {
      nodeKind: 'REF',
      refBomSchemeId: subScheme.id,
      refBomNodeId: newRootId,
      nodeType: 'MAJOR_ASSEMBLY',
    });
    for (const child of descendants) {
      if (child.id) await repo.bomSchemeNodeRepo.delete(child.id);
    }

    // 重算两方案项号（原方案根仍为 1；新方案根 1、子 1.1…）
    const syncItemNos = async (schemeId: string) => {
      const fresh = (await repo.bomSchemeNodeRepo.listAllByScheme(schemeId)).items;
      const itemNos = buildItemNos(fresh);
      for (const item of fresh) {
        const itemNo = item.id ? itemNos.get(item.id) : undefined;
        if (item.id && itemNo && itemNo !== item.bizNo) {
          await repo.bomSchemeNodeRepo.update(item.id, { bizNo: itemNo });
        }
      }
    };
    await syncItemNos(subScheme.id);
    await syncItemNos(scheme.id);

    invalidateRefIndex();
    const data = await resolveSchemeTree(scheme.id, { expand: 1 });
    return ok(res, { scheme: data?.scheme ?? scheme, promoted: subScheme, nodes: data?.editable ?? [] });
  } catch (e) {
    return handleError(res, e);
  }
});

// ─── 工序 ───────────────────────────────────────────────

/** 工序 → 关联 BOM 展开表（materialId → 首次出现的项号/路径）；无 BOM 关联时返回空表 */
async function resolveBomPathMap(
  operationId: string,
): Promise<{ map: Map<string, { itemNo: string; path: string }>; hasBom: boolean }> {
  const map = new Map<string, { itemNo: string; path: string }>();
  try {
    const nodes = (await repo.bopOperationNodeRepo.listByOperation(operationId)).items;
    const schemeIds = [...new Set(nodes.map((n) => n.bopSchemeId).filter(Boolean))];
    if (schemeIds.length === 0) return { map, hasBom: false };
    const schemes = await loadSchemesMap();
    for (const bopId of schemeIds) {
      const bop = await repo.bopSchemeRepo.get(bopId);
      const bomSchemeId = bop?.bomSchemeId;
      if (!bomSchemeId) continue;
      const rows = await expandScheme(bomSchemeId, { schemes });
      for (const row of rows) {
        if (!row.materialId || map.has(row.materialId)) continue;
        map.set(row.materialId, { itemNo: row.itemNo, path: row.path });
      }
    }
    return { map, hasBom: map.size > 0 };
  } catch {
    return { map, hasBom: false };
  }
}

async function loadOperationBundle(id: string) {
  const operation = await repo.processOperationRepo.get(id);
  if (!operation?.id) return null;
  const stepsRes = await repo.processStepRepo.listByOperation(operation.id);
  const steps = stepsRes.items;
  const stepIds = steps.map((s) => s.id!).filter(Boolean);
  const stepEdges = await repo.processStepEdgeRepo.listByFromSteps(stepIds);
  const materials = await repo.processOperationMaterialRepo.listByOperation(operation.id);

  // 物料挂载：补充物料主数据、标签、BOM 位置（只读展示）
  const [materialMap, tags] = await Promise.all([loadMaterialsMap(), loadTagDict()]);
  const dict = new Map(tags.map((t) => [t.tagCode, t]));
  const { map: bomPaths, hasBom } = await resolveBomPathMap(operation.id);
  const enriched = materials.items.map((item) => {
    const material = item.materialId ? materialMap.get(item.materialId) : undefined;
    const hit = item.materialId ? bomPaths.get(item.materialId) : undefined;
    return {
      ...item,
      material: toResolvedMaterial(material, dict),
      unit: item.unit ?? material?.unit ?? null,
      tags: toResolvedMaterial(material, dict)?.tags ?? [],
      bomItemNo: hit?.itemNo ?? null,
      bomPath: hit?.path ?? null,
      matchState: !hasBom ? 'BOM_UNKNOWN' : hit ? 'MATCHED' : 'NOT_IN_BOM',
    };
  });

  // BOP 引用：页面要显示方案名称/机型/修理方式/版本/状态，而不是一串 id
  const bopNodes = await repo.bopOperationNodeRepo
    .listByOperation(operation.id)
    .catch(() => ({ items: [] as Array<{ bopSchemeId?: string; nodeNo?: string }> }));
  const bopSchemeIds = [...new Set(bopNodes.items.map((n) => n.bopSchemeId).filter(Boolean))] as string[];
  const bopRefs: Array<Record<string, unknown>> = [];
  for (const schemeId of bopSchemeIds) {
    const scheme = await repo.bopSchemeRepo.get(schemeId).catch(() => null);
    if (!scheme?.id) continue;
    bopRefs.push({
      bopSchemeId: scheme.id,
      name: scheme.name ?? null,
      productModel: scheme.productModel ?? null,
      repairMethod: scheme.repairMethod ?? null,
      version: scheme.version ?? 1,
      versionStatus: scheme.versionStatus ?? null,
      nodeNos: bopNodes.items
        .filter((n) => n.bopSchemeId === scheme.id && n.nodeNo)
        .map((n) => n.nodeNo),
    });
  }

  return { operation, steps, stepEdges, materials: enriched, bopRefs };
}

// 覆盖/增强：由 craftRouter 与 opRouter 并存时，先注册的生效——app 中 craft 挂在 op 前
craftRouter.get('/process-operations/:id', async (req, res) => {
  try {
    const data = await loadOperationBundle(req.params.id);
    if (!data) return fail(res, 404, '工序不存在', null);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});

const CreateOpSchema = z.object({
  operationNo: z.string().min(1),
  name: z.string().max(128).nullable().optional(),
  category: z.string().optional(),
  standardHours: z.union([z.string(), z.number()]).optional(),
  prepareHours: z.union([z.string(), z.number()]).nullable().optional(),
  assistHours: z.union([z.string(), z.number()]).nullable().optional(),
  kitRequired: z.boolean().optional(),
  defaultWorkstationId: z.string().nullable().optional(),
});

craftRouter.post('/process-operations', async (req, res) => {
  try {
    const body = parseOr400(req, res, CreateOpSchema);
    if (!body) return;
    const operation = await repo.processOperationRepo.create(
      omitNullish({
        ...body,
        // category 在 EADAF 模型中 NOT NULL 且无库默认值：必须显式给值
        category: body.category ?? 'ROUTINE',
        version: 1,
        versionStatus: 'DRAFT',
        kitRequired: body.kitRequired ?? false,
      }),
    );
    return ok(res, { operation });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/process-operations/:id/publish', async (req, res) => {
  try {
    const op = await repo.processOperationRepo.get(req.params.id);
    if (!op?.id) return fail(res, 404, '工序不存在', null);
    if (op.versionStatus !== 'DRAFT') return fail(res, 400, '仅编制中可发布', null);
    if (op.standardHours == null || op.standardHours === '') {
      return fail(res, 400, '发布前须填写标准工时', null);
    }
    // 目标工位未指定时自动补一个启用中的工位，避免 seed/UI 建的工序永远发布不了
    let defaultWorkstationId = op.defaultWorkstationId ?? null;
    if (!defaultWorkstationId) {
      const workstations = await repo.workstationRepo.list();
      const candidate = workstations.items.find((ws) => ws.enabled !== false && ws.id);
      if (!candidate?.id) {
        return fail(res, 400, '发布前须指定目标工位（当前没有启用中的工位可自动指定）', null);
      }
      defaultWorkstationId = candidate.id;
    }
    const updated = await repo.processOperationRepo.update(op.id, {
      versionStatus: 'PUBLISHED',
      defaultWorkstationId,
    });
    return ok(res, { operation: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/process-operations/:id/obsolete', async (req, res) => {
  try {
    const op = await repo.processOperationRepo.get(req.params.id);
    if (!op?.id) return fail(res, 404, '工序不存在', null);
    if (op.versionStatus !== 'PUBLISHED') return fail(res, 400, '仅已发布可作废', null);
    // 引用检查：仍被非作废 BOP 方案节点引用时不允许作废
    const nodeRefs = await repo.bopOperationNodeRepo.listByOperation(op.id).catch(() => ({ items: [] as Array<{ bopSchemeId?: string }> }));
    const bopIds = [...new Set(nodeRefs.items.map((n) => n.bopSchemeId).filter(Boolean))] as string[];
    const blocking: string[] = [];
    for (const bopId of bopIds) {
      const bop = await repo.bopSchemeRepo.get(bopId).catch(() => null);
      if (bop && bop.versionStatus !== 'OBSOLETE') {
        blocking.push(`${bop.name ?? bopId}${bop.versionStatus ? `（${bop.versionStatus}）` : ''}`);
      }
    }
    if (blocking.length > 0) {
      return fail(
        res,
        400,
        `该工序被 ${blocking.length} 个 BOP 方案引用，请先调整方案或作废 BOP：${blocking.slice(0, 6).join('、')}`,
        null,
      );
    }
    const updated = await repo.processOperationRepo.update(op.id, { versionStatus: 'OBSOLETE' });
    return ok(res, { operation: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

async function copyOperationChildren(fromId: string, toId: string) {
  const stepsRes = await repo.processStepRepo.listByOperation(fromId);
  const stepMap = new Map<string, string>();
  for (const s of stepsRes.items) {
    const created = await repo.processStepRepo.create(
      omitNullish({
        operationId: toId,
        stepNo: s.stepNo,
        sortOrder: s.sortOrder ?? 0,
        isInspectionPoint: s.isInspectionPoint ?? false,
        isMandatoryInspection: s.isMandatoryInspection ?? false,
        inspectionSpec: s.inspectionSpec,
        standardHours: s.standardHours,
        name: s.name,
        remark: s.remark,
      }),
    );
    if (s.id && created.id) stepMap.set(s.id, created.id);
    if (s.id && created.id) {
      // 克隆/升版时连同检测项一起复制，否则新版本工步没有检测项（质检链路断）
      const items = await repo.inspectionItemRepo.listByProcessStep(s.id);
      for (const item of items.items) {
        // EADAF InspectionItem.name 为必填；IPS shared 类型暂未声明 name，兼容读取
        const rawItem = item as unknown as { name?: string | null; remark?: string | null };
        await repo.inspectionItemRepo.create(
          omitNullish({
            processStepId: created.id,
            name: rawItem.name ?? item.itemCode ?? `${s.name ?? s.stepNo}检验项`,
            bizNo: item.bizNo,
            remark: rawItem.remark,
            inspectionType: item.inspectionType,
            sortOrder: item.sortOrder,
            nominalValue: item.nominalValue,
            upperTolerance: item.upperTolerance,
            lowerTolerance: item.lowerTolerance,
            unit: item.unit,
            itemCode: item.itemCode,
            partCode: item.partCode,
            wbsNodeId: item.wbsNodeId,
            measureToolCode: item.measureToolCode,
            requirePhoto: item.requirePhoto,
            inspectionMethod: item.inspectionMethod,
            qualityCriteria: item.qualityCriteria,
          }),
        );
      }
    }
  }
  const edges = await repo.processStepEdgeRepo.listByFromSteps([...stepMap.keys()]);
  for (const e of edges) {
    const from = stepMap.get(e.fromStepId);
    const to = stepMap.get(e.toStepId);
    if (!from || !to) continue;
    await repo.processStepEdgeRepo.create({
      fromStepId: from,
      toStepId: to,
      edgeType: e.edgeType || 'NORMAL',
    });
  }
  const mats = await repo.processOperationMaterialRepo.listByOperation(fromId);
  for (const m of mats.items) {
    await repo.processOperationMaterialRepo.create(
      omitNullish({
        operationId: toId,
        materialId: m.materialId,
        quantity: m.quantity ?? 1,
        // 协作性由物料标签定义，不再复制 isCollaboration
        kitCheck: m.kitCheck ?? false,
        unit: m.unit ?? null,
      }),
    );
  }
}

craftRouter.post('/process-operations/:id/revise', async (req, res) => {
  try {
    const op = await repo.processOperationRepo.get(req.params.id);
    if (!op?.id) return fail(res, 404, '工序不存在', null);
    if (op.versionStatus !== 'PUBLISHED') return fail(res, 400, '仅已发布可升版', null);
    const allocated = await allocUniqueOperationNo(
      op.operationNo,
      (Number(op.version) || 1) + 1,
    );
    const draft = await repo.processOperationRepo.create(
      omitNullish({
        operationNo: allocated.operationNo,
        version: allocated.version,
        versionStatus: 'DRAFT',
        category: op.category ?? 'ROUTINE',
        name: op.name,
        remark: op.remark,
        standardHours: op.standardHours,
        prepareHours: op.prepareHours,
        assistHours: op.assistHours,
        kitRequired: op.kitRequired ?? false,
        defaultWorkstationId: op.defaultWorkstationId,
      }),
    );
    if (!draft.id) return fail(res, 500, '升版失败', null);
    await copyOperationChildren(op.id, draft.id);
    const data = await loadOperationBundle(draft.id);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/process-operations/:id/clone', async (req, res) => {
  try {
    const op = await repo.processOperationRepo.get(req.params.id);
    if (!op?.id) return fail(res, 404, '工序不存在', null);
    const body = (req.body ?? {}) as { operationNo?: string };
    let operationNo = body.operationNo;
    let version = 1;
    if (!operationNo) {
      const allocated = await allocUniqueOperationNo(op.operationNo, 1);
      operationNo = `${allocated.operationNo}-COPY`;
      // COPY 后缀仍可能撞号：再探测一次
      const hit = await repo.processOperationRepo.list({ operationNo });
      if (hit.items.some((it) => it.operationNo === operationNo)) {
        operationNo = `${allocated.operationNo}-COPY-${Date.now()}`;
      }
      version = allocated.version;
    }
    const draft = await repo.processOperationRepo.create(
      omitNullish({
        operationNo,
        name: op.name,
        version,
        versionStatus: 'DRAFT',
        category: op.category ?? 'ROUTINE',
        standardHours: op.standardHours,
        prepareHours: op.prepareHours,
        assistHours: op.assistHours,
        kitRequired: op.kitRequired ?? false,
        defaultWorkstationId: op.defaultWorkstationId,
      }),
    );
    if (!draft.id) return fail(res, 500, '克隆失败', null);
    await copyOperationChildren(op.id, draft.id);
    const data = await loadOperationBundle(draft.id);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});

const OpStructureSchema = z.object({
  operation: z
    .object({
      name: z.string().max(128).nullable().optional(),
      category: z.string().optional(),
      standardHours: z.union([z.string(), z.number()]).nullable().optional(),
      prepareHours: z.union([z.string(), z.number()]).nullable().optional(),
      assistHours: z.union([z.string(), z.number()]).nullable().optional(),
      kitRequired: z.boolean().optional(),
      defaultWorkstationId: z.string().nullable().optional(),
    })
    .optional(),
  steps: z.array(
    z.object({
      /** 已落库工步 id；有则 update，无则 create */
      id: z.string().optional(),
      clientKey: z.string().min(1),
      stepNo: z.string().min(1),
      name: z.string().nullable().optional(),
      remark: z.string().nullable().optional(),
      sortOrder: z.number().optional(),
      isInspectionPoint: z.boolean().optional(),
      isMandatoryInspection: z.boolean().optional(),
      inspectionSpec: z.string().nullable().optional(),
      standardHours: z.union([z.string(), z.number()]).nullable().optional(),
    }),
  ),
  edges: z.array(
    z.object({
      fromClientKey: z.string().min(1),
      toClientKey: z.string().min(1),
      edgeType: z.string().default('NORMAL'),
    }),
  ),
  materials: z
    .array(
      z.object({
        materialId: z.string().min(1),
        quantity: z.union([z.string(), z.number()]).optional(),
        kitCheck: z.boolean().optional(),
        unit: z.string().max(16).nullable().optional(),
      }),
    )
    .optional(),
});

craftRouter.put('/process-operations/:id/structure', async (req, res) => {
  try {
    const body = parseOr400(req, res, OpStructureSchema);
    if (!body) return;
    const op = await repo.processOperationRepo.get(req.params.id);
    if (!op?.id) return fail(res, 404, '工序不存在', null);
    const err = assertDraft(op.versionStatus);
    if (err) return fail(res, 400, err, null);

    if (
      hasDagCycle(
        body.steps.map((s) => s.clientKey),
        // 仅 NORMAL 边构成 DAG 约束；FAIL/REWORK/PASS 是返工回环，不参与成环校验
        body.edges
          .filter((e) => (e.edgeType ?? 'NORMAL') === 'NORMAL')
          .map((e) => ({ fromId: e.fromClientKey, toId: e.toClientKey })),
      )
    ) {
      return fail(res, 400, '工步网络存在环路，禁止保存', null);
    }

    if (body.operation) {
      await repo.processOperationRepo.update(op.id, body.operation);
    }

    const oldSteps = await repo.processStepRepo.listByOperation(op.id);
    const oldStepIds = oldSteps.items.map((s) => s.id!).filter(Boolean);
    const keepIds = new Set(
      body.steps.map((s) => s.id).filter((x): x is string => !!x),
    );

    // 删除未保留的工步：先清检验项，再清边，再删工步
    const toDeleteStepIds = oldStepIds.filter((id) => !keepIds.has(id));
    if (toDeleteStepIds.length > 0) {
      for (const stepId of toDeleteStepIds) {
        const items = await repo.inspectionItemRepo.listByProcessStep(stepId).catch(() => ({
          items: [] as { id?: string }[],
        }));
        await deleteAll(
          items.items.map((it) => it.id),
          (id) => repo.inspectionItemRepo.delete(id),
        );
      }
      const oldEdges = await repo.processStepEdgeRepo.listByFromSteps(oldStepIds);
      const edgesTouchingDeleted = oldEdges.filter(
        (e) =>
          (e.fromStepId && toDeleteStepIds.includes(e.fromStepId)) ||
          (e.toStepId && toDeleteStepIds.includes(e.toStepId)),
      );
      await deleteAll(
        edgesTouchingDeleted.map((e) => e.id),
        (id) => repo.processStepEdgeRepo.delete(id),
      );
      await deleteAll(toDeleteStepIds, (id) => repo.processStepRepo.delete(id));
    }

    // 边全量替换（无检验外键）
    const remainingStepIds = oldStepIds.filter((id) => keepIds.has(id));
    const remainingEdges = await repo.processStepEdgeRepo.listByFromSteps(remainingStepIds);
    await deleteAll(
      remainingEdges.map((e) => e.id),
      (id) => repo.processStepEdgeRepo.delete(id),
    );

    const oldMats = await repo.processOperationMaterialRepo.listByOperation(op.id);
    await deleteAll(
      oldMats.items.map((m) => m.id),
      (id) => repo.processOperationMaterialRepo.delete(id),
    );

    const stepMap = new Map<string, string>();
    for (const s of body.steps) {
      const payload = omitNullish({
        operationId: op.id,
        stepNo: s.stepNo,
        name: s.name,
        remark: s.remark,
        sortOrder: s.sortOrder ?? 0,
        isInspectionPoint: s.isInspectionPoint ?? false,
        isMandatoryInspection: s.isMandatoryInspection ?? false,
        inspectionSpec: s.inspectionSpec,
        standardHours: s.standardHours,
      });
      if (s.id && keepIds.has(s.id)) {
        await repo.processStepRepo.update(s.id, payload);
        stepMap.set(s.clientKey, s.id);
      } else {
        const created = await repo.processStepRepo.create(payload);
        if (created.id) stepMap.set(s.clientKey, created.id);
      }
    }
    for (const e of body.edges) {
      const from = stepMap.get(e.fromClientKey);
      const to = stepMap.get(e.toClientKey);
      if (!from || !to) continue;
      await repo.processStepEdgeRepo.create({
        fromStepId: from,
        toStepId: to,
        edgeType: e.edgeType || 'NORMAL',
      });
    }
    for (const m of body.materials ?? []) {
      // 协作性由物料标签 SRC_COLLAB 定义；工序挂载不写 isCollaboration
      const material = await repo.materialRepo.get(m.materialId).catch(() => null);
      await repo.processOperationMaterialRepo.create(
        omitNullish({
          operationId: op.id,
          materialId: m.materialId,
          quantity: m.quantity ?? 1,
          kitCheck: m.kitCheck ?? false,
          unit: m.unit ?? material?.unit ?? '件',
        }),
      );
    }

    const data = await loadOperationBundle(op.id);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});

// ─── BOP ────────────────────────────────────────────────

async function loadBopBundle(id: string) {
  const scheme = await repo.bopSchemeRepo.get(id);
  if (!scheme?.id) return null;
  const nodes = await repo.bopOperationNodeRepo.listByScheme(scheme.id);
  const edges = await repo.bopOperationEdgeRepo.listByScheme(scheme.id);
  return { scheme, nodes: nodes.items, edges: edges.items };
}

craftRouter.get('/bop-schemes/:id', async (req, res) => {
  try {
    const data = await loadBopBundle(req.params.id);
    if (!data) return fail(res, 404, 'BOP 方案不存在', null);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});

const CreateBopSchema = z.object({
  productModel: z.string().min(1),
  repairMethod: z.enum(['OVERHAUL', 'CHECK', 'DETECT', 'OIL_SEAL', 'TROUBLESHOOT']),
  bomSchemeId: z.string().nullable().optional(),
  batchSerial: z.string().nullable().optional(),
});

craftRouter.post('/bop-schemes', async (req, res) => {
  try {
    const body = parseOr400(req, res, CreateBopSchema);
    if (!body) return;
    // 未命名时按「机型 + 修理方式」生成，避免列表/引用处出现空名称
    const methodLabel = RepairMethodEnum.items[body.repairMethod]?.label ?? body.repairMethod;
    const scheme = await repo.bopSchemeRepo.create(
      omitNullish({
        name: `${body.productModel} ${methodLabel}维修方案`,
        productModel: body.productModel,
        repairMethod: body.repairMethod,
        bomSchemeId: body.bomSchemeId,
        batchSerial: body.batchSerial,
        version: 1,
        versionStatus: 'DRAFT',
      }),
    );
    return ok(res, { scheme });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/bop-schemes/:id/publish', async (req, res) => {
  try {
    const scheme = await repo.bopSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOP 方案不存在', null);
    if (scheme.versionStatus !== 'DRAFT') return fail(res, 400, '仅编制中可发布', null);
    if (!scheme.bomSchemeId && scheme.repairMethod !== 'TROUBLESHOOT') {
      return fail(res, 400, '发布前须关联 BOM 方案', null);
    }
    const nodes = await repo.bopOperationNodeRepo.listByScheme(scheme.id);
    if (nodes.items.length === 0) return fail(res, 400, 'BOP 无工序节点，无法发布', null);
    // 发布前复核：所引用工序须仍为已发布（防「结构保存后工序被作废」）
    for (const n of nodes.items) {
      const op = n.operationId ? await repo.processOperationRepo.get(n.operationId).catch(() => null) : null;
      if (!op?.id) return fail(res, 400, `BOP 节点 ${n.nodeNo} 引用的工序不存在`, null);
      if (op.versionStatus !== 'PUBLISHED') {
        return fail(res, 400, `仅可引用已发布工序: ${op.operationNo}（节点 ${n.nodeNo}，当前 ${op.versionStatus ?? '未知'}）`, null);
      }
    }
    // 发布前复核：关联 BOM 须存在且已发布
    if (scheme.bomSchemeId) {
      const bom = await repo.bomSchemeRepo.get(scheme.bomSchemeId).catch(() => null);
      if (!bom?.id) return fail(res, 400, '关联的 BOM 方案不存在，无法发布', null);
      if (bom.versionStatus !== 'PUBLISHED') {
        return fail(res, 400, `关联的 BOM 方案未发布（当前 ${bom.versionStatus ?? '未知'}），无法发布`, null);
      }
    }
    const edges = await repo.bopOperationEdgeRepo.listByScheme(scheme.id);
    if (
      hasDagCycle(
        nodes.items.map((n) => n.id!),
        // 仅 NORMAL 边构成 DAG 约束；FAIL/REWORK/PASS 是返工回环（如排故路线的失败回退），不参与成环校验
        edges.items
          .filter((e) => (e.edgeType ?? 'NORMAL') === 'NORMAL')
          .map((e) => ({ fromId: e.fromNodeId, toId: e.toNodeId })),
      )
    ) {
      return fail(res, 400, 'BOP 工序网络存在环路，无法发布', null);
    }
    const updated = await repo.bopSchemeRepo.update(scheme.id, { versionStatus: 'PUBLISHED' });
    return ok(res, { scheme: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

craftRouter.post('/bop-schemes/:id/obsolete', async (req, res) => {
  try {
    const scheme = await repo.bopSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOP 方案不存在', null);
    if (scheme.versionStatus !== 'PUBLISHED') return fail(res, 400, '仅已发布可作废', null);
    // 引用检查：被未完工令号的 BOP 实例使用时不允许作废
    const activeOrders: string[] = [];
    const instances = await repo.bopInstanceRepo.listByScheme(scheme.id).catch(() => ({ items: [] as Array<{ workshopOrderId?: string }> }));
    for (const inst of instances.items) {
      if (!inst.workshopOrderId) continue;
      const order = await repo.workshopOrderRepo.get(inst.workshopOrderId).catch(() => null);
      if (order && !['COMPLETED', 'CANCELLED'].includes(String(order.status))) {
        activeOrders.push(order.workshopOrderNo ?? order.id ?? inst.workshopOrderId);
      }
    }
    if (activeOrders.length > 0) {
      return fail(
        res,
        400,
        `该方案被 ${activeOrders.length} 个未完工令号使用，不能作废：${activeOrders.slice(0, 6).join('、')}`,
        null,
      );
    }
    const updated = await repo.bopSchemeRepo.update(scheme.id, { versionStatus: 'OBSOLETE' });
    return ok(res, { scheme: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

async function copyBopChildren(fromId: string, toId: string) {
  const nodes = await repo.bopOperationNodeRepo.listByScheme(fromId);
  const nodeMap = new Map<string, string>();
  for (const n of nodes.items) {
    const created = await repo.bopOperationNodeRepo.create(
      omitNullish({
        bopSchemeId: toId,
        nodeNo: n.nodeNo,
        operationId: n.operationId,
        materialId: n.materialId,
        sortOrder: n.sortOrder ?? 0,
      }),
    );
    if (n.id && created.id) nodeMap.set(n.id, created.id);
  }
  const edges = await repo.bopOperationEdgeRepo.listByScheme(fromId);
  for (const e of edges.items) {
    const from = nodeMap.get(e.fromNodeId);
    const to = nodeMap.get(e.toNodeId);
    if (!from || !to) continue;
    await repo.bopOperationEdgeRepo.create({
      bopSchemeId: toId,
      fromNodeId: from,
      toNodeId: to,
      edgeType: e.edgeType || 'NORMAL',
    });
  }
}

craftRouter.post('/bop-schemes/:id/revise', async (req, res) => {
  try {
    const scheme = await repo.bopSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOP 方案不存在', null);
    if (scheme.versionStatus !== 'PUBLISHED') return fail(res, 400, '仅已发布可升版', null);
    const draft = await repo.bopSchemeRepo.create(
      omitNullish({
        name: scheme.name ?? undefined,
        productModel: scheme.productModel,
        repairMethod: scheme.repairMethod,
        bomSchemeId: scheme.bomSchemeId,
        batchSerial: scheme.batchSerial,
        clonedFromId: scheme.id,
        version: (Number(scheme.version) || 1) + 1,
        versionStatus: 'DRAFT',
      }),
    );
    if (!draft.id) return fail(res, 500, '升版失败', null);
    await copyBopChildren(scheme.id, draft.id);
    const data = await loadBopBundle(draft.id);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});

const CloneBopSchema = z.object({
  productModel: z.string().min(1).optional(),
  repairMethod: z
    .enum(['OVERHAUL', 'CHECK', 'DETECT', 'OIL_SEAL', 'TROUBLESHOOT'])
    .optional(),
  bomSchemeId: z.string().nullable().optional(),
  batchSerial: z.string().nullable().optional(),
});

craftRouter.post('/bop-schemes/:id/clone', async (req, res) => {
  try {
    const body = parseOr400(req, res, CloneBopSchema);
    if (!body) return;
    const scheme = await repo.bopSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOP 方案不存在', null);

    const targetBomId = body.bomSchemeId !== undefined ? body.bomSchemeId : scheme.bomSchemeId;
    const draft = await repo.bopSchemeRepo.create(
      omitNullish({
        name: scheme.name ?? undefined,
        productModel: body.productModel ?? scheme.productModel,
        repairMethod: body.repairMethod ?? scheme.repairMethod,
        bomSchemeId: targetBomId,
        batchSerial: body.batchSerial !== undefined ? body.batchSerial : scheme.batchSerial,
        clonedFromId: scheme.id,
        version: 1,
        versionStatus: 'DRAFT',
      }),
    );
    if (!draft.id) return fail(res, 500, '克隆失败', null);
    await copyBopChildren(scheme.id, draft.id);

    const warnings: string[] = [];
    const crossModel =
      (body.productModel && body.productModel !== scheme.productModel) ||
      (body.bomSchemeId && body.bomSchemeId !== scheme.bomSchemeId);
    if (crossModel && targetBomId) {
      // 用展开表判断（含部件引用带来的子件），而不是只看本方案节点
      const rows = await expandScheme(targetBomId);
      const bomMatIds = new Set(rows.map((r) => r.materialId).filter(Boolean) as string[]);
      const materialMap = await loadMaterialsMap();
      const bopNodes = await repo.bopOperationNodeRepo.listByScheme(draft.id);
      for (const n of bopNodes.items) {
        const mats = await repo.processOperationMaterialRepo.listByOperation(n.operationId);
        for (const m of mats.items) {
          if (m.materialId && !bomMatIds.has(m.materialId)) {
            const no = materialMap.get(m.materialId)?.materialNo ?? m.materialId;
            warnings.push(`工序节点 ${n.nodeNo} 挂载物料 ${no} 不在目标 BOM 展开清单中`);
          }
        }
      }
    }

    const data = await loadBopBundle(draft.id);
    return ok(res, { ...data, warnings });
  } catch (e) {
    return handleError(res, e);
  }
});

const BopStructureSchema = z.object({
  scheme: z
    .object({
      productModel: z.string().optional(),
      repairMethod: z.string().optional(),
      bomSchemeId: z.string().nullable().optional(),
      batchSerial: z.string().nullable().optional(),
    })
    .optional(),
  nodes: z.array(
    z.object({
      id: z.string().optional(),
      clientKey: z.string().min(1),
      nodeNo: z.string().min(1),
      operationId: z.string().min(1),
      materialId: z.string().nullable().optional(),
      sortOrder: z.number().optional(),
    }),
  ),
  edges: z.array(
    z.object({
      fromClientKey: z.string().min(1),
      toClientKey: z.string().min(1),
      edgeType: z.string().default('NORMAL'),
    }),
  ),
});

craftRouter.put('/bop-schemes/:id/structure', async (req, res) => {
  try {
    const body = parseOr400(req, res, BopStructureSchema);
    if (!body) return;
    const scheme = await repo.bopSchemeRepo.get(req.params.id);
    if (!scheme?.id) return fail(res, 404, 'BOP 方案不存在', null);
    const err = assertDraft(scheme.versionStatus);
    if (err) return fail(res, 400, err, null);

    if (
      hasDagCycle(
        body.nodes.map((n) => n.clientKey),
        // 仅 NORMAL 边构成 DAG 约束；FAIL/REWORK/PASS 是返工回环，不参与成环校验
        body.edges
          .filter((e) => (e.edgeType ?? 'NORMAL') === 'NORMAL')
          .map((e) => ({ fromId: e.fromClientKey, toId: e.toClientKey })),
      )
    ) {
      return fail(res, 400, 'BOP 工序网络存在环路，禁止保存', null);
    }

    // 仅允许引用已发布工序
    for (const n of body.nodes) {
      const op = await repo.processOperationRepo.get(n.operationId);
      if (!op) return fail(res, 400, `工序不存在: ${n.operationId}`, null);
      if (op.versionStatus !== 'PUBLISHED') {
        return fail(res, 400, `仅可引用已发布工序: ${op.operationNo}`, null);
      }
    }

    if (body.scheme) {
      await repo.bopSchemeRepo.update(scheme.id, body.scheme);
    }

    const oldNodes = await repo.bopOperationNodeRepo.listByScheme(scheme.id);
    const oldEdges = await repo.bopOperationEdgeRepo.listByScheme(scheme.id);
    const keepNodeIds = new Set(
      body.nodes.map((n) => n.id).filter((x): x is string => !!x),
    );
    const oldNodeIds = oldNodes.items.map((n) => n.id!).filter(Boolean);

    // 只删未保留的节点及与其相连的边；保留节点原地更新，避免节点引用悬空
    const toDeleteNodeIds = oldNodeIds.filter((id) => !keepNodeIds.has(id));
    // 边没有外部引用，全量重建
    await deleteAll(
      oldEdges.items.map((e) => e.id),
      (id) => repo.bopOperationEdgeRepo.delete(id),
    );
    await deleteAll(toDeleteNodeIds, (id) => repo.bopOperationNodeRepo.delete(id));

    const nodeMap = new Map<string, string>();
    for (const n of body.nodes) {
      const payload = {
        bopSchemeId: scheme.id,
        nodeNo: n.nodeNo,
        operationId: n.operationId,
        ...(n.materialId ? { materialId: n.materialId } : {}),
        sortOrder: n.sortOrder ?? 0,
      };
      if (n.id && keepNodeIds.has(n.id)) {
        await repo.bopOperationNodeRepo.update(n.id, payload);
        nodeMap.set(n.clientKey, n.id);
      } else {
        const created = await repo.bopOperationNodeRepo.create(payload);
        if (created.id) nodeMap.set(n.clientKey, created.id);
      }
    }
    for (const e of body.edges) {
      const from = nodeMap.get(e.fromClientKey);
      const to = nodeMap.get(e.toClientKey);
      if (!from || !to) continue;
      await repo.bopOperationEdgeRepo.create({
        bopSchemeId: scheme.id,
        fromNodeId: from,
        toNodeId: to,
        edgeType: e.edgeType || 'NORMAL',
      });
    }

    const data = await loadBopBundle(scheme.id);
    return ok(res, data);
  } catch (e) {
    return handleError(res, e);
  }
});
