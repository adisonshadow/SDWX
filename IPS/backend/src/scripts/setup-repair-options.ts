/**
 * 修理执行选项初始化（幂等，默认 dry-run）：
 *  1) 给 EADAF 枚举 IPS:master:ResourceType 增加 REPAIR_METHOD（修理方法）；
 *  2) 若还没有任何修理方法资源，补默认四项（磨削/焊接/换件/调整）。
 *
 * 设备/工装与修理方法都在「基础配置 → 维修资源」维护。
 * 枚举是数据层字典，不改实体模型，无需重启 EADAF。
 *
 * 用法（IPS/backend）：
 *   pnpm exec tsx src/scripts/setup-repair-options.ts
 *   pnpm exec tsx src/scripts/setup-repair-options.ts --apply
 */
import { eadafClient } from '../eadaf/EADAFClient.js';

const ENUM_CODE = 'IPS:master:ResourceType';
const REPAIR_METHOD = 'REPAIR_METHOD';
const REPAIR_RESOURCE_ROUTE = 'IPS/master/RepairResource';

const DEFAULT_METHODS = [
  { resourceNo: 'RES-METHOD-01', name: '磨削' },
  { resourceNo: 'RES-METHOD-02', name: '焊接' },
  { resourceNo: 'RES-METHOD-03', name: '换件' },
  { resourceNo: 'RES-METHOD-04', name: '调整' },
];

interface EnumItem {
  sort?: number;
  label?: string;
}

interface EadafEnum {
  id: string;
  code: string;
  enumInfo?: Record<string, unknown>;
  values?: Record<string, string>;
  items?: Record<string, EnumItem>;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  console.log(`模式: ${apply ? 'APPLY（写入）' : 'DRY-RUN（只报告）'}`);

  // 1) 枚举补充 REPAIR_METHOD
  const exists = await eadafClient.builtin<{ exists: boolean; item?: EadafEnum }>(
    'GET',
    `/api/v1/business-data/enums/exists?code=${encodeURIComponent(ENUM_CODE)}`,
  );
  if (!exists.exists && !exists.item) {
    console.log(`! 枚举 ${ENUM_CODE} 不存在；请先按既有模型建立维修资源类型枚举`);
  } else {
    const item = exists.item as EadafEnum;
    const hasMethod = Boolean(item.items?.[REPAIR_METHOD] ?? item.values?.[REPAIR_METHOD]);
    if (hasMethod) {
      console.log(`= 枚举 ${ENUM_CODE} 已有 ${REPAIR_METHOD}`);
    } else {
      const values = { ...(item.values ?? {}), [REPAIR_METHOD]: REPAIR_METHOD };
      const items = {
        ...(item.items ?? {}),
        [REPAIR_METHOD]: { sort: 5, label: '修理方法' },
      };
      console.log(`+ 枚举 ${ENUM_CODE} 增加 ${REPAIR_METHOD}（修理方法）`);
      if (apply) {
        await eadafClient.builtin('PATCH', `/api/v1/business-data/enums/${item.id}`, {
          values,
          items,
        });
        console.log('  已写入');
      }
    }
  }

  // 2) 默认修理方法资源（仅当一条修理方法资源都没有时创建，避免覆盖管理员后来维护的列表）
  const resources = await eadafClient.findAll<Record<string, unknown>>(REPAIR_RESOURCE_ROUTE, {});
  const methodRows = resources.items.filter(
    (r) => String(r.resourceType ?? '') === REPAIR_METHOD,
  );
  if (methodRows.length > 0) {
    console.log(
      `= 已有 ${methodRows.length} 条修理方法资源: ${methodRows
        .map((r) => `${r.resourceNo ?? ''}(${r.name ?? ''})`)
        .join(', ')}`,
    );
  } else {
    console.log('+ 将创建默认修理方法资源：');
    for (const m of DEFAULT_METHODS) {
      console.log(`   ${m.resourceNo} · ${m.name}`);
      if (apply) {
        await eadafClient.create(REPAIR_RESOURCE_ROUTE, {
          resourceNo: m.resourceNo,
          name: m.name,
          resourceType: REPAIR_METHOD,
        });
      }
    }
    if (apply) console.log('  已创建');
  }

  if (!apply) console.log('\nDRY-RUN 结束；加 --apply 才会写入。');
}

main().catch((e) => {
  console.error(`失败: ${(e as Error).message}`);
  process.exit(1);
});
