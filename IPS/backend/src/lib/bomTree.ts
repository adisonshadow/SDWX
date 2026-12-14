/**
 * BOM 树服务：解析（含物料/引用信息）、校验、展开、项号生成、引用环检测。
 *
 * 规则见 docs/BOM与物料主数据重构方案.md §6.2（R1~R12）。
 * 关键约束：
 * - 节点三态 PART / ASSEMBLY / REF；REF 指向其它方案的非叶节点（冻结版本）。
 * - 保存必须保留既有节点 id，否则别的方案对本方案的 REF 会悬空。
 * - EADAF 单页 100 条上限：树/展开统一用 findAll 逐页拉全。
 */
import type { BomScheme, BomSchemeNode, Material, MaterialTag } from '@fmms/shared/ips';
import * as repo from '../eadaf/repositories.js';
import {
  deriveLegacyNodeType,
  materialRole,
  parseTagCodes,
  tagsInGroup,
} from './materialTags.js';
import { loadTagDict } from './materialService.js';

export const MAX_REF_DEPTH = 6;

export type IssueLevel = 'error' | 'warn';

export interface BomIssue {
  level: IssueLevel;
  code: string;
  message: string;
  nodeId?: string;
  clientKey?: string;
}

export interface ResolvedMaterial {
  id?: string;
  materialNo?: string | null;
  name?: string | null;
  spec?: string | null;
  modelNo?: string | null;
  unit?: string | null;
  industryCode?: string | null;
  manufacturer?: string | null;
  tagCodes?: string | null;
  tags: Array<{ tagCode: string; tagName: string; tagGroup: string; color?: string | null }>;
  role: 'ROOT' | 'ASSEMBLY' | 'PART';
  enabled?: boolean | null;
}

export interface RefInfo {
  schemeId: string;
  bomNo?: string | null;
  schemeName?: string | null;
  version?: number | null;
  versionStatus?: string | null;
  rootMaterialId?: string | null;
  hasNewer: boolean;
  latestSchemeId?: string | null;
}

export interface BomTreeNode {
  id?: string;
  clientKey: string;
  parentId?: string | null;
  parentClientKey?: string | null;
  nodeKind: string;
  materialId?: string | null;
  material?: ResolvedMaterial | null;
  quantity: number;
  unit?: string | null;
  itemNo?: string | null;
  sortOrder: number;
  sourceManufacturer?: string | null;
  remark?: string | null;
  nodeType?: string | null;
  refBomSchemeId?: string | null;
  refBomNodeId?: string | null;
  refInfo?: RefInfo | null;
  /** 引用节点在目标方案内的子件（只读展开，expand>=1 时填充） */
  refChildren?: BomTreeNode[];
  totalQty: number;
  children: BomTreeNode[];
  issues: BomIssue[];
}

export interface FlatRow {
  itemNo: string;
  path: string;
  depth: number;
  nodeId?: string;
  materialId?: string | null;
  materialNo?: string | null;
  name?: string | null;
  spec?: string | null;
  unit?: string | null;
  qtyPerUnit: number;
  totalQty: number;
  nodeKind: string;
  sourceSchemeId: string;
  sourceSchemeNo?: string | null;
  viaRef: boolean;
  tags: string[];
  remark?: string | null;
}

// ============ 基础加载 ============

export async function loadMaterialsMap(): Promise<Map<string, Material>> {
  const res = await repo.materialRepo.listAll();
  return new Map(res.items.filter((m) => m.id).map((m) => [m.id as string, m]));
}

export async function loadSchemesMap(): Promise<Map<string, BomScheme>> {
  const res = await repo.bomSchemeRepo.listAll();
  return new Map(res.items.filter((s) => s.id).map((s) => [s.id as string, s]));
}

export function toResolvedMaterial(
  material: Material | undefined,
  dict: Map<string, MaterialTag>,
): ResolvedMaterial | null {
  if (!material) return null;
  const tags = parseTagCodes(material.tagCodes).map((code) => {
    const live = dict.get(code);
    return {
      tagCode: code,
      tagName: live?.tagName ?? code,
      tagGroup: String(live?.tagGroup ?? 'OTHER'),
      color: live?.color ?? null,
    };
  });
  return {
    id: material.id,
    materialNo: material.materialNo,
    name: material.name,
    spec: material.spec,
    modelNo: material.modelNo,
    unit: material.unit,
    industryCode: material.industryCode,
    manufacturer: material.manufacturer,
    tagCodes: material.tagCodes,
    tags,
    role: materialRole(material),
    enabled: material.enabled,
  };
}

/** 同一 rootMaterialId 下已发布的最新版本（用于「有新版」提示与引用刷新） */
export function findLatestPublishedScheme(
  schemes: BomScheme[],
  rootMaterialId?: string | null,
  excludeSchemeId?: string,
): BomScheme | null {
  if (!rootMaterialId) return null;
  return (
    schemes
      .filter(
        (s) =>
          s.rootMaterialId === rootMaterialId &&
          s.versionStatus === 'PUBLISHED' &&
          s.id !== excludeSchemeId,
      )
      .sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0))[0] ?? null
  );
}

// ============ 项号 ============

export function sortNodes(nodes: BomSchemeNode[]): BomSchemeNode[] {
  return [...nodes].sort(
    (a, b) =>
      Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0) ||
      String(a.id).localeCompare(String(b.id)),
  );
}

/** 按树结构生成项号（根 1，子 1.1 …），返回 id → itemNo */
export function buildItemNos(nodes: BomSchemeNode[]): Map<string, string> {
  const byParent = new Map<string, BomSchemeNode[]>();
  for (const n of nodes) {
    const key = n.parentId ?? '__root__';
    const list = byParent.get(key) ?? [];
    list.push(n);
    byParent.set(key, list);
  }
  const out = new Map<string, string>();
  const walk = (parentKey: string, prefix: number[]) => {
    const children = sortNodes(byParent.get(parentKey) ?? []);
    children.forEach((node, index) => {
      const path = [...prefix, index + 1];
      if (node.id) out.set(node.id, path.join('.'));
      walk(String(node.id), path);
    });
  };
  walk('__root__', []);
  return out;
}

// ============ 引用图 / 环检测 ============

export interface SchemeGraph {
  /** schemeId → 它引用的 schemeId 集合 */
  edges: Map<string, Set<string>>;
  /** nodeId → 引用目标节点（方案 + 节点） */
  nodeRefs: Map<string, { schemeId: string; nodeId: string }>;
}

export function buildSchemeGraph(nodesByScheme: Map<string, BomSchemeNode[]>): SchemeGraph {
  const edges = new Map<string, Set<string>>();
  const nodeRefs = new Map<string, { schemeId: string; nodeId: string }>();
  for (const [schemeId, nodes] of nodesByScheme) {
    for (const node of nodes) {
      if (node.nodeKind !== 'REF' || !node.refBomSchemeId || !node.refBomNodeId) continue;
      const set = edges.get(schemeId) ?? new Set<string>();
      set.add(node.refBomSchemeId);
      edges.set(schemeId, set);
      if (node.id) nodeRefs.set(node.id, { schemeId: node.refBomSchemeId, nodeId: node.refBomNodeId });
    }
  }
  return { edges, nodeRefs };
}

/** 引用成环检测：从 start 出发能否回到 start */
export function wouldCreateRefCycle(
  graph: SchemeGraph,
  fromSchemeId: string,
  toSchemeId: string,
): boolean {
  if (fromSchemeId === toSchemeId) return true;
  const stack = [toSchemeId];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === fromSchemeId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of graph.edges.get(cur) ?? []) stack.push(next);
  }
  return false;
}

/** 引用链深度（从 root 出发的最长链） */
export function refChainDepth(
  graph: SchemeGraph,
  schemeId: string,
  depth = 0,
  visiting = new Set<string>(),
): number {
  if (depth > MAX_REF_DEPTH + 2) return depth;
  if (visiting.has(schemeId)) return depth;
  visiting.add(schemeId);
  const targets = [...(graph.edges.get(schemeId) ?? [])];
  let max = depth;
  for (const t of targets) {
    max = Math.max(max, refChainDepth(graph, t, depth + 1, visiting));
  }
  visiting.delete(schemeId);
  return max;
}

// ============ 校验 ============

export interface ValidateContext {
  scheme: BomScheme;
  nodes: BomSchemeNode[];
  materials: Map<string, Material>;
  schemes: Map<string, BomScheme>;
  nodesByScheme: Map<string, BomSchemeNode[]>;
  graph: SchemeGraph;
  dict: Map<string, MaterialTag>;
  /** 发布校验额外要求：REF 目标必须已发布 */
  forPublish?: boolean;
}

export function validateBomTree(ctx: ValidateContext): BomIssue[] {
  const issues: BomIssue[] = [];
  const { scheme, nodes, materials, schemes, nodesByScheme, graph, forPublish } = ctx;

  if (nodes.length === 0) {
    issues.push({ level: 'error', code: 'EMPTY_TREE', message: 'BOM 结构为空' });
    return issues;
  }

  const roots = nodes.filter((n) => !n.parentId);
  if (roots.length === 0) {
    issues.push({ level: 'error', code: 'ROOT_MISSING', message: '缺少根节点' });
  } else if (roots.length > 1) {
    issues.push({
      level: 'error',
      code: 'ROOT_MULTIPLE',
      message: `存在 ${roots.length} 个根节点，BOM 只能有一个根`,
      nodeId: roots[1]?.id,
    });
  }
  const root = roots[0];
  if (root && scheme.rootMaterialId && root.materialId !== scheme.rootMaterialId) {
    issues.push({
      level: 'error',
      code: 'ROOT_MATERIAL_MISMATCH',
      message: '根节点物料与方案「适用主体」不一致',
      nodeId: root.id,
    });
  }

  const byId = new Map(nodes.filter((n) => n.id).map((n) => [n.id as string, n]));
  const childCount = new Map<string, number>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    childCount.set(n.parentId, (childCount.get(n.parentId) ?? 0) + 1);
  }

  for (const node of nodes) {
    const label = node.bizNo ? `节点 ${node.bizNo}` : `节点 ${node.id ?? ''}`;
    if (node.parentId && !byId.has(node.parentId)) {
      issues.push({
        level: 'error',
        code: 'PARENT_MISSING',
        message: `${label} 的父节点不存在`,
        nodeId: node.id,
      });
    }
    const qty = Number(node.quantity ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      issues.push({ level: 'error', code: 'QTY_INVALID', message: `${label} 用量必须大于 0`, nodeId: node.id });
    }
    if (!node.unit) {
      issues.push({ level: 'warn', code: 'UNIT_MISSING', message: `${label} 未设置单位`, nodeId: node.id });
    }

    const rawKind = node.nodeKind ?? 'PART';
    if (!['PART', 'ASSEMBLY', 'REF'].includes(rawKind)) {
      issues.push({ level: 'error', code: 'NODE_KIND_INVALID', message: `${label} 节点种类非法：${rawKind}`, nodeId: node.id });
      continue;
    }
    // 有子件的节点按「部件」处理（与保存/展示口径一致，避免 PART+子件 产生误导性 PART_UNDER_ROOT/刷新不一致）
    const kind = rawKind === 'PART' && node.id && (childCount.get(String(node.id)) ?? 0) > 0 ? 'ASSEMBLY' : rawKind;

    if (kind === 'PART' || kind === 'ASSEMBLY') {
      if (!node.materialId) {
        issues.push({ level: 'error', code: 'MATERIAL_REQUIRED', message: `${label} 未选择物料`, nodeId: node.id });
      } else {
        const material = materials.get(node.materialId);
        if (!material) {
          issues.push({ level: 'error', code: 'MATERIAL_NOT_FOUND', message: `${label} 引用的物料不存在`, nodeId: node.id });
        } else {
          const roleTags = tagsInGroup(material.tagCodes, 'ROLE');
          if (roleTags.length === 0) {
            issues.push({
              level: 'warn',
              code: 'TAG_ROLE_MISSING',
              message: `${label} 物料 ${material.materialNo} 缺少结构角色标签`,
              nodeId: node.id,
            });
          }
          if (material.enabled === false) {
            issues.push({
              level: 'warn',
              code: 'MATERIAL_DISABLED',
              message: `${label} 物料 ${material.materialNo} 已停用`,
              nodeId: node.id,
            });
          }
        }
      }
    }

    if (kind === 'REF') {
      if (!node.refBomNodeId || !node.refBomSchemeId) {
        issues.push({ level: 'error', code: 'REF_TARGET_INVALID', message: `${label} 未指定引用目标`, nodeId: node.id });
      } else if (node.refBomSchemeId === scheme.id) {
        issues.push({ level: 'error', code: 'REF_SELF', message: `${label} 不能引用本方案内的节点`, nodeId: node.id });
      } else {
        const targetScheme = schemes.get(node.refBomSchemeId);
        if (!targetScheme) {
          issues.push({ level: 'error', code: 'REF_TARGET_INVALID', message: `${label} 引用的方案不存在`, nodeId: node.id });
        } else {
          const targetNodes = nodesByScheme.get(node.refBomSchemeId) ?? [];
          const target = targetNodes.find((n) => n.id === node.refBomNodeId);
          if (!target) {
            issues.push({
              level: 'error',
              code: 'REF_TARGET_INVALID',
              message: `${label} 引用的节点在目标方案中不存在`,
              nodeId: node.id,
            });
          } else {
            const targetHasChildren = targetNodes.some((n) => n.parentId === target.id);
            if (!targetHasChildren) {
              issues.push({
                level: 'error',
                code: 'REF_TARGET_NOT_ASSEMBLY',
                message: `${label} 引用的目标不是非叶节点（部件）`,
                nodeId: node.id,
              });
            }
            if (forPublish && targetScheme.versionStatus !== 'PUBLISHED') {
              issues.push({
                level: 'error',
                code: 'REF_TARGET_NOT_PUBLISHED',
                message: `${label} 引用的方案 ${targetScheme.bomNo ?? targetScheme.name ?? ''} 未发布`,
                nodeId: node.id,
              });
            }
          }
        }
        if (wouldCreateRefCycle(graph, scheme.id as string, node.refBomSchemeId)) {
          issues.push({ level: 'error', code: 'REF_CYCLE', message: `${label} 的引用形成环`, nodeId: node.id });
        }
        const depth = refChainDepth(graph, scheme.id as string);
        if (depth > MAX_REF_DEPTH) {
          issues.push({
            level: 'error',
            code: 'REF_TOO_DEEP',
            message: `引用链深度 ${depth} 超过上限 ${MAX_REF_DEPTH}`,
            nodeId: node.id,
          });
        }
      }
    }

    // 零件直接挂主体根下：仅提示（D4）
    if (root && node.parentId === root.id && kind === 'PART') {
      issues.push({
        level: 'warn',
        code: 'PART_UNDER_ROOT',
        message: `${label} 是直接挂在主体根下的零件（允许，建议归入部件）`,
        nodeId: node.id,
      });
    }
  }

  // 同一父节点下重复物料：提示
  const seenByParent = new Map<string, Set<string>>();
  for (const node of nodes) {
    if (!node.materialId) continue;
    const key = node.parentId ?? '__root__';
    const set = seenByParent.get(key) ?? new Set<string>();
    if (set.has(node.materialId)) {
      issues.push({
        level: 'warn',
        code: 'DUP_MATERIAL',
        message: `同一父节点下物料重复出现（${node.bizNo ?? node.id}），可考虑合并数量`,
        nodeId: node.id,
      });
    }
    set.add(node.materialId);
    seenByParent.set(key, set);
  }

  return issues;
}

/** 保存前的轻量校验（不需要完整上下文） */
export function validateIncomingNodes(
  nodes: Array<{
    clientKey: string;
    parentClientKey?: string | null;
    nodeKind?: string;
    materialId?: string | null;
    refBomNodeId?: string | null;
    quantity?: number | string;
  }>,
): BomIssue[] {
  const issues: BomIssue[] = [];
  const keys = new Map(nodes.map((n) => [n.clientKey, n]));
  const roots = nodes.filter((n) => !n.parentClientKey);
  if (roots.length === 0) {
    issues.push({ level: 'error', code: 'ROOT_MISSING', message: '缺少根节点' });
  } else if (roots.length > 1) {
    issues.push({ level: 'error', code: 'ROOT_MULTIPLE', message: 'BOM 只能有一个根节点' });
  }
  for (const node of nodes) {
    const label = node.clientKey;
    if (node.parentClientKey && !keys.has(node.parentClientKey)) {
      issues.push({ level: 'error', code: 'PARENT_MISSING', message: `${label} 的父节点不存在` });
    }
    const qty = Number(node.quantity ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      issues.push({ level: 'error', code: 'QTY_INVALID', message: `${label} 用量必须大于 0` });
    }
    const kind = node.nodeKind ?? 'PART';
    if (!['PART', 'ASSEMBLY', 'REF'].includes(kind)) {
      issues.push({ level: 'error', code: 'NODE_KIND_INVALID', message: `${label} 节点种类非法` });
    }
    if ((kind === 'PART' || kind === 'ASSEMBLY') && !node.materialId) {
      issues.push({ level: 'error', code: 'MATERIAL_REQUIRED', message: `${label} 未选择物料` });
    }
    if (kind === 'REF' && !node.refBomNodeId) {
      issues.push({ level: 'error', code: 'REF_TARGET_INVALID', message: `${label} 未指定引用目标` });
    }
  }
  return issues;
}

// ============ 树解析 ============

export interface ResolveOptions {
  expand?: 0 | 1 | 2 | 99;
  dict?: Map<string, MaterialTag>;
  materials?: Map<string, Material>;
  schemes?: Map<string, BomScheme>;
  /** 已加载的方案节点缓存（展开引用时复用） */
  nodesCache?: Map<string, BomSchemeNode[]>;
}

async function loadNodesFor(schemeId: string, cache?: Map<string, BomSchemeNode[]>) {
  if (cache?.has(schemeId)) return cache.get(schemeId)!;
  const res = await repo.bomSchemeNodeRepo.listAllByScheme(schemeId);
  cache?.set(schemeId, res.items);
  return res.items;
}

export interface EditableNode {
  clientKey: string;
  parentClientKey: string | null;
  id?: string;
  nodeKind: string;
  materialId?: string | null;
  material?: ResolvedMaterial | null;
  quantity: number;
  unit?: string | null;
  itemNo?: string | null;
  sortOrder: number;
  sourceManufacturer?: string | null;
  remark?: string | null;
  refBomSchemeId?: string | null;
  refBomNodeId?: string | null;
  refInfo?: RefInfo | null;
  issues: BomIssue[];
  nodeType?: string | null;
}

export interface ResolvedTreeResult {
  scheme: BomScheme;
  nodes: BomTreeNode[];
  flat: FlatRow[];
  issues: BomIssue[];
  /** 本方案全部节点（不含引用展开的只读子件），供结构编辑使用 */
  editable: EditableNode[];
}

export async function resolveSchemeTree(
  schemeId: string,
  options: ResolveOptions = {},
): Promise<ResolvedTreeResult | null> {
  const scheme = (options.schemes?.get(schemeId)) ?? (await repo.bomSchemeRepo.get(schemeId));
  if (!scheme?.id) return null;

  const dict: Map<string, MaterialTag> =
    options.dict ?? new Map((await loadTagDict()).map((x) => [x.tagCode, x]));
  const materials = options.materials ?? (await loadMaterialsMap());
  const schemes = options.schemes ?? (await loadSchemesMap());
  const nodesCache = options.nodesCache ?? new Map<string, BomSchemeNode[]>();

  const nodes = await loadNodesFor(scheme.id, nodesCache);
  const allSchemes = [...schemes.values()];
  const itemNos = buildItemNos(nodes);
  const childCount = new Map<string, number>();
  for (const n of nodes) if (n.parentId) childCount.set(n.parentId, (childCount.get(n.parentId) ?? 0) + 1);

  const maxExpand = options.expand ?? 1;

  const refInfoOf = (node: BomSchemeNode): RefInfo | null => {
    if (node.nodeKind !== 'REF' || !node.refBomSchemeId) return null;
    const target = schemes.get(node.refBomSchemeId);
    const latest = target
      ? findLatestPublishedScheme(allSchemes, target.rootMaterialId, target.id)
      : null;
    return {
      schemeId: node.refBomSchemeId,
      bomNo: target?.bomNo ?? null,
      schemeName: target?.name ?? null,
      version: target?.version ?? null,
      versionStatus: target?.versionStatus ?? null,
      rootMaterialId: target?.rootMaterialId ?? null,
      hasNewer: !!latest,
      latestSchemeId: latest?.id ?? null,
    };
  };

  const buildNode = async (
    node: BomSchemeNode,
    parentClientKey: string | null,
    depth: number,
    qtyAccum: number,
    expandLeft: number,
  ): Promise<BomTreeNode> => {
    const material = node.materialId ? materials.get(node.materialId) : undefined;
    const refInfo = refInfoOf(node);
    const quantity = Number(node.quantity ?? 0) || 0;
    const children = sortNodes(nodes.filter((n) => n.parentId === node.id));
    const nodeChildrenCount = childCount.get(String(node.id)) ?? 0;

    const out: BomTreeNode = {
      id: node.id,
      clientKey: String(node.id),
      parentId: node.parentId ?? null,
      parentClientKey,
      nodeKind:
        node.nodeKind === 'PART' && nodeChildrenCount > 0
          ? 'ASSEMBLY'
          : node.nodeKind ?? (nodeChildrenCount > 0 ? 'ASSEMBLY' : 'PART'),
      materialId: node.materialId ?? null,
      material: toResolvedMaterial(material, dict),
      quantity,
      unit: node.unit ?? material?.unit ?? null,
      itemNo: node.bizNo ?? (node.id ? itemNos.get(node.id) : null) ?? null,
      sortOrder: Number(node.sortOrder ?? 0),
      sourceManufacturer: node.sourceManufacturer ?? null,
      remark: node.remark ?? null,
      nodeType: node.nodeType ?? null,
      refBomSchemeId: node.refBomSchemeId ?? null,
      refBomNodeId: node.refBomNodeId ?? null,
      refInfo,
      totalQty: Number((qtyAccum * quantity).toFixed(4)),
      children: [],
      issues: [],
    };

    if (out.nodeKind === 'REF') {
      if (node.refBomSchemeId && node.refBomNodeId) {
        // REF 的只读子件至少展开一层，便于评审时确认引用内容
        const refExpandLeft = Math.max(expandLeft, 1);
        const targetNodes = await loadNodesFor(node.refBomSchemeId, nodesCache);
        const targetRoot = targetNodes.find((n) => n.id === node.refBomNodeId);
        if (targetRoot) {
          const walkRef = async (
            cur: BomSchemeNode,
            parentKey: string | null,
            d: number,
            acc: number,
            left: number,
          ): Promise<BomTreeNode> => {
            const curChildren = sortNodes(targetNodes.filter((n) => n.parentId === cur.id));
            const curMaterial = cur.materialId ? materials.get(cur.materialId) : undefined;
            const q = Number(cur.quantity ?? 0) || 0;
            const inner: BomTreeNode = {
              id: cur.id,
              clientKey: `${node.id}::${cur.id}`,
              parentId: cur.parentId ?? null,
              parentClientKey: parentKey,
              nodeKind:
                cur.nodeKind === 'PART' && curChildren.length > 0
                  ? 'ASSEMBLY'
                  : cur.nodeKind ?? (curChildren.length > 0 ? 'ASSEMBLY' : 'PART'),
              materialId: cur.materialId ?? null,
              material: toResolvedMaterial(curMaterial, dict),
              quantity: q,
              unit: cur.unit ?? curMaterial?.unit ?? null,
              itemNo: cur.bizNo ?? null,
              sortOrder: Number(cur.sortOrder ?? 0),
              sourceManufacturer: cur.sourceManufacturer ?? null,
              remark: cur.remark ?? null,
              nodeType: cur.nodeType ?? null,
              refBomSchemeId: cur.refBomSchemeId ?? null,
              refBomNodeId: cur.refBomNodeId ?? null,
              refInfo: null,
              totalQty: Number((acc * q).toFixed(4)),
              children: [],
              issues: [],
            };
            if (left > 0) {
              for (const child of curChildren) {
                inner.children.push(await walkRef(child, inner.clientKey, d + 1, inner.totalQty, left - 1));
              }
            }
            return inner;
          };
          const refRoot = await walkRef(targetRoot, out.clientKey, depth + 1, out.totalQty, Math.max(expandLeft, 1));
          out.refChildren = refRoot.children;
        }
      }
      return out;
    }

    if (expandLeft > 0) {
      for (const child of children) {
        out.children.push(await buildNode(child, out.clientKey, depth + 1, out.totalQty, expandLeft - 1));
      }
    }
    return out;
  };

  const roots = sortNodes(nodes.filter((n) => !n.parentId));
  const tree: BomTreeNode[] = [];
  for (const root of roots) {
    tree.push(await buildNode(root, null, 0, 1, maxExpand));
  }

  // 校验前：把所有 REF 目标方案的节点补进缓存（否则目标节点查不到 → 误报 REF_TARGET_INVALID）
  for (const node of nodes) {
    if (node.nodeKind === 'REF' && node.refBomSchemeId) {
      await loadNodesFor(node.refBomSchemeId, nodesCache);
    }
  }

  // 校验（含引用图）
  const nodesByScheme = new Map(nodesCache);
  nodesByScheme.set(scheme.id, nodes);
  if (!nodesByScheme.has(scheme.id)) nodesByScheme.set(scheme.id, nodes);
  const graph = buildSchemeGraph(nodesByScheme);
  const issues = validateBomTree({
    scheme,
    nodes,
    materials,
    schemes,
    nodesByScheme,
    graph,
    dict,
  });

  // 把 issue 挂到对应节点
  const byNodeId = new Map<string, BomTreeNode>();
  const collect = (list: BomTreeNode[]) => {
    for (const n of list) {
      if (n.id) byNodeId.set(n.id, n);
      collect(n.children);
    }
  };
  collect(tree);
  for (const issue of issues) {
    if (issue.nodeId && byNodeId.has(issue.nodeId)) {
      byNodeId.get(issue.nodeId)!.issues.push(issue);
    }
  }

  const issuesByNode = new Map<string, BomIssue[]>();
  for (const issue of issues) {
    if (!issue.nodeId) continue;
    const arr = issuesByNode.get(issue.nodeId) ?? [];
    arr.push(issue);
    issuesByNode.set(issue.nodeId, arr);
  }

  // 供结构编辑的摊平列表：始终包含本方案全部节点（不受 expand 限制）
  const editable: EditableNode[] = nodes.map((node) => {
    const material = node.materialId ? materials.get(node.materialId) : undefined;
    const childCount = node.id ? nodes.filter((n) => n.parentId === node.id).length : 0;
    return {
      id: node.id,
      clientKey: String(node.id),
      parentClientKey: node.parentId ?? null,
      nodeKind:
        node.nodeKind === 'PART' && childCount > 0
          ? 'ASSEMBLY'
          : node.nodeKind ?? (childCount > 0 ? 'ASSEMBLY' : 'PART'),
      materialId: node.materialId ?? null,
      material: toResolvedMaterial(material, dict),
      quantity: Number(node.quantity ?? 0) || 0,
      unit: node.unit ?? material?.unit ?? null,
      itemNo: node.bizNo ?? (node.id ? itemNos.get(node.id) : null) ?? null,
      sortOrder: Number(node.sortOrder ?? 0),
      sourceManufacturer: node.sourceManufacturer ?? null,
      remark: node.remark ?? null,
      refBomSchemeId: node.refBomSchemeId ?? null,
      refBomNodeId: node.refBomNodeId ?? null,
      refInfo: refInfoOf(node),
      issues: node.id ? issuesByNode.get(node.id) ?? [] : [],
      nodeType: node.nodeType ?? null,
    };
  });
  editable.sort(
    (a, b) =>
      String(a.itemNo ?? '').localeCompare(String(b.itemNo ?? ''), undefined, { numeric: true }) ||
      a.sortOrder - b.sortOrder,
  );

  const flat = await expandScheme(schemeId, { dict, materials, schemes, nodesCache });

  return { scheme, nodes: tree, flat, issues, editable };
}

// ============ 展开（摊平） ============

export interface ExpandOptions {
  dict?: Map<string, MaterialTag>;
  materials?: Map<string, Material>;
  schemes?: Map<string, BomScheme>;
  nodesCache?: Map<string, BomSchemeNode[]>;
}

export async function expandScheme(schemeId: string, options: ExpandOptions = {}): Promise<FlatRow[]> {
  const scheme = options.schemes?.get(schemeId) ?? (await repo.bomSchemeRepo.get(schemeId));
  if (!scheme?.id) return [];
  const materials = options.materials ?? (await loadMaterialsMap());
  const schemes = options.schemes ?? (await loadSchemesMap());
  const nodesCache = options.nodesCache ?? new Map<string, BomSchemeNode[]>();

  const rows: FlatRow[] = [];

  const walk = async (
    ownerSchemeId: string,
    nodes: BomSchemeNode[],
    parentId: string | null,
    prefix: number[],
    pathPrefix: string,
    qtyAccum: number,
    depth: number,
    viaRef: boolean,
  ): Promise<void> => {
    if (depth > MAX_REF_DEPTH * 2) return;
    const children = sortNodes(nodes.filter((n) => (n.parentId ?? null) === parentId));
    for (let i = 0; i < children.length; i += 1) {
      const node = children[i];
      const segment = prefix.concat(i + 1);
      const itemNo = segment.join('.');
      const path = `${pathPrefix}/${itemNo}`;
      const material = node.materialId ? materials.get(node.materialId) : undefined;
      const qty = Number(node.quantity ?? 0) || 0;
      const total = Number((qtyAccum * qty).toFixed(4));
      const owner = schemes.get(ownerSchemeId);
      rows.push({
        itemNo,
        path,
        depth,
        nodeId: node.id,
        materialId: node.materialId ?? null,
        materialNo: material?.materialNo ?? null,
        name: material?.name ?? node.name ?? null,
        spec: material?.spec ?? null,
        unit: node.unit ?? material?.unit ?? null,
        qtyPerUnit: qty,
        totalQty: total,
        nodeKind:
          node.nodeKind ?? (nodes.some((n) => n.parentId === node.id) ? 'ASSEMBLY' : 'PART'),
        sourceSchemeId: ownerSchemeId,
        sourceSchemeNo: owner?.bomNo ?? null,
        viaRef,
        tags: parseTagCodes(material?.tagCodes),
        remark: node.remark ?? null,
      });

      if (node.nodeKind === 'REF' && node.refBomSchemeId && node.refBomNodeId) {
        const targetNodes = await loadNodesFor(node.refBomSchemeId, nodesCache);
        const targetRoot = targetNodes.find((n) => n.id === node.refBomNodeId);
        if (targetRoot) {
          // 以引用节点自身为起点递归目标方案子树（不含引用节点本身，避免重复行）
          await walk(
            node.refBomSchemeId,
            targetNodes,
            targetRoot.id ?? null,
            segment,
            path,
            total,
            depth + 1,
            true,
          );
        }
        continue;
      }
      await walk(ownerSchemeId, nodes, node.id ?? null, segment, path, total, depth + 1, viaRef);
    }
  };

  const nodes = await loadNodesFor(schemeId, nodesCache);
  await walk(schemeId, nodes, null, [], '', 1, 0, false);
  return rows;
}

// ============ 保存辅助 ============

/** 由物料标签派生节点兼容列 nodeType */
export function deriveNodeType(
  nodeKind: string,
  material: Material | undefined,
  fallback?: string | null,
): string {
  if (nodeKind === 'REF') return fallback ?? 'MAJOR_ASSEMBLY';
  if (!material) return fallback ?? 'PART_SMALL';
  return deriveLegacyNodeType(material.tagCodes, material.nodeType ?? fallback);
}
