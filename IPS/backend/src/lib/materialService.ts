/**
 * 物料主数据服务层：标签字典缓存、物料 DTO、被引用索引、写入体规范化。
 *
 * 设计约束（EADAF）：
 * - Find 只支持等值过滤，标签/关键字检索在 BFF 内存完成（详见方案 §6.5）。
 * - Gateway 写入按实体字段做严格校验（zod .strict()）：未知字段直接 400，
 *   可空字符串字段不接受 null（只能省略或传 ''）。因此写入前统一走 toWriteBody()。
 */
import type {
  Material,
  MaterialSubstitution,
  MaterialTag,
  ProcessOperationMaterial,
} from '@fmms/shared/ips';
import * as repo from '../eadaf/repositories.js';
import {
  MATERIAL_TAG_DEFS,
  TAG_BY_CODE,
  TAG_GROUP_EXCLUSIVE,
  deriveLegacyNodeType,
  isCollaborationMaterial,
  isLargeMaterial,
  materialRole,
  parseTagCodes,
  tagsInGroup,
  validateTagCodes,
  type TagDef,
  type TagGroup,
} from './materialTags.js';

/** 标签字典缓存（60s；写入标签时失效） */
let tagCache: { at: number; tags: MaterialTag[] } | null = null;
const TAG_TTL_MS = 60_000;

export function invalidateTagCache(): void {
  tagCache = null;
}

export async function loadTagDict(): Promise<MaterialTag[]> {
  if (tagCache && Date.now() - tagCache.at < TAG_TTL_MS) return tagCache.tags;
  try {
    const res = await repo.materialTagRepo.listAll();
    const tags = res.items.filter((t) => t.tagCode);
    tagCache = { at: Date.now(), tags };
    return tags;
  } catch {
    // 平台未就绪时退回静态字典，保证页面可读
    return MATERIAL_TAG_DEFS.map((d) => ({
      tagCode: d.tagCode,
      tagName: d.tagName,
      tagGroup: d.tagGroup,
      exclusive: d.exclusive,
      color: d.color ?? null,
      sortOrder: d.sortOrder,
      enabled: d.enabled,
    })) as MaterialTag[];
  }
}

/** 有效标签字典（内置默认 + 实时 DB 字典，含自定义标签与启停状态），供校验/展示 */
export async function effectiveTagDefs(): Promise<TagDef[]> {
  const tags = await loadTagDict();
  const defs = new Map<string, TagDef>();
  for (const fallback of MATERIAL_TAG_DEFS) defs.set(fallback.tagCode, { ...fallback });
  for (const live of tags) {
    if (!live.tagCode) continue;
    const fallback = TAG_BY_CODE.get(live.tagCode);
    const group = ((live.tagGroup as TagGroup) || fallback?.tagGroup || 'OTHER') as TagGroup;
    // DB 为唯一真相源：自定义标签与内置标签的启停/名称/分组/互斥均以库中记录为准
    defs.set(live.tagCode, {
      tagCode: live.tagCode,
      tagName: live.tagName || fallback?.tagName || live.tagCode,
      tagGroup: group,
      exclusive: live.exclusive ?? fallback?.exclusive ?? TAG_GROUP_EXCLUSIVE[group] ?? false,
      color: live.color ?? fallback?.color,
      sortOrder: live.sortOrder ?? fallback?.sortOrder ?? 0,
      enabled: live.enabled !== false,
    });
  }
  return [...defs.values()];
}

export interface TagChip {
  tagCode: string;
  tagName: string;
  tagGroup: string;
  color?: string | null;
}

export interface MaterialRefCount {
  bomNodes: number;
  operations: number;
}

export interface MaterialDto extends Material {
  tags: TagChip[];
  role: 'ROOT' | 'ASSEMBLY' | 'PART';
  isLarge: boolean;
  isCollaboration: boolean;
  refCount: MaterialRefCount;
}

/** 标签编码 → 展示 chip（未知标签原样透出，便于发现脏数据） */
export function tagChips(tagCodes: string | null | undefined, dict?: Map<string, MaterialTag>): TagChip[] {
  return parseTagCodes(tagCodes).map((code) => {
    const live = dict?.get(code);
    const def = TAG_BY_CODE.get(code);
    return {
      tagCode: code,
      tagName: live?.tagName || def?.tagName || code,
      tagGroup: (live?.tagGroup as string) || def?.tagGroup || 'OTHER',
      color: live?.color ?? def?.color ?? null,
    };
  });
}

export async function tagDictMap(): Promise<Map<string, MaterialTag>> {
  const tags = await loadTagDict();
  return new Map(tags.map((t) => [t.tagCode, t]));
}

// ============ 被引用索引（BOM 节点 / 工序物料） ============

export interface BomRefInfo {
  bomNodeId: string;
  bomSchemeId: string;
  bomNo?: string | null;
  schemeName?: string | null;
  productModel?: string | null;
  versionStatus?: string | null;
  itemNo?: string | null;
  pathLabel?: string | null;
  quantity?: number | null;
}

export interface OperationRefInfo {
  operationMaterialId: string;
  operationId: string;
  operationNo?: string | null;
  operationName?: string | null;
  quantity?: number | null;
}

export interface RefIndex {
  at: number;
  byMaterial: Map<
    string,
    { bomNodes: BomRefInfo[]; operations: OperationRefInfo[] }
  >;
}

let refCache: RefIndex | null = null;
const REF_TTL_MS = 20_000;

/** 清空被引用索引缓存（BOM / 工序写入后调用） */
export function invalidateRefIndex(): void {
  refCache = null;
}

function buildPathLabels(
  nodes: { id?: string; parentId?: string | null; bizNo?: string | null; name?: string | null }[],
): Map<string, string> {
  const byId = new Map(nodes.filter((n) => n.id).map((n) => [n.id as string, n]));
  const labelCache = new Map<string, string>();
  const labelOf = (id: string, depth = 0): string => {
    if (labelCache.has(id)) return labelCache.get(id)!;
    const node = byId.get(id);
    if (!node || depth > 32) return '';
    const self = (node.bizNo ? `${node.bizNo} ` : '') + (node.name ?? '');
    const parentId = node.parentId ?? '';
    const parent = parentId ? labelOf(parentId, depth + 1) : '';
    const label = parent ? `${parent}/${self}` : self;
    labelCache.set(id, label);
    return label;
  };
  const out = new Map<string, string>();
  for (const node of nodes) {
    if (!node.id) continue;
    out.set(node.id, labelOf(node.id));
  }
  return out;
}

export async function loadRefIndex(): Promise<RefIndex> {
  if (refCache && Date.now() - refCache.at < REF_TTL_MS) return refCache;

  const [schemes, opMats, operations] = await Promise.all([
    repo.bomSchemeRepo.listAll().catch(() => ({ items: [] })),
    repo.processOperationMaterialRepo
      .listAll()
      .catch(() => ({ items: [] as ProcessOperationMaterial[] })),
    repo.processOperationRepo.listAll().catch(() => ({ items: [] })),
  ]);

  const nodesPerScheme = await Promise.all(
    (schemes.items ?? []).map((s) =>
      s.id
        ? repo.bomSchemeNodeRepo.listAllByScheme(s.id).catch(() => ({ items: [] }))
        : Promise.resolve({ items: [] }),
    ),
  );
  const nodes = { items: nodesPerScheme.flatMap((r) => r.items) };

  const schemeById = new Map((schemes.items ?? []).map((s) => [s.id, s]));
  const nodesByScheme = new Map<string, typeof nodes.items>();
  for (const node of nodes.items) {
    const key = String(node.bomSchemeId ?? '');
    const arr = nodesByScheme.get(key) ?? [];
    arr.push(node);
    nodesByScheme.set(key, arr);
  }
  const pathLabelByNode = new Map<string, string>();
  for (const list of nodesByScheme.values()) {
    for (const [k, v] of buildPathLabels(list)) pathLabelByNode.set(k, v);
  }
  const opById = new Map((operations.items ?? []).map((o) => [o.id, o]));

  const byMaterial = new Map<string, { bomNodes: BomRefInfo[]; operations: OperationRefInfo[] }>();
  const entry = (materialId: string) => {
    const found = byMaterial.get(materialId) ?? { bomNodes: [], operations: [] };
    byMaterial.set(materialId, found);
    return found;
  };

  for (const node of nodes.items) {
    if (!node.materialId) continue;
    const scheme = schemeById.get(node.bomSchemeId);
    entry(node.materialId).bomNodes.push({
      bomNodeId: node.id ?? '',
      bomSchemeId: node.bomSchemeId,
      bomNo: scheme?.bomNo ?? null,
      schemeName: scheme?.name ?? null,
      productModel: scheme?.productModel ?? null,
      versionStatus: scheme?.versionStatus ?? null,
      itemNo: node.bizNo ?? null,
      pathLabel: node.id ? pathLabelByNode.get(node.id) ?? null : null,
      quantity: node.quantity == null ? null : Number(node.quantity),
    });
  }
  for (const om of opMats.items) {
    if (!om.materialId) continue;
    const op = opById.get(om.operationId);
    entry(om.materialId).operations.push({
      operationMaterialId: om.id ?? '',
      operationId: om.operationId,
      operationNo: op?.operationNo ?? null,
      operationName: op?.name ?? null,
      quantity: om.quantity == null ? null : Number(om.quantity),
    });
  }

  refCache = { at: Date.now(), byMaterial };
  return refCache;
}

export async function refCountOf(materialId: string): Promise<MaterialRefCount> {
  const index = await loadRefIndex();
  const found = index.byMaterial.get(materialId);
  return {
    bomNodes: found?.bomNodes.length ?? 0,
    operations: found?.operations.length ?? 0,
  };
}

/** 组装物料 DTO（含标签 chip、派生角色/尺寸/协作、被引用计数） */
export function toMaterialDto(m: Material, dict: Map<string, MaterialTag>, refCount: MaterialRefCount): MaterialDto {
  return {
    ...m,
    tags: tagChips(m.tagCodes, dict),
    role: materialRole(m),
    isLarge: isLargeMaterial(m),
    isCollaboration: isCollaborationMaterial(m),
    refCount,
  };
}

// ============ 写入体规范化 ============

/**
 * 客户端 body → EADAF 可接受体。
 * - 丢掉 undefined / null（EADAF 严格 schema 不接受 null）
 * - 字符串字段允许 ''（用于清空）；其余类型原样
 */
export function toWriteBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined || v === null) continue;
    out[k] = v;
  }
  return out;
}

/** 由标签派生兼容列 nodeType；供物料/BOM 节点写入使用 */
export function derivedNodeType(tagCodes: string | null | undefined, fallback?: string | null): string {
  return deriveLegacyNodeType(tagCodes, fallback);
}

/**
 * 校验标签（以实时 DB 字典为准，含自定义标签与启停），返回错误列表。
 * - 未知编码、已停用标签、互斥组多选、缺少结构角色 ROLE 均报错。
 */
export async function checkTags(tagCodes: string[]): Promise<string[]> {
  const defs = await effectiveTagDefs();
  const byCode = new Map(defs.map((d) => [d.tagCode, d]));
  const errors: string[] = [];
  const unknown = tagCodes.filter((code) => !byCode.has(code));
  if (unknown.length) errors.push(`未知标签编码: ${unknown.join(', ')}`);
  const disabled = tagCodes.filter((code) => byCode.get(code)?.enabled === false);
  if (disabled.length) errors.push(`标签已停用: ${disabled.join(', ')}`);

  const byGroup = new Map<string, string[]>();
  for (const code of tagCodes) {
    const def = byCode.get(code);
    if (!def) continue;
    const list = byGroup.get(def.tagGroup) ?? [];
    list.push(def.tagCode);
    byGroup.set(def.tagGroup, list);
  }
  for (const [group, codes] of byGroup) {
    const exclusive =
      codes.some((c) => byCode.get(c)?.exclusive === true) ||
      TAG_GROUP_EXCLUSIVE[group as TagGroup] === true;
    if (exclusive && codes.length > 1) {
      errors.push(`标签分组 ${group} 互斥，只能选 1 个（当前 ${codes.join(', ')}）`);
    }
  }
  const roleCount = tagCodes.filter((code) => byCode.get(code)?.tagGroup === 'ROLE').length;
  if (roleCount === 0) errors.push('必须选择 1 个结构角色标签（ROLE_*）');
  return errors;
}

/** 生成替代关系编号 SUB-yyyymm-###（并发下可能撞号，调用方负责重试） */
export function nextSubstitutionNo(seq: number): string {
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  return `SUB-${ym}-${String(seq).padStart(3, '0')}`;
}

/** 标签分组 → 该物料的标签码（按分组） */
export function tagsOfGroup(tagCodes: string | null | undefined, group: TagGroup): string[] {
  return tagsInGroup(tagCodes, group);
}

/** 替代关系展示：EQUIVALENT 双向合并（from 取编码较小者） */
export function normalizeEquivalentDirection(
  fromId: string,
  toId: string,
  fromNo: string,
  toNo: string,
  relationType: string,
): { fromMaterialId: string; toMaterialId: string } {
  if (relationType === 'EQUIVALENT' && toNo < fromNo) {
    return { fromMaterialId: toId, toMaterialId: fromId };
  }
  return { fromMaterialId: fromId, toMaterialId: toId };
}

/** 替代关系 DTO：补充对端物料信息 */
export interface SubstitutionDto extends MaterialSubstitution {
  fromMaterialNo?: string | null;
  fromMaterialName?: string | null;
  toMaterialNo?: string | null;
  toMaterialName?: string | null;
}
