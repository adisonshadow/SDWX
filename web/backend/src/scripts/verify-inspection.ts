/**
 * 故检数据模型自检（只读）：
 *  - IPS-012：检测记录结果只能是 PASS / FAIL / PENDING
 *  - IPS-013：检测项必须挂 IPS 工步（processStepId 有对应 StepInstance）；检测记录必须指向本卡真实工步实例
 *  - IPS-014：检测项必须带 partCode，且该 partCode 在工卡零件中存在；按工卡加载检测项时只返回本卡零件的项
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/verify-inspection.ts
 */
import * as repo from '../eadaf/repositories.js';

const PLACEHOLDER_STEP = '00000000-0000-4000-8000-0000000000bb';
const RESULTS = new Set(['PASS', 'FAIL', 'PENDING']);

async function main(): Promise<void> {
  const [itemsRes, recordsRes, cardsRes, stepsRes, partsRes] = await Promise.all([
    repo.inspectionItemRepo.listEverything(),
    repo.inspectionRecordRepo.listAll(),
    repo.workCardRepo.list({}),
    repo.stepInstanceRepo.listAll(),
    repo.workCardPartRepo.listAll(),
  ]);
  const items = itemsRes.items;
  const records = recordsRes.items;
  const cards = cardsRes.items;
  const steps = stepsRes.items;
  const parts = partsRes.items;

  const stepProcess = new Map(steps.filter((s) => s.id).map((s) => [s.id as string, s.process_step_id]));
  const partCodes = new Set(parts.map((p) => p.part_code).filter(Boolean));
  const failures: string[] = [];
  const fail = (msg: string) => failures.push(msg);

  // ---- IPS-014：partCode 必填且能对上工卡零件 ----
  for (const item of items) {
    if (!item.part_code) fail(`IPS-014 检测项 ${item.item_code} 缺 partCode`);
    else if (!partCodes.has(item.part_code)) fail(`IPS-014 检测项 ${item.item_code} 的 partCode=${item.part_code} 不在任何工卡零件中`);
  }

  // ---- IPS-013：检测项 → 工步；检测记录 → 本卡工步实例 ----
  const processSteps = new Set(steps.map((s) => s.process_step_id).filter(Boolean));
  for (const item of items) {
    if (!item.process_step_id) fail(`IPS-013 检测项 ${item.item_code} 缺 processStepId`);
    else if (!processSteps.has(item.process_step_id)) fail(`IPS-013 检测项 ${item.item_code} 的工步没有任何工步实例`);
  }
  const itemsById = new Map(items.filter((i) => i.id).map((i) => [i.id as string, i]));
  for (const record of records) {
    if (!record.result || !RESULTS.has(record.result)) {
      fail(`IPS-012 记录 ${record.id} 结果值非法: ${record.result}`);
    }
    if (!record.step_instance_id || record.step_instance_id === PLACEHOLDER_STEP) {
      fail(`IPS-013 记录 ${record.id} 仍使用占位工步实例`);
      continue;
    }
    if (!stepProcess.has(record.step_instance_id)) {
      fail(`IPS-013 记录 ${record.id} 的工步实例不存在: ${record.step_instance_id}`);
      continue;
    }
    const item = record.inspection_item_id ? itemsById.get(record.inspection_item_id) : undefined;
    if (!item) fail(`IPS-013 记录 ${record.id} 的检测项不存在: ${record.inspection_item_id}`);
    else if (item.process_step_id && stepProcess.get(record.step_instance_id) !== item.process_step_id) {
      fail(`IPS-013 记录 ${record.id} 的工步与检测项不匹配（${stepProcess.get(record.step_instance_id)} ≠ ${item.process_step_id}）`);
    }
  }

  // ---- 按工卡加载：只返回本卡零件的检测项，且必须有项（故检卡） ----
  const inspectionCards = cards.filter((c) => String(c.station_type).startsWith('inspection') && c.id);
  let emptyCards = 0;
  let leakedItems = 0;
  for (const card of inspectionCards) {
    const [cardItems, cardParts] = await Promise.all([
      repo.inspectionItemRepo.listByWorkCard(card.id as string),
      repo.workCardPartRepo.listByCard(card.id as string),
    ]);
    const codes = new Set(cardParts.items.map((p) => p.part_code).filter(Boolean));
    if (cardItems.items.length === 0) {
      emptyCards += 1;
      continue;
    }
    for (const item of cardItems.items) {
      if (item.part_code && codes.size > 0 && !codes.has(item.part_code)) {
        leakedItems += 1;
        fail(`IPS-014 工卡 ${card.card_code} 加载到非本卡零件的检测项 ${item.item_code}（${item.part_code}）`);
      }
    }
  }
  if (emptyCards > 0) fail(`IPS-013 有 ${emptyCards} 张故检卡加载不到检测项`);

  // ---- 汇总结构（PASS/FAIL/PENDING 计数） ----
  if (records.length > 0) {
    const itemsOfCard = await repo.inspectionItemRepo.listByWorkCard(records[0].work_card_id as string);
    const summary = await repo.recordsToInspectionResult(
      records.filter((r) => r.work_card_id === records[0].work_card_id),
      itemsOfCard.items,
    );
    const sum = summary.summary.PASS + summary.summary.FAIL + summary.summary.PENDING;
    if (sum !== summary.summary.total || summary.summary.total !== summary.items.length) {
      fail(`IPS-012 汇总口径不一致: total=${summary.summary.total} PASS+FAIL+PENDING=${sum} items=${summary.items.length}`);
    }
  }

  console.log(
    `检测项 ${items.length} | 检测记录 ${records.length} | 工步实例 ${steps.length} | 工卡 ${cards.length}（故检 ${inspectionCards.length}）| 工卡零件 ${parts.length}`,
  );
  console.log(`partCode 覆盖：${partCodes.size} 种`);
  if (failures.length === 0) {
    console.log('\n全部通过：枚举大写、检测项走 IPS 工步、partCode 与工卡零件对齐。');
    return;
  }
  console.error(`\n失败 ${failures.length} 项：`);
  for (const msg of failures.slice(0, 40)) console.error(`  - ${msg}`);
  if (failures.length > 40) console.error(`  ... 还有 ${failures.length - 40} 项`);
  process.exit(1);
}

main().catch((e: unknown) => {
  console.error(`\n自检失败: ${(e as Error).message}`);
  process.exit(1);
});
