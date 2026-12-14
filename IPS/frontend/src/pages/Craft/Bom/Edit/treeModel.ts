/**
 * BOM 结构编辑：本地节点模型与树/清单计算。
 *
 * 本地编辑以 clientKey 为主键（已存在节点 = 数据库 id），保存时整体提交。
 */
export interface LocalTag {
  tagCode: string;
  tagName: string;
  tagGroup?: string;
  color?: string | null;
}

export interface LocalMaterial {
  id?: string;
  materialNo?: string | null;
  name?: string | null;
  spec?: string | null;
  modelNo?: string | null;
  unit?: string | null;
  industryCode?: string | null;
  manufacturer?: string | null;
  tags?: LocalTag[];
  role?: string | null;
  enabled?: boolean | null;
}

export interface LocalRefInfo {
  schemeId: string;
  bomNo?: string | null;
  schemeName?: string | null;
  version?: number | null;
  versionStatus?: string | null;
  hasNewer?: boolean;
  latestSchemeId?: string | null;
}

export interface LocalIssue {
  level: 'error' | 'warn';
  code: string;
  message: string;
  nodeId?: string;
  clientKey?: string;
}

export interface LocalNode {
  clientKey: string;
  id?: string;
  parentClientKey: string | null;
  nodeKind: 'PART' | 'ASSEMBLY' | 'REF';
  materialId?: string | null;
  material?: LocalMaterial | null;
  quantity: number;
  unit?: string | null;
  sortOrder: number;
  sourceManufacturer?: string | null;
  remark?: string | null;
  refBomSchemeId?: string | null;
  refBomNodeId?: string | null;
  refInfo?: LocalRefInfo | null;
  issues?: LocalIssue[];
}

export interface FlatRowLocal {
  key: string;
  itemNo: string;
  depth: number;
  materialNo?: string | null;
  name?: string | null;
  spec?: string | null;
  unit?: string | null;
  qtyPerUnit: number;
  totalQty: number;
  nodeKind: string;
  tags: string[];
  refBomNo?: string | null;
  remark?: string | null;
  sourceManufacturer?: string | null;
}

let seq = 0;
export function newKey(): string {
  seq += 1;
  return `new-${Date.now()}-${seq}`;
}

export function childrenOf(nodes: LocalNode[], parentKey: string | null): LocalNode[] {
  return nodes
    .filter((n) => (n.parentClientKey ?? null) === parentKey)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

/** 计算项号（根 1、子 1.1 …） */
export function computeItemNos(nodes: LocalNode[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (parentKey: string | null, prefix: number[]) => {
    childrenOf(nodes, parentKey).forEach((node, index) => {
      const path = [...prefix, index + 1];
      out.set(node.clientKey, path.join('.'));
      walk(node.clientKey, path);
    });
  };
  walk(null, []);
  return out;
}

/** 摊平明细（用量沿途相乘；引用节点不展开子件） */
export function computeFlat(nodes: LocalNode[]): FlatRowLocal[] {
  const itemNos = computeItemNos(nodes);
  const rows: FlatRowLocal[] = [];
  const walk = (parentKey: string | null, qtyAccum: number, depth: number) => {
    for (const node of childrenOf(nodes, parentKey)) {
      const total = Number((qtyAccum * (Number(node.quantity) || 0)).toFixed(4));
      rows.push({
        key: node.clientKey,
        itemNo: itemNos.get(node.clientKey) ?? '',
        depth,
        materialNo: node.material?.materialNo ?? null,
        name: node.material?.name ?? null,
        spec: node.material?.spec ?? null,
        unit: node.unit ?? node.material?.unit ?? null,
        qtyPerUnit: Number(node.quantity) || 0,
        totalQty: total,
        nodeKind: node.nodeKind,
        tags: (node.material?.tags ?? []).map((t) => t.tagName),
        refBomNo: node.refInfo?.bomNo ?? null,
        remark: node.remark ?? null,
        sourceManufacturer: node.sourceManufacturer ?? null,
      });
      if (node.nodeKind !== 'REF') walk(node.clientKey, total, depth + 1);
    }
  };
  walk(null, 1, 0);
  return rows;
}

export function descendants(nodes: LocalNode[], key: string): LocalNode[] {
  const out: LocalNode[] = [];
  const stack = [key];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const child of nodes.filter((n) => n.parentClientKey === cur)) {
      out.push(child);
      stack.push(child.clientKey);
    }
  }
  return out;
}

export function hasChildren(nodes: LocalNode[], key: string): boolean {
  return nodes.some((n) => n.parentClientKey === key);
}

export type DropPosition = 'before' | 'inside' | 'after';

/**
 * 拖拽后重算树：
 * - before/after：与目标同级，插入到目标前/后
 * - inside：成为目标的子节点（目标为 PART 时自动升级为 ASSEMBLY；REF 不可作为父级）
 */
export function moveNode(
  nodes: LocalNode[],
  dragKey: string,
  dropKey: string,
  position: DropPosition,
): LocalNode[] | { error: string } {
  const drag = nodes.find((n) => n.clientKey === dragKey);
  const drop = nodes.find((n) => n.clientKey === dropKey);
  if (!drag || !drop) return { error: '节点不存在' };
  if (dragKey === dropKey) return nodes;
  if (descendants(nodes, dragKey).some((n) => n.clientKey === dropKey)) {
    return { error: '不能移动到自己的子节点下' };
  }
  if (position === 'inside' && drop.nodeKind === 'REF') {
    return { error: '引用节点下不能挂子件（子件来自被引用方案）' };
  }

  const next = nodes.map((n) => ({ ...n }));
  const nextDrag = next.find((n) => n.clientKey === dragKey)!;
  const nextDrop = next.find((n) => n.clientKey === dropKey)!;

  let newParent: string | null;
  let siblings: LocalNode[];
  if (position === 'inside') {
    newParent = dropKey;
    nextDrop.nodeKind = nextDrop.nodeKind === 'PART' ? 'ASSEMBLY' : nextDrop.nodeKind;
    nextDrag.parentClientKey = newParent;
    siblings = next.filter((n) => n.parentClientKey === newParent && n.clientKey !== dragKey);
    siblings.push(nextDrag);
  } else {
    newParent = drop.parentClientKey ?? null;
    nextDrag.parentClientKey = newParent;
    siblings = next.filter((n) => n.parentClientKey === newParent && n.clientKey !== dragKey);
    siblings.sort((a, b) => a.sortOrder - b.sortOrder);
    const dropIndex = siblings.findIndex((n) => n.clientKey === dropKey);
    const insertAt = position === 'before' ? dropIndex : dropIndex + 1;
    siblings.splice(Math.max(insertAt, 0), 0, nextDrag);
  }
  siblings.forEach((n, index) => {
    n.sortOrder = index;
  });
  return next;
}

/** 新增子节点（父为 PART 时自动升级为 ASSEMBLY） */
export function appendChild(
  nodes: LocalNode[],
  parentKey: string | null,
  node: Omit<LocalNode, 'sortOrder' | 'parentClientKey'> & { parentClientKey?: string | null },
): LocalNode[] {
  const next = nodes.map((n) => ({ ...n }));
  const parent = parentKey ? next.find((n) => n.clientKey === parentKey) : undefined;
  if (parent && parent.nodeKind === 'PART') parent.nodeKind = 'ASSEMBLY';
  const siblings = next.filter((n) => (n.parentClientKey ?? null) === (parentKey ?? null));
  next.push({
    ...node,
    parentClientKey: parentKey,
    sortOrder: siblings.length,
  });
  return next;
}

/** 校验（本地，保存前预检；与服务端 R1~R12 对齐的阻断/提示项） */
export function localValidate(nodes: LocalNode[]): LocalIssue[] {
  const issues: LocalIssue[] = [];
  const roots = nodes.filter((n) => !n.parentClientKey);
  if (roots.length === 0) {
    issues.push({ level: 'error', code: 'ROOT_MISSING', message: '缺少根节点' });
  } else if (roots.length > 1) {
    issues.push({ level: 'error', code: 'ROOT_MULTIPLE', message: 'BOM 只能有一个根节点' });
  }
  const root = roots[0];
  const itemNos = computeItemNos(nodes);
  const seenByParent = new Map<string, Set<string>>();
  for (const node of nodes) {
    const label = itemNos.get(node.clientKey) ?? node.clientKey;
    if (!Number.isFinite(Number(node.quantity)) || Number(node.quantity) <= 0) {
      issues.push({
        level: 'error',
        code: 'QTY_INVALID',
        message: `节点 ${label} 用量必须大于 0`,
        clientKey: node.clientKey,
      });
    }
    if (node.nodeKind !== 'REF' && !node.materialId) {
      issues.push({
        level: 'error',
        code: 'MATERIAL_REQUIRED',
        message: `节点 ${label} 未选择物料`,
        clientKey: node.clientKey,
      });
    }
    if (node.nodeKind === 'REF' && !node.refBomNodeId) {
      issues.push({
        level: 'error',
        code: 'REF_TARGET_INVALID',
        message: `节点 ${label} 未指定引用目标`,
        clientKey: node.clientKey,
      });
    }
    if (node.nodeKind === 'PART' && hasChildren(nodes, node.clientKey)) {
      issues.push({
        level: 'warn',
        code: 'PART_HAS_CHILDREN',
        message: `节点 ${label} 标为零件但存在子件（保存时会按部件处理）`,
        clientKey: node.clientKey,
      });
    }
    if (!node.unit) {
      issues.push({
        level: 'warn',
        code: 'UNIT_MISSING',
        message: `节点 ${label} 未设置单位`,
        clientKey: node.clientKey,
      });
    }
    // 与服务端 validateBomTree 对齐的提示项（本地改动后即时校验，不依赖已保存状态）
    if (root && node.parentClientKey === root.clientKey && node.nodeKind === 'PART') {
      issues.push({
        level: 'warn',
        code: 'PART_UNDER_ROOT',
        message: `节点 ${label} 是直接挂在主体根下的零件（允许，建议归入部件）`,
        clientKey: node.clientKey,
      });
    }
    if (node.nodeKind !== 'REF' && node.materialId) {
      const tags = node.material?.tags ?? [];
      if (!tags.some((t) => String(t.tagGroup ?? '') === 'ROLE')) {
        issues.push({
          level: 'warn',
          code: 'TAG_ROLE_MISSING',
          message: `节点 ${label} 物料 ${node.material?.materialNo ?? ''} 缺少结构角色标签`,
          clientKey: node.clientKey,
        });
      }
      if (node.material?.enabled === false) {
        issues.push({
          level: 'warn',
          code: 'MATERIAL_DISABLED',
          message: `节点 ${label} 物料 ${node.material?.materialNo ?? ''} 已停用`,
          clientKey: node.clientKey,
        });
      }
      const parentKey = node.parentClientKey ?? '__root__';
      const set = seenByParent.get(parentKey) ?? new Set<string>();
      if (set.has(node.materialId)) {
        issues.push({
          level: 'warn',
          code: 'DUP_MATERIAL',
          message: `同一父节点下物料重复出现（${label}），可考虑合并数量`,
          clientKey: node.clientKey,
        });
      }
      set.add(node.materialId);
      seenByParent.set(parentKey, set);
    }
  }
  return issues;
}
