/**
 * 故检测量演示工卡：给 measurement-exe 联调用的检测项。
 *
 * 用法：
 *   pnpm --filter @ips/backend run seed:measure-test
 *
 * 行为：
 *   1. 确保测量设备台账里有 ME-* 六类设备（connectionParams.deviceType 指明适配程序设备类型）；
 *   2. 删除旧的 WC-MEAS-001 及其检测项/零件/任务/时段/WBS/工序实例；
 *   3. 重建一张 REPAIRING 状态的故检工卡，检测项 itemCode 直接使用
 *      measurement-exe/standard-params.json 的标准参数 code。
 */
import fs from 'node:fs';
import { eadafClient } from '../eadaf/EADAFClient.js';
import * as repo from '../eadaf/repositories.js';
import { EADAF_ROUTES } from '@fmms/shared/ips';

const CARD_NO = 'WC-MEAS-001';
const WBS_CODE = 'WBS-MEAS-001';

/** 演示工卡上的零件（起落架大部件）；model 是零件型号，会显示在检测分节标题 */
type PartDef = { partCode: string; partName: string; model: string; barcode: string };
const PARTS: PartDef[] = [
  { partCode: 'MAT-MEAS-ACT-L', partName: '作动筒L', model: 'MK-327', barcode: 'EKT8675309GB' },
  { partCode: 'MAT-MEAS-STRUT', partName: '主起落架支柱筒体', model: 'ST-4500A', barcode: 'MLG442019X' },
  { partCode: 'MAT-MEAS-TORQUE', partName: '扭力臂', model: 'TA-210B', barcode: 'TQB55118K' },
  { partCode: 'MAT-MEAS-WHEEL', partName: '机轮组件', model: 'WH-3200', barcode: 'WHL884212M' },
  { partCode: 'MAT-MEAS-BRAKE', partName: '刹车装置', model: 'BR-9000', barcode: 'BRK33907P' },
];

type ItemDef = {
  code: string;
  name: string;
  deviceType: 'handheld_cmm' | 'digital_micrometer' | 'deflection_gauge' | 'camera' | 'endoscope' | 'barcode';
  toolCode: string;
  /** 演示用零部件名称；不填则用整卡零件 MAT-MEAS-DEMO */
  partCode?: string;
  inspectionType: 'tolerance' | 'manual';
  nominal?: number;
  upper?: number;
  lower?: number;
  unit?: string;
  criteria: string;
};

const ITEMS: ItemDef[] = [
  { code: 'inner_diameter', name: '内径', deviceType: 'handheld_cmm', toolCode: 'ME-CMM-01', inspectionType: 'tolerance', nominal: 120, upper: 0.05, lower: -0.02, unit: 'mm', criteria: 'Φ120 +0.05/-0.02 mm', partCode: 'MAT-MEAS-ACT-L' },
  { code: 'roundness', name: '圆度', deviceType: 'handheld_cmm', toolCode: 'ME-CMM-01', inspectionType: 'tolerance', nominal: 0, upper: 0.025, lower: 0, unit: 'mm', criteria: '≤0.025 mm', partCode: 'MAT-MEAS-ACT-L' },
  { code: 'cylindricity', name: '圆柱度', deviceType: 'handheld_cmm', toolCode: 'ME-CMM-01', inspectionType: 'tolerance', nominal: 0, upper: 0.02, lower: 0, unit: 'mm', criteria: '≤0.02 mm', partCode: 'MAT-MEAS-ACT-L' },
  { code: 'guide_wear', name: '导向段磨损量', deviceType: 'handheld_cmm', toolCode: 'ME-CMM-01', inspectionType: 'tolerance', nominal: 0, upper: 0.05, lower: 0, unit: 'mm', criteria: '≤0.05 mm', partCode: 'MAT-MEAS-ACT-L' },
  { code: 'coaxiality', name: '同轴度', deviceType: 'handheld_cmm', toolCode: 'ME-CMM-01', inspectionType: 'tolerance', nominal: 0, upper: 0.02, lower: 0, unit: 'mm', criteria: '≤0.02 mm', partCode: 'MAT-MEAS-ACT-L' },
  { code: 'outer_diameter', name: '外径', deviceType: 'digital_micrometer', toolCode: 'MT-MIC-01', inspectionType: 'tolerance', nominal: 85, upper: 0.015, lower: -0.015, unit: 'mm', criteria: 'Φ85 ±0.015 mm', partCode: 'MAT-MEAS-STRUT' },
  { code: 'length', name: '长度', deviceType: 'digital_micrometer', toolCode: 'MT-MIC-01', inspectionType: 'tolerance', nominal: 200, upper: 0.2, lower: -0.2, unit: 'mm', criteria: '200 ±0.2 mm', partCode: 'MAT-MEAS-STRUT' },
  { code: 'thickness', name: '厚度', deviceType: 'digital_micrometer', toolCode: 'MT-MIC-01', inspectionType: 'tolerance', nominal: 3.2, upper: 0.1, lower: -0.1, unit: 'mm', criteria: '3.2 ±0.1 mm', partCode: 'MAT-MEAS-STRUT' },
  { code: 'span', name: '测量跨距', deviceType: 'deflection_gauge', toolCode: 'ME-DEFL-01', inspectionType: 'tolerance', nominal: 500, upper: 2, lower: -2, unit: 'mm', criteria: '500 ±2 mm', partCode: 'MAT-MEAS-TORQUE' },
  { code: 'deflection', name: '挠度', deviceType: 'deflection_gauge', toolCode: 'ME-DEFL-01', inspectionType: 'tolerance', nominal: 1.2, upper: 0.1, lower: -0.1, unit: 'mm', criteria: '1.2 ±0.1 mm', partCode: 'MAT-MEAS-TORQUE' },
  { code: 'residual_deflection', name: '残余挠度', deviceType: 'deflection_gauge', toolCode: 'ME-DEFL-01', inspectionType: 'tolerance', nominal: 0, upper: 0.1, lower: 0, unit: 'mm', criteria: '≤0.1 mm', partCode: 'MAT-MEAS-TORQUE' },
  { code: 'photo', name: '问题位置照片', deviceType: 'camera', toolCode: 'ME-CAM-01', inspectionType: 'manual', criteria: '拍摄问题位置照片并标注说明', partCode: 'MAT-MEAS-WHEEL' },
  { code: 'snapshot', name: '内壁检查（作动筒 MK-327）', deviceType: 'endoscope', toolCode: 'ME-ENDO-01', inspectionType: 'manual', criteria: '内窥检查：内壁无划伤、无腐蚀、通道通畅', partCode: 'MAT-MEAS-ACT-L' },
  { code: 'barcode', name: '零件条码', deviceType: 'barcode', toolCode: 'ME-BAR-01', inspectionType: 'manual', criteria: '用条码扫描枪扫描零件条码', partCode: 'MAT-MEAS-BRAKE' },
];

const TOOLS: Array<{ code: string; name: string; model: string; deviceType?: string; status?: string }> = [
  { code: 'ME-CMM-01', name: '手持式三坐标测量仪', model: 'XM-1500', deviceType: 'handheld_cmm' },
  { code: 'ME-DEFL-01', name: '挠度工装测量仪', model: 'DEFL-01', deviceType: 'deflection_gauge' },
  { code: 'ME-CAM-01', name: '拍照相机', model: 'C2CMOS05100KPA', deviceType: 'camera' },
  { code: 'ME-ENDO-01', name: '工业内窥镜', model: 'ENDO-6mm', deviceType: 'endoscope' },
  { code: 'ME-BAR-01', name: '条码扫描枪', model: 'HID-Keyboard', deviceType: 'barcode', status: 'pending_calibration' },
];

const log = (msg: string) => console.log(msg);

async function ensureTools() {
  for (const tool of TOOLS) {
    const existing = await eadafClient.findFiltered<Record<string, unknown>>(
      EADAF_ROUTES.measurementEquipment,
      { bizNo: tool.code },
      { limit: 1 },
    );
    if (existing.items.length > 0) continue;
    await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.measurementEquipment, {
      bizNo: tool.code,
      serialNo: tool.code,
      name: tool.name,
      deviceType: tool.deviceType,
      status: tool.status ?? 'normal',
      model: tool.model,
      calibrationDate: new Date().toISOString().slice(0, 10),
      connectionParams: tool.deviceType ? JSON.stringify({ deviceType: tool.deviceType }) : undefined,
      remark: 'measurement-exe 联调演示设备',
    });
    log(`  + 测量设备 ${tool.code} (${tool.deviceType ?? '未接入'})`);
  }
}

async function removeOldCard() {
  const card = await repo.workCardRepo.getByNo(CARD_NO);
  if (!card?.id) return;
  log(`清理旧工卡 ${CARD_NO}…`);
  const wbsId = card.wbsNodeId;
  if (wbsId) {
    const items = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.inspectionItem, { wbsNodeId: wbsId }, { limit: 100 });
    for (const item of items.items) if (item.id) await eadafClient.deleteOne(EADAF_ROUTES.inspectionItem, String(item.id));
  }
  const records = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.inspectionRecord, { workCardId: card.id }, { limit: 100 });
  for (const record of records.items) if (record.id) await eadafClient.deleteOne(EADAF_ROUTES.inspectionRecord, String(record.id));
  const parts = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.workCardPart, { workCardId: card.id }, { limit: 100 });
  for (const part of parts.items) if (part.id) await eadafClient.deleteOne(EADAF_ROUTES.workCardPart, String(part.id));
  const tasks = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.workCardTask, { workCardId: card.id }, { limit: 100 });
  for (const task of tasks.items) if (task.id) await eadafClient.deleteOne(EADAF_ROUTES.workCardTask, String(task.id));
  const slots = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.workCardPlanSlot, { workCardId: card.id }, { limit: 100 });
  for (const slot of slots.items) if (slot.id) await eadafClient.deleteOne(EADAF_ROUTES.workCardPlanSlot, String(slot.id));
  if (card.operationInstanceId) {
    const steps = await eadafClient.findFiltered<Record<string, unknown>>(
      EADAF_ROUTES.stepInstance,
      { operationInstanceId: card.operationInstanceId },
      { limit: 100 },
    );
    for (const step of steps.items) {
      if (step.id) await eadafClient.deleteOne(EADAF_ROUTES.stepInstance, String(step.id));
    }
    await eadafClient.deleteOne(EADAF_ROUTES.operationInstance, card.operationInstanceId).catch(() => undefined);
  }
  if (wbsId) await eadafClient.deleteOne(EADAF_ROUTES.wbsNode, wbsId).catch(() => undefined);
  await eadafClient.deleteOne(EADAF_ROUTES.workCard, card.id);
}

async function main() {
  log('=== 故检测量演示工卡 ===');
  await ensureTools();
  await removeOldCard();

  const orders = await repo.workshopOrderRepo.list();
  let order = orders.items.find((o) => o.status === 'IN_PROGRESS') ?? orders.items[0];
  let bopInstance = order?.id ? await repo.bopInstanceRepo.getByWorkshopOrder(order.id) : null;
  let plan = order?.id ? await repo.singleUnitPlanRepo.getByWorkshopOrder(order.id) : null;
  let roots = order?.id
    ? await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.wbsNode, { workshopOrderId: order.id, level: 0 }, { limit: 10 })
    : { items: [] };
  for (const candidate of orders.items) {
    const bi = await repo.bopInstanceRepo.getByWorkshopOrder(candidate.id!);
    const pl = await repo.singleUnitPlanRepo.getByWorkshopOrder(candidate.id!);
    const rs = await eadafClient.findFiltered<Record<string, unknown>>(EADAF_ROUTES.wbsNode, { workshopOrderId: candidate.id, level: 0 }, { limit: 10 });
    if (bi && pl && rs.items[0]?.id) {
      order = candidate;
      bopInstance = bi;
      plan = pl;
      roots = rs;
      break;
    }
  }
  if (!order?.id || !bopInstance?.id || !plan?.id || !roots.items[0]?.id) {
    throw new Error('缺少可用的令号/BOP 实例/单台计划/WBS 根，请先运行 seed:demo');
  }
  const root = roots.items[0] as { id: string };
  const ops = await repo.processOperationRepo.list();
  const op = ops.items.find((o) => o.operationNo === 'OP-INS-002') ?? ops.items.find((o) => o.versionStatus === 'PUBLISHED');
  if (!op?.id) throw new Error('没有可用的故检工序（OP-INS-002）');
  const steps = await repo.processStepRepo.listByOperation(op.id);
  const stepId = steps.items[0]?.id;
  if (!stepId) throw new Error(`工序 ${op.operationNo} 没有工步，无法挂检测项`);
  const ws = await repo.workstationRepo.getByStationNo('OP02-1');
  if (!ws?.id) throw new Error('缺少故检工位 OP02-1');

  const opInstance = await repo.operationInstanceRepo.create({
    bopInstanceId: bopInstance.id,
    processOperationId: op.id,
    sourceNodeNo: 'MEAS-01',
    isRoutine: true,
    name: '故检测量演示',
  });
  if (!opInstance.id) throw new Error('创建工序实例失败');

  // 工步实例：检测项挂在 ProcessStep 上，检测记录必须落到本卡的 StepInstance（不再用占位 id）
  const stepInstance = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.stepInstance, {
    operationInstanceId: opInstance.id,
    processStepId: stepId,
    stepNo: 'S01',
    name: '故检测量（演示）',
    isInspectionPoint: true,
    status: 'IN_PROGRESS',
    inspectionResult: 'PENDING',
  });
  const stepInstanceId = stepInstance.id ? String(stepInstance.id) : '';
  if (!stepInstanceId) throw new Error('创建工步实例失败');

  const wbs = await repo.wbsNodeRepo.create({
    code: WBS_CODE,
    name: '故检测量演示任务',
    level: 4,
    nodeType: 'TASK',
    parentId: root.id,
    mpath: `WBS-MEAS/${WBS_CODE}`,
    sortOrder: 99,
    workshopOrderId: order.id,
    singleUnitPlanId: plan.id,
    workstationId: ws.id,
    workstationType: ws.stationType,
    operationInstanceId: opInstance.id,
    isRoutine: true,
    isMaterialBundle: false,
    status: 'REPAIRING',
    processName: '故检测量演示',
    processDescription: '通过工位端点击检测项下发 measurement-exe 测量任务',
  });
  if (!wbs.id) throw new Error('创建 WBS 节点失败');

  const today = new Date().toISOString().slice(0, 10);
  const card = await repo.workCardRepo.create({
    workCardNo: CARD_NO,
    name: '故检测量演示工卡',
    workshopOrderId: order.id,
    operationInstanceId: opInstance.id,
    bopInstanceId: bopInstance.id,
    status: 'REPAIRING',
    isRoutine: true,
    kitRequired: false,
    priority: 'ROUTINE',
    workstationId: ws.id,
    stationType: ws.stationType ?? 'inspection_small',
    plannedDate: today,
    plannedHalfDay: 'AM',
    standardHours: 2,
    selectedHours: 2,
    occupiesPipeline: true,
    progress: 0,
    acceptedAt: new Date().toISOString(),
    repairStartedAt: new Date().toISOString(),
    acceptOperatorName: 'measurement-exe 联调',
    wbsNodeId: wbs.id,
    remark: 'measurement-exe 联调演示工卡（点击检测项下发测量任务）',
  });
  if (!card.id) throw new Error('创建工卡失败');

  for (const part of PARTS) {
    await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.workCardPart, {
      workCardId: card.id,
      partCode: part.partCode,
      partName: part.partName,
      model: part.model,
      quantity: 1,
      status: 'PENDING',
      barcode: part.barcode,
    });
  }
  const task = await repo.workCardTaskRepo.create({
    workCardId: card.id,
    singleUnitPlanId: plan.id,
    plannedDate: today,
    plannedHalfDay: 'AM',
    wbsOrder: 99,
    name: `${CARD_NO} 任务`,
  });
  // demo:verify 要求 TASK 节点回填 workCardTaskId
  if (task.id) await repo.wbsNodeRepo.update(wbs.id, { workCardTaskId: task.id });
  await repo.workCardPlanSlotRepo.create({
    workCardId: card.id,
    workstationId: ws.id,
    slotDate: new Date(`${today}T00:00:00+08:00`).toISOString(),
    halfDay: 'AM',
    hours: 2,
    seq: 1,
    name: `${CARD_NO} ${today} AM`,
  });

  let sort = 1;
  const itemIds = new Map<string, string>();
  for (const item of ITEMS) {
    const created = await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.inspectionItem, {
      bizNo: `MEAS-${item.code}`,
      name: item.name,
      inspectionType: item.inspectionType,
      processStepId: stepId,
      sortOrder: sort,
      nominalValue: item.nominal,
      upperTolerance: item.upper,
      lowerTolerance: item.lower,
      unit: item.unit,
      itemCode: item.code,
      partCode: item.partCode ?? PARTS[0].partCode,
      wbsNodeId: wbs.id,
      measureToolCode: item.toolCode,
      requirePhoto: item.code === 'photo' || item.code === 'snapshot',
      inspectionMethod: 'auto',
      qualityCriteria: item.criteria,
    });
    if (created.id) itemIds.set(item.code, String(created.id));
    sort += 1;
  }

  // ── 各设备组的演示检测记录（进门即可看到数值/照片/判定，而不是全空）──
  const readAsset = (name: string) => fs.readFileSync(new URL(`./demo-assets/${name}`, import.meta.url));
  let cameraObjectId = '';
  let endoObjectId = '';
  try {
    cameraObjectId = await eadafClient.uploadObject(readAsset('defect-corrosion.png'), 'camera-demo.png', {
      bucketCode: 'fmms',
      mimeType: 'image/png',
    });
    endoObjectId = await eadafClient.uploadObject(readAsset('tray-mlg.png'), 'endoscope-demo.png', {
      bucketCode: 'fmms',
      mimeType: 'image/png',
    });
  } catch (e) {
    log(`  ! 演示图片上传失败（仅影响照片演示）：${(e as Error).message}`);
  }

  type DemoRecord = {
    code: string;
    result: 'PASS' | 'FAIL' | 'PENDING';
    value?: number;
    text?: string;
    imageId?: string;
    imageName?: string;
    description?: string;
  };
  const demoRecords: DemoRecord[] = [
    { code: 'inner_diameter', result: 'PASS', value: 119.996 },
    { code: 'roundness', result: 'PASS', value: 0.012 },
    { code: 'cylindricity', result: 'PASS', value: 0.018 },
    { code: 'guide_wear', result: 'PASS', value: 0.02 },
    { code: 'coaxiality', result: 'PASS', value: 0.01 },
    { code: 'outer_diameter', result: 'PASS', value: 84.996 },
    { code: 'length', result: 'PASS', value: 200.08 },
    { code: 'thickness', result: 'PASS', value: 3.18 },
    { code: 'span', result: 'PASS', value: 500.4 },
    { code: 'deflection', result: 'PASS', value: 1.18 },
    { code: 'residual_deflection', result: 'PASS', value: 0.04 },
    {
      code: 'photo',
      result: 'FAIL',
      imageId: cameraObjectId,
      imageName: 'camera-demo.png',
      description: '内筒下段镀层剥落 3 处，最大 8mm×4mm，建议厂内修理后复检（演示）',
    },
    {
      code: 'snapshot',
      result: 'PASS',
      imageId: endoObjectId,
      imageName: 'endoscope-demo.png',
      description: '作动筒 MK-327：内壁无划伤、无腐蚀，通道通畅（演示）',
    },
    { code: 'barcode', result: 'PASS', text: 'MAT-MEAS-DEMO-0001' },
  ];
  const inspectedAt = new Date().toISOString();
  for (const record of demoRecords) {
    const inspectionItemId = itemIds.get(record.code);
    if (!inspectionItemId) continue;
    await eadafClient.create<Record<string, unknown>>(EADAF_ROUTES.inspectionRecord, {
      stepInstanceId,
      inspectionItemId,
      workCardId: card.id,
      result: record.result,
      measuredValue: record.value,
      defectDescription: record.text,
      imageUrls: record.imageId
        ? { urls: [{ object_id: record.imageId, file_name: record.imageName, mime_type: 'image/png', description: record.description }] }
        : undefined,
      photoObjectId: record.imageId,
      isManual: record.code === 'barcode' || record.code === 'qualified',
      inspectedAt,
    });
  }

  log(`完成：工卡 ${CARD_NO}（${card.id}）`);
  log(`零件 ${PARTS.length} 个：${PARTS.map((p) => `${p.partName} ${p.model}`).join('、')}`);
  log(`检测项 ${ITEMS.length} 项：${ITEMS.map((i) => i.code).join(', ')}`);
  log(`演示记录 ${demoRecords.length} 条（数值/照片/判定已预填）`);
  log(`工位：${ws.stationNo} ${ws.name}`);
  log('下一步：工位端选中 OP02-1，打开该工卡，点击右侧操作图标即可下发 measurement-exe。');
}

main().catch((e) => {
  console.error('seed-measure-test 失败:', e);
  process.exit(1);
});
