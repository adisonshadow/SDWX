/**
 * demo：给 WC-2611-H41 造「多工步检测」数据。
 *
 * 原卡只有 S03 有检测项；本脚本在 S01/S02 各补 2 条检测项（partCode 命中本卡零件），
 * 用于演示故检副屏的「工步」筛选。幂等：按 itemCode 判重。
 *
 * 用法（IPS/backend）：
 *   pnpm exec tsx src/scripts/seed-h41-multistep.ts          # 创建
 *   pnpm exec tsx src/scripts/seed-h41-multistep.ts --clean  # 删除本脚本创建的 4 条
 */
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import { EADAF_ROUTES } from '@fmms/shared/ips';

const CARD_NO = 'WC-2611-H41';

type Def = {
  stepNo: string;
  itemCode: string;
  name: string;
  partCode: string;
  criteria: string;
  sortOrder: number;
};

const DEFS: Def[] = [
  {
    stepNo: 'S01',
    itemCode: 'INS-INS-001-OUT-S1',
    name: '外筒外观初检（准备）',
    partCode: 'MAT-LG-OUTCYL',
    criteria: '表面无锈蚀、无油污、无碰伤',
    sortOrder: 2,
  },
  {
    stepNo: 'S01',
    itemCode: 'INS-INS-001-INN-S1',
    name: '内筒内壁初检（准备）',
    partCode: 'MAT-LG-INNCYL',
    criteria: '内壁无划伤、无异物',
    sortOrder: 3,
  },
  {
    stepNo: 'S02',
    itemCode: 'INS-INS-001-PIS-S2',
    name: '活塞杆镀层检查（作业中）',
    partCode: 'MAT-LG-PISTON',
    criteria: '镀层无剥落、无起皮',
    sortOrder: 2,
  },
  {
    stepNo: 'S02',
    itemCode: 'INS-INS-001-OUT-S2',
    name: '外筒尺寸复测（作业中）',
    partCode: 'MAT-LG-OUTCYL',
    criteria: '外径 120±0.05 mm',
    sortOrder: 3,
  },
];

async function cardSteps(): Promise<Map<string, string>> {
  const cards = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.workCard, {
    workCardNo: CARD_NO,
  });
  const card = cards.items[0];
  if (!card?.id || !card.operationInstanceId) throw new Error(`未找到工卡 ${CARD_NO}`);
  const steps = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.stepInstance, {
    operationInstanceId: String(card.operationInstanceId),
  });
  const map = new Map<string, string>();
  for (const s of steps.items) {
    if (s.stepNo && s.processStepId) map.set(String(s.stepNo), String(s.processStepId));
  }
  return map;
}

async function main(): Promise<void> {
  const clean = process.argv.includes('--clean');
  const steps = await cardSteps();
  const all = await eadafClient.findAll<Record<string, unknown>>(EADAF_ROUTES.inspectionItem);
  const byCode = new Map(
    all.items
      .filter((i) => i.itemCode)
      .map((i) => [String(i.itemCode), i] as const),
  );

  if (clean) {
    let n = 0;
    for (const def of DEFS) {
      const hit = byCode.get(def.itemCode);
      const id = hit?.id;
      if (id) {
        await repo.inspectionItemRepo.delete(String(id));
        n += 1;
      }
    }
    console.log(`已删除 ${n} 条多工步演示检测项。`);
    return;
  }

  let created = 0;
  for (const def of DEFS) {
    const processStepId = steps.get(def.stepNo);
    if (!processStepId) throw new Error(`工卡 ${CARD_NO} 缺少工步 ${def.stepNo}`);
    if (byCode.has(def.itemCode)) {
      console.log(`已存在 ${def.itemCode}（${def.stepNo}）`);
      continue;
    }
    await repo.inspectionItemRepo.create({
      itemCode: def.itemCode,
      name: def.name,
      inspectionType: 'manual',
      processStepId,
      partCode: def.partCode,
      inspectionMethod: 'manual',
      qualityCriteria: def.criteria,
      requirePhoto: false,
      sortOrder: def.sortOrder,
    });
    console.log(`创建 ${def.itemCode}（${def.stepNo}，${def.partCode}）`);
    created += 1;
  }
  console.log(`\n完成：新增 ${created} 条；工步 ${[...steps.keys()].join(' / ')}。`);
  console.log('刷新故检副屏，工步筛选应出现 S01 / S02 / S03。');
}

main().catch((e: unknown) => {
  console.error(`失败: ${(e as Error).message}`);
  process.exit(1);
});
