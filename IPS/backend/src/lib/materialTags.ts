/**
 * 物料标签工具：标签字典常量、编码串解析、旧字段派生。
 *
 * 约定（docs/BOM与物料主数据重构方案.md §6.1）：
 * - 属性多值用标签；互斥性由分组 `exclusive` 决定（ROLE/SIZE/SOURCE 互斥，CRITICALITY/OTHER 可叠加）。
 * - `Material.nodeType` 为兼容列：新写入由标签派生（deriveLegacyNodeType），读取时标签优先、旧值兜底。
 * - 协作性 = 标签 SRC_COLLAB，旧值 `nodeType === 'COLLABORATION'` 仅作兜底。
 */

export interface TagDef {
  tagCode: string;
  tagName: string;
  tagGroup: TagGroup;
  exclusive: boolean;
  color?: string;
  sortOrder: number;
  /** 是否 P0 写入（预留标签为 false） */
  enabled: boolean;
}

export type TagGroup = 'ROLE' | 'SIZE' | 'SOURCE' | 'CRITICALITY' | 'OTHER';

export const TAG_GROUP_LABEL: Record<TagGroup, string> = {
  ROLE: '结构角色',
  SIZE: '尺寸级别',
  SOURCE: '加工来源',
  CRITICALITY: '关键性',
  OTHER: '管理属性',
};

/** 组内是否互斥（与 MaterialTag.exclusive 保持一致） */
export const TAG_GROUP_EXCLUSIVE: Record<TagGroup, boolean> = {
  ROLE: true,
  SIZE: true,
  SOURCE: true,
  CRITICALITY: false,
  OTHER: false,
};

/** 初始标签字典（16 项：14 启用 + 2 预留） */
export const MATERIAL_TAG_DEFS: TagDef[] = [
  { tagCode: 'ROLE_ROOT', tagName: '维修主体', tagGroup: 'ROLE', exclusive: true, color: '#2f54eb', sortOrder: 1, enabled: true },
  { tagCode: 'ROLE_ASSEMBLY', tagName: '部件', tagGroup: 'ROLE', exclusive: true, color: '#1890ff', sortOrder: 2, enabled: true },
  { tagCode: 'ROLE_PART', tagName: '零件', tagGroup: 'ROLE', exclusive: true, color: '#13c2c2', sortOrder: 3, enabled: true },
  { tagCode: 'SIZE_LARGE', tagName: '大型零件', tagGroup: 'SIZE', exclusive: true, color: '#fa8c16', sortOrder: 1, enabled: true },
  { tagCode: 'SIZE_SMALL', tagName: '小型零件', tagGroup: 'SIZE', exclusive: true, color: '#52c41a', sortOrder: 2, enabled: true },
  { tagCode: 'SRC_COLLAB', tagName: '协作件（委外）', tagGroup: 'SOURCE', exclusive: true, color: '#722ed1', sortOrder: 1, enabled: true },
  { tagCode: 'SRC_SELF', tagName: '自制件', tagGroup: 'SOURCE', exclusive: true, color: '#595959', sortOrder: 2, enabled: true },
  { tagCode: 'SRC_PURCHASE', tagName: '外购件', tagGroup: 'SOURCE', exclusive: true, color: '#8c8c8c', sortOrder: 3, enabled: true },
  { tagCode: 'CRIT_KEY', tagName: '关键件', tagGroup: 'CRITICALITY', exclusive: false, color: '#f5222d', sortOrder: 1, enabled: true },
  { tagCode: 'CRIT_SAFETY', tagName: '安全件', tagGroup: 'CRITICALITY', exclusive: false, color: '#cf1322', sortOrder: 2, enabled: true },
  { tagCode: 'TIER_L1', tagName: '一级零件', tagGroup: 'OTHER', exclusive: false, color: '#d48806', sortOrder: 1, enabled: true },
  { tagCode: 'STD_PART', tagName: '标准件', tagGroup: 'OTHER', exclusive: false, color: '#40a9ff', sortOrder: 2, enabled: true },
  { tagCode: 'CONSUMABLE', tagName: '消耗件', tagGroup: 'OTHER', exclusive: false, color: '#08979c', sortOrder: 3, enabled: true },
  { tagCode: 'ROTABLE', tagName: '周转件', tagGroup: 'OTHER', exclusive: false, color: '#096dd9', sortOrder: 4, enabled: true },
  { tagCode: 'HG_LIMITED', tagName: '有限寿命件', tagGroup: 'OTHER', exclusive: false, sortOrder: 5, enabled: false },
  { tagCode: 'OUTSOURCE_REPAIR', tagName: '委外修理件', tagGroup: 'OTHER', exclusive: false, sortOrder: 6, enabled: false },
];

export const TAG_BY_CODE = new Map(MATERIAL_TAG_DEFS.map((t) => [t.tagCode, t]));

/** 逗号分隔编码串 → 去空去重的标签码数组 */
export function parseTagCodes(tagCodes?: string | null): string[] {
  if (!tagCodes) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(tagCodes).split(',')) {
    const code = raw.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

/** 标签码数组 → 编码串 */
export function joinTagCodes(codes: string[]): string {
  return parseTagCodes(codes.join(',')).join(',');
}

export function hasTag(tagCodes: string | null | undefined, code: string): boolean {
  return parseTagCodes(tagCodes).includes(code);
}

/** 取某分组下的标签（可多选分组返回全部） */
export function tagsInGroup(tagCodes: string | null | undefined, group: TagGroup): string[] {
  return parseTagCodes(tagCodes).filter((code) => TAG_BY_CODE.get(code)?.tagGroup === group);
}

/**
 * 校验标签编码：未知编码、互斥组多选返回错误列表。
 * @param tagCodes 编码数组（调用方已 parse）
 */
export function validateTagCodes(tagCodes: string[]): string[] {
  const errors: string[] = [];
  const unknown = tagCodes.filter((code) => !TAG_BY_CODE.has(code));
  if (unknown.length) errors.push(`未知标签编码: ${unknown.join(', ')}`);

  const byGroup = new Map<TagGroup, string[]>();
  for (const code of tagCodes) {
    const def = TAG_BY_CODE.get(code);
    if (!def) continue;
    const list = byGroup.get(def.tagGroup) ?? [];
    list.push(def.tagCode);
    byGroup.set(def.tagGroup, list);
  }
  for (const [group, codes] of byGroup) {
    if (TAG_GROUP_EXCLUSIVE[group] && codes.length > 1) {
      errors.push(`标签分组 ${TAG_GROUP_LABEL[group]} 互斥，只能选 1 个（当前 ${codes.join(', ')}）`);
    }
  }
  const roles = byGroup.get('ROLE') ?? [];
  if (roles.length === 0) errors.push('必须选择 1 个结构角色标签（ROLE_*）');
  return errors;
}

/**
 * 由标签派生兼容列 `Material.nodeType`。
 * 无 ROLE 标签时返回 fallback（保留原值，不猜测）。
 * @param tagCodes 编码串或编码数组
 */
export function deriveLegacyNodeType(
  tagCodes: string | string[] | null | undefined,
  fallback?: string | null,
): string {
  const tags = Array.isArray(tagCodes) ? parseTagCodes(tagCodes.join(',')) : parseTagCodes(tagCodes);
  if (tags.includes('ROLE_ROOT')) return 'LANDING_GEAR';
  if (tags.includes('ROLE_ASSEMBLY')) return 'MAJOR_ASSEMBLY';
  if (tags.includes('ROLE_PART')) {
    if (tags.includes('SIZE_LARGE')) return 'PART_LARGE';
    if (tags.includes('TIER_L1') && !tags.includes('SIZE_SMALL')) return 'PRIMARY_PART';
    return 'PART_SMALL';
  }
  return fallback || 'PART_SMALL';
}

/** 旧 nodeType → 初始标签（迁移/兜底共用） */
export function defaultTagsForLegacyNodeType(nodeType?: string | null): string[] {
  switch (nodeType) {
    case 'LANDING_GEAR':
      return ['ROLE_ROOT'];
    case 'MAJOR_ASSEMBLY':
      return ['ROLE_ASSEMBLY'];
    case 'PRIMARY_PART':
      return ['ROLE_PART', 'TIER_L1'];
    case 'PART_LARGE':
      return ['ROLE_PART', 'SIZE_LARGE'];
    case 'PART_SMALL':
      return ['ROLE_PART', 'SIZE_SMALL'];
    case 'COLLABORATION':
      return ['ROLE_PART', 'SRC_COLLAB'];
    default:
      return [];
  }
}

/** 物料是否大件：标签优先，旧值兜底（线边库/大件检测站） */
export function isLargeMaterial(material: {
  tagCodes?: string | null;
  nodeType?: string | null;
}): boolean {
  if (hasTag(material.tagCodes, 'SIZE_LARGE')) return true;
  return material.nodeType === 'PART_LARGE';
}

/** 物料是否协作件：标签优先，旧值兜底 */
export function isCollaborationMaterial(material: {
  tagCodes?: string | null;
  nodeType?: string | null;
}): boolean {
  if (hasTag(material.tagCodes, 'SRC_COLLAB')) return true;
  return material.nodeType === 'COLLABORATION';
}

/** 物料结构角色（标签优先，旧值兜底） */
export function materialRole(material: {
  tagCodes?: string | null;
  nodeType?: string | null;
}): 'ROOT' | 'ASSEMBLY' | 'PART' {
  const tags = parseTagCodes(material.tagCodes);
  if (tags.includes('ROLE_ROOT') || material.nodeType === 'LANDING_GEAR') return 'ROOT';
  if (tags.includes('ROLE_ASSEMBLY') || material.nodeType === 'MAJOR_ASSEMBLY') return 'ASSEMBLY';
  return 'PART';
}
