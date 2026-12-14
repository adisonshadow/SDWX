/**
 * 单台计划 WBS 数据治理 / 补齐（幂等，默认 dry-run）
 *
 * 处理三类历史问题：
 * 1. 五层补齐：旧投产只生成 ROOT + TASK 平铺；本脚本按工位归类补建 PHASE/PACKAGE/GROUP 并把 TASK 挂到 GROUP 下
 *    （保留原 TASK 的 id/code，仅更新 parentId/mpath/工位；不改工卡关联）。
 * 2. 计划漂移修复：历史「调整时段」只改了 WorkCard.plannedDate，未同步 WorkCardTask / WorkCardPlanSlot；
 *    以首个计划时段为准，回写工卡与单台任务起始时段（card/task ← 首个 slot），并同步 WBS TASK estimatedMinutes。
 * 3. WBS 状态重算：TASK 跟随工卡状态，PHASE/PACKAGE/GROUP/ROOT 自底向上 rollup。
 *
 * 用法（IPS/backend）：
 *   pnpm exec tsx src/scripts/backfill-wbs-hierarchy.ts              # 预览
 *   pnpm exec tsx src/scripts/backfill-wbs-hierarchy.ts --apply      # 写入
 */
import { eadafClient } from '../eadaf/EADAFClient.js';
import { EADAF_ROUTES } from '@fmms/shared/ips';
import * as repo from '../eadaf/repositories.js';
import { resolveWbsBucket } from '../lib/wbsHierarchy.js';
import { compareSlot, normalizeHalf, slotFromStoredDate, type SlotRef } from '../lib/wbsRules.js';
import type { WorkshopOrder } from '@fmms/shared/ips';

const apply = process.argv.includes('--apply');
type Row = Record<string, any>;

function slotRefsOf(slots: Row[]): SlotRef[] {
  const refs: SlotRef[] = [];
  for (const s of slots) {
    const ref = slotFromStoredDate(s.slotDate, s.halfDay);
    if (ref) refs.push(ref);
  }
  return refs.sort(compareSlot);
}

async function main(): Promise<void> {
  console.log(`== WBS 五层补齐 / 计划漂移修复 / 状态重算（${apply ? 'APPLY' : 'DRY-RUN'}）`);
  const orders = (await eadafClient.findAll<WorkshopOrder>(EADAF_ROUTES.workshopOrder)).items;
  console.log(`令号 ${orders.length} 个`);

  let createdParents = 0;
  let reparented = 0;
  let cardFixed = 0;
  let taskFixed = 0;
  let estimateFixed = 0;
  let nodesWithPhase = 0;
  let orderClosed = 0;
  let taskFlagFixed = 0;
  let rootMetaFixed = 0;

  for (const order of orders) {
    if (!order.id) continue;
    let nodes = (await repo.wbsNodeRepo.listByOrder(order.id)).items as Row[];
    const cards = (await repo.workCardRepo.listByOrder(order.id)).items as Row[];
    const tasks = (await repo.workCardTaskRepo.listByOrder(order.id)).items as Row[];
    if (nodes.length === 0) continue;
    const root = nodes.find((n) => n.nodeType === 'ROOT') ?? nodes.find((n) => !n.parentId);
    if (!root?.id) {
      console.log(`- ${order.workshopOrderNo}：缺少 ROOT，跳过`);
      continue;
    }
    // ROOT 缺失的 mpath/sortOrder（旧投产未写）
    if (!root.mpath || root.sortOrder == null) {
      if (apply) {
        await repo.wbsNodeRepo.update(String(root.id), {
          mpath: String(root.mpath || root.code || ''),
          sortOrder: Number(root.sortOrder ?? 0),
        });
      }
      rootMetaFixed += 1;
    }
    if (nodes.some((n) => n.nodeType === 'PHASE')) {
      nodesWithPhase += 1;
    } else {
      // 1) 补五层：按工位归类
      const taskNodes = nodes.filter(
        (n) => n.nodeType === 'TASK' && String(n.parentId ?? '') === String(root.id),
      );
      const cardByWbs = new Map(cards.filter((c) => c.wbsNodeId).map((c) => [String(c.wbsNodeId), c]));
      const wsIds = new Set<string>();
      for (const n of taskNodes) {
        const c = cardByWbs.get(String(n.id));
        const wsId = c?.workstationId ?? n.workstationId;
        if (wsId) wsIds.add(String(wsId));
      }
      const wsMap = new Map<string, Row>();
      for (const wsId of wsIds) {
        const ws = await repo.workstationRepo.get(wsId).catch(() => null);
        if (ws) wsMap.set(wsId, ws as Row);
      }
      const rootCode = String(root.code ?? `WBS-${order.workshopOrderNo}`);
      const phaseIds = new Map<string, { id: string; mpath: string }>();
      const pkgIds = new Map<string, { id: string; mpath: string }>();
      const groupIds = new Map<string, { id: string; mpath: string }>();
      const groupSort = new Map<string, number>();
      const ensureGroup = async (ws: Row | null) => {
        const bucket = resolveWbsBucket(
          ws ? { stationNo: ws.stationNo, stationType: ws.stationType, name: ws.name } : null,
        );
        const phaseCode = `${rootCode}-${bucket.phase.code}`;
        let phase = phaseIds.get(bucket.phase.code);
        if (!phase) {
          let node: Row | null = null;
          if (apply) {
            node = (await repo.wbsNodeRepo.create({
              code: phaseCode,
              name: bucket.phase.name,
              level: 1,
              nodeType: 'PHASE',
              parentId: root.id,
              mpath: `${rootCode}/${phaseCode}`,
              sortOrder: bucket.phase.sortOrder,
              workshopOrderId: order.id,
              singleUnitPlanId: root.singleUnitPlanId,
              isRoutine: true,
              isMaterialBundle: false,
              status: 'PENDING_EFFECTIVE',
              processName: bucket.phase.name,
              processDescription: bucket.phase.description,
            })) as Row;
          }
          createdParents += 1;
          phase = {
            id: String(node?.id ?? `dry-phase-${bucket.phase.code}`),
            mpath: `${rootCode}/${phaseCode}`,
          };
          phaseIds.set(bucket.phase.code, phase);
        }
        const pkgCode = `${rootCode}-${bucket.pkg.code}`;
        let pkg = pkgIds.get(bucket.pkg.code);
        if (!pkg) {
          let node: Row | null = null;
          if (apply) {
            node = (await repo.wbsNodeRepo.create({
              code: pkgCode,
              name: bucket.pkg.name,
              level: 2,
              nodeType: 'PACKAGE',
              parentId: phase.id,
              mpath: `${phase.mpath}/${pkgCode}`,
              sortOrder: bucket.pkg.sortOrder,
              workshopOrderId: order.id,
              singleUnitPlanId: root.singleUnitPlanId,
              isRoutine: !bucket.pkg.code.startsWith('L3-07'),
              isMaterialBundle: false,
              status: 'PENDING_EFFECTIVE',
              processName: bucket.pkg.name,
              processDescription: bucket.pkg.description,
            })) as Row;
          }
          createdParents += 1;
          pkg = {
            id: String(node?.id ?? `dry-pkg-${bucket.pkg.code}`),
            mpath: `${phase.mpath}/${pkgCode}`,
          };
          pkgIds.set(bucket.pkg.code, pkg);
        }
        const groupCode = `${rootCode}-L4-${bucket.pkg.code}-${bucket.stationKey}`;
        let group = groupIds.get(groupCode);
        if (!group) {
          const sort = (groupSort.get(bucket.pkg.code) ?? 0) + 1;
          groupSort.set(bucket.pkg.code, sort);
          let node: Row | null = null;
          if (apply) {
            node = (await repo.wbsNodeRepo.create({
              code: groupCode,
              name: bucket.groupName,
              level: 3,
              nodeType: 'GROUP',
              parentId: pkg.id,
              mpath: `${pkg.mpath}/${groupCode}`,
              sortOrder: sort,
              workshopOrderId: order.id,
              singleUnitPlanId: root.singleUnitPlanId,
              workstationId: ws?.id,
              workstationType: ws?.stationType ?? null,
              isRoutine: !bucket.pkg.code.startsWith('L3-07'),
              isMaterialBundle: false,
              status: 'PENDING_EFFECTIVE',
              processName: `${bucket.groupName}承接作业`,
              processDescription: `${bucket.groupName}按工卡执行作业，完成本工位执行结果上报`,
            })) as Row;
          }
          createdParents += 1;
          group = {
            id: String(node?.id ?? `dry-group-${groupCode}`),
            mpath: `${pkg.mpath}/${groupCode}`,
          };
          groupIds.set(groupCode, group);
        }
        return group;
      };
      const sortedTasks = [...taskNodes].sort(
        (a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0) || String(a.code).localeCompare(String(b.code)),
      );
      for (const n of sortedTasks) {
        const c = cardByWbs.get(String(n.id));
        const wsId = c?.workstationId ?? n.workstationId;
        const ws = wsId ? wsMap.get(String(wsId)) ?? null : null;
        const group = await ensureGroup(ws);
        if (apply) {
          await repo.wbsNodeRepo.update(String(n.id), {
            parentId: group.id,
            mpath: `${group.mpath}/${String(n.code)}`,
            workstationId: ws?.id ?? n.workstationId ?? undefined,
            workstationType: ws?.stationType ?? n.workstationType ?? undefined,
          });
        }
        reparented += 1;
      }
      if (apply) nodes = (await repo.wbsNodeRepo.listByOrder(order.id)).items as Row[];
      console.log(
        `- ${order.workshopOrderNo}：${apply ? '已补' : '将补'} PHASE/PACKAGE/GROUP（${createdParents} 个累计），挂接 TASK ${sortedTasks.length} 个`,
      );
    }

    // 2) 计划漂移修复：以首个计划时段为准
    for (const card of cards) {
      if (!card.id) continue;
      const slots = (await repo.workCardPlanSlotRepo.listByCard(String(card.id)).catch(() => ({ items: [] as Row[] }))).items as Row[];
      const refs = slotRefsOf(slots);
      if (refs.length > 0) {
        const first = refs[0];
        const cardStartOk =
          String(card.plannedDate ?? '') === first.date &&
          normalizeHalf(card.plannedHalfDay) === first.half;
        if (!cardStartOk) {
          if (apply) {
            await repo.workCardRepo.update(String(card.id), {
              plannedDate: first.date,
              plannedHalfDay: first.half,
            });
          }
          cardFixed += 1;
          console.log(
            `  · 工卡 ${card.workCardNo}：计划 ${card.plannedDate} ${card.plannedHalfDay} → 与首个时段对齐 ${first.date} ${first.half}`,
          );
        }
        const task = tasks.find((t) => String(t.workCardId) === String(card.id));
        if (
          task?.id &&
          (String(task.plannedDate ?? '') !== first.date || normalizeHalf(task.plannedHalfDay) !== first.half)
        ) {
          if (apply) {
            await repo.workCardTaskRepo.update(String(task.id), {
              plannedDate: first.date,
              plannedHalfDay: first.half,
            });
          }
          taskFixed += 1;
          console.log(
            `  · 任务 ${card.workCardNo}：计划 ${task.plannedDate} ${task.plannedHalfDay} → ${first.date} ${first.half}`,
          );
        }
      }
      // WBS 预计工时对齐选用工时
      const taskNode = nodes.find((n) => String(n.id) === String(card.wbsNodeId));
      const targetEst = Math.round(Number(card.selectedHours ?? card.standardHours ?? 0) * 60);
      if (
        taskNode?.id &&
        targetEst > 0 &&
        Number(taskNode.estimatedMinutes ?? 0) !== targetEst
      ) {
        if (apply) await repo.wbsNodeRepo.update(String(taskNode.id), { estimatedMinutes: targetEst });
        estimateFixed += 1;
      }
      // TASK 例行/齐套标记对齐工卡（旧 seed / 非例行卡曾固定为 true/false）
      if (
        taskNode?.id &&
        ((card.isRoutine !== undefined && Boolean(taskNode.isRoutine) !== Boolean(card.isRoutine)) ||
          (card.kitRequired !== undefined && Boolean(taskNode.isMaterialBundle) !== Boolean(card.kitRequired)))
      ) {
        if (apply) {
          await repo.wbsNodeRepo.update(String(taskNode.id), {
            isRoutine: Boolean(card.isRoutine ?? true),
            isMaterialBundle: Boolean(card.kitRequired ?? false),
          });
        }
        taskFlagFixed += 1;
      }
    }

    // 3) 状态重算（TASK 跟随工卡 + 汇总 rollup）
    if (apply) {
      await repo.recomputeWbsStatuses(String(order.id), cards as never);
      // 4) 全终态令号收口（历史遗留：8/8 卡已完成但令号仍 IN_PROGRESS）
      const before = String(order.status ?? '');
      const after = await repo.recomputeOrderStatus(String(order.id), cards as never);
      if (after && after !== before) {
        orderClosed += 1;
        console.log(`  · 令号 ${order.workshopOrderNo}：状态 ${before} → ${after}（全部工卡终态）`);
      }
    }
  }

  console.log(
    `\n汇总：已有五层 ${nodesWithPhase} 个令号；${apply ? '新建' : '待新建'}父节点 ${createdParents} 个；${apply ? '挂接' : '待挂接'} TASK ${reparented} 个；` +
      `${apply ? '修正' : '待修正'}工卡起始 ${cardFixed}、任务起始 ${taskFixed}、WBS 预计工时 ${estimateFixed}、例行/齐套标记 ${taskFlagFixed}、ROOT 元数据 ${rootMetaFixed}；` +
      `令号收口 ${orderClosed} 个；状态重算 ${apply ? '已执行' : '未执行（--apply）'}`,
  );
  if (!apply) console.log('加 --apply 才会写入。');
}

main().catch((e) => {
  console.error('失败：', e);
  process.exit(1);
});
