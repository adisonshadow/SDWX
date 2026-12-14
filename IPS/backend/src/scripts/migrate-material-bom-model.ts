/**
 * 物料主数据 / BOM 重构：历史数据迁移（幂等，默认 dry-run）
 *
 * 见 docs/BOM与物料主数据重构方案.md §9.4（M1~M8）：
 *   M1 写入标签字典（16 项）
 *   M2 Material 回填 tagCodes（旧 nodeType → 标签）
 *   M3 Material 回填 unit='件'、enabled=true
 *   M4 Material 兼容列 nodeType 与标签一致性检查（只报告）
 *   M5 BomScheme 回填 rootMaterialId / bomNo
 *   M6 BomSchemeNode 回填 nodeKind / unit / sortOrder / bizNo（项号）
 *   M7 工序物料 isCollaboration（字段已下线，仅打印跳过）
 *   M8 汇总
 *
 * 用法（在 IPS/backend 下）：
 *   pnpm exec tsx src/scripts/migrate-material-bom-model.ts          # dry-run
 *   pnpm exec tsx src/scripts/migrate-material-bom-model.ts --apply  # 执行
 */
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import {
  MATERIAL_TAG_DEFS,
  deriveLegacyNodeType,
  defaultTagsForLegacyNodeType,
  joinTagCodes,
  parseTagCodes,
} from '../lib/materialTags.js';

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');

interface Summary {
  created: number;
  updated: number;
  skipped: number;
  failed: Array<{ what: string; error: string }>;
}

const summary: Summary = { created: 0, updated: 0, skipped: 0, failed: [] };

function log(msg: string) {
  console.log(msg);
}

async function safeUpdate(what: string, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    summary.updated += 1;
    return true;
  } catch (e) {
    summary.failed.push({ what, error: (e as Error).message });
    console.warn(`   ! ${what} 失败: ${(e as Error).message}`);
    return false;
  }
}

function itemNo(index: number, parents: number[] = []): string {
  return [...parents, index + 1].join('.');
}

async function main(): Promise<void> {
  log(`模式: ${apply ? 'APPLY（写数据）' : 'DRY-RUN（只打印差异）'}`);

  // ── M1 标签字典 ──
  log('\n== M1 标签字典');
  const existingTags = (await repo.materialTagRepo.listAll()).items;
  const tagByCode = new Map(existingTags.map((t) => [t.tagCode, t]));
  for (const def of MATERIAL_TAG_DEFS) {
    const current = tagByCode.get(def.tagCode);
    if (current) {
      const needFix =
        current.tagName !== def.tagName ||
        current.tagGroup !== def.tagGroup ||
        current.exclusive !== def.exclusive ||
        current.enabled !== def.enabled ||
        current.sortOrder !== def.sortOrder;
      if (!needFix) {
        summary.skipped += 1;
        continue;
      }
      log(`   ~ ${def.tagCode} 更新（名称/分组/互斥/启用/排序）`);
      if (apply) {
        await safeUpdate(`标签 ${def.tagCode}`, () =>
          repo.materialTagRepo.update(current.id!, {
            tagName: def.tagName,
            tagGroup: def.tagGroup,
            exclusive: def.exclusive,
            enabled: def.enabled,
            sortOrder: def.sortOrder,
            ...(def.color ? { color: def.color } : {}),
            name: def.tagName,
          }),
        );
      }
      continue;
    }
    log(`   + ${def.tagCode}  ${def.tagName}（${def.tagGroup}）`);
    if (apply) {
      await safeUpdate(`标签 ${def.tagCode}`, () =>
        repo.materialTagRepo.create({
          tagCode: def.tagCode,
          tagName: def.tagName,
          name: def.tagName,
          tagGroup: def.tagGroup,
          exclusive: def.exclusive,
          ...(def.color ? { color: def.color } : {}),
          sortOrder: def.sortOrder,
          enabled: def.enabled,
        }),
      );
      summary.created += 1;
    }
  }

  // ── M2/M3/M4 物料 ──
  log('\n== M2~M4 物料标签与单位');
  const materials = (await repo.materialRepo.listAll()).items;
  log(`   物料 ${materials.length} 条`);
  for (const m of materials) {
    if (!m.id) continue;
    const tags = parseTagCodes(m.tagCodes);
    const patch: Record<string, unknown> = {};

    if (tags.length === 0) {
      const backfill = defaultTagsForLegacyNodeType(m.nodeType);
      if (backfill.length) {
        patch.tagCodes = joinTagCodes(backfill);
        log(`   + ${m.materialNo} tagCodes=${patch.tagCodes}`);
      }
    }
    if (!m.unit) patch.unit = '件';
    if (m.enabled == null) patch.enabled = true;

    if (Object.keys(patch).length === 0) {
      summary.skipped += 1;
    } else if (apply) {
      await safeUpdate(`物料 ${m.materialNo}`, () => repo.materialRepo.update(m.id!, patch));
    }

    // M4：一致性检查（只报告）
    const finalTags = parseTagCodes((patch.tagCodes as string | undefined) ?? m.tagCodes);
    if (finalTags.length) {
      const derived = deriveLegacyNodeType(finalTags, m.nodeType);
      if (m.nodeType && derived !== m.nodeType) {
        log(`   ? ${m.materialNo} 兼容列 ${m.nodeType} 与标签派生值 ${derived} 不一致（保留旧值）`);
      }
    }
  }

  // ── M5 BOM 方案身份 ──
  log('\n== M5 BOM 方案 bomNo / rootMaterialId');
  const schemes = (await repo.bomSchemeRepo.listAll()).items;
  const materialById = new Map(materials.map((m) => [m.id, m]));
  const usedBomNo = new Set(schemes.map((s) => s.bomNo).filter(Boolean) as string[]);
  for (const scheme of schemes) {
    if (!scheme.id) continue;
    const nodes = (await repo.bomSchemeNodeRepo.listAllByScheme(scheme.id)).items;
    const root = nodes.find((n) => !n.parentId);
    const rootMaterial = root?.materialId ? materialById.get(root.materialId) : null;
    const patch: Record<string, unknown> = {};

    if (!scheme.rootMaterialId && root?.materialId) patch.rootMaterialId = root.materialId;
    if (!scheme.bomNo) {
      const materialNo = rootMaterial?.materialNo ?? '';
      const tail = materialNo.split('-').filter(Boolean).pop() ?? 'BODY';
      const model = String(scheme.productModel ?? 'BOM').replace(/[^A-Za-z0-9]/g, '');
      const base = `BOM-${model}-${tail.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`;
      let candidate = `${base}-${String(scheme.version ?? 1).padStart(3, '0')}`;
      let seq = 1;
      while (usedBomNo.has(candidate)) {
        seq += 1;
        candidate = `${base}-${String(scheme.version ?? 1).padStart(3, '0')}-${seq}`;
      }
      usedBomNo.add(candidate);
      patch.bomNo = candidate;
    }
    if (Object.keys(patch).length === 0) {
      summary.skipped += 1;
      continue;
    }
    log(`   + ${scheme.productModel} v${scheme.version} → ${JSON.stringify(patch)}`);
    if (apply) {
      await safeUpdate(`BOM 方案 ${scheme.id}`, () =>
        repo.bomSchemeRepo.update(scheme.id!, patch),
      );
    }
  }

  // ── M6 BOM 节点 nodeKind / unit / sortOrder / 项号 ──
  log('\n== M6 BOM 节点 nodeKind / unit / sortOrder / bizNo');
  for (const scheme of schemes) {
    if (!scheme.id) continue;
    const nodes = (await repo.bomSchemeNodeRepo.listAllByScheme(scheme.id)).items;
    if (nodes.length === 0) continue;
    const childrenByParent = new Map<string, typeof nodes>();
    for (const n of nodes) {
      const key = n.parentId ?? '__root__';
      const list = childrenByParent.get(key) ?? [];
      list.push(n);
      childrenByParent.set(key, list);
    }
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => (Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)) || String(a.id).localeCompare(String(b.id)));
    }

    let touched = 0;
    const walk = async (parentKey: string, prefix: number[]): Promise<void> => {
      const children = childrenByParent.get(parentKey) ?? [];
      for (let i = 0; i < children.length; i += 1) {
        const node = children[i];
        const path = [...prefix, i + 1];
        const hasChildren = (childrenByParent.get(String(node.id)) ?? []).length > 0;
        const material = node.materialId ? materialById.get(node.materialId) : null;
        const patch: Record<string, unknown> = {};
        if (!node.nodeKind) patch.nodeKind = hasChildren ? 'ASSEMBLY' : 'PART';
        if (!node.unit) patch.unit = material?.unit ?? '件';
        if (node.sortOrder == null) patch.sortOrder = i;
        if (!node.bizNo) patch.bizNo = itemNo(i, prefix);
        if (Object.keys(patch).length > 0) {
          touched += 1;
          log(`   + ${scheme.productModel} ${node.bizNo ?? ''} ${node.name ?? node.materialId} → ${JSON.stringify(patch)}`);
          if (apply) {
            await safeUpdate(`BOM 节点 ${node.id}`, () =>
              repo.bomSchemeNodeRepo.update(node.id!, patch),
            );
          }
        }
        await walk(String(node.id), path);
      }
    };
    await walk('__root__', []);
    if (touched === 0) summary.skipped += 1;
  }

  // ── M7 工序物料协作性（2026-11-23 字段已下线：历史值已归档，不再迁移）──
  log('\n== M7 工序物料 isCollaboration（字段已下线，跳过）');

  // ── M8 汇总 ──
  log('\n== M8 汇总');
  log(`   新建: ${summary.created}  更新: ${summary.updated}  跳过: ${summary.skipped}  失败: ${summary.failed.length}`);
  if (summary.failed.length) {
    for (const f of summary.failed) log(`   ! ${f.what}: ${f.error}`);
  }
  if (!apply) {
    log('\nDRY-RUN 结束；加 --apply 才会写入。');
    return;
  }
  log('\n完成。下一步：pnpm --filter @ips/backend run seed:demo（重建演示数据）');
}

main().catch((e: unknown) => {
  console.error(`\n失败: ${(e as Error).message}`);
  process.exit(1);
});
