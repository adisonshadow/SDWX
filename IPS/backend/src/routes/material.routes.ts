/**
 * 物料主数据编排路由 (/api/ips/*)
 *
 * 覆盖：物料列表/详情/写入、标签字典、物料族、替代关系。
 * 检索在 BFF 内存完成（EADAF Find 只支持等值过滤，limit ≤ 100）。
 * 详见 docs/BOM与物料主数据重构方案.md §8.1 ~ §8.2。
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import * as repo from '../eadaf/repositories.js';
import { fail, handleError, ok } from '../lib/response.js';
import { parseOr400 } from '../lib/validate.js';
import {
  checkTags,
  derivedNodeType,
  effectiveTagDefs,
  invalidateRefIndex,
  invalidateTagCache,
  loadRefIndex,
  loadTagDict,
  nextSubstitutionNo,
  normalizeEquivalentDirection,
  refCountOf,
  tagChips,
  tagDictMap,
  toMaterialDto,
  toWriteBody,
  type MaterialDto,
  type SubstitutionDto,
} from '../lib/materialService.js';
import {
  TAG_BY_CODE,
  TAG_GROUP_EXCLUSIVE,
  parseTagCodes,
  type TagGroup,
} from '../lib/materialTags.js';

export const materialRouter = Router();
materialRouter.use(authenticate);

const TAG_GROUPS = ['ROLE', 'SIZE', 'SOURCE', 'CRITICALITY', 'OTHER'] as const;
const RELATION_TYPES = ['EQUIVALENT', 'UPGRADE', 'TEMPORARY'] as const;

/** 物料标签输入：数组或逗号串 */
const TagCodesSchema = z.union([z.array(z.string()), z.string()]);

function normalizeTagInput(input: string[] | string | undefined | null): string[] {
  if (input == null) return [];
  return parseTagCodes(Array.isArray(input) ? input.join(',') : input);
}

function lc(value: unknown): string {
  return String(value ?? '').toLowerCase();
}

/** 关键字匹配：编码/名称/规格/型号/行业编码 */
interface KeywordFields {
  materialNo?: string | null;
  name?: string | null;
  spec?: string | null;
  modelNo?: string | null;
  industryCode?: string | null;
  remark?: string | null;
  /** 兼容列（派生写回用） */
  nodeType?: string | null;
}

function matchKeyword(m: KeywordFields, keyword: string): boolean {
  if (!keyword) return true;
  const k = keyword.toLowerCase();
  return [m.materialNo, m.name, m.spec, m.modelNo, m.industryCode, m.remark]
    .map(lc)
    .some((v) => v.includes(k));
}

function parseTagsQuery(raw: unknown): string[] {
  if (raw == null || raw === '') return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ============ 物料列表 ============

materialRouter.get('/materials', async (req, res) => {
  try {
    const q = req.query as Record<string, unknown>;
    const keyword = String(q.keyword ?? '').trim();
    const tags = parseTagsQuery(q.tagCodes ?? q.tags);
    const tagMode = String(q.tagMode ?? 'or') === 'and' ? 'and' : 'or';
    const role = q.role ? String(q.role) : '';
    const enabledParam = q.enabled == null || q.enabled === '' ? null : String(q.enabled) === 'true';
    const seriesId = q.seriesId ? String(q.seriesId) : '';
    const page = Math.max(parseInt(String(q.page ?? '1'), 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(String(q.pageSize ?? '20'), 10) || 20, 1), 200);
    const sort = String(q.sort ?? 'materialNo');
    const withRefs = String(q.withRefs ?? '1') !== '0';

    const all = (await repo.materialRepo.listAll()).items;
    const dict = await tagDictMap();
    const refIndex = withRefs ? await loadRefIndex() : null;

    let filtered = all.filter((m) => {
      if (enabledParam != null && Boolean(m.enabled ?? true) !== enabledParam) return false;
      if (seriesId && m.seriesId !== seriesId) return false;
      if (keyword && !matchKeyword(m, keyword)) return false;
      if (tags.length) {
        const own = parseTagCodes(m.tagCodes);
        const hit = tagMode === 'and' ? tags.every((t) => own.includes(t)) : tags.some((t) => own.includes(t));
        if (!hit) return false;
      }
      if (role) {
        const roleTag = `ROLE_${role}`;
        const own = parseTagCodes(m.tagCodes);
        const matched = own.includes(roleTag) || (role === 'ROOT' && m.nodeType === 'LANDING_GEAR')
          || (role === 'ASSEMBLY' && m.nodeType === 'MAJOR_ASSEMBLY');
        if (!matched) return false;
      }
      return true;
    });

    filtered = filtered.sort((a, b) => {
      if (sort === 'name') return lc(a.name).localeCompare(lc(b.name));
      if (sort === 'createdAt') return lc(b.createdAt).localeCompare(lc(a.createdAt));
      return lc(a.materialNo).localeCompare(lc(b.materialNo));
    });

    const total = filtered.length;
    const start = (page - 1) * pageSize;
    const items: MaterialDto[] = filtered.slice(start, start + pageSize).map((m) => {
      const ref = refIndex?.byMaterial.get(String(m.id));
      return toMaterialDto(m, dict, {
        bomNodes: ref?.bomNodes.length ?? 0,
        operations: ref?.operations.length ?? 0,
      });
    });

    // 过滤栏用的标签分布（基于全量，不受分页影响）
    const stats = new Map<string, number>();
    for (const m of all) {
      for (const code of parseTagCodes(m.tagCodes)) {
        stats.set(code, (stats.get(code) ?? 0) + 1);
      }
    }

    return ok(res, {
      items,
      pagination: {
        total,
        page,
        pageSize,
        totalPages: Math.max(Math.ceil(total / pageSize), total > 0 ? 1 : 0),
        hasNext: start + pageSize < total,
      },
      tagStats: [...stats.entries()].map(([tagCode, count]) => ({ tagCode, count })),
      ...(total > 5000 ? { warning: 'IN_MEMORY_FILTER_LIMIT' } : {}),
    });
  } catch (e) {
    return handleError(res, e);
  }
});

// ============ 物料下拉选项 ============

materialRouter.get('/materials/options', async (req, res) => {
  try {
    const q = req.query as Record<string, unknown>;
    const keyword = String(q.keyword ?? '').trim();
    const tags = parseTagsQuery(q.tagCodes ?? q.tags);
    const role = q.role ? String(q.role) : '';
    const limit = Math.min(Math.max(parseInt(String(q.limit ?? '30'), 10) || 30, 1), 100);
    const includeDisabled = String(q.includeDisabled ?? '0') === '1';

    const all = (await repo.materialRepo.listAll()).items;
    const dict = await tagDictMap();
    const items = all
      .filter((m) => {
        if (!includeDisabled && m.enabled === false) return false;
        if (keyword && !matchKeyword(m, keyword)) return false;
        if (tags.length) {
          const own = parseTagCodes(m.tagCodes);
          if (!tags.some((t) => own.includes(t))) return false;
        }
        if (role) {
          const own = parseTagCodes(m.tagCodes);
          if (!own.includes(`ROLE_${role}`)) return false;
        }
        return true;
      })
      .sort((a, b) => lc(a.materialNo).localeCompare(lc(b.materialNo)))
      .slice(0, limit)
      .map((m) => ({
        value: m.id,
        label: `${m.materialNo} ${m.name ?? ''}`.trim(),
        materialNo: m.materialNo,
        name: m.name,
        spec: m.spec,
        modelNo: m.modelNo,
        unit: m.unit,
        industryCode: m.industryCode,
        manufacturer: m.manufacturer,
        enabled: m.enabled !== false,
        tags: tagChips(m.tagCodes, dict),
        role: parseTagCodes(m.tagCodes).find((c) => c.startsWith('ROLE_')) ?? null,
        nodeType: m.nodeType,
      }));
    return ok(res, { items });
  } catch (e) {
    return handleError(res, e);
  }
});

// ============ 物料详情 ============

materialRouter.get('/materials/:id', async (req, res) => {
  try {
    const material = await repo.materialRepo.get(req.params.id);
    if (!material?.id) return fail(res, 404, '物料不存在', null);

    const dict = await tagDictMap();
    const refIndex = await loadRefIndex();
    const ref = refIndex.byMaterial.get(material.id);
    const dto = toMaterialDto(material, dict, {
      bomNodes: ref?.bomNodes.length ?? 0,
      operations: ref?.operations.length ?? 0,
    });

    const series = material.seriesId ? await repo.materialSeriesRepo.get(material.seriesId) : null;

    const substitutions = await substitutionsFor(material.id);

    return ok(res, {
      material: dto,
      series,
      substitutions,
      references: {
        bomNodes: ref?.bomNodes ?? [],
        operations: ref?.operations ?? [],
      },
      derived: {
        nodeType: material.nodeType,
        isLarge: dto.isLarge,
        isCollaboration: dto.isCollaboration,
      },
    });
  } catch (e) {
    return handleError(res, e);
  }
});

// ============ 物料写入 ============

const MaterialBodySchema = z.object({
  materialNo: z.string().min(1).max(64).optional(),
  name: z.string().max(256).nullable().optional(),
  spec: z.string().max(128).nullable().optional(),
  modelNo: z.string().max(64).nullable().optional(),
  industryCode: z.string().max(64).nullable().optional(),
  manufacturer: z.string().max(128).nullable().optional(),
  unit: z.string().max(16).nullable().optional(),
  tagCodes: TagCodesSchema.optional(),
  seriesId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  independentRepair: z.boolean().optional(),
  remark: z.string().nullable().optional(),
  outsourceType: z.string().max(64).nullable().optional(),
  outsourceParty: z.string().max(128).nullable().optional(),
  binCode: z.string().max(64).nullable().optional(),
});

/** 标签校验 + 派生兼容列 */
async function buildMaterialWrite(
  body: z.infer<typeof MaterialBodySchema>,
  opts: { creating: boolean; current?: KeywordFields },
): Promise<{ payload: Record<string, unknown> } | { error: string }> {
  const payload: Record<string, unknown> = toWriteBody({
    name: body.name ?? undefined,
    spec: body.spec ?? undefined,
    modelNo: body.modelNo ?? undefined,
    industryCode: body.industryCode ?? undefined,
    manufacturer: body.manufacturer ?? undefined,
    unit: body.unit ?? undefined,
    seriesId: body.seriesId ?? undefined,
    enabled: body.enabled,
    independentRepair: body.independentRepair,
    remark: body.remark ?? undefined,
    outsourceType: body.outsourceType ?? undefined,
    outsourceParty: body.outsourceParty ?? undefined,
    binCode: body.binCode ?? undefined,
  });

  // 物料族：传 uuid 时校验存在；显式传 null 表示解除（仅更新允许，EADAF MaterialUpdate 接口已放开 null）
  if (body.seriesId) {
    const series = await repo.materialSeriesRepo.get(body.seriesId).catch(() => null);
    if (!series?.id) return { error: `所属物料族不存在：${body.seriesId}` };
    payload.seriesId = body.seriesId;
  } else if (body.seriesId === null && !opts.creating) {
    payload.seriesId = null;
  }

  if (body.materialNo) payload.materialNo = body.materialNo.trim();

  let tags: string[] | null = null;
  if (body.tagCodes !== undefined) {
    tags = normalizeTagInput(body.tagCodes);
    // 以实时标签字典校验（支持自定义标签；未知/停用/互斥/缺 ROLE 均拦截）
    const errors = await checkTags(tags);
    if (errors.length) return { error: errors.join('；') };
    payload.tagCodes = tags.join(',');
  } else if (opts.creating) {
    return { error: '必须选择结构角色标签（ROLE_*）' };
  }

  // 兼容列 nodeType 由标签派生；未传标签时保留原值
  if (tags && tags.length) {
    payload.nodeType = derivedNodeType(tags.join(','), opts.current?.nodeType);
  }

  if (opts.creating) {
    payload.unit = payload.unit ?? '件';
    payload.enabled = payload.enabled ?? true;
    payload.independentRepair = payload.independentRepair ?? false;
  }
  return { payload };
}

materialRouter.post('/materials', async (req, res) => {
  try {
    const body = parseOr400(req, res, MaterialBodySchema);
    if (!body) return;
    if (!body.materialNo) return fail(res, 400, 'materialNo 必填', null);
    if (!body.name) return fail(res, 400, 'name 必填', null);

    const exists = await repo.materialRepo.getByMaterialNo(body.materialNo.trim());
    if (exists) return fail(res, 400, `物料编码已存在：${body.materialNo}`, null);

    const built = await buildMaterialWrite(body, { creating: true });
    if ('error' in built) return fail(res, 400, built.error, null);

    const created = await repo.materialRepo.create(built.payload);
    invalidateRefIndex();
    const dict = await tagDictMap();
    return ok(res, {
      material: toMaterialDto(created, dict, { bomNodes: 0, operations: 0 }),
    });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.patch('/materials/:id', async (req, res) => {
  try {
    const body = parseOr400(req, res, MaterialBodySchema);
    if (!body) return;
    const current = await repo.materialRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '物料不存在', null);

    if (body.materialNo && body.materialNo.trim() !== current.materialNo) {
      const dup = await repo.materialRepo.getByMaterialNo(body.materialNo.trim());
      if (dup) return fail(res, 400, `物料编码已存在：${body.materialNo}`, null);
    }

    const built = await buildMaterialWrite(body, { creating: false, current });
    if ('error' in built) return fail(res, 400, built.error, null);
    if (Object.keys(built.payload).length === 0) return fail(res, 400, '没有可更新的字段', null);

    const updated = await repo.materialRepo.update(current.id, built.payload);
    invalidateRefIndex();
    const dict = await tagDictMap();
    const refCount = await refCountOf(current.id);
    return ok(res, { material: toMaterialDto(updated, dict, refCount) });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.post('/materials/:id/duplicate', async (req, res) => {
  try {
    const current = await repo.materialRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '物料不存在', null);
    const body = (req.body ?? {}) as { materialNo?: string; name?: string };
    const materialNo = (body.materialNo ?? `${current.materialNo}-C`).trim();
    const dup = await repo.materialRepo.getByMaterialNo(materialNo);
    if (dup) return fail(res, 400, `物料编码已存在：${materialNo}`, null);

    const created = await repo.materialRepo.create(
      toWriteBody({
        materialNo,
        name: body.name ?? `${current.name ?? current.materialNo}（副本）`,
        spec: current.spec ?? undefined,
        modelNo: current.modelNo ?? undefined,
        industryCode: undefined,
        manufacturer: current.manufacturer ?? undefined,
        unit: current.unit ?? '件',
        tagCodes: current.tagCodes ?? undefined,
        nodeType: current.nodeType,
        independentRepair: current.independentRepair ?? false,
        enabled: true,
        binCode: current.binCode ?? undefined,
        remark: current.remark ?? undefined,
      }),
    );
    const dict = await tagDictMap();
    return ok(res, {
      material: toMaterialDto(created, dict, { bomNodes: 0, operations: 0 }),
    });
  } catch (e) {
    return handleError(res, e);
  }
});

// ============ 标签字典 ============

materialRouter.get('/material-tags', async (_req, res) => {
  try {
    invalidateTagCache();
    const tags = await loadTagDict();
    const materials = (await repo.materialRepo.listAll()).items;
    const usedCount = new Map<string, number>();
    for (const m of materials) {
      for (const code of parseTagCodes(m.tagCodes)) {
        usedCount.set(code, (usedCount.get(code) ?? 0) + 1);
      }
    }
    const items = tags
      .slice()
      .sort((a, b) => {
        const ga = TAG_GROUPS.indexOf(String(a.tagGroup ?? 'OTHER') as (typeof TAG_GROUPS)[number]);
        const gb = TAG_GROUPS.indexOf(String(b.tagGroup ?? 'OTHER') as (typeof TAG_GROUPS)[number]);
        if (ga !== gb) return ga - gb;
        return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      })
      .map((t) => ({ ...t, usedCount: usedCount.get(t.tagCode) ?? 0 }));
    return ok(res, {
      items,
      groups: TAG_GROUPS.map((group) => ({
        group,
        exclusive: TAG_GROUP_EXCLUSIVE[group],
        tags: items.filter((t) => t.tagGroup === group),
      })),
    });
  } catch (e) {
    return handleError(res, e);
  }
});

const TagBodySchema = z.object({
  tagCode: z.string().min(1).max(64).optional(),
  tagName: z.string().min(1).max(128).optional(),
  tagGroup: z.enum(TAG_GROUPS).optional(),
  exclusive: z.boolean().optional(),
  color: z.string().max(16).nullable().optional(),
  sortOrder: z.number().int().optional(),
  enabled: z.boolean().optional(),
  remark: z.string().nullable().optional(),
});

materialRouter.post('/material-tags', async (req, res) => {
  try {
    const body = parseOr400(req, res, TagBodySchema);
    if (!body) return;
    if (!body.tagCode || !body.tagName || !body.tagGroup) {
      return fail(res, 400, 'tagCode / tagName / tagGroup 必填', null);
    }
    const code = body.tagCode.trim().toUpperCase();
    if (TAG_BY_CODE.has(code)) return fail(res, 400, `标签编码已存在（内置）：${code}`, null);
    const exists = await repo.materialTagRepo.getByCode(code);
    if (exists) return fail(res, 400, `标签编码已存在：${code}`, null);

    const created = await repo.materialTagRepo.create(
      toWriteBody({
        tagCode: code,
        tagName: body.tagName.trim(),
        name: body.tagName.trim(),
        tagGroup: body.tagGroup,
        exclusive: body.exclusive ?? TAG_GROUP_EXCLUSIVE[body.tagGroup],
        color: body.color ?? undefined,
        sortOrder: body.sortOrder ?? 0,
        enabled: body.enabled ?? true,
        remark: body.remark ?? undefined,
      }),
    );
    invalidateTagCache();
    return ok(res, { tag: created });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.patch('/material-tags/:id', async (req, res) => {
  try {
    const body = parseOr400(req, res, TagBodySchema);
    if (!body) return;
    const current = await repo.materialTagRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '标签不存在', null);

    const payload = toWriteBody({
      tagName: body.tagName ?? undefined,
      name: body.tagName ?? undefined,
      tagGroup: body.tagGroup ?? undefined,
      exclusive: body.exclusive,
      color: body.color ?? undefined,
      sortOrder: body.sortOrder,
      enabled: body.enabled,
      remark: body.remark ?? undefined,
    });
    if (Object.keys(payload).length === 0) return fail(res, 400, '没有可更新的字段', null);
    const updated = await repo.materialTagRepo.update(current.id, payload);
    invalidateTagCache();
    return ok(res, { tag: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.delete('/material-tags/:id', async (req, res) => {
  try {
    const current = await repo.materialTagRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '标签不存在', null);
    if (TAG_BY_CODE.has(current.tagCode)) {
      return fail(res, 400, `内置标签不可删除，请改为停用：${current.tagCode}`, null);
    }
    const materials = (await repo.materialRepo.listAll()).items;
    const used = materials.filter((m) => parseTagCodes(m.tagCodes).includes(current.tagCode));
    if (used.length > 0) {
      return fail(
        res,
        400,
        `标签被 ${used.length} 个物料引用，不能删除（可改为停用）：${used
          .slice(0, 5)
          .map((m) => m.materialNo)
          .join(', ')}`,
        null,
      );
    }
    await repo.materialTagRepo.delete(current.id);
    invalidateTagCache();
    return ok(res, { id: current.id, deleted: true });
  } catch (e) {
    return handleError(res, e);
  }
});

// ============ 物料族 ============

const SeriesBodySchema = z.object({
  seriesCode: z.string().min(1).max(64).optional(),
  seriesName: z.string().max(128).nullable().optional(),
  baseNo: z.string().max(64).nullable().optional(),
  category: z.string().max(32).nullable().optional(),
  enabled: z.boolean().optional(),
  remark: z.string().nullable().optional(),
});

materialRouter.get('/material-series', async (_req, res) => {
  try {
    const [series, materials] = await Promise.all([
      repo.materialSeriesRepo.listAll(),
      repo.materialRepo.listAll(),
    ]);
    const membersBySeries = new Map<string, typeof materials.items>();
    for (const m of materials.items) {
      if (!m.seriesId) continue;
      const arr = membersBySeries.get(m.seriesId) ?? [];
      arr.push(m);
      membersBySeries.set(m.seriesId, arr);
    }
    const items = series.items.map((s) => ({
      ...s,
      members: (membersBySeries.get(String(s.id)) ?? []).map((m) => ({
        id: m.id,
        materialNo: m.materialNo,
        name: m.name,
        modelNo: m.modelNo,
        unit: m.unit,
        enabled: m.enabled !== false,
      })),
    }));
    return ok(res, { items });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.post('/material-series', async (req, res) => {
  try {
    const body = parseOr400(req, res, SeriesBodySchema);
    if (!body) return;
    if (!body.seriesCode) return fail(res, 400, 'seriesCode 必填', null);
    const code = body.seriesCode.trim();
    const exists = await repo.materialSeriesRepo.getByCode(code);
    if (exists) return fail(res, 400, `物料族编码已存在：${code}`, null);
    const created = await repo.materialSeriesRepo.create(
      toWriteBody({
        seriesCode: code,
        seriesName: body.seriesName ?? code,
        name: body.seriesName ?? code,
        baseNo: body.baseNo ?? undefined,
        category: body.category ?? undefined,
        enabled: body.enabled ?? true,
        remark: body.remark ?? undefined,
      }),
    );
    return ok(res, { series: created });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.patch('/material-series/:id', async (req, res) => {
  try {
    const body = parseOr400(req, res, SeriesBodySchema);
    if (!body) return;
    const current = await repo.materialSeriesRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '物料族不存在', null);
    const payload = toWriteBody({
      seriesName: body.seriesName ?? undefined,
      name: body.seriesName ?? undefined,
      baseNo: body.baseNo ?? undefined,
      category: body.category ?? undefined,
      enabled: body.enabled,
      remark: body.remark ?? undefined,
    });
    if (Object.keys(payload).length === 0) return fail(res, 400, '没有可更新的字段', null);
    const updated = await repo.materialSeriesRepo.update(current.id, payload);
    return ok(res, { series: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.delete('/material-series/:id', async (req, res) => {
  try {
    const current = await repo.materialSeriesRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '物料族不存在', null);
    const materials = (await repo.materialRepo.listAll()).items;
    const members = materials.filter((m) => m.seriesId === current.id);
    if (members.length > 0) {
      return fail(
        res,
        400,
        `物料族被 ${members.length} 个物料引用，请先解除归属：${members
          .slice(0, 5)
          .map((m) => m.materialNo)
          .join(', ')}`,
        null,
      );
    }
    await repo.materialSeriesRepo.delete(current.id);
    return ok(res, { id: current.id, deleted: true });
  } catch (e) {
    return handleError(res, e);
  }
});

// ============ 替代关系 ============

async function substitutionsFor(materialId: string): Promise<SubstitutionDto[]> {
  const list = await repo.materialSubstitutionRepo.listByMaterial(materialId);
  const materialIds = [...new Set(list.flatMap((s) => [s.fromMaterialId, s.toMaterialId]))];
  const materials = (await repo.materialRepo.listAll()).items;
  const byId = new Map(materials.map((m) => [m.id, m]));
  void materialIds;
  return list
    .filter((s) => s.enabled !== false)
    .map((s) => ({
      ...s,
      fromMaterialNo: byId.get(s.fromMaterialId)?.materialNo ?? null,
      fromMaterialName: byId.get(s.fromMaterialId)?.name ?? null,
      toMaterialNo: byId.get(s.toMaterialId)?.materialNo ?? null,
      toMaterialName: byId.get(s.toMaterialId)?.name ?? null,
    }));
}

materialRouter.get('/material-substitutions', async (req, res) => {
  try {
    const q = req.query as Record<string, unknown>;
    const materialId = q.materialId ? String(q.materialId) : '';
    const list = materialId
      ? await repo.materialSubstitutionRepo.listByMaterial(materialId)
      : (await repo.materialSubstitutionRepo.listAll()).items;
    const materials = (await repo.materialRepo.listAll()).items;
    const byId = new Map(materials.map((m) => [m.id, m]));
    const items: SubstitutionDto[] = list.map((s) => ({
      ...s,
      fromMaterialNo: byId.get(s.fromMaterialId)?.materialNo ?? null,
      fromMaterialName: byId.get(s.fromMaterialId)?.name ?? null,
      toMaterialNo: byId.get(s.toMaterialId)?.materialNo ?? null,
      toMaterialName: byId.get(s.toMaterialId)?.name ?? null,
    }));
    return ok(res, { items });
  } catch (e) {
    return handleError(res, e);
  }
});

const SubstitutionBodySchema = z.object({
  fromMaterialId: z.string().min(1),
  toMaterialId: z.string().min(1),
  relationType: z.enum(RELATION_TYPES),
  scopeModel: z.string().max(64).nullable().optional(),
  scopeBatch: z.string().max(64).nullable().optional(),
  effectiveFrom: z.string().nullable().optional(),
  effectiveTo: z.string().nullable().optional(),
  approvalNo: z.string().max(64).nullable().optional(),
  enabled: z.boolean().optional(),
  remark: z.string().nullable().optional(),
});

/** 等效关系图：检测加入新边后是否成环 */
function wouldCreateCycle(
  existing: { fromMaterialId: string; toMaterialId: string }[],
  fromId: string,
  toId: string,
): boolean {
  const adj = new Map<string, string[]>();
  for (const e of existing) {
    const arr = adj.get(e.fromMaterialId) ?? [];
    arr.push(e.toMaterialId);
    adj.set(e.fromMaterialId, arr);
    // 等效视为无向
    const back = adj.get(e.toMaterialId) ?? [];
    back.push(e.fromMaterialId);
    adj.set(e.toMaterialId, back);
  }
  const stack = [toId];
  const seen = new Set<string>([fromId]);
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === fromId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of adj.get(cur) ?? []) stack.push(next);
  }
  return false;
}

materialRouter.post('/material-substitutions', async (req, res) => {
  try {
    const body = parseOr400(req, res, SubstitutionBodySchema);
    if (!body) return;
    if (body.fromMaterialId === body.toMaterialId) {
      return fail(res, 400, '原物料与替代物料不能相同', null);
    }
    const [from, to] = await Promise.all([
      repo.materialRepo.get(body.fromMaterialId),
      repo.materialRepo.get(body.toMaterialId),
    ]);
    if (!from?.id) return fail(res, 400, '原物料不存在', null);
    if (!to?.id) return fail(res, 400, '替代物料不存在', null);
    if (body.relationType === 'TEMPORARY' && !body.effectiveFrom && !body.effectiveTo) {
      return fail(res, 400, '临时替代必须填写生效或失效日期', null);
    }

    const all = (await repo.materialSubstitutionRepo.listAll()).items.filter((s) => s.enabled !== false);
    const duplicated = all.find(
      (s) =>
        s.relationType === body.relationType &&
        ((s.fromMaterialId === from.id && s.toMaterialId === to.id) ||
          (body.relationType === 'EQUIVALENT' &&
            s.fromMaterialId === to.id &&
            s.toMaterialId === from.id)),
    );
    if (duplicated) return fail(res, 400, '相同的替代关系已存在', null);

    const normalized = normalizeEquivalentDirection(
      from.id,
      to.id,
      from.materialNo,
      to.materialNo,
      body.relationType,
    );

    if (body.relationType === 'EQUIVALENT') {
      if (wouldCreateCycle(all, normalized.fromMaterialId, normalized.toMaterialId)) {
        return fail(res, 400, '等效互换关系会形成闭环，请先解除既有关系', null);
      }
    }

    let substitutionNo = nextSubstitutionNo(all.length + 1);
    for (let i = 0; i < 20; i += 1) {
      const hit = all.some((s) => s.substitutionNo === substitutionNo);
      if (!hit) break;
      substitutionNo = nextSubstitutionNo(all.length + 2 + i);
    }

    const created = await repo.materialSubstitutionRepo.create(
      toWriteBody({
        substitutionNo,
        fromMaterialId: normalized.fromMaterialId,
        toMaterialId: normalized.toMaterialId,
        relationType: body.relationType,
        scopeModel: body.scopeModel ?? undefined,
        scopeBatch: body.scopeBatch ?? undefined,
        effectiveFrom: body.effectiveFrom ?? undefined,
        effectiveTo: body.effectiveTo ?? undefined,
        approvalNo: body.approvalNo ?? undefined,
        enabled: body.enabled ?? true,
        remark: body.remark ?? undefined,
        name: `${from.materialNo} ⇄ ${to.materialNo}`,
      }),
    );
    return ok(res, { substitution: created });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.patch('/material-substitutions/:id', async (req, res) => {
  try {
    const current = await repo.materialSubstitutionRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '替代关系不存在', null);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const payload = toWriteBody({
      scopeModel: body.scopeModel ?? undefined,
      scopeBatch: body.scopeBatch ?? undefined,
      effectiveFrom: body.effectiveFrom ?? undefined,
      effectiveTo: body.effectiveTo ?? undefined,
      approvalNo: body.approvalNo ?? undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      remark: body.remark ?? undefined,
    });
    if (Object.keys(payload).length === 0) return fail(res, 400, '没有可更新的字段', null);
    const updated = await repo.materialSubstitutionRepo.update(current.id, payload);
    return ok(res, { substitution: updated });
  } catch (e) {
    return handleError(res, e);
  }
});

materialRouter.delete('/material-substitutions/:id', async (req, res) => {
  try {
    const current = await repo.materialSubstitutionRepo.get(req.params.id);
    if (!current?.id) return fail(res, 404, '替代关系不存在', null);
    await repo.materialSubstitutionRepo.delete(current.id);
    return ok(res, { id: current.id, deleted: true });
  } catch (e) {
    return handleError(res, e);
  }
});

/** 供 craft.routes 复用的标签定义加载（避免循环依赖） */
export async function loadTagDefsForCraft() {
  return effectiveTagDefs();
}

export type { TagGroup };
