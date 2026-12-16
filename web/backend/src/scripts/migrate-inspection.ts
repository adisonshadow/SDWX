/**
 * 故检数据迁移（幂等，默认只报告，`--fix` 才写入）：
 *  1) 结果枚举统一大写：qualified/unqualified/pending → PASS/FAIL/PENDING
 *     - InspectionRecord.result（EADAF 枚举是 PASS/FAIL/PENDING）
 *     - StepInstance.inspectionResult（工步实例上的检验结果）
 *  2) 检测记录回填真实工步实例：占位/缺失的 stepInstanceId →
 *     工卡.operationInstanceId → StepInstance(processStepId 匹配检测项) → StepInstance.id
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/migrate-inspection.ts
 *   pnpm exec tsx src/scripts/migrate-inspection.ts --fix
 */
import { eadafClient } from '../eadaf/EADAFClient.js';
import { EADAF_ROUTES } from '@fmms/shared';
import * as repo from '../eadaf/repositories.js';

const PLACEHOLDER_STEP = '00000000-0000-4000-8000-0000000000bb';

function normalizeResult(value?: string | null): 'PASS' | 'FAIL' | 'PENDING' | null {
  if (!value) return null;
  const key = String(value).trim().toLowerCase();
  if (key === 'pass' || key === 'qualified') return 'PASS';
  if (key === 'fail' || key === 'unqualified') return 'FAIL';
  if (key === 'pending') return 'PENDING';
  return null;
}

async function main(): Promise<void> {
  const fix = process.argv.includes('--fix');
  /** 危险操作：删除「工步与检测项不匹配、且本卡没有对应工步」的检验记录（默认只报告） */
  const dropInvalid = process.argv.includes('--drop-invalid-records');
  const [itemsRes, recordsRes, stepsRes] = await Promise.all([
    repo.inspectionItemRepo.listEverything(),
    repo.inspectionRecordRepo.listAll(),
    repo.stepInstanceRepo.listAll(),
  ]);
  const items = new Map(itemsRes.items.filter((i) => i.id).map((i) => [i.id as string, i]));
  const stepIds = new Set(stepsRes.items.filter((s) => s.id).map((s) => s.id as string));
  const records = recordsRes.items;

  console.log(`模式: ${fix ? 'APPLY（写回）' : 'DRY-RUN（只报告）'} | 检测项 ${items.size} | 检测记录 ${records.length} | 工步实例 ${stepIds.size}\n`);

  let resultFixed = 0;
  let resultBad = 0;
  const cardCache = new Map<string, Map<string, string>>();
  const getStepMap = async (cardId: string) => {
    const cached = cardCache.get(cardId);
    if (cached) return cached;
    const map = await repo.stepInstancesByProcess(cardId).catch(() => new Map<string, string>());
    cardCache.set(cardId, map);
    return map;
  };

  let stepFixed = 0;
  const stepUnresolved: string[] = [];
  let invalidDropped = 0;
  const mismatchUnresolved: string[] = [];
  const stepProcessById = new Map(
    stepsRes.items.filter((s) => s.id).map((s) => [s.id as string, s.process_step_id ?? '']),
  );

  for (const record of records) {
    const patch: { result?: string; step_instance_id?: string } = {};
    const item = record.inspection_item_id ? items.get(record.inspection_item_id) : undefined;
    const normalized = normalizeResult(record.result);
    if (!normalized) {
      resultBad += 1;
      console.log(`  ! 记录 ${record.id} 结果值无法识别: ${JSON.stringify(record.result)}`);
    } else if (record.result !== normalized) {
      patch.result = normalized;
    }

    // 工步与检测项必须同属一个 ProcessStep；错链记录无法通过改工步修复（本卡没有该工步）
    const stepProcess = record.step_instance_id ? stepProcessById.get(record.step_instance_id) : undefined;
    if (stepProcess && item?.process_step_id && stepProcess !== item.process_step_id) {
      if (dropInvalid) {
        invalidDropped += 1;
        console.log(`  ✗ 删除错链记录 ${(record.id ?? '').slice(0, 8)}（项 ${item.item_code} 工步 ${item.process_step_id.slice(0, 8)} ≠ 记录工步 ${stepProcess.slice(0, 8)}）`);
        if (fix) await repo.inspectionRecordRepo.remove(record.id as string);
        continue;
      }
      mismatchUnresolved.push(`${record.id}（项 ${item.item_code}）`);
      continue;
    }

    const stepMissing = !record.step_instance_id || record.step_instance_id === PLACEHOLDER_STEP;
    if (stepMissing) {
      const cardId = record.work_card_id;
      const stepMap = cardId ? await getStepMap(cardId) : new Map<string, string>();
      const resolved = item?.process_step_id ? stepMap.get(item.process_step_id) : undefined;
      if (resolved && stepIds.has(resolved)) {
        patch.step_instance_id = resolved;
      } else {
        stepUnresolved.push(
          `${record.id}（卡 ${cardId?.slice(0, 8) ?? '?'} / 项 ${item?.item_code ?? record.inspection_item_id ?? '?'}）`,
        );
      }
    }

    if (Object.keys(patch).length === 0) continue;

    const desc = [
      patch.result ? `结果 ${record.result} → ${patch.result}` : null,
      patch.step_instance_id ? `工步 ${record.step_instance_id ?? '(空)'} → ${patch.step_instance_id}` : null,
    ]
      .filter(Boolean)
      .join('；');
    console.log(`  ↪ ${(record.id ?? '').slice(0, 8)} ${desc}`);
    if (patch.result) resultFixed += 1;
    if (patch.step_instance_id) stepFixed += 1;
    if (fix) {
      await repo.inspectionRecordRepo.update(record.id as string, {
        result: (patch.result ?? record.result) as never,
        step_instance_id: patch.step_instance_id ?? record.step_instance_id,
      });
    }
  }

  // IPS-014：检测项 partCode 必须等于工卡零件编码。能唯一定位到「单零件工卡」的自动补齐，其余报告人工处理。
  const [partsRes, cardsRes] = await Promise.all([repo.workCardPartRepo.listAll(), repo.workCardRepo.list({})]);
  const partCodes = new Set(partsRes.items.map((p) => p.part_code).filter(Boolean));
  const cardByWbs = new Map(cardsRes.items.filter((c) => c.wbs_node_id).map((c) => [c.wbs_node_id as string, c]));
  let partCodeFixed = 0;
  const partCodeUnresolved: string[] = [];
  for (const item of items.values()) {
    if (item.part_code && partCodes.has(item.part_code)) continue;
    const card = item.wbs_node_id ? cardByWbs.get(item.wbs_node_id) : undefined;
    if (card?.id) {
      const cardParts = await repo.workCardPartRepo.listByCard(card.id).catch(() => ({ items: [] as { part_code?: string }[] }));
      const codes = cardParts.items.map((p) => p.part_code).filter((code): code is string => !!code);
      if (codes.length === 1) {
        partCodeFixed += 1;
        console.log(`  ↪ 检测项 ${item.item_code} partCode ${JSON.stringify(item.part_code ?? null)} → ${codes[0]}（按单零件工卡）`);
        if (fix) await repo.inspectionItemRepo.update(item.id as string, { part_code: codes[0] });
        continue;
      }
    }
    partCodeUnresolved.push(`${item.item_code}（partCode=${JSON.stringify(item.part_code ?? null)}）`);
  }

  // 工步实例上的检验结果也统一大写
  let stepResultFixed = 0;
  for (const step of stepsRes.items) {
    if (!step.id) continue;
    const raw = step.inspection_result; // mapStepInstance 的 inspection_result 来自 StepInstance.inspectionResult
    const normalized = normalizeResult(raw);
    if (!normalized || raw === normalized) continue;
    stepResultFixed += 1;
    console.log(`  ↪ 工步 ${step.id.slice(0, 8)} 检验结果 ${raw} → ${normalized}`);
    if (fix) await eadafClient.update(EADAF_ROUTES.stepInstance, step.id, { inspectionResult: normalized });
  }

  console.log(
    `\n汇总：结果需改 ${resultFixed}（无法识别 ${resultBad}）；工步实例需回填 ${stepFixed}（无法解析 ${stepUnresolved.length}）；` +
      `partCode 需改 ${partCodeFixed}（无法判断 ${partCodeUnresolved.length}）；工步结果需改 ${stepResultFixed}；` +
      `错链记录删除 ${invalidDropped}（未处理 ${mismatchUnresolved.length}）`,
  );
  if (stepUnresolved.length > 0) {
    console.log('无法解析工步实例的记录：');
    for (const line of stepUnresolved) console.log(`  - ${line}`);
  }
  if (partCodeUnresolved.length > 0) {
    console.log('无法自动对齐 partCode 的检测项（需人工确认对应零件）：');
    for (const line of partCodeUnresolved) console.log(`  - ${line}`);
  }
  if (mismatchUnresolved.length > 0) {
    console.log('工步与检测项不匹配的记录（加 --drop-invalid-records 可删除）：');
    for (const line of mismatchUnresolved) console.log(`  - ${line}`);
  }
  if (!fix) {
    console.log('\nDRY-RUN 结束；加 --fix 写回。');
    return;
  }
  console.log('\n写回完成。');
}

main().catch((e: unknown) => {
  console.error(`\n迁移失败: ${(e as Error).message}`);
  process.exit(1);
});
