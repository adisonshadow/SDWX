/**
 * 呼叫类型安灯颜色迁移：给已有 CallType 补 lightColor。
 *
 * 默认映射（与 seed-demo 一致）：
 *   tool_fault / equipment_fault → red
 *   tech_help / personnel / material → yellow
 *
 * 默认 dry-run；`--fix` 写回。已有 lightColor 不覆盖。
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/migrate-call-types.ts
 *   pnpm exec tsx src/scripts/migrate-call-types.ts --fix
 */
import { eadafClient } from '../eadaf/EADAFClient.js';
import { EADAF_ROUTES } from '@fmms/shared';

const COLORS: Record<string, 'red' | 'yellow'> = {
  tool_fault: 'red',
  equipment_fault: 'red',
  tech_help: 'yellow',
  personnel: 'yellow',
  material: 'yellow',
};

async function main(): Promise<void> {
  const fix = process.argv.includes('--fix');
  const res = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.callType);
  let changed = 0;
  for (const row of res.items) {
    const code = String(row.typeCode ?? '');
    const color = COLORS[code];
    if (!code || !color) continue;
    if (row.lightColor === color) continue;
    console.log(`${code}: ${String(row.lightColor ?? '(空)')} → ${color}`);
    if (fix && row.id) {
      await eadafClient.update(EADAF_ROUTES.callType, String(row.id), { lightColor: color });
      changed += 1;
    }
  }
  console.log(fix ? `完成，更新 ${changed} 条。` : '\nDRY-RUN；加 --fix 写回。');
}

main().catch((e: unknown) => {
  console.error(`失败: ${(e as Error).message}`);
  process.exit(1);
});
