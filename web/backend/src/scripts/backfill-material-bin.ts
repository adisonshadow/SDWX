/**
 * C9：把「默认货位」补到 IPS 物料主数据（Material.binCode）。
 *
 * 演示数据按物料类型给默认货位；已有值不覆盖。幂等，默认 dry-run，`--fix` 写回。
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/backfill-material-bin.ts
 *   pnpm exec tsx src/scripts/backfill-material-bin.ts --fix
 */
import * as repo from '../eadaf/repositories.js';

const BIN_BY_NODE: Record<string, string> = {
  LANDING_GEAR: 'D-01',
  MAJOR_ASSEMBLY: 'D-02',
  PRIMARY_PART: 'D-03',
  PART_LARGE: 'D-04',
  PART_SMALL: 'D-05',
  COLLABORATION: 'D-06',
};

async function main(): Promise<void> {
  const fix = process.argv.includes('--fix');
  const materials = await repo.materialRepo.listAll();
  const todo = materials.filter((m) => !m.bin_code && m.node_type);
  console.log(`物料 ${materials.length} 个，缺货位 ${todo.length} 个（模式：${fix ? 'APPLY' : 'DRY-RUN'}）`);
  for (const m of todo) {
    const bin = BIN_BY_NODE[m.node_type as string] ?? 'D-09';
    console.log(`  ↪ ${m.material_no}（${m.node_type}）→ ${bin}`);
    if (fix && m.id) await repo.materialRepo.update(m.id, { binCode: bin });
  }
  if (!fix) console.log('\nDRY-RUN 结束；加 --fix 写回。');
  else console.log('\n写回完成。');
}

main().catch((e: unknown) => {
  console.error(`失败: ${(e as Error).message}`);
  process.exit(1);
});
