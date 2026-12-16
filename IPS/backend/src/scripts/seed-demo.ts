/**
 * IPS Demo 数据种子 — 故检修理线全链路演示数据（可重复执行）
 *
 * 设计目标（与 docs/故检修理线系统技术方案v0.6-IPS实现版.md 配套）：
 * - 覆盖 IPS 全部管理页面：令号投产 / WBS / 游离工卡 / 工卡作业 / 工位管道 / 齐套 / 非例行
 *   / 引擎监控 / 规则配置 / 甘特 / 负荷 / 效能报告 / 工艺（BOM·工序·BOP·版本）/ 分拣引导
 *   / 呼叫 / 区站分类 / 工位配置 / 测量设备 / 检验记录
 * - 覆盖工位客户端 web 全部屏幕：5 类工位 × 工卡四状态 × 副屏看板（分拣形迹盘 / 故检检测与处置 /
 *   修理三路处置 / 收发线边库·委外·立库）
 * - 引用完整：工位 / 令号 / BOP 实例 / 工序实例 / 工步实例 / WBS / 工卡 / 零件 / 检验项 / 检验记录
 *   / 齐套 / 委外 / 报废 / 时段 全部使用本次创建的真实 id，不留占位 UUID。
 *
 * 用法：
 *   pnpm --filter @ips/backend run seed:demo            # 清空 IPS 演示数据后重建
 *   pnpm --filter @ips/backend run seed:demo -- --no-reset   # 不清空，直接追加（仅调试用）
 *   pnpm --filter @ips/backend run seed:demo -- --no-fmms    # 不写 fmms 工步（web 工步页留空）
 *
 * 说明：
 * - 只清理 IPS 域数据（IPS/**）与本脚本创建的 fmms 工步（step_code 前缀 STEP-DEMO-），
 *   不触碰 fmms 域其它系统的数据。
 * - 时间基准取运行当天，日期相对生成，隔天重跑即可刷新演示时效。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { expandScheme } from '../lib/bomTree.js';
import { MATERIAL_TAG_DEFS, deriveLegacyNodeType } from '../lib/materialTags.js';
import { resolveWbsBucket } from '../lib/wbsHierarchy.js';
import { recomputeWbsStatuses } from '../eadaf/repositories.js';
import { ENTITY_FIELDS } from './demo-fields.js';

const R = EADAF_ROUTES;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARGS = new Set(process.argv.slice(2));
const RESET = !ARGS.has('--no-reset');
const SEED_FMMS = !ARGS.has('--no-fmms');

type Row = Record<string, unknown>;
type Ided = { id?: string };

/* ════════════════════════════════════════════════════════════════
 * 0. 通用工具
 * ════════════════════════════════════════════════════════════════ */

const TODAY = new Date();
TODAY.setHours(0, 0, 0, 0);
const pad2 = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const YM = `${TODAY.getFullYear()}${pad2(TODAY.getMonth() + 1)}`;
const PREV_YM = (() => {
  const d = new Date(TODAY);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}`;
})();
/** 相对今天 offset 天的本地日期（YYYY-MM-DD） */
const day = (offset: number) => {
  const d = new Date(TODAY);
  d.setDate(d.getDate() + offset);
  return ymd(d);
};
/** 相对今天 offset 天的本地时刻（ISO 字符串） */
const at = (offset: number, hour: number, minute = 0) => {
  const d = new Date(TODAY);
  d.setDate(d.getDate() + offset);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
};
const nowIso = () => new Date().toISOString();

let STEP = 0;
function section(title: string): void {
  STEP += 1;
  console.log(`\n━━━ ${String(STEP).padStart(2, '0')}. ${title} ━━━`);
}
function log(msg: string): void {
  console.log(`   ${msg}`);
}

function idOf<T extends Ided>(row: T | undefined | null, label: string): string {
  const id = row?.id;
  if (!id) throw new Error(`创建结果缺少 id：${label}`);
  return id;
}

/** 分页拉全（EADAF Find limit ≤ 100） */
async function listAll<T = Row>(routePath: string): Promise<T[]> {
  const out: T[] = [];
  for (let skip = 0; skip < 5000; skip += 100) {
    const res = await eadafClient.find<T>(routePath, { limit: 100, skip });
    out.push(...res.items);
    if (res.items.length < 100) break;
  }
  return out;
}

/** 创建并返回 id（明确失败上下文） */
const droppedFields = new Set<string>();
async function create(routePath: string, body: Row, label: string): Promise<string> {
  const allowed = ENTITY_FIELDS[routePath];
  const cleaned: Row = {};
  for (const [k, v] of Object.entries(body)) {
    if (v === null || v === undefined) continue;
    if (allowed && !allowed.includes(k)) {
      droppedFields.add(`${routePath}.${k}`);
      continue;
    }
    cleaned[k] = v;
  }
  try {
    const created = await eadafClient.create<Ided>(routePath, cleaned);
    return idOf(created, label);
  } catch (e) {
    throw new Error(`${label} 创建失败：${(e as Error).message}`);
  }
}

async function update(routePath: string, id: string, body: Row, label: string): Promise<void> {
  try {
    await eadafClient.update(routePath, id, body);
  } catch (e) {
    throw new Error(`${label} 更新失败：${(e as Error).message}`);
  }
}

/** 逐表清空（分页 + 单条删除），失败只告警 */
async function wipe(routePath: string, name: string): Promise<number> {
  let deleted = 0;
  for (let guard = 0; guard < 200; guard += 1) {
    const res = await eadafClient.find<Row>(routePath, { limit: 100 });
    if (!res.items.length) break;
    for (const item of res.items) {
      if (!item.id) continue;
      try {
        await eadafClient.deleteOne(routePath, String(item.id));
        deleted += 1;
      } catch (e) {
        log(`  ⚠ ${name} 删除失败 ${String(item.id)}：${(e as Error).message}`);
      }
    }
    if (res.items.length < 100) break;
  }
  if (deleted) log(`${name} 清理 ${deleted} 条`);
  return deleted;
}

/* ════════════════════════════════════════════════════════════════
 * 1. 主数据定义（故检修理线：A320 主/前起落架 + B737NG 主起落架）
 * ════════════════════════════════════════════════════════════════ */

type StationDef = {
  key: string;
  stationNo: string;
  name: string;
  areaType: string;
  lineZone: string;
  measurementHost: string;
  measurementPort: number;
  stationType?: string;
  dailyLoadHours: number;
  factor: number;
  enabled: boolean;
  location: string;
  ip: string;
};

const STATIONS: StationDef[] = [
  { key: 'OP01', stationNo: 'OP01', name: '分拣工位', areaType: 'FAULT_REPAIR', lineZone: 'SORTING', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'sorting', dailyLoadHours: 8, factor: 2, enabled: true, location: 'A区-01', ip: '192.168.10.11' },
  { key: 'OP02-1', stationNo: 'OP02-1', name: '故检1工位（小件）', areaType: 'FAULT_REPAIR', lineZone: 'INSPECTION', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'inspection_small', dailyLoadHours: 8, factor: 2, enabled: true, location: 'B区-01', ip: '192.168.10.21' },
  { key: 'OP02-2', stationNo: 'OP02-2', name: '故检2工位（大/小件）', areaType: 'FAULT_REPAIR', lineZone: 'INSPECTION', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'inspection_large', dailyLoadHours: 8, factor: 2, enabled: true, location: 'B区-02', ip: '192.168.10.22' },
  { key: 'OP03', stationNo: 'OP03', name: '修理工位', areaType: 'FAULT_REPAIR', lineZone: 'REPAIR', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'repair', dailyLoadHours: 8, factor: 2, enabled: true, location: 'C区-01', ip: '192.168.10.31' },
  { key: 'OP04', stationNo: 'OP04', name: '收发工位', areaType: 'FAULT_REPAIR', lineZone: 'RECEIVE_SEND', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'receive_send', dailyLoadHours: 8, factor: 2, enabled: true, location: 'D区-01', ip: '192.168.10.41' },
  { key: 'DIS', stationNo: 'WS-DIS-01', name: '分解工位 01', areaType: 'DISASSEMBLY', lineZone: 'DISASSEMBLY', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'special', dailyLoadHours: 8, factor: 1.5, enabled: true, location: 'A区-02', ip: '192.168.10.12' },
  { key: 'WASH', stationNo: 'WS-WASH-01', name: '粗洗站 01', areaType: 'ROUGH_WASH', lineZone: 'WASH', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'special', dailyLoadHours: 8, factor: 1, enabled: true, location: 'A区-03', ip: '192.168.10.13' },
  { key: 'ASM', stationNo: 'WS-ASM-01', name: '装配工位 01', areaType: 'ASSEMBLY', lineZone: 'ASSEMBLY', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'special', dailyLoadHours: 8, factor: 1, enabled: true, location: 'C区-02', ip: '192.168.10.32' },
  { key: 'TEST', stationNo: 'WS-TEST-01', name: '试验台 01', areaType: 'TEST', lineZone: 'TEST', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'special', dailyLoadHours: 8, factor: 1, enabled: true, location: 'E区-01', ip: '192.168.10.51' },
  { key: 'STORE', stationNo: 'WS-STORE-01', name: '线边库agv交接区', areaType: 'STORAGE', lineZone: 'STORAGE', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'special', dailyLoadHours: 8, factor: 1, enabled: true, location: 'D区-02', ip: '192.168.10.42' },
  { key: 'EXC', stationNo: 'WS-EXC-01', name: '异常处理区', areaType: 'EXCEPTION', lineZone: 'EXCEPTION', measurementHost: '127.0.0.1', measurementPort: 3133, stationType: 'special', dailyLoadHours: 4, factor: 1, enabled: false, location: 'F区-01', ip: '192.168.10.61' },
];

type MaterialDef = {
  key: string;
  materialNo: string;
  name: string;
  /** 兼容列（由标签派生，保留以便旧页面/脚本可读） */
  nodeType: string;
  independentRepair: boolean;
  /** 标签编码（ROLE_* 必选；SIZE/SOURCE/OTHER 可叠加） */
  tags: string[];
  unit?: string;
  spec?: string;
  modelNo?: string;
  industryCode?: string;
  manufacturer?: string;
  seriesKey?: string;
};

/** C9：货位放 IPS 物料主数据；按物料类型给演示默认货位 */
const BIN_BY_NODE: Record<string, string> = {
  LANDING_GEAR: 'D-01',
  MAJOR_ASSEMBLY: 'D-02',
  PRIMARY_PART: 'D-03',
  PART_LARGE: 'D-04',
  PART_SMALL: 'D-05',
  COLLABORATION: 'D-06',
};
const MATERIALS: MaterialDef[] = [
  { key: 'MLG', materialNo: 'MAT-LG-A320-MLG', name: 'A320 主起落架总成', nodeType: 'LANDING_GEAR', independentRepair: true, tags: ['ROLE_ROOT'], unit: '件', spec: 'A320 主起', industryCode: 'HB-LG-A320-MLG', manufacturer: '空客起落架公司' },
  { key: 'STRUT', materialNo: 'MAT-LG-STRUT', name: '主支柱筒体总成', nodeType: 'MAJOR_ASSEMBLY', independentRepair: true, tags: ['ROLE_ASSEMBLY'], unit: '件', spec: 'Φ180×1200', manufacturer: 'XX 航空机械厂' },
  { key: 'PISTON', materialNo: 'MAT-LG-PISTON', name: '活塞杆组件', nodeType: 'MAJOR_ASSEMBLY', independentRepair: true, tags: ['ROLE_ASSEMBLY'], unit: '件', manufacturer: 'XX 航空机械厂' },
  { key: 'OUTCYL', materialNo: 'MAT-LG-OUTCYL', name: '外筒（主支柱）', nodeType: 'PRIMARY_PART', independentRepair: false, tags: ['ROLE_PART', 'TIER_L1'], unit: '件', spec: 'Φ120×320', industryCode: 'HB-6601-01' },
  { key: 'INNCYL', materialNo: 'MAT-LG-INNCYL', name: '内筒（活塞筒）', nodeType: 'PRIMARY_PART', independentRepair: false, tags: ['ROLE_PART', 'TIER_L1'], unit: '件', industryCode: 'HB-6601-02' },
  { key: 'TORQUE', materialNo: 'MAT-LG-TORQUE', name: '扭力臂', nodeType: 'PART_LARGE', independentRepair: false, tags: ['ROLE_PART', 'SIZE_LARGE', 'CRIT_KEY'], unit: '件', manufacturer: 'XX 航空机械厂' },
  { key: 'AXLE', materialNo: 'MAT-LG-AXLE', name: '轮轴', nodeType: 'PART_LARGE', independentRepair: false, tags: ['ROLE_PART', 'SIZE_LARGE', 'CRIT_KEY'], unit: '件' },
  { key: 'PIN', materialNo: 'MAT-LG-PIN', name: '连接销轴', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'SRC_PURCHASE'], unit: '件', modelNo: 'TK-2021-A1', industryCode: 'HB-2210-08' },
  { key: 'SEAL', materialNo: 'MAT-LG-SEAL', name: '缓冲密封圈组', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'CONSUMABLE'], unit: '套', manufacturer: 'YY 密封件公司' },
  { key: 'BRG', materialNo: 'MAT-LG-BRG', name: '轮毂轴承', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'SRC_PURCHASE', 'STD_PART'], unit: '件' },
  { key: 'BOLT', materialNo: 'MAT-LG-BOLT', name: '高强连接螺栓 M10×40', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'SRC_PURCHASE', 'STD_PART'], unit: '件', modelNo: 'GB/T 5783-M10×40' },
  { key: 'PLATE', materialNo: 'MAT-LG-PLATE', name: '电镀协作件（外筒镀铬）', nodeType: 'COLLABORATION', independentRepair: false, tags: ['ROLE_PART', 'SRC_COLLAB'], unit: '件', manufacturer: 'ZZ 表面处理厂' },
  { key: 'WELD', materialNo: 'MAT-LG-WELD', name: '激光熔覆协作件（扭力臂）', nodeType: 'COLLABORATION', independentRepair: false, tags: ['ROLE_PART', 'SRC_COLLAB'], unit: '件', manufacturer: 'ZZ 表面处理厂' },
  { key: 'NLG', materialNo: 'MAT-LG-A320-NLG', name: 'A320 前起落架总成', nodeType: 'LANDING_GEAR', independentRepair: true, tags: ['ROLE_ROOT'], unit: '件', spec: 'A320 前起' },
  { key: 'NLG-STRUT', materialNo: 'MAT-NLG-STRUT', name: '前起支柱筒体', nodeType: 'MAJOR_ASSEMBLY', independentRepair: true, tags: ['ROLE_ASSEMBLY'], unit: '件' },
  { key: 'NLG-SEAL', materialNo: 'MAT-NLG-SEAL', name: '前起密封圈组', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'CONSUMABLE'], unit: '套' },
  { key: 'B737', materialNo: 'MAT-LG-B737-MLG', name: 'B737NG 主起落架总成', nodeType: 'LANDING_GEAR', independentRepair: true, tags: ['ROLE_ROOT'], unit: '件', spec: 'B737NG 主起' },
  { key: 'B737-STRUT', materialNo: 'MAT-B737-STRUT', name: 'B737NG 主支柱筒体', nodeType: 'MAJOR_ASSEMBLY', independentRepair: true, tags: ['ROLE_ASSEMBLY'], unit: '件' },
  { key: 'B737-BRAKE', materialNo: 'MAT-B737-BRAKE', name: '碳刹车盘', nodeType: 'PART_LARGE', independentRepair: false, tags: ['ROLE_PART', 'SIZE_LARGE', 'CRIT_SAFETY'], unit: '件' },
  // 版本族演示：同一件的两个年份型号（等效互换）
  { key: 'SEAL-2021', materialNo: 'MAT-TK-SEAL-2021', name: '作动筒密封组件（2021 型）', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'CONSUMABLE'], unit: '套', modelNo: 'TK-2021-A1', seriesKey: 'SEAL-SERIES', industryCode: 'HB-SEAL-TK' },
  { key: 'SEAL-2024', materialNo: 'MAT-TK-SEAL-2024', name: '作动筒密封组件（2024 型）', nodeType: 'PART_SMALL', independentRepair: false, tags: ['ROLE_PART', 'SIZE_SMALL', 'CONSUMABLE'], unit: '套', modelNo: 'TK-2024-A1', seriesKey: 'SEAL-SERIES', industryCode: 'HB-SEAL-TK' },
];

/** 物料族（版本关系的容器） */
const MATERIAL_SERIES: Array<{ key: string; seriesCode: string; seriesName: string; baseNo: string; category: string }> = [
  { key: 'SEAL-SERIES', seriesCode: 'SER-TK-SEAL', seriesName: '作动筒密封组件', baseNo: 'TK-SEAL', category: '密封件' },
];

/** 替代/互换关系（演示版本互换） */
const MATERIAL_SUBSTITUTIONS: Array<{
  key: string;
  from: string;
  to: string;
  relationType: string;
  scopeModel?: string;
  approvalNo?: string;
}> = [
  { key: 'SUB-SEAL', from: 'SEAL-2021', to: 'SEAL-2024', relationType: 'EQUIVALENT', scopeModel: 'A320', approvalNo: 'SB-A320-32-1042' },
];

type ProductDef = { key: string; productNo: string; name: string; model: string; batchSerial: string; historyBookNo: string };
const PRODUCTS: ProductDef[] = [
  { key: 'MLG', productNo: 'LG-A320-MLG', name: 'A320 主起落架', model: 'A320', batchSerial: `B-${TODAY.getFullYear()}-001`, historyBookNo: 'HB-LG-A320-001' },
  { key: 'NLG', productNo: 'LG-A320-NLG', name: 'A320 前起落架', model: 'A320', batchSerial: `B-${TODAY.getFullYear()}-002`, historyBookNo: 'HB-LG-A320-002' },
  { key: 'B737', productNo: 'LG-B737-MLG', name: 'B737NG 主起落架', model: 'B737NG', batchSerial: `B-${TODAY.getFullYear()}-003`, historyBookNo: 'HB-LG-B737-003' },
];

type FactoryDef = {
  key: string;
  factoryOrderNo: string;
  name: string;
  aircraftRef: string;
  model?: string;
  historyBookNo?: string;
  source?: 'MES' | 'PCS' | 'MANUAL';
  extInfo?: Record<string, unknown>;
};
const FACTORY_ORDERS: FactoryDef[] = [
  {
    key: 'F1',
    factoryOrderNo: `FO-${YM}-01`,
    name: `${TODAY.getFullYear()}年${TODAY.getMonth() + 1}月 A320 起落架大修批次`,
    aircraftRef: 'A320-B-6055',
    model: 'A320',
    historyBookNo: `HB-${YM}-001`,
    source: 'MANUAL',
    extInfo: { vendor: '起落架修理厂', line: 'L2', batch: YM },
  },
  {
    key: 'F2',
    factoryOrderNo: `FO-${YM}-02`,
    name: `${TODAY.getFullYear()}年${TODAY.getMonth() + 1}月前起/波音检修批次`,
    aircraftRef: 'B737-B-7088',
    model: 'B737NG',
    historyBookNo: `HB-${YM}-002`,
    source: 'MANUAL',
    extInfo: { vendor: '波音检修厂', line: 'L3' },
  },
  {
    key: 'F3',
    factoryOrderNo: `FO-MES-${YM}-01`,
    name: 'MES 同步示例 · A320 大修批次',
    aircraftRef: 'A320-B-6099',
    model: 'A320',
    historyBookNo: `HB-MES-${YM}-01`,
    source: 'MES',
    extInfo: { mesNo: `MES-${YM}-01`, line: 'L2', vendor: { name: '总厂 MES', code: 'MES' } },
  },
  {
    key: 'F4',
    factoryOrderNo: `FO-PCS-${YM}-01`,
    name: 'PCS 同步示例 · B737 检修批次',
    aircraftRef: 'B737-B-7111',
    model: 'B737NG',
    historyBookNo: `HB-PCS-${YM}-01`,
    source: 'PCS',
    extInfo: { pcsNo: `PCS-${YM}-01`, priority: 'high' },
  },
];

type OpDef = {
  operationNo: string;
  name: string;
  station: string;
  stdHours: number;
  category: 'ROUTINE' | 'NON_ROUTINE' | 'TEMPORARY';
  kitRequired: boolean;
  parts: string[];
  /** 是否在 S03 生成检验项（故检/试验类） */
  inspect?: boolean;
};

const OPS: OpDef[] = [
  { operationNo: 'OP-SORT-001', name: '入厂清点与标识核验', station: 'OP01', stdHours: 2, category: 'ROUTINE', kitRequired: false, parts: ['STRUT', 'PIN', 'SEAL'] },
  { operationNo: 'OP-SORT-002', name: '形迹托盘码盘与齐套', station: 'OP01', stdHours: 3, category: 'ROUTINE', kitRequired: true, parts: ['STRUT', 'TORQUE', 'AXLE', 'SEAL'] },
  { operationNo: 'OP-SORT-003', name: '缺件补料与齐套复核', station: 'OP01', stdHours: 2, category: 'ROUTINE', kitRequired: true, parts: ['SEAL', 'PIN', 'BOLT'] },
  { operationNo: 'OP-DIS-001', name: '主起落架分解', station: 'DIS', stdHours: 4, category: 'ROUTINE', kitRequired: false, parts: ['STRUT', 'PISTON', 'TORQUE'] },
  { operationNo: 'OP-WASH-001', name: '零件清洗与干燥', station: 'WASH', stdHours: 3, category: 'ROUTINE', kitRequired: false, parts: ['OUTCYL', 'INNCYL', 'PISTON'] },
  { operationNo: 'OP-INS-001', name: '外观目视与缺陷标记', station: 'OP02-1', stdHours: 3, category: 'ROUTINE', kitRequired: false, parts: ['OUTCYL', 'INNCYL', 'PISTON'], inspect: true },
  { operationNo: 'OP-INS-002', name: '尺寸精度检测（三坐标/气动量仪）', station: 'OP02-1', stdHours: 5, category: 'ROUTINE', kitRequired: false, parts: ['OUTCYL', 'INNCYL', 'PISTON'], inspect: true },
  { operationNo: 'OP-INS-003', name: '配合间隙与磨损量计量', station: 'OP02-1', stdHours: 4, category: 'ROUTINE', kitRequired: false, parts: ['PIN', 'BRG'], inspect: true },
  { operationNo: 'OP-INS-004', name: '故检复检确认', station: 'OP02-1', stdHours: 3, category: 'ROUTINE', kitRequired: false, parts: ['OUTCYL', 'SEAL'], inspect: true },
  { operationNo: 'OP-NDT-001', name: '荧光渗透检测（PT）', station: 'OP02-2', stdHours: 6, category: 'ROUTINE', kitRequired: true, parts: ['STRUT', 'TORQUE'], inspect: true },
  { operationNo: 'OP-NDT-002', name: '涡流探伤（ET）', station: 'OP02-2', stdHours: 4, category: 'ROUTINE', kitRequired: true, parts: ['OUTCYL'], inspect: true },
  { operationNo: 'OP-INS-005', name: '大件故检与缺陷评估', station: 'OP02-2', stdHours: 4, category: 'ROUTINE', kitRequired: false, parts: ['STRUT', 'B737-BRAKE'], inspect: true },
  { operationNo: 'OP-REP-001', name: '表面损伤打磨与机加修复', station: 'OP03', stdHours: 6, category: 'ROUTINE', kitRequired: true, parts: ['OUTCYL', 'INNCYL'] },
  { operationNo: 'OP-REP-002', name: '镀层退除与电镀（委外）', station: 'OP03', stdHours: 8, category: 'ROUTINE', kitRequired: true, parts: ['PLATE'] },
  { operationNo: 'OP-REP-003', name: '密封件更换与组装', station: 'OP03', stdHours: 5, category: 'ROUTINE', kitRequired: true, parts: ['SEAL', 'PIN', 'BRG'] },
  { operationNo: 'OP-REP-004', name: '扭力臂/轮轴装配', station: 'OP03', stdHours: 6, category: 'ROUTINE', kitRequired: true, parts: ['TORQUE', 'AXLE', 'BOLT'] },
  { operationNo: 'OP-REP-005', name: '压力试验与渗漏检查', station: 'OP03', stdHours: 4, category: 'ROUTINE', kitRequired: false, parts: ['STRUT'] },
  { operationNo: 'OP-REP-006', name: '报废确认与登记', station: 'OP03', stdHours: 2, category: 'ROUTINE', kitRequired: false, parts: ['BRG'] },
  { operationNo: 'OP-REP-007', name: '委外修理登记与发运', station: 'OP03', stdHours: 3, category: 'ROUTINE', kitRequired: false, parts: ['PLATE', 'WELD'] },
  { operationNo: 'OP-IO-001', name: '线边库出入库登记', station: 'OP04', stdHours: 2, category: 'ROUTINE', kitRequired: false, parts: ['STRUT', 'PLATE', 'BRG', 'SEAL'] },
  { operationNo: 'OP-IO-002', name: '委外收发与立库交接', station: 'OP04', stdHours: 3, category: 'ROUTINE', kitRequired: false, parts: ['STRUT', 'PLATE', 'BRG', 'TORQUE'] },
  { operationNo: 'OP-IO-003', name: '报废出库与凭证归档', station: 'OP04', stdHours: 2, category: 'ROUTINE', kitRequired: false, parts: ['BRG', 'SEAL'] },
  { operationNo: 'OP-NR-001', name: '裂纹件返修与复探', station: 'OP03', stdHours: 8, category: 'NON_ROUTINE', kitRequired: true, parts: ['STRUT'] },
  { operationNo: 'OP-NR-002', name: '临时补镀返修', station: 'OP03', stdHours: 5, category: 'TEMPORARY', kitRequired: true, parts: ['PLATE'] },
  { operationNo: 'OP-ASM-001', name: '起落架总装', station: 'ASM', stdHours: 6, category: 'ROUTINE', kitRequired: true, parts: ['STRUT', 'PISTON', 'SEAL'] },
  { operationNo: 'OP-TST-001', name: '收放循环试验', station: 'TEST', stdHours: 6, category: 'ROUTINE', kitRequired: false, parts: ['STRUT'], inspect: true },
  { operationNo: 'OP-FIN-001', name: '封存包装与交付', station: 'OP04', stdHours: 3, category: 'ROUTINE', kitRequired: false, parts: ['STRUT', 'SEAL'] },
];

/* ── BOM 方案 ── */
type BomNodeDef = {
  key: string;
  /** 物料 key；REF 节点可省略（由被引用节点带出） */
  material?: string;
  nodeType: string;
  qty: number;
  parent?: string;
  kind?: 'PART' | 'ASSEMBLY' | 'REF';
  /** REF：引用其它方案的非叶节点（scheme 必须先于引用方创建） */
  ref?: { scheme: string; node: string };
  unit?: string;
  remark?: string;
};
type BomDef = {
  key: string;
  bomNo: string;
  name: string;
  productModel: string;
  version: number;
  versionStatus: string;
  /** 适用主体物料 key（= 根节点物料） */
  rootMaterial: string;
  nodes: BomNodeDef[];
};

const BOMS: BomDef[] = [
  // 部件方案：主支柱筒体总成（被 MLG 主起落架方案引用）
  {
    key: 'BOM-STRUT',
    bomNo: 'BOM-A320-STRUT-001',
    name: 'A320 主支柱筒体总成 BOM',
    productModel: 'A320',
    version: 1,
    versionStatus: 'PUBLISHED',
    rootMaterial: 'STRUT',
    nodes: [
      { key: 'root', material: 'STRUT', nodeType: 'MAJOR_ASSEMBLY', qty: 1 },
      { key: 'outcyl', material: 'OUTCYL', nodeType: 'PRIMARY_PART', qty: 1, parent: 'root', kind: 'ASSEMBLY' },
      { key: 'inncyl', material: 'INNCYL', nodeType: 'PRIMARY_PART', qty: 1, parent: 'root' },
      { key: 'seal', material: 'SEAL', nodeType: 'PART_SMALL', qty: 4, parent: 'root' },
      { key: 'plate', material: 'PLATE', nodeType: 'COLLABORATION', qty: 1, parent: 'outcyl' },
    ],
  },
  {
    key: 'BOM-MLG',
    bomNo: 'BOM-A320-MLG-001',
    name: 'A320 主起落架大修 BOM',
    productModel: 'A320',
    version: 1,
    versionStatus: 'PUBLISHED',
    rootMaterial: 'MLG',
    nodes: [
      { key: 'root', material: 'MLG', nodeType: 'LANDING_GEAR', qty: 1 },
      // 引用部件方案（不是复制子树）
      { key: 'strut', nodeType: 'MAJOR_ASSEMBLY', qty: 1, parent: 'root', kind: 'REF', ref: { scheme: 'BOM-STRUT', node: 'root' }, unit: '件' },
      { key: 'piston', material: 'PISTON', nodeType: 'MAJOR_ASSEMBLY', qty: 1, parent: 'root' },
      { key: 'torque', material: 'TORQUE', nodeType: 'PART_LARGE', qty: 1, parent: 'root', kind: 'ASSEMBLY' },
      { key: 'axle', material: 'AXLE', nodeType: 'PART_LARGE', qty: 1, parent: 'root', kind: 'ASSEMBLY' },
      { key: 'pin', material: 'PIN', nodeType: 'PART_SMALL', qty: 4, parent: 'torque' },
      { key: 'weld', material: 'WELD', nodeType: 'COLLABORATION', qty: 1, parent: 'torque' },
      { key: 'brg', material: 'BRG', nodeType: 'PART_SMALL', qty: 2, parent: 'axle' },
      { key: 'bolt', material: 'BOLT', nodeType: 'PART_SMALL', qty: 8, parent: 'root' },
    ],
  },
  // 同一部件的第二个引用方：证明「一处维护、两处复用」
  {
    key: 'BOM-MLG-REV',
    bomNo: 'BOM-A320-MLG-REV-001',
    name: 'A320 主起落架检修 BOM（引用同一部件）',
    productModel: 'A320',
    version: 1,
    versionStatus: 'DRAFT',
    rootMaterial: 'MLG',
    nodes: [
      { key: 'root', material: 'MLG', nodeType: 'LANDING_GEAR', qty: 1 },
      { key: 'strut', nodeType: 'MAJOR_ASSEMBLY', qty: 1, parent: 'root', kind: 'REF', ref: { scheme: 'BOM-STRUT', node: 'root' }, unit: '件' },
      { key: 'seal', material: 'SEAL', nodeType: 'PART_SMALL', qty: 4, parent: 'root' },
    ],
  },
  {
    key: 'BOM-NLG',
    bomNo: 'BOM-A320-NLG-001',
    name: 'A320 前起落架大修 BOM',
    productModel: 'A320',
    version: 1,
    versionStatus: 'PUBLISHED',
    rootMaterial: 'NLG',
    nodes: [
      { key: 'root', material: 'NLG', nodeType: 'LANDING_GEAR', qty: 1 },
      { key: 'strut', material: 'NLG-STRUT', nodeType: 'MAJOR_ASSEMBLY', qty: 1, parent: 'root', kind: 'ASSEMBLY' },
      { key: 'seal', material: 'NLG-SEAL', nodeType: 'PART_SMALL', qty: 2, parent: 'strut' },
      { key: 'pin', material: 'PIN', nodeType: 'PART_SMALL', qty: 2, parent: 'strut' },
    ],
  },
  {
    key: 'BOM-B737',
    bomNo: 'BOM-B737NG-MLG-001',
    name: 'B737NG 主起落架 BOM',
    productModel: 'B737NG',
    version: 1,
    versionStatus: 'DRAFT',
    rootMaterial: 'B737',
    nodes: [
      { key: 'root', material: 'B737', nodeType: 'LANDING_GEAR', qty: 1 },
      { key: 'strut', material: 'B737-STRUT', nodeType: 'MAJOR_ASSEMBLY', qty: 1, parent: 'root' },
      { key: 'brake', material: 'B737-BRAKE', nodeType: 'PART_LARGE', qty: 2, parent: 'root' },
    ],
  },
];

/* ── BOP 方案 ── */
type BopDef = { key: string; productModel: string; repairMethod: string; version: number; versionStatus: string; bomKey: string; ops: string[]; name: string };
const BOPS: BopDef[] = [
  {
    key: 'BOP-MLG-OVHL',
    name: 'A320 主起落架大修维修方案',
    productModel: 'A320',
    repairMethod: 'OVERHAUL',
    version: 1,
    versionStatus: 'PUBLISHED',
    bomKey: 'BOM-MLG',
    ops: ['OP-SORT-001', 'OP-SORT-002', 'OP-DIS-001', 'OP-WASH-001', 'OP-INS-001', 'OP-INS-002', 'OP-NDT-001', 'OP-NDT-002', 'OP-INS-003', 'OP-INS-004', 'OP-REP-001', 'OP-REP-002', 'OP-REP-003', 'OP-REP-004', 'OP-REP-005', 'OP-REP-006', 'OP-REP-007', 'OP-ASM-001', 'OP-TST-001', 'OP-IO-001', 'OP-IO-002', 'OP-FIN-001'],
  },
  {
    key: 'BOP-MLG-V2',
    name: 'A320 主起落架大修维修方案（V2 编制中）',
    productModel: 'A320',
    repairMethod: 'OVERHAUL',
    version: 2,
    versionStatus: 'DRAFT',
    bomKey: 'BOM-MLG',
    ops: ['OP-SORT-001', 'OP-INS-001', 'OP-REP-001', 'OP-TST-001', 'OP-FIN-001'],
  },
  {
    key: 'BOP-NLG-CHK',
    name: 'A320 前起落架检修方案',
    productModel: 'A320',
    repairMethod: 'CHECK',
    version: 1,
    versionStatus: 'PUBLISHED',
    bomKey: 'BOM-NLG',
    ops: ['OP-SORT-001', 'OP-INS-001', 'OP-INS-002', 'OP-REP-001', 'OP-REP-003', 'OP-IO-001', 'OP-IO-002', 'OP-FIN-001'],
  },
  {
    key: 'BOP-TS-001',
    name: 'A320 主起落架排故临时路线',
    productModel: 'A320',
    repairMethod: 'TROUBLESHOOT',
    version: 1,
    versionStatus: 'PUBLISHED',
    bomKey: 'BOM-MLG',
    ops: ['OP-INS-001', 'OP-NR-001', 'OP-NDT-001', 'OP-FIN-001'],
  },
];

/* ── 令号 ── */
type OrderDef = {
  key: 'MAIN' | 'NLG' | 'HIST';
  workshopOrderNo: string;
  name: string;
  factoryKey: string;
  productKey: string;
  repairMethod: string;
  bopKey: string;
  bomKey: string;
  startOffset: number;
  endOffset: number;
  status: string;
};

const ORDERS: OrderDef[] = [
  {
    key: 'MAIN',
    workshopOrderNo: `LG-LH-${YM}01`,
    name: 'A320 主起落架大修（本月主令号）',
    factoryKey: 'F1',
    productKey: 'MLG',
    repairMethod: 'OVERHAUL',
    bopKey: 'BOP-MLG-OVHL',
    bomKey: 'BOM-MLG',
    startOffset: -10,
    endOffset: 7,
    status: 'IN_PROGRESS',
  },
  {
    key: 'NLG',
    workshopOrderNo: `LG-NLG-${YM}02`,
    name: 'A320 前起落架检修',
    factoryKey: 'F2',
    productKey: 'NLG',
    repairMethod: 'CHECK',
    bopKey: 'BOP-NLG-CHK',
    bomKey: 'BOM-NLG',
    startOffset: -6,
    endOffset: 5,
    status: 'RELEASED',
  },
  {
    key: 'HIST',
    workshopOrderNo: `LG-LH-${PREV_YM}04`,
    name: 'A320 主起落架大修（上月已完工）',
    factoryKey: 'F1',
    productKey: 'MLG',
    repairMethod: 'OVERHAUL',
    bopKey: 'BOP-MLG-OVHL',
    bomKey: 'BOM-MLG',
    startOffset: -40,
    endOffset: -11,
    status: 'COMPLETED',
  },
];

/* ── 检验项定义（按工序 × 零件）── */
type ItemDef = {
  key: string;
  opNo: string;
  materialKey: string;
  name: string;
  type: 'tolerance' | 'manual';
  nominal?: number;
  upper?: number;
  lower?: number;
  unit?: string;
  tool?: string;
  photo?: boolean;
  criteria: string;
};
const ITEMS: ItemDef[] = [
  { key: 'OUT-1', opNo: 'OP-INS-002', materialKey: 'OUTCYL', name: '外筒导向段内径 A 截面', type: 'tolerance', nominal: 120, upper: 0.05, lower: -0.02, unit: 'mm', tool: 'MT-CMM-01', criteria: 'Φ120 +0.05/-0.02 mm' },
  { key: 'OUT-2', opNo: 'OP-INS-002', materialKey: 'OUTCYL', name: '外筒导向段内径 B 截面', type: 'tolerance', nominal: 120, upper: 0.05, lower: -0.02, unit: 'mm', tool: 'MT-CMM-01', criteria: 'Φ120 +0.05/-0.02 mm' },
  { key: 'OUT-3', opNo: 'OP-INS-002', materialKey: 'OUTCYL', name: '外筒圆柱度', type: 'tolerance', nominal: 0, upper: 0.025, lower: 0, unit: 'mm', tool: 'MT-CMM-01', criteria: '≤0.025 mm' },
  { key: 'INN-1', opNo: 'OP-INS-002', materialKey: 'INNCYL', name: '内筒外径（三段）', type: 'tolerance', nominal: 85, upper: 0.015, lower: -0.015, unit: 'mm', tool: 'MT-AIR-01', criteria: 'Φ85 ±0.015 mm' },
  { key: 'PIS-1', opNo: 'OP-INS-002', materialKey: 'PISTON', name: '活塞杆外径', type: 'tolerance', nominal: 20, upper: 0.015, lower: -0.015, unit: 'mm', tool: 'MT-AIR-01', criteria: 'Φ20 ±0.015 mm' },
  { key: 'PIN-1', opNo: 'OP-INS-003', materialKey: 'PIN', name: '销轴直径与圆度', type: 'tolerance', nominal: 12, upper: 0.01, lower: -0.01, unit: 'mm', tool: 'MT-MIC-01', criteria: 'Φ12 ±0.01 mm' },
  { key: 'BRG-1', opNo: 'OP-INS-003', materialKey: 'BRG', name: '轴承游隙', type: 'tolerance', nominal: 0.05, upper: 0.03, lower: 0, unit: 'mm', tool: 'MT-MIC-01', criteria: '0.05 +0.03/0 mm' },
  { key: 'OUT-M1', opNo: 'OP-INS-001', materialKey: 'OUTCYL', name: '外筒表面划伤与腐蚀目视检查', type: 'manual', photo: true, criteria: '无深度>0.2mm划伤、无腐蚀坑' },
  { key: 'INN-M1', opNo: 'OP-INS-001', materialKey: 'INNCYL', name: '内筒镀层剥落目视检查', type: 'manual', photo: true, criteria: '镀层完整、无剥落' },
  { key: 'PIS-M1', opNo: 'OP-INS-001', materialKey: 'PISTON', name: '活塞杆表面裂纹目视检查', type: 'manual', criteria: '无裂纹、无压伤' },
  { key: 'STR-PT', opNo: 'OP-NDT-001', materialKey: 'STRUT', name: '主支柱筒体 PT 裂纹显示', type: 'manual', photo: true, criteria: '无线性显示，圆状显示≤2mm' },
  { key: 'TOR-PT', opNo: 'OP-NDT-001', materialKey: 'TORQUE', name: '扭力臂 PT 线性显示', type: 'manual', criteria: '无线性显示' },
  { key: 'OUT-ET', opNo: 'OP-NDT-002', materialKey: 'OUTCYL', name: '外筒壁厚减薄（涡流）', type: 'tolerance', nominal: 3.2, upper: 0.1, lower: -0.1, unit: 'mm', tool: 'MT-ET-01', criteria: '3.2 ±0.1 mm' },
  { key: 'STR-V1', opNo: 'OP-INS-005', materialKey: 'STRUT', name: '大件外观与变形检查', type: 'manual', criteria: '无变形、无裂纹' },
  { key: 'BRK-1', opNo: 'OP-INS-005', materialKey: 'B737-BRAKE', name: '碳刹车盘剩余厚度', type: 'tolerance', nominal: 12.5, upper: 0.2, lower: -0.2, unit: 'mm', tool: 'MT-MIC-01', criteria: '12.5 ±0.2 mm' },
  { key: 'OUT-RE1', opNo: 'OP-INS-004', materialKey: 'OUTCYL', name: '复检：外筒内径复测', type: 'tolerance', nominal: 120, upper: 0.05, lower: -0.02, unit: 'mm', tool: 'MT-CMM-01', criteria: 'Φ120 +0.05/-0.02 mm' },
  { key: 'STR-T1', opNo: 'OP-TST-001', materialKey: 'STRUT', name: '收放试验动作与锁止确认', type: 'manual', criteria: '收放 3 次无卡滞、锁止可靠' },
  { key: 'NLG-M1', opNo: 'OP-INS-001', materialKey: 'NLG-STRUT', name: '前起支柱表面划伤与腐蚀目视检查', type: 'manual', photo: true, criteria: '无深度>0.2mm 划伤、无腐蚀坑' },
  { key: 'NLG-T1', opNo: 'OP-INS-002', materialKey: 'NLG-STRUT', name: '前起支柱外径（三段）', type: 'tolerance', nominal: 90, upper: 0.02, lower: -0.02, unit: 'mm', tool: 'MT-MIC-01', criteria: 'Φ90 ±0.02 mm' },
  { key: 'NLG-M2', opNo: 'OP-INS-001', materialKey: 'NLG-SEAL', name: '前起密封圈外观与尺寸', type: 'manual', criteria: '无老化开裂、唇口完整' },
];

/* ── 工卡剧本 ── */
type PartSpec = { materialKey: string; qty?: number; status?: string; disposal?: string; barcode?: string };
type CardSpec = {
  key: string;
  order: 'MAIN' | 'NLG' | 'HIST';
  opNo: string;
  status: string;
  priority?: string;
  isRoutine?: boolean;
  kitRequired?: boolean;
  progress?: number;
  dayOffset: number;
  half: 'AM' | 'PM';
  stdHours?: number;
  actualHours?: number;
  acceptedBy?: string;
  parts?: PartSpec[];
  kit?: Array<{ dim: string; satisfied: boolean; materialKey?: string }>;
  outsourcing?: { status: string; materialKey: string; qty?: number; orderNo: string; issuedAt?: string; returnedAt?: string; acceptedAt?: string };
  scrap?: Array<{ materialKey: string; qty: number; reason: string; time: string }>;
  records?: Array<{ itemKey: string; result: 'PASS' | 'FAIL' | 'PENDING'; value?: number; defect?: string; photo?: boolean }>;
  note?: string;
};

const MAIN_CARDS: CardSpec[] = [
  { key: 'M01', order: 'MAIN', opNo: 'OP-SORT-001', status: 'REPAIR_DONE', dayOffset: -1, half: 'AM', stdHours: 2, actualHours: 2, progress: 100, acceptedBy: '张伟（OP01）' },
  { key: 'M02', order: 'MAIN', opNo: 'OP-SORT-002', status: 'REPAIRING', dayOffset: 0, half: 'AM', progress: 66, acceptedBy: '张伟（OP01）', kit: [{ dim: 'MATERIAL', satisfied: true }, { dim: 'EQUIPMENT', satisfied: false }] },
  { key: 'M03', order: 'MAIN', opNo: 'OP-SORT-003', status: 'KIT_SUSPENDED', dayOffset: 0, half: 'AM', acceptedBy: '张伟（OP01）', kit: [{ dim: 'PERSON', satisfied: true }, { dim: 'MATERIAL', satisfied: false, materialKey: 'SEAL' }, { dim: 'MATERIAL', satisfied: false, materialKey: 'PIN' }, { dim: 'EQUIPMENT', satisfied: true }] },
  { key: 'M04', order: 'MAIN', opNo: 'OP-SORT-001', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'PM' },
  { key: 'M05', order: 'MAIN', opNo: 'OP-INS-001', status: 'REPAIRING', dayOffset: 0, half: 'AM', progress: 50, acceptedBy: '王芳（故检1）', records: [
    { itemKey: 'OUT-M1', result: 'PASS' },
    { itemKey: 'INN-M1', result: 'FAIL', defect: '内筒下段镀层剥落 3 处，最大 8mm×4mm，超工艺限值，建议厂内修理后复检', photo: true },
    { itemKey: 'PIS-M1', result: 'PENDING' },
  ] },
  { key: 'M06', order: 'MAIN', opNo: 'OP-INS-002', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'PM' },
  { key: 'M07', order: 'MAIN', opNo: 'OP-INS-003', status: 'REPAIR_DONE', dayOffset: -1, half: 'AM', stdHours: 4, actualHours: 4.5, progress: 100, acceptedBy: '王芳（故检1）', records: [
    { itemKey: 'PIN-1', result: 'PASS', value: 12.004 },
    { itemKey: 'BRG-1', result: 'PASS', value: 0.062 },
  ] },
  { key: 'M08', order: 'MAIN', opNo: 'OP-INS-004', status: 'PENDING_REPAIR', dayOffset: 0, half: 'PM', acceptedBy: '王芳（故检1）' },
  { key: 'M09', order: 'MAIN', opNo: 'OP-NDT-001', status: 'REPAIRING', dayOffset: 0, half: 'AM', progress: 80, acceptedBy: '李强（故检2）', records: [
    { itemKey: 'STR-PT', result: 'PASS' },
    { itemKey: 'TOR-PT', result: 'PASS' },
  ] },
  { key: 'M10', order: 'MAIN', opNo: 'OP-NDT-002', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'PM' },
  { key: 'M11', order: 'MAIN', opNo: 'OP-INS-005', status: 'LOAD_SUSPENDED', dayOffset: 1, half: 'AM', acceptedBy: '李强（故检2）' },
  { key: 'M12', order: 'MAIN', opNo: 'OP-INS-005', status: 'PENDING_ACCEPT', dayOffset: 1, half: 'PM' },
  { key: 'M13', order: 'MAIN', opNo: 'OP-REP-001', status: 'REPAIRING', dayOffset: 0, half: 'AM', progress: 40, acceptedBy: '赵明（修理）' },
  { key: 'M14', order: 'MAIN', opNo: 'OP-REP-002', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'PM', outsourcing: { status: 'ISSUED', materialKey: 'PLATE', qty: 1, orderNo: `OS-${YM}-001`, issuedAt: at(0, 9, 40) } },
  { key: 'M15', order: 'MAIN', opNo: 'OP-REP-003', status: 'REPAIR_DONE', dayOffset: -1, half: 'PM', stdHours: 5, actualHours: 5.5, progress: 100, acceptedBy: '赵明（修理）', outsourcing: { status: 'ACCEPTED', materialKey: 'PLATE', qty: 1, orderNo: `OS-${YM}-018`, issuedAt: at(-5, 9), returnedAt: at(-2, 15), acceptedAt: at(-1, 10) }, parts: [
    { materialKey: 'SEAL', qty: 4, status: 'done', disposal: 'qualified' },
    { materialKey: 'PIN', qty: 2, status: 'done', disposal: 'repair' },
    { materialKey: 'BRG', qty: 2, status: 'done', disposal: 'qualified' },
  ] },
  { key: 'M16', order: 'MAIN', opNo: 'OP-REP-004', status: 'LOAD_SUSPENDED', dayOffset: 1, half: 'AM', acceptedBy: '赵明（修理）' },
  { key: 'M17', order: 'MAIN', opNo: 'OP-REP-006', status: 'REPAIR_DONE', dayOffset: -1, half: 'AM', stdHours: 2, actualHours: 1.5, progress: 100, acceptedBy: '赵明（修理）', parts: [{ materialKey: 'BRG', qty: 1, status: 'done', disposal: 'scrap' }], scrap: [
    { materialKey: 'BRG', qty: 1, reason: '轴承外圈滚道剥落超限，按必换件报废', time: at(-1, 10, 20) },
  ] },
  { key: 'M18', order: 'MAIN', opNo: 'OP-REP-005', status: 'PENDING_ACCEPT', dayOffset: 1, half: 'PM' },
  { key: 'M19', order: 'MAIN', opNo: 'OP-REP-007', status: 'REPAIRING', dayOffset: 0, half: 'AM', progress: 30, acceptedBy: '赵明（修理）', outsourcing: { status: 'IN_PROGRESS', materialKey: 'WELD', qty: 1, orderNo: `OS-${YM}-002`, issuedAt: at(-1, 9, 30) }, parts: [
    { materialKey: 'PLATE', qty: 1, status: 'done', disposal: 'outsource' },
    { materialKey: 'WELD', qty: 1, status: 'done', disposal: 'outsource' },
  ] },
  { key: 'M20', order: 'MAIN', opNo: 'OP-IO-001', status: 'REPAIRING', dayOffset: 0, half: 'PM', progress: 50, acceptedBy: '钱敏（收发）', parts: [
    { materialKey: 'STRUT', qty: 1, status: 'done', disposal: 'qualified' },
    { materialKey: 'PLATE', qty: 1, status: 'done', disposal: 'outsource' },
    { materialKey: 'BRG', qty: 1, status: 'done', disposal: 'scrap' },
    { materialKey: 'SEAL', qty: 4, status: 'pending' },
  ] },
  { key: 'M21', order: 'MAIN', opNo: 'OP-IO-002', status: 'PENDING_ACCEPT', dayOffset: 1, half: 'AM', parts: [
    { materialKey: 'STRUT', qty: 1, status: 'done', disposal: 'qualified' },
    { materialKey: 'PLATE', qty: 1, status: 'done', disposal: 'outsource' },
    { materialKey: 'BRG', qty: 1, status: 'done', disposal: 'scrap' },
    { materialKey: 'TORQUE', qty: 1, status: 'pending' },
  ], outsourcing: { status: 'CANCELLED', materialKey: 'BRG', qty: 1, orderNo: `OS-${YM}-004` }, scrap: [
    { materialKey: 'BRG', qty: 1, reason: '故检确认报废，转报废出库', time: at(-2, 14, 10) },
  ] },
  { key: 'M22', order: 'MAIN', opNo: 'OP-IO-003', status: 'REPAIR_DONE', dayOffset: -1, half: 'AM', stdHours: 2, actualHours: 1.5, progress: 100, acceptedBy: '钱敏（收发）', parts: [
    { materialKey: 'BRG', qty: 1, status: 'done', disposal: 'scrap' },
    { materialKey: 'SEAL', qty: 2, status: 'done', disposal: 'scrap' },
  ], scrap: [{ materialKey: 'SEAL', qty: 2, reason: '密封圈老化开裂，随报废件出库', time: at(-1, 9, 50) }] },
  { key: 'M23', order: 'MAIN', opNo: 'OP-NR-001', status: 'PENDING_ACCEPT', priority: 'URGENT', isRoutine: false, dayOffset: 0, half: 'AM', note: '探伤发现主支柱筒体线性显示，紧急返修' },
  { key: 'M24', order: 'MAIN', opNo: 'OP-NR-002', status: 'REPAIRING', priority: 'NON_ROUTINE', isRoutine: false, dayOffset: 0, half: 'PM', progress: 20, acceptedBy: '赵明（修理）' },
  { key: 'M25', order: 'MAIN', opNo: 'OP-INS-001', status: 'CANCELLED', dayOffset: 0, half: 'PM', note: '工卡重复下发，已取消' },
  { key: 'M26', order: 'MAIN', opNo: 'OP-ASM-001', status: 'PENDING_EFFECTIVE', dayOffset: 2, half: 'AM', priority: 'ROUTINE' },
  { key: 'M27', order: 'MAIN', opNo: 'OP-TST-001', status: 'PENDING_EFFECTIVE', dayOffset: 2, half: 'PM' },
  { key: 'M28', order: 'MAIN', opNo: 'OP-FIN-001', status: 'PENDING_EFFECTIVE', dayOffset: 3, half: 'AM' },
  { key: 'M29', order: 'MAIN', opNo: 'OP-INS-004', status: 'PENDING_EFFECTIVE', dayOffset: 2, half: 'AM', kit: [{ dim: 'PERSON', satisfied: true }, { dim: 'MATERIAL', satisfied: true }, { dim: 'EQUIPMENT', satisfied: true }] },
  { key: 'M30', order: 'MAIN', opNo: 'OP-REP-004', status: 'PENDING_EFFECTIVE', dayOffset: 3, half: 'PM', priority: 'URGENT' },
  { key: 'M31', order: 'MAIN', opNo: 'OP-NDT-001', status: 'KIT_SUSPENDED', dayOffset: 1, half: 'AM', acceptedBy: '李强（故检2）', kit: [{ dim: 'MATERIAL', satisfied: false, materialKey: 'STRUT' }, { dim: 'EQUIPMENT', satisfied: true }, { dim: 'PERSON', satisfied: true }] },
  { key: 'M32', order: 'MAIN', opNo: 'OP-INS-002', status: 'PENDING_REPAIR', dayOffset: 1, half: 'PM', acceptedBy: '王芳（故检1）' },
  { key: 'M33', order: 'MAIN', opNo: 'OP-DIS-001', status: 'REPAIR_DONE', dayOffset: -2, half: 'AM', stdHours: 4, actualHours: 3.5, progress: 100, acceptedBy: '孙涛（分解）' },
  { key: 'M34', order: 'MAIN', opNo: 'OP-WASH-001', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'PM' },
];

const NLG_CARDS: CardSpec[] = [
  { key: 'N01', order: 'NLG', opNo: 'OP-SORT-001', status: 'REPAIR_DONE', dayOffset: -2, half: 'AM', stdHours: 2, actualHours: 2, progress: 100, acceptedBy: '张伟（OP01）' },
  { key: 'N02', order: 'NLG', opNo: 'OP-INS-001', status: 'REPAIRING', dayOffset: -1, half: 'AM', progress: 60, acceptedBy: '王芳（故检1）', parts: [{ materialKey: 'NLG-STRUT' }, { materialKey: 'NLG-SEAL', qty: 2 }], records: [
    { itemKey: 'NLG-M1', result: 'PASS' },
    { itemKey: 'NLG-T1', result: 'FAIL', value: 90.05, defect: '前起支柱上段外径 90.05mm，超上偏差 0.03mm，建议镀铬修复后复检', photo: true },
    { itemKey: 'NLG-M2', result: 'PENDING' },
  ] },
  { key: 'N03', order: 'NLG', opNo: 'OP-REP-001', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'AM' },
  { key: 'N04', order: 'NLG', opNo: 'OP-IO-001', status: 'PENDING_ACCEPT', dayOffset: 0, half: 'PM', parts: [
    { materialKey: 'NLG-STRUT', qty: 1, status: 'done', disposal: 'qualified' },
    { materialKey: 'NLG-SEAL', qty: 2, status: 'pending' },
  ] },
  { key: 'N05', order: 'NLG', opNo: 'OP-SORT-002', status: 'PENDING_EFFECTIVE', dayOffset: 2, half: 'AM', kit: [{ dim: 'PERSON', satisfied: false }] },
  { key: 'N06', order: 'NLG', opNo: 'OP-INS-002', status: 'PENDING_EFFECTIVE', dayOffset: 3, half: 'AM' },
];

const HIST_CARDS: CardSpec[] = [
  { key: 'H01', order: 'HIST', opNo: 'OP-INS-001', status: 'REPAIR_DONE', dayOffset: -20, half: 'AM', stdHours: 3, actualHours: 3.2, progress: 100, acceptedBy: '王芳（故检1）', records: [
    { itemKey: 'OUT-M1', result: 'PASS' },
    { itemKey: 'INN-M1', result: 'PASS' },
    { itemKey: 'PIS-M1', result: 'PASS' },
  ] },
  { key: 'H02', order: 'HIST', opNo: 'OP-REP-001', status: 'REPAIR_DONE', dayOffset: -18, half: 'AM', stdHours: 6, actualHours: 6.5, progress: 100, acceptedBy: '赵明（修理）' },
  { key: 'H03', order: 'HIST', opNo: 'OP-ASM-001', status: 'REPAIR_DONE', dayOffset: -15, half: 'PM', stdHours: 6, actualHours: 5.5, progress: 100, acceptedBy: '赵明（修理）' },
  { key: 'H04', order: 'HIST', opNo: 'OP-TST-001', status: 'REPAIR_DONE', dayOffset: -13, half: 'AM', stdHours: 6, actualHours: 7, progress: 100, acceptedBy: '周杰（试验）' },
  { key: 'H05', order: 'HIST', opNo: 'OP-IO-001', status: 'REPAIR_DONE', dayOffset: -12, half: 'AM', stdHours: 2, actualHours: 2, progress: 100, acceptedBy: '钱敏（收发）', parts: [
    { materialKey: 'STRUT', qty: 1, status: 'done', disposal: 'qualified' },
    { materialKey: 'SEAL', qty: 1, status: 'done', disposal: 'scrap' },
  ], scrap: [{ materialKey: 'SEAL', qty: 1, reason: '拆解损伤，随报废件出库', time: at(-12, 10, 30) }] },
  { key: 'H06', order: 'HIST', opNo: 'OP-FIN-001', status: 'REPAIR_DONE', dayOffset: -10, half: 'AM', stdHours: 3, actualHours: 2.5, progress: 100, acceptedBy: '钱敏（收发）' },
];

const CARDS: CardSpec[] = [...MAIN_CARDS, ...NLG_CARDS, ...HIST_CARDS];

/* ════════════════════════════════════════════════════════════════
 * 2. 清库
 * ════════════════════════════════════════════════════════════════ */

/** 依赖倒序：先删引用方，再删被引用方（EADAF 无外键，顺序只为日志可读） */
const RESET_TABLES: Array<[string, string]> = [
  [R.workCardPlanSlot, '排产时段'],
  [R.workCardKitRequirement, '齐套需求'],
  [R.workCardOutsourcing, '委外记录'],
  [R.workCardEdge, '工卡 DAG 边'],
  [R.workCardTask, '工卡任务'],
  [R.inspectionRecord, '检验记录'],
  [R.inspectionItem, '检验项'],
  [R.stepInstance, '工步实例'],
  [R.workCardPart, '工卡零件'],
  [R.scrapRecord, '报废记录'],
  [R.workCard, '工卡'],
  [R.operationInstance, '工序实例'],
  [R.bopInstance, 'BOP 实例'],
  [R.bomInstanceNode, 'BOM 实例节点'],
  [R.bomInstance, 'BOM 实例'],
  [R.singleUnitPlan, '单台计划'],
  [R.wbsNode, 'WBS 节点'],
  [R.workHourMedian, '工时中位数'],
  [R.workstationCapacity, '工位产能'],
  [R.capacityConfig, '产能配置'],
  [R.schedulePlan, '排产计划'],
  [R.planVersion, '排产版本'],
  [R.actualHoursStats, '实际工时统计'],
  [R.alertRecord, '预警'],
  [R.notificationLog, '呼叫流水'],
  [R.callType, '呼叫类型'],
  [R.agvTask, 'AGV 任务'],
  [R.traySlot, '形迹盘槽位'],
  [R.trayTemplate, '形迹盘模版'],
  [R.inventoryTransaction, '出入库流水'],
  [R.lineStockItem, '线边库存物料'],
  [R.lineStock, '线边库'],
  [R.measurementEquipment, '测量设备'],
  [R.repairResource, '维修资源'],
  [R.factoryOrder, '厂级指令'],
  [R.workshopOrder, '车间令号'],
  [R.bopOperationEdge, 'BOP 工序边'],
  [R.bopOperationNode, 'BOP 工序节点'],
  [R.bopScheme, 'BOP 方案'],
  [R.bomSchemeNode, 'BOM 节点'],
  [R.bomScheme, 'BOM 方案'],
  [R.processOperationMaterial, '工序物料'],
  [R.processStepEdge, '工步边'],
  [R.processStep, '工步'],
  [R.processOperation, '标准工序'],
  [R.materialSubstitution, '物料替代关系'],
  [R.materialSeries, '物料族'],
  [R.materialTag, '物料标签'],
  [R.material, '物料'],
  [R.product, '产品'],
  [R.workstation, '工位'],
  [R.scheduleConfig, '排产配置'],
  [R.processTemplate, '工艺路线模板'],
  [R.workCardTemplate, '工卡模板'],
];

async function resetDemoData(): Promise<void> {
  section('清理旧演示数据（IPS 域）');
  let total = 0;
  for (const [routePath, name] of RESET_TABLES) {
    total += await wipe(routePath, name);
  }
  log(`IPS 域共清理 ${total} 条`);

  if (SEED_FMMS) {
    const fmms = await getFmmsToken();
    if (fmms) {
      let deleted = 0;
      for (let guard = 0; guard < 50; guard += 1) {
        const res = await fetchJson<{ data: { items: Row[] } }>(
          `${fmms.base}/api/v1/data/fmms/production/WorkStepFind?limit=100`,
          { headers: { Authorization: `Bearer ${fmms.token}` } },
        );
        const rows = (res.data?.items ?? []).filter((r) => String(r.step_code ?? '').startsWith('STEP-DEMO-'));
        if (!rows.length) break;
        for (const row of rows) {
          if (!row.id) continue;
          await fetch(`${fmms.base}/api/v1/data/fmms/production/WorkStepDelete/${String(row.id)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${fmms.token}` },
          });
          deleted += 1;
        }
      }
      log(`fmms 演示工步清理 ${deleted} 条`);
    }
  }
}

/* ════════════════════════════════════════════════════════════════
 * 3. 附件（形迹盘示意图 / 缺陷照片）
 * ════════════════════════════════════════════════════════════════ */

const BUCKET_CODE = process.env.EADAF_STORAGE_BUCKET || 'fmms';

async function uploadAsset(fileName: string): Promise<string | null> {
  const file = path.join(__dirname, 'demo-assets', fileName);
  if (!fs.existsSync(file)) {
    log(`⚠ 缺少附件 ${fileName}，跳过上传`);
    return null;
  }
  const buf = fs.readFileSync(file);
  const form = new FormData();
  form.append('bucketCode', BUCKET_CODE);
  form.append('file', new Blob([new Uint8Array(buf)], { type: 'image/png' }), fileName);
  try {
    const res = await fetchJson<{ data?: { objectId?: string } }>(
      `${eadafBase()}/api/v1/storage/objects/upload`,
      { method: 'POST', body: form, headers: { Authorization: `Bearer ${await appToken()}` } },
    );
    const objectId = res.data?.objectId;
    if (!objectId) throw new Error('响应缺少 objectId');
    log(`附件上传成功 ${fileName} → ${objectId}`);
    return objectId;
  } catch (e) {
    log(`⚠ 附件上传失败 ${fileName}：${(e as Error).message}（模板将无图，不影响其它数据）`);
    return null;
  }
}

/* ════════════════════════════════════════════════════════════════
 * 4. 低层 HTTP（用于 fmms 域与存储，IPS 域统一走 EADAFClient）
 * ════════════════════════════════════════════════════════════════ */

function eadafBase(): string {
  return (process.env.EADAF_API_BASE_URL || 'http://localhost:29527').replace(/\/$/, '');
}

async function fetchJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${res.status} 非 JSON 响应：${text.slice(0, 160)}`);
  }
  if (!res.ok) {
    const msg = (json as { message?: string }).message ?? res.statusText;
    throw new Error(`${res.status} ${msg}`);
  }
  return json as T;
}

let _appToken: string | null = null;
async function appToken(): Promise<string> {
  if (_appToken) return _appToken;
  const appId = process.env.IPS_APPLICATION_ID || '10000000-0001-4000-8000-000000000005';
  const secret = process.env.IPS_APP_SECRET;
  if (!secret) throw new Error('缺少 IPS_APP_SECRET（backend/.env.development）');
  const json = await fetchJson<{ data: { token: string } }>(
    `${eadafBase()}/api/v1/applications/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ application_id: appId, app_secret: secret }),
    },
  );
  _appToken = json.data.token;
  return _appToken;
}

/** 读取 web 端 .env.development 里的 FMMS 应用凭据（用于写入工步演示数据） */
function fmmsCredentials(): { base: string; appId: string; secret: string } | null {
  const envSecret = process.env.FMMS_APP_SECRET;
  const envAppId = process.env.FMMS_APPLICATION_ID || '10000000-0001-4000-8000-000000000006';
  if (envSecret) return { base: eadafBase(), appId: envAppId, secret: envSecret };
  const candidates = [
    path.resolve(__dirname, '../../../../web/backend/.env.development'),
    path.resolve(__dirname, '../../../../../web/backend/.env.development'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const read = (key: string) =>
      new RegExp(`^${key}=(.+)$`, 'm').exec(text)?.[1]?.trim() ?? '';
    const secret = read('FMMS_APP_SECRET');
    const appId = read('FMMS_APPLICATION_ID') || envAppId;
    const base = read('EADAF_API_BASE_URL') || eadafBase();
    if (secret) return { base: base.replace(/\/$/, ''), appId, secret };
  }
  return null;
}

let _fmms: { base: string; appId: string; secret: string; token: string } | null | undefined;
async function getFmmsToken(): Promise<{ base: string; token: string } | null> {
  if (_fmms !== undefined) return _fmms;
  const cred = fmmsCredentials();
  if (!cred) {
    log('⚠ 未找到 FMMS 应用凭据（web/backend/.env.development），跳过工步演示数据');
    _fmms = null;
    return null;
  }
  try {
    const json = await fetchJson<{ data: { token: string } }>(
      `${cred.base}/api/v1/applications/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ application_id: cred.appId, app_secret: cred.secret }),
      },
    );
    _fmms = { ...cred, token: json.data.token };
    log(`FMMS 应用令牌就绪（写入工步）→ ${cred.base}`);
    return { base: cred.base, token: _fmms.token };
  } catch (e) {
    log(`⚠ FMMS 令牌获取失败：${(e as Error).message}，跳过工步`);
    _fmms = null;
    return null;
  }
}

/* ════════════════════════════════════════════════════════════════
 * 5. 主流程
 * ════════════════════════════════════════════════════════════════ */

async function main(): Promise<void> {
  console.log('════════════════════════════════════════════════════');
  console.log(' IPS Demo 数据重建 — 故检修理线全链路');
  console.log(` 基准日期：${ymd(TODAY)}    清库：${RESET ? '是' : '否'}`);
  console.log('════════════════════════════════════════════════════');

  await eadafClient.getToken();
  log('IPS 应用令牌获取成功');

  const trayImageId = await uploadAsset('tray-mlg.png');
  const defectImageId = await uploadAsset('defect-corrosion.png');

  if (RESET) await resetDemoData();

  /* ── 5.1 工位 / 维修资源 ── */
  section('工位与维修资源');
  const stationId = new Map<string, string>();
  for (const ws of STATIONS) {
    const id = await create(
      R.workstation,
      {
        stationNo: ws.stationNo,
        name: ws.name,
        areaType: ws.areaType,
        lineZone: ws.lineZone,
        measurementHost: ws.measurementHost,
        measurementPort: ws.measurementPort,
        stationType: ws.stationType,
        dailyLoadHours: ws.dailyLoadHours,
        pipelineCapacityFactor: ws.factor,
        enabled: ws.enabled,
        location: ws.location,
        ipAddress: ws.ip,
        remark: 'IPS Demo 数据',
      },
      `工位 ${ws.stationNo}`,
    );
    stationId.set(ws.key, id);
  }
  log(`工位 ${STATIONS.length} 个（覆盖 8 类 areaType，含 1 个停用）`);

  const resources: Array<[string, string, string, string]> = [
    ['RES-CMM-01', '桥式三坐标测量机', 'EQUIPMENT', 'OP02-1'],
    ['RES-AIR-01', '气动量仪检测台', 'EQUIPMENT', 'OP02-1'],
    ['RES-NDT-PT', '荧光渗透检测台', 'EQUIPMENT', 'OP02-2'],
    ['RES-TOOL-REP', '修理专用工装套件', 'TOOLING', 'OP03'],
    ['RES-GAUGE-01', '数显千分尺（班组量具）', 'GAUGE', 'OP02-1'],
    ['RES-CONSUM-01', '清洗剂/防锈油辅料', 'CONSUMABLE', 'OP04'],
    ['RES-METHOD-01', '磨削', 'REPAIR_METHOD', 'OP03'],
    ['RES-METHOD-02', '焊接', 'REPAIR_METHOD', 'OP03'],
    ['RES-METHOD-03', '换件', 'REPAIR_METHOD', 'OP03'],
    ['RES-METHOD-04', '调整', 'REPAIR_METHOD', 'OP03'],
  ];
  for (const [no, name, type, stationKey] of resources) {
    await create(
      R.repairResource,
      { resourceNo: no, name, resourceType: type, defaultWorkstationId: stationId.get(stationKey) },
      `维修资源 ${no}`,
    );
  }
  log(`维修资源 ${resources.length} 条`);

  /* ── 5.2 产品 / 物料 ── */
  section('产品与物料主数据');
  const productId = new Map<string, string>();
  for (const p of PRODUCTS) {
    productId.set(
      p.key,
      await create(
        R.product,
        {
          productNo: p.productNo,
          name: p.name,
          model: p.model,
          batchSerial: p.batchSerial,
          historyBookNo: p.historyBookNo,
        },
        `产品 ${p.productNo}`,
      ),
    );
  }
  const materialId = new Map<string, string>();
  const seriesId = new Map<string, string>();
  const tagId = new Map<string, string>();

  // 物料标签字典（16 项：14 启用 + 2 预留）
  for (const tag of MATERIAL_TAG_DEFS) {
    tagId.set(
      tag.tagCode,
      await create(
        R.materialTag,
        {
          tagCode: tag.tagCode,
          tagName: tag.tagName,
          name: tag.tagName,
          tagGroup: tag.tagGroup,
          exclusive: tag.exclusive,
          ...(tag.color ? { color: tag.color } : {}),
          sortOrder: tag.sortOrder,
          enabled: tag.enabled,
        },
        `标签 ${tag.tagCode}`,
      ),
    );
  }

  // 物料族
  for (const series of MATERIAL_SERIES) {
    seriesId.set(
      series.key,
      await create(
        R.materialSeries,
        {
          seriesCode: series.seriesCode,
          seriesName: series.seriesName,
          name: series.seriesName,
          baseNo: series.baseNo,
          category: series.category,
          enabled: true,
        },
        `物料族 ${series.seriesCode}`,
      ),
    );
  }

  for (const m of MATERIALS) {
    materialId.set(
      m.key,
      await create(
        R.material,
        {
          materialNo: m.materialNo,
          name: m.name,
          nodeType: m.nodeType,
          independentRepair: m.independentRepair,
          binCode: BIN_BY_NODE[m.nodeType] ?? 'D-09',
          tagCodes: m.tags.join(','),
          unit: m.unit ?? '件',
          enabled: true,
          spec: m.spec,
          modelNo: m.modelNo,
          industryCode: m.industryCode,
          manufacturer: m.manufacturer,
          seriesId: m.seriesKey ? seriesId.get(m.seriesKey) : undefined,
        },
        `物料 ${m.materialNo}`,
      ),
    );
  }

  // 替代/互换关系（等效互换按编码排序归一，与 BFF 一致）
  let subSeq = 0;
  const subMonth = `${TODAY.getFullYear()}${String(TODAY.getMonth() + 1).padStart(2, '0')}`;
  for (const sub of MATERIAL_SUBSTITUTIONS) {
    subSeq += 1;
    const fromKey = sub.from;
    const toKey = sub.to;
    const fromNo = MATERIALS.find((m) => m.key === fromKey)?.materialNo ?? fromKey;
    const toNo = MATERIALS.find((m) => m.key === toKey)?.materialNo ?? toKey;
    const swap = sub.relationType === 'EQUIVALENT' && toNo < fromNo;
    await create(
      R.materialSubstitution,
      {
        substitutionNo: `SUB-${subMonth}-${String(subSeq).padStart(3, '0')}`,
        name: `${fromNo} ⇄ ${toNo}`,
        fromMaterialId: materialId.get(swap ? toKey : fromKey),
        toMaterialId: materialId.get(swap ? fromKey : toKey),
        relationType: sub.relationType,
        scopeModel: sub.scopeModel,
        approvalNo: sub.approvalNo,
        enabled: true,
      },
      `替代关系 ${fromNo}→${toNo}`,
    );
  }
  log(
    `产品 ${PRODUCTS.length} 个，物料 ${MATERIALS.length} 个，标签 ${MATERIAL_TAG_DEFS.length} 个，物料族 ${MATERIAL_SERIES.length} 个，替代关系 ${MATERIAL_SUBSTITUTIONS.length} 条`,
  );

  /* ── 5.3 标准工序 / 工步 / 工步边 / 工序物料 ── */
  section('标准工序库（工序 / 工步 / DAG / 物料）');
  const opId = new Map<string, string>();
  const opStation = new Map<string, string>();
  const stepsByOp = new Map<string, Array<{ id: string; stepNo: string; isInspectionPoint: boolean }>>();
  for (const op of OPS) {
    const opPk = await create(
      R.processOperation,
      {
        operationNo: op.operationNo,
        name: op.name,
        version: 1,
        versionStatus: 'PUBLISHED',
        category: op.category,
        standardHours: op.stdHours,
        prepareHours: Math.max(0.5, Math.round((op.stdHours / 6) * 10) / 10),
        assistHours: 0.5,
        kitRequired: op.kitRequired,
        defaultWorkstationId: stationId.get(op.station),
      },
      `工序 ${op.operationNo}`,
    );
    opId.set(op.operationNo, opPk);
    opStation.set(op.operationNo, op.station);

    const stepNames = [`${op.name}—准备`, `${op.name}—作业`, `${op.name}—检验确认`];
    const steps: Array<{ id: string; stepNo: string; isInspectionPoint: boolean }> = [];
    for (let i = 0; i < 3; i += 1) {
      const isInspectionPoint = i === 2;
      const stepId = await create(
        R.processStep,
        {
          operationId: opPk,
          name: stepNames[i],
          stepNo: `S0${i + 1}`,
          sortOrder: i + 1,
          isInspectionPoint,
          isMandatoryInspection: isInspectionPoint && (op.inspect === true || op.category === 'ROUTINE'),
          inspectionSpec: isInspectionPoint ? `${op.name}完工检验，按检验项清单与公差判定` : undefined,
          standardHours: Math.round((op.stdHours / 3) * 10) / 10,
        },
        `工步 ${op.operationNo}-S0${i + 1}`,
      );
      steps.push({ id: stepId, stepNo: `S0${i + 1}`, isInspectionPoint });
    }
    stepsByOp.set(op.operationNo, steps);

    await create(R.processStepEdge, { fromStepId: steps[0].id, toStepId: steps[1].id, edgeType: 'NORMAL' }, `${op.operationNo} 边 S1→S2`);
    await create(R.processStepEdge, { fromStepId: steps[1].id, toStepId: steps[2].id, edgeType: 'NORMAL' }, `${op.operationNo} 边 S2→S3`);
    await create(R.processStepEdge, { fromStepId: steps[2].id, toStepId: steps[1].id, edgeType: 'FAIL' }, `${op.operationNo} 边 S3→S2 回流`);

    for (const materialKey of op.parts) {
      const material = MATERIALS.find((m) => m.key === materialKey);
      if (!material) continue;
      await create(
        R.processOperationMaterial,
        {
          operationId: opPk,
          materialId: materialId.get(materialKey),
          quantity: materialKey === 'SEAL' || materialKey === 'BOLT' ? 4 : 1,
          // 协作性只看物料标签 SRC_COLLAB（isCollaboration 字段已下线）
          kitCheck: op.kitRequired,
          unit: material.unit ?? '件',
        },
        `${op.operationNo} 物料 ${material.materialNo}`,
      );
    }
  }
  log(`工序 ${OPS.length} 个 × 3 工步 / 3 边；工序物料已挂接`);

  /* ── 5.4 检验项 ── */
  section('检验项定义（公差项 / 人工判定项）');
  const itemId = new Map<string, string>();
  /** 检测项 → 所属标准工步（processStepId），写检验记录前校验工步一致 */
  const itemStepById = new Map<string, string>();
  for (const item of ITEMS) {
    const material = MATERIALS.find((m) => m.key === item.materialKey);
    const op = OPS.find((o) => o.operationNo === item.opNo);
    if (!material || !op) continue;
    const steps = stepsByOp.get(item.opNo);
    const stepId = steps?.[2]?.id;
    if (!stepId) continue;
    const itemPk = await create(
      R.inspectionItem,
      {
        name: item.name,
        inspectionType: item.type,
        processStepId: stepId,
        sortOrder: ITEMS.filter((i) => i.opNo === item.opNo).indexOf(item) + 1,
        nominalValue: item.nominal,
        upperTolerance: item.upper,
        lowerTolerance: item.lower,
        unit: item.unit,
        itemCode: `INS-${item.opNo.replace('OP-', '')}-${item.key}`,
        partCode: material.materialNo,
        measureToolCode: item.tool,
        requirePhoto: item.photo ?? false,
        inspectionMethod: item.type === 'manual' ? 'manual' : 'auto',
        qualityCriteria: item.criteria,
      },
      `检验项 ${item.name}`,
    );
    itemId.set(item.key, itemPk);
    itemStepById.set(itemPk, stepId);
  }
  log(`检验项 ${itemId.size} 条（覆盖 ${new Set(ITEMS.map((i) => i.opNo)).size} 个工序）`);

  /* ── 5.5 BOM 方案 ── */
  section('BOM 方案与结构树');
  const bomId = new Map<string, string>();
  const bomNodeId = new Map<string, string>(); // `${bomKey}:${nodeKey}`
  for (const bom of BOMS) {
    const schemeId = await create(
      R.bomScheme,
      {
        productModel: bom.productModel,
        version: bom.version,
        versionStatus: bom.versionStatus,
        bomNo: bom.bomNo,
        name: bom.name,
        rootMaterialId: materialId.get(bom.rootMaterial),
      },
      `BOM 方案 ${bom.key}`,
    );
    bomId.set(bom.key, schemeId);

    // 项号：按同级顺序生成（1 / 1.1 / 1.1.1）
    const siblings = new Map<string | undefined, number>();
    for (const node of bom.nodes) {
      const parentKey = node.parent;
      const index = siblings.get(parentKey) ?? 0;
      siblings.set(parentKey, index + 1);
      const parentItemNo = parentKey ? bomNodeId.get(`${bom.key}:itemNo:${parentKey}`) : '';
      const itemNo = parentItemNo ? `${parentItemNo}.${index + 1}` : String(index + 1);

      const refTarget = node.ref
        ? {
            scheme: bomId.get(node.ref.scheme),
            node: bomNodeId.get(`${node.ref.scheme}:${node.ref.node}`),
          }
        : null;
      const material = node.material ? MATERIALS.find((m) => m.key === node.material) : undefined;
      const refMaterialKey = node.ref ? BOMS.find((b) => b.key === node.ref!.scheme)?.rootMaterial : undefined;
      const effectiveMaterial =
        material ?? (refMaterialKey ? MATERIALS.find((m) => m.key === refMaterialKey) : undefined);
      const nodeKind = node.kind ?? (node.nodeType === 'MAJOR_ASSEMBLY' || node.nodeType === 'LANDING_GEAR' ? 'ASSEMBLY' : 'PART');

      const nodeId = await create(
        R.bomSchemeNode,
        {
          bomSchemeId: schemeId,
          materialId: effectiveMaterial ? materialId.get(effectiveMaterial.key) : undefined,
          nodeType: node.nodeType,
          nodeKind,
          quantity: node.qty,
          unit: node.unit ?? effectiveMaterial?.unit ?? '件',
          sortOrder: index,
          bizNo: itemNo,
          parentId: parentKey ? bomNodeId.get(`${bom.key}:${parentKey}`) : undefined,
          name: effectiveMaterial?.name,
          remark: node.remark,
          refBomSchemeId: refTarget?.scheme,
          refBomNodeId: refTarget?.node,
        },
        `BOM 节点 ${bom.key}/${node.key}`,
      );
      bomNodeId.set(`${bom.key}:${node.key}`, nodeId);
      bomNodeId.set(`${bom.key}:itemNo:${node.key}`, itemNo);
    }
  }
  log(`BOM 方案 ${BOMS.length} 个，节点 ${BOMS.reduce((n, b) => n + b.nodes.length, 0)} 个`);

  /* ── 5.6 BOP 方案 ── */
  section('BOP 维修方案（工序节点 + DAG）');
  const bopId = new Map<string, string>();
  const bopNodesByScheme = new Map<string, Array<{ id: string; operationNo: string }>>();
  for (const bop of BOPS) {
    const schemeId = await create(
      R.bopScheme,
      {
        name: bop.name,
        productModel: bop.productModel,
        repairMethod: bop.repairMethod,
        version: bop.version,
        versionStatus: bop.versionStatus,
        bomSchemeId: bomId.get(bop.bomKey),
      },
      `BOP 方案 ${bop.key}`,
    );
    bopId.set(bop.key, schemeId);
    const nodes: Array<{ id: string; operationNo: string }> = [];
    for (const [index, opNo] of bop.ops.entries()) {
      const nodeId = await create(
        R.bopOperationNode,
        {
          bopSchemeId: schemeId,
          nodeNo: `N${String(index + 1).padStart(2, '0')}`,
          operationId: opId.get(opNo),
          sortOrder: index + 1,
          name: OPS.find((o) => o.operationNo === opNo)?.name,
        },
        `BOP 节点 ${bop.key}/${opNo}`,
      );
      nodes.push({ id: nodeId, operationNo: opNo });
    }
    bopNodesByScheme.set(bop.key, nodes);
    for (let i = 0; i < nodes.length - 1; i += 1) {
      await create(
        R.bopOperationEdge,
        { bopSchemeId: schemeId, fromNodeId: nodes[i].id, toNodeId: nodes[i + 1].id, edgeType: 'NORMAL' },
        `BOP 边 ${bop.key} N${i + 1}→N${i + 2}`,
      );
    }
    // 检验不合格回流：NDT → 返修；合格跳过：维修 → 复检
    const ndt = nodes.find((n) => n.operationNo === 'OP-NDT-001');
    const nr = nodes.find((n) => n.operationNo === 'OP-NR-001');
    if (ndt && nr) {
      await create(
        R.bopOperationEdge,
        { bopSchemeId: schemeId, fromNodeId: ndt.id, toNodeId: nr.id, edgeType: 'FAIL' },
        `BOP 边 ${bop.key} 探伤→返修`,
      );
    }
  }
  log(`BOP 方案 ${BOPS.length} 个，节点/边已生成`);

  /* ── 5.7 厂令 / 令号 / 实例 ── */
  section('厂级指令 / 车间令号 / BOP·BOM 实例 / 单台计划');
  const factoryId = new Map<string, string>();
  for (const fo of FACTORY_ORDERS) {
    factoryId.set(
      fo.key,
      await create(
        R.factoryOrder,
        {
          factoryOrderNo: fo.factoryOrderNo,
          name: fo.name,
          aircraftRef: fo.aircraftRef,
          model: fo.model,
          historyBookNo: fo.historyBookNo,
          source: fo.source ?? 'MANUAL',
          extInfo: fo.extInfo ? JSON.stringify(fo.extInfo) : undefined,
        },
        `厂令 ${fo.factoryOrderNo}`,
      ),
    );
  }

  const orderId = new Map<string, string>();
  const orderDefByKey = new Map(ORDERS.map((o) => [o.key, o]));
  const bopInstanceId = new Map<string, string>();
  const singlePlanId = new Map<string, string>();
  const bomInstanceId = new Map<string, string>();
  const bomInstanceNodeId = new Map<string, string>(); // `${orderKey}:${nodeKey}`

  for (const order of ORDERS) {
    const orderPk = await create(
      R.workshopOrder,
      {
        workshopOrderNo: order.workshopOrderNo,
        name: order.name,
        factoryOrderId: factoryId.get(order.factoryKey),
        productId: productId.get(order.productKey),
        repairMethod: order.repairMethod,
        bopSchemeId: bopId.get(order.bopKey),
        planStartDate: day(order.startOffset),
        planEndDate: day(order.endOffset),
        status: order.status,
      },
      `车间令号 ${order.workshopOrderNo}`,
    );
    orderId.set(order.key, orderPk);

    const bomScheme = BOMS.find((b) => b.key === order.bomKey);
    const bomInstancePk = await create(
      R.bomInstance,
      {
        workshopOrderId: orderPk,
        bomSchemeId: bomId.get(order.bomKey),
        frozenSchemeVersion: bomScheme?.version ?? 1,
        name: `${order.workshopOrderNo} BOM 实例`,
      },
      `BOM 实例 ${order.workshopOrderNo}`,
    );
    bomInstanceId.set(order.key, bomInstancePk);
    // 冻结展开树（含部件引用子件），与 /orders/launch 一致
    const expandedRows = await expandScheme(bomId.get(order.bomKey) ?? '').catch(() => []);
    const pathToInstanceNode = new Map<string, string>();
    for (const row of expandedRows) {
      const parentPath = row.path.includes('/') ? row.path.slice(0, row.path.lastIndexOf('/')) : '';
      const nodePk = await create(
        R.bomInstanceNode,
        {
          bomInstanceId: bomInstancePk,
          materialId: row.materialId ?? undefined,
          nodeType: deriveLegacyNodeType(row.tags, 'PART_SMALL'),
          quantity: row.totalQty,
          unit: row.unit ?? undefined,
          bizNo: row.itemNo,
          occurrencePath: row.path,
          refSchemeId: row.sourceSchemeId,
          depth: row.depth,
          name: row.name ?? undefined,
          parentId: parentPath ? pathToInstanceNode.get(parentPath) : undefined,
        },
        `BOM 实例节点 ${order.workshopOrderNo}/${row.itemNo}`,
      );
      pathToInstanceNode.set(row.path, nodePk);
      bomInstanceNodeId.set(`${order.key}:${row.itemNo}`, nodePk);
    }

    const bopScheme = BOPS.find((b) => b.key === order.bopKey);
    const bopInstancePk = await create(
      R.bopInstance,
      {
        workshopOrderId: orderPk,
        bopSchemeId: bopId.get(order.bopKey),
        frozenSchemeVersion: bopScheme?.version ?? 1,
        bomInstanceId: bomInstancePk,
        name: `${order.workshopOrderNo} ${bopScheme?.name ?? '维修方案'}实例`,
      },
      `BOP 实例 ${order.workshopOrderNo}`,
    );
    bopInstanceId.set(order.key, bopInstancePk);

    singlePlanId.set(
      order.key,
      await create(
        R.singleUnitPlan,
        { workshopOrderId: orderPk, name: `${order.workshopOrderNo} 单台计划` },
        `单台计划 ${order.workshopOrderNo}`,
      ),
    );
  }
  log(`厂令 ${FACTORY_ORDERS.length} 个，令号 ${ORDERS.length} 个（含 1 个上月已完工）`);

  /* ── 5.8 工卡（含工序实例 / 工步实例 / 零件 / 任务 / 时段） ── */
  section('工卡 / 工序实例 / 工步实例 / 零件 / 任务 / 计划时段');
  const cardId = new Map<string, string>();
  const cardTaskId = new Map<string, string>();
  const cardOpInstanceId = new Map<string, string>();
  const cardWbsNodeId = new Map<string, string>();
  const cardStepInstanceId = new Map<string, Map<string, string>>(); // cardKey → stepNo → id
  const cardNoOf = (spec: CardSpec, seq: number) => {
    const order = orderDefByKey.get(spec.order)!;
    const prefix = spec.order === 'NLG' ? `WC-NLG-${YM.slice(2)}` : `WC-${YM.slice(2)}`;
    const n = order.workshopOrderNo.endsWith('04') ? `H${seq}` : `${seq}`;
    return `${prefix}-${String(n).padStart(3, '0')}`;
  };

  const orderedCardSpecs = CARDS.map((spec, index) => ({ spec, seq: index + 1 }));

  /** 检验记录只允许挂在「本卡 S03 工步」上；跨工序的 itemKey 记为跳过（避免脏引用） */
  let skippedRecordCount = 0;
  for (const { spec, seq } of orderedCardSpecs) {
    const op = OPS.find((o) => o.operationNo === spec.opNo);
    const order = orderDefByKey.get(spec.order);
    if (!op || !order) throw new Error(`工卡剧本引用失效：${spec.key}`);
    const orderPk = orderId.get(spec.order)!;
    const stationPk = stationId.get(op.station)!;
    const station = STATIONS.find((s) => s.key === op.station)!;
    const bopInstancePk = bopInstanceId.get(spec.order)!;

    const opInstancePk = await create(
      R.operationInstance,
      {
        bopInstanceId: bopInstancePk,
        processOperationId: opId.get(op.operationNo),
        sourceNodeNo: `${spec.key}-${op.operationNo}`,
        isRoutine: spec.isRoutine ?? true,
        name: op.name,
      },
      `工序实例 ${spec.key}`,
    );
    cardOpInstanceId.set(spec.key, opInstancePk);

    const stdHours = spec.stdHours ?? op.stdHours;
    const isDone = spec.status === 'REPAIR_DONE';
    const accepted = spec.status !== 'PENDING_ACCEPT' && spec.status !== 'PENDING_EFFECTIVE' && spec.status !== 'CANCELLED';
    const started = ['REPAIRING', 'REPAIR_DONE', 'KIT_SUSPENDED', 'LOAD_SUSPENDED', 'PENDING_REPAIR'].includes(spec.status);
    const body: Row = {
      workCardNo: cardNoOf(spec, seq),
      name: `${op.name}${spec.note ? `（${spec.note}）` : ''}`,
      workshopOrderId: orderPk,
      operationInstanceId: opInstancePk,
      bopInstanceId: bopInstancePk,
      status: spec.status,
      isRoutine: spec.isRoutine ?? true,
      kitRequired: spec.kitRequired ?? op.kitRequired,
      priority: spec.priority ?? 'ROUTINE',
      workstationId: stationPk,
      stationType: station.stationType,
      plannedDate: day(spec.dayOffset),
      plannedHalfDay: spec.half,
      standardHours: stdHours,
      selectedHours: stdHours,
      actualHours: spec.actualHours,
      progress: isDone ? 100 : (spec.progress ?? 0),
      occupiesPipeline: ['PENDING_ACCEPT', 'PENDING_REPAIR', 'REPAIRING', 'KIT_SUSPENDED', 'LOAD_SUSPENDED'].includes(spec.status),
      pipelineOrder: ['PENDING_ACCEPT', 'REPAIRING', 'PENDING_REPAIR', 'KIT_SUSPENDED', 'LOAD_SUSPENDED'].includes(spec.status) ? seq : undefined,
      acceptedAt: accepted ? at(spec.dayOffset, 8, 10) : undefined,
      repairStartedAt: started ? at(spec.dayOffset, 8, 30) : undefined,
      repairFinishedAt: isDone ? at(spec.dayOffset, spec.half === 'AM' ? 11 : 16, 30) : undefined,
      acceptOperatorName: accepted ? (spec.acceptedBy ?? '张伟') : undefined,
      qualifiedCount: isDone ? 3 : undefined,
      unqualifiedCount: spec.records?.some((r) => r.result === 'FAIL') ? 1 : undefined,
    };
    const cardPk = await create(R.workCard, body, `工卡 ${String(body.workCardNo)}`);
    cardId.set(spec.key, cardPk);

    // 工步实例
    const steps = stepsByOp.get(op.operationNo) ?? [];
    const stepInstanceByNo = new Map<string, string>();
    for (const [index, step] of steps.entries()) {
      const status = isDone
        ? 'DONE'
        : spec.status === 'CANCELLED'
          ? 'SKIPPED'
          : spec.status === 'REPAIRING'
            ? index === 0
              ? 'DONE'
              : index === 1
                ? 'IN_PROGRESS'
                : 'PENDING'
            : 'PENDING';
      const inspectionResult = step.isInspectionPoint && isDone ? 'PASS' : 'PENDING';
      const stepInstancePk = await create(
        R.stepInstance,
        {
          operationInstanceId: opInstancePk,
          processStepId: step.id,
          stepNo: step.stepNo,
          isInspectionPoint: step.isInspectionPoint,
          status,
          inspectionResult,
          name: `${op.name} ${step.stepNo}`,
        },
        `工步实例 ${spec.key}-${step.stepNo}`,
      );
      stepInstanceByNo.set(step.stepNo, stepInstancePk);
    }
    cardStepInstanceId.set(spec.key, stepInstanceByNo);

    // 零件
    const partSpecs: PartSpec[] = spec.parts ?? op.parts.map((materialKey) => ({ materialKey, qty: 1 }));
    for (const part of partSpecs) {
      const material = MATERIALS.find((m) => m.key === part.materialKey);
      if (!material) throw new Error(`工卡 ${spec.key} 引用了未知物料: ${part.materialKey}`);
      await create(
        R.workCardPart,
        {
          workCardId: cardPk,
          partCode: material.materialNo,
          partName: material.name,
          quantity: part.qty ?? 1,
          // EADAF 枚举：PENDING/COMPLETED（历史演示数据里的小写 pending/done 已被平台枚举拒绝）
          status: part.status ? (part.status === 'done' ? 'COMPLETED' : String(part.status).toUpperCase()) : isDone ? 'COMPLETED' : 'PENDING',
          disposalResult: part.disposal,
          barcode: `BAR-${spec.key}-${material.materialNo.slice(-6)}`,
          remark: part.disposal ? `处置：${part.disposal}` : undefined,
        },
        `零件 ${spec.key}/${material.materialNo}`,
      );
    }

    // 工卡任务
    const taskPk = await create(
      R.workCardTask,
      {
        workCardId: cardPk,
        singleUnitPlanId: singlePlanId.get(spec.order)!,
        plannedDate: day(spec.dayOffset),
        plannedHalfDay: spec.half,
        wbsOrder: seq,
        name: `${String(body.workCardNo)} 任务`,
      },
      `工卡任务 ${spec.key}`,
    );
    cardTaskId.set(spec.key, taskPk);

    // 计划时段（负荷/甘特/利用率）
    const slotHours = Math.min(stdHours, 4);
    const followUp = stdHours > 4 ? Math.max(1, stdHours - 4) : 0;
    await create(
      R.workCardPlanSlot,
      {
        workCardId: cardPk,
        workstationId: stationPk,
        slotDate: new Date(`${day(spec.dayOffset)}T00:00:00+08:00`).toISOString(),
        halfDay: spec.half,
        hours: slotHours,
        seq: 1,
        name: `${String(body.workCardNo)} ${day(spec.dayOffset)} ${spec.half}`,
      },
      `计划时段 ${spec.key}#1`,
    );
    if (followUp > 0) {
      const nextOffset = spec.dayOffset + (spec.half === 'AM' ? 0 : 1);
      await create(
        R.workCardPlanSlot,
        {
          workCardId: cardPk,
          workstationId: stationPk,
          slotDate: new Date(`${day(nextOffset)}T00:00:00+08:00`).toISOString(),
          halfDay: spec.half === 'AM' ? 'PM' : 'AM',
          hours: followUp,
          seq: 2,
          name: `${String(body.workCardNo)} ${day(nextOffset)} 续`,
        },
        `计划时段 ${spec.key}#2`,
      );
    }

    // 齐套需求
    for (const kit of spec.kit ?? []) {
      const material = kit.materialKey ? MATERIALS.find((m) => m.key === kit.materialKey) : undefined;
      await create(
        R.workCardKitRequirement,
        {
          workCardId: cardPk,
          dimension: kit.dim,
          materialId: material ? materialId.get(material.key) : undefined,
          satisfied: kit.satisfied,
          name: material ? material.name : `${kit.dim === 'PERSON' ? '操作人员' : kit.dim === 'EQUIPMENT' ? '设备工装' : '物料'}齐套要求`,
        },
        `齐套 ${spec.key}/${kit.dim}`,
      );
    }

    // 委外
    if (spec.outsourcing) {
      const material = MATERIALS.find((m) => m.key === spec.outsourcing!.materialKey);
      await create(
        R.workCardOutsourcing,
        {
          workCardId: cardPk,
          materialId: material ? materialId.get(material.key) : undefined,
          status: spec.outsourcing.status,
          orderNo: spec.outsourcing.orderNo,
          partCode: material?.materialNo,
          partName: material?.name,
          quantity: spec.outsourcing.qty ?? 1,
          name: `${material?.name ?? '零件'}委外（${spec.outsourcing.orderNo}）`,
          operatorName: spec.acceptedBy ?? '赵明',
          issuedAt: spec.outsourcing.issuedAt,
          returnedAt: spec.outsourcing.returnedAt,
          acceptedAt: spec.outsourcing.acceptedAt,
        },
        `委外 ${spec.key}`,
      );
    }

    // 报废
    for (const scrap of spec.scrap ?? []) {
      const material = MATERIALS.find((m) => m.key === scrap.materialKey);
      await create(
        R.scrapRecord,
        {
          scrapNo: `SC-${YM}-${spec.key}-${scrap.materialKey}`,
          workCardId: cardPk,
          partCode: material?.materialNo,
          partName: material?.name,
          quantity: scrap.qty,
          scrapReason: scrap.reason,
          scrapTime: scrap.time,
        },
        `报废 ${spec.key}/${scrap.materialKey}`,
      );
    }

    // 检验记录（结果用实体枚举 PASS/FAIL/PENDING）
    const s03ProcessStepId = stepsByOp.get(op.operationNo)?.[2]?.id;
    for (const record of spec.records ?? []) {
      const itemPk = itemId.get(record.itemKey);
      if (!itemPk) continue;
      const stepInstancePk = stepInstanceByNo.get('S03');
      if (!stepInstancePk) continue;
      // 检测项必须属于本卡 S03 工步（同一 ProcessStep），否则记录会指向别的工序
      if (!s03ProcessStepId || itemStepById.get(itemPk) !== s03ProcessStepId) {
        skippedRecordCount += 1;
        continue;
      }
      await create(
        R.inspectionRecord,
        {
          bizNo: `IR-${spec.key}-${record.itemKey}`,
          stepInstanceId: stepInstancePk,
          inspectionItemId: itemPk,
          workCardId: cardPk,
          result: record.result,
          measuredValue: record.value,
          defectDescription: record.defect,
          photoObjectId: record.photo ? (defectImageId ?? undefined) : undefined,
          inspector: spec.acceptedBy ?? '王芳',
          inspectedAt: at(spec.dayOffset, 10, 20),
        },
        `检验记录 ${spec.key}/${record.itemKey}`,
      );
    }
  }
  log(`工卡 ${CARDS.length} 张（覆盖 8 种状态），工序实例/工步实例/零件/任务/时段/齐套/委外/报废已生成`);
  if (skippedRecordCount > 0) {
    log(`跳过 ${skippedRecordCount} 条跨工序检验记录（检测项不在本卡 S03 工步）`);
  }

  /* ── 5.9 工卡 DAG 边 ── */
  section('工卡 DAG（工艺先后）');
  const mainRoutine = MAIN_CARDS.filter((c) => (c.isRoutine ?? true) && c.status !== 'PENDING_EFFECTIVE');
  let edgeCount = 0;
  for (let i = 0; i < mainRoutine.length - 1; i += 1) {
    const from = cardId.get(mainRoutine[i].key);
    const to = cardId.get(mainRoutine[i + 1].key);
    if (!from || !to) continue;
    await create(R.workCardEdge, { fromWorkCardId: from, toWorkCardId: to, edgeType: 'NORMAL', isMandatory: true }, `工卡边 ${mainRoutine[i].key}→${mainRoutine[i + 1].key}`);
    edgeCount += 1;
  }
  const edgeExtra: Array<[string, string, string, boolean]> = [
    ['M05', 'M13', 'FAIL', false],
    ['M13', 'M08', 'REWORK', false],
    ['M15', 'M08', 'PASS', true],
    ['M09', 'M23', 'FAIL', false],
    ['M23', 'M09', 'REWORK', false],
  ];
  for (const [fromKey, toKey, type, mandatory] of edgeExtra) {
    const from = cardId.get(fromKey);
    const to = cardId.get(toKey);
    if (!from || !to) continue;
    await create(R.workCardEdge, { fromWorkCardId: from, toWorkCardId: to, edgeType: type, isMandatory: mandatory }, `工卡边 ${fromKey}→${toKey} ${type}`);
    edgeCount += 1;
  }
  log(`工卡边 ${edgeCount} 条（NORMAL + PASS/FAIL/REWORK）`);

  /* ── 5.10 WBS 五层树 ── */
  section('WBS 五层结构（阶段 / 作业包 / 工位分组 / 工卡任务）');
  const wbsId = new Map<string, string>(); // `${order}:${code}` → id
  const wbsMpath = new Map<string, string>(); // node id → 完整物化路径
  const orderTaskSeq = new Map<string, number>();
  const createWbs = async (
    orderKey: string,
    code: string,
    name: string,
    level: number,
    nodeType: string,
    parentId: string | undefined,
    extra: Row,
  ): Promise<string> => {
    const parentCode = parentId ? [...wbsId.entries()].find(([, id]) => id === parentId)?.[0]?.split(':')[1] : undefined;
    const parentMpath = parentId ? wbsMpath.get(parentId) ?? '' : '';
    const mpath = parentMpath ? `${parentMpath}/${code}` : code;
    const numericTail = Number(
      code
        .split('-')
        .filter((part) => /^\d+$/.test(part))
        .pop() ?? 0,
    );
    const pk = await create(
      R.wbsNode,
      {
        code,
        name,
        level,
        nodeType,
        parentId,
        mpath,
        workshopOrderId: orderId.get(orderKey),
        singleUnitPlanId: singlePlanId.get(orderKey),
        isRoutine: true,
        isMaterialBundle: false,
        sortOrder: Number.isFinite(numericTail) ? numericTail : 0,
        ...extra,
      },
      `WBS ${code}`,
    );
    wbsId.set(`${orderKey}:${code}`, pk);
    wbsMpath.set(pk, mpath);
    return pk;
  };

  for (const order of ORDERS) {
    const rootCode = `WBS-${order.workshopOrderNo}`;
    const rootPk = await createWbs(order.key, rootCode, order.name, 0, 'ROOT', undefined, {
      status: order.status === 'COMPLETED' ? 'REPAIR_DONE' : 'PENDING_ACCEPT',
      processName: '整机大修交付总目标',
      processDescription: order.name,
      estimatedMinutes: 0,
    });
    const phases: Array<[string, string, string]> = [
      ['L2-01', '准备与清洗阶段', '入厂清点、分解、清洗与齐套准备'],
      ['L2-02', '故检与修理阶段', '外观/尺寸/无损检测、缺陷评估、修理与处置'],
      ['L2-03', '复装试验与交付阶段', '总装、收放试验、收发交接与封存交付'],
    ];
    for (const [code, name, desc] of phases) {
      await createWbs(order.key, `${rootCode}-${code}`, name, 1, 'PHASE', rootPk, {
        processName: name,
        processDescription: desc,
        status: 'PENDING_ACCEPT',
      });
    }
    const phaseId = (code: string) => wbsId.get(`${order.key}:${rootCode}-${code}`);
    const packages: Array<[string, string, string, string]> = [
      ['L3-01', 'L2-01', '入厂清点与分拣作业包', '清点、标识、形迹盘码盘与齐套校验'],
      ['L3-02', 'L2-02', '故检检测作业包', '外观、尺寸、无损探伤与缺陷评估'],
      ['L3-03', 'L2-02', '修理处置作业包', '厂内修理、委外、报废三路处置'],
      ['L3-04', 'L2-03', '收发与线边库作业包', '线边库出入库、委外收发、立库交接'],
      ['L3-05', 'L2-01', '分解清洗作业包', '整机分解、零件清洗与防护'],
      ['L3-06', 'L2-03', '复装试验作业包', '总装、压力试验与收放循环试验'],
    ];
    const pkgId = new Map<string, string>();
    for (const [code, phase, name, desc] of packages) {
      const pk = await createWbs(order.key, `${rootCode}-${code}`, name, 2, 'PACKAGE', phaseId(phase), {
        processName: name,
        processDescription: desc,
        status: 'PENDING_ACCEPT',
      });
      pkgId.set(code, pk);
    }

    // 工位分组（L4）+ 工卡任务（L5）
    const groupId = new Map<string, string>();
    const orderCards = CARDS.filter((c) => c.order === order.key);
    for (const card of orderCards) {
      const op = OPS.find((o) => o.operationNo === card.opNo)!;
      const station = STATIONS.find((s) => s.key === op.station)!;
      // 与投产/回填共用同一套归类规则（按工位编号/类型 → 阶段/作业包/工位分组）
      const bucket = resolveWbsBucket({
        stationNo: station.stationNo,
        stationType: station.stationType,
        name: station.name,
      });
      const mapping = { phase: bucket.phase.code, pkg: bucket.pkg.code };
      const groupCode = `${rootCode}-L4-${mapping.pkg}-${bucket.stationKey}`;
      let groupPk = groupId.get(groupCode);
      if (!groupPk) {
        groupPk = await createWbs(order.key, groupCode, bucket.groupName, 3, 'GROUP', pkgId.get(mapping.pkg), {
          workstationId: stationId.get(op.station),
          workstationType: station.stationType,
          processName: `${station.name}承接作业`,
          processDescription: `${station.name}按工卡执行作业，完成本工位执行结果上报`,
          status: 'PENDING_ACCEPT',
        });
        groupId.set(groupCode, groupPk);
      }

      const cardPk = cardId.get(card.key)!;
      const taskPk = cardTaskId.get(card.key)!;
      const seq = (orderTaskSeq.get(order.key) ?? 0) + 1;
      orderTaskSeq.set(order.key, seq);
      const taskCode = `${rootCode}-L5-${String(seq).padStart(3, '0')}`;
      const taskPkId = await createWbs(order.key, taskCode, `${card.opNo} 工卡任务`, 4, 'TASK', groupPk, {
        operationInstanceId: cardOpInstanceId.get(card.key),
        workstationId: stationId.get(op.station),
        workstationType: STATIONS.find((s) => s.key === op.station)?.stationType,
        workCardTaskId: taskPk,
        status: card.status,
        processName: op.name,
        processDescription: `${op.name}：按工艺要求执行并回填执行数据`,
        estimatedMinutes: Math.round((card.stdHours ?? op.stdHours) * 60),
        isRoutine: card.isRoutine !== false,
        isMaterialBundle: false,
      });
      // 回填工卡 → WBS 节点
      await update(R.workCard, cardPk, { wbsNodeId: taskPkId }, `工卡 ${card.key} 回填 wbsNodeId`);
      cardWbsNodeId.set(card.key, taskPkId);
    }
    // 与运行时同口径：TASK 跟随工卡、汇总节点按 TASK 后代 rollup（空分支不参与）
    const orderIdValue = orderId.get(order.key);
    if (orderIdValue) await recomputeWbsStatuses(String(orderIdValue));
  }
  log(`WBS 节点 ${wbsId.size} 个（L1 根 / L2 阶段 / L3 作业包 / L4 工位分组 / L5 工卡任务）`);

  /* ── 5.11 排产基础数据 ── */
  section('排产配置 / 工位产能 / 工时中位数 / 版本与执行计划');
  await create(
    R.scheduleConfig,
    {
      configKey: 'DEFAULT',
      name: '默认排产配置（故检修理线）',
      includeSaturday: false,
      includeSunday: false,
      amStart: '08:00',
      amEnd: '12:00',
      pmStart: '13:00',
      pmEnd: '17:00',
      pipelineCapacityFactor: 2,
      effectiveLookaheadSlots: 6,
      preferHistoricalMedian: true,
    },
    '排产配置 DEFAULT',
  );

  for (const ws of STATIONS) {
    const wsPk = stationId.get(ws.key)!;
    await create(
      R.workstationCapacity,
      {
        workstationId: wsPk,
        effectiveFrom: day(-30),
        dailyLoadHours: ws.dailyLoadHours,
        amHours: ws.dailyLoadHours / 2,
        pmHours: ws.dailyLoadHours / 2,
        pipelineCapacityFactor: ws.factor,
        name: `${ws.name} 产能`,
      },
      `工位产能 ${ws.stationNo}`,
    );
    await create(
      R.capacityConfig,
      {
        config_code: `CAP-${ws.stationNo}`,
        workstation_id: wsPk,
        standard_half_day_hours: ws.dailyLoadHours / 2,
        standard_staff_count: 2,
        work_hour_conversion_factor: 1,
        auto_fill_threshold: 0.5,
        is_active: ws.enabled,
        remark: `${ws.name} 产能配置`,
      },
      `产能配置 ${ws.stationNo}`,
    );
  }

  let medianCount = 0;
  for (const op of OPS.filter((o) => o.station === 'OP02-1' || o.station === 'OP02-2' || o.station === 'OP03')) {
    for (const repairMethod of ['OVERHAUL', 'CHECK'] as const) {
      if (repairMethod === 'CHECK' && op.station !== 'OP02-1') continue;
      await create(
        R.workHourMedian,
        {
          productModel: 'A320',
          repairMethod,
          processOperationId: opId.get(op.operationNo)!,
          medianHours: Math.max(0.5, op.stdHours - 0.5),
          sampleCount: 26 + (op.stdHours % 9),
          lastCalculatedAt: at(-2, 18),
          name: `${op.operationNo} ${repairMethod} 工时中位数`,
        },
        `工时中位数 ${op.operationNo}/${repairMethod}`,
      );
      medianCount += 1;
    }
  }

  await create(
    R.planVersion,
    {
      version_code: `PV-${YM}-W4`,
      version_name: `${TODAY.getFullYear()}年第 ${Math.ceil((TODAY.getDate() + 3) / 7)} 周排产版本`,
      plan_type: 'PRE_SCHEDULE',
      status: 'PUBLISHED',
      planning_horizon_start: day(-10),
      planning_horizon_end: day(7),
      version_notes: '主令号大修 + 前起检修联合预排',
      created_by: 'seed-demo',
    },
    '排产版本 PV',
  );
  await create(
    R.planVersion,
    {
      version_code: `PV-${YM}-W4-EXEC`,
      version_name: '本周执行版',
      plan_type: 'EXECUTION',
      status: 'EXECUTING',
      planning_horizon_start: day(-3),
      planning_horizon_end: day(4),
      adjustment_reason: '故检2 NDT 工位超负荷，插入返修工卡',
      created_by: 'seed-demo',
    },
    '排产版本 执行版',
  );
  await create(
    R.planVersion,
    {
      version_code: `PV-${YM}-W3`,
      version_name: '上周已替代版本',
      plan_type: 'RESCHEDULE',
      status: 'SUPERSEDED',
      planning_horizon_start: day(-17),
      planning_horizon_end: day(-4),
      version_notes: '已被本周执行版替代',
      created_by: 'seed-demo',
    },
    '排产版本 已替代',
  );

  const planDefs: Array<[string, string, string, string, number]> = [
    ['OP01', `SP-OP01-${day(0)}-AM`, '分拣工位今日上午执行计划', 'EXECUTING', 6.5],
    ['OP02-1', `SP-OP021-${day(0)}-AM`, '故检1今日上午执行计划', 'EXECUTING', 7.5],
    ['OP02-2', `SP-OP022-${day(0)}-PM`, '故检2今日下午执行计划', 'PUBLISHED', 5],
    ['OP03', `SP-OP03-${day(0)}-AM`, '修理今日上午执行计划', 'EXECUTING', 8],
    ['OP04', `SP-OP04-${day(1)}-AM`, '收发明日交接计划', 'DRAFT', 4],
  ];
  for (const [stationKey, code, name, status, planned] of planDefs) {
    await create(
      R.schedulePlan,
      {
        plan_code: code,
        plan_name: name,
        plan_type: 'EXECUTION',
        status,
        workstation_id: stationId.get(stationKey),
        time_slot: `${day(0)} AM`,
        total_hours_planned: planned,
        total_hours_actual: status === 'EXECUTING' ? planned - 1.5 : 0,
        load_rate: 0.85,
        is_conflict: stationKey === 'OP02-2',
        remark: stationKey === 'OP02-2' ? 'NDT 工位负荷接近上限，已插入紧急返修工卡' : undefined,
      },
      `排产计划 ${code}`,
    );
  }
  log(`排产配置 1、工位产能 ${STATIONS.length}、工时中位数 ${medianCount}、版本 3、执行计划 ${planDefs.length}`);

  /* ── 5.12 测量设备 ── */
  section('测量设备（量具）台账');
  const tools: Array<[string, string, string, string, number, string]> = [
    ['MT-CMM-01', '桥式三坐标测量机', 'CMM-500', 'normal', 180, '{"protocol":"tcp_custom","ip":"192.168.10.101","port":8080,"vendorProtocol":"Zeiss-CMM"}'],
    ['MT-AIR-01', '气动量仪', 'AEC-3000', 'normal', 180, '{"protocol":"modbus_tcp","ip":"192.168.10.102","port":502,"slaveId":1}'],
    ['MT-MIC-01', '数显千分尺', '0-25mm/0.001', 'normal', 365, '{"protocol":"serial","port":"COM3","baudRate":9600,"dataBits":8,"stopBits":1,"parity":"none"}'],
    ['MT-ET-01', '涡流探伤仪', 'ET-900', 'normal', 180, '{"protocol":"tcp_custom","ip":"192.168.10.103","port":9000}'],
    ['MT-PT-01', '荧光渗透检测线', 'PT-LINE-2', 'pending_calibration', 365, '{"protocol":"none"}'],
    ['MT-OLD-01', '旧数显千分尺（待报废）', '0-25mm', 'fault', 365, '{"protocol":"serial","port":"COM4","baudRate":9600}'],
  ];
  for (const [serial, name, model, status, cycle, params] of tools) {
    await create(
      R.measurementEquipment,
      {
        name,
        serialNo: serial,
        bizNo: serial,
        model,
        status,
        calibrationDate: day(-Math.floor(cycle / 3)),
        calibrationCycle: cycle,
        connectionParams: params,
        remark: 'IPS Demo 量具',
      },
      `测量设备 ${serial}`,
    );
  }
  log(`测量设备 ${tools.length} 台（normal / fault / pending_calibration）`);

  /* ── 5.13 线边库 ── */
  section('线边库（三类库存 + 出入库流水）');
  const stockDefs: Array<[string, string, string, string]> = [
    ['LS-OC', '待委外缓存区', 'outsource_cache', 'D区-1'],
    ['LS-SS', '零件暂存区（待处理）', 'staging', 'D区-2'],
    ['LS-SC', '报废区', 'scrap', 'D区-3'],
  ];
  const stockId = new Map<string, string>();
  for (const [code, name, type, location] of stockDefs) {
    stockId.set(
      code,
      await create(
        R.lineStock,
        { stockCode: code, stockName: name, stockType: type, location, isActive: true },
        `线边库 ${code}`,
      ),
    );
  }
  const stockItems: Array<[string, string, number]> = [
    ['LS-OC', 'PLATE', 2],
    ['LS-OC', 'WELD', 1],
    ['LS-OC', 'TORQUE', 2],
    ['LS-SS', 'STRUT', 3],
    ['LS-SS', 'PIN', 12],
    ['LS-SS', 'SEAL', 8],
    ['LS-SC', 'BRG', 3],
    ['LS-SC', 'SEAL', 4],
  ];
  for (const [stock, materialKey, quantity] of stockItems) {
    const material = MATERIALS.find((m) => m.key === materialKey)!;
    await create(
      R.lineStockItem,
      {
        stockId: stockId.get(stock),
        partCode: material.materialNo,
        partName: material.name,
        quantity,
      },
      `线边库物料 ${stock}/${materialKey}`,
    );
  }
  const txDefs: Array<[string, string, string, number, number, string]> = [
    ['stock_in', 'LS-OC', 'PLATE', 2, -2, '钱敏（收发）'],
    ['stock_in', 'LS-OC', 'WELD', 1, -2, '钱敏（收发）'],
    ['stock_out', 'LS-OC', 'PLATE', 1, -1, '钱敏（收发）'],
    ['stock_in', 'LS-SS', 'STRUT', 3, -3, '钱敏（收发）'],
    ['stock_in', 'LS-SS', 'PIN', 12, -3, '钱敏（收发）'],
    ['stock_out', 'LS-SS', 'PIN', 4, 0, '钱敏（收发）'],
    ['transfer', 'LS-SS', 'SEAL', 4, 0, '钱敏（收发）'],
    ['stock_in', 'LS-SC', 'BRG', 3, -1, '钱敏（收发）'],
    ['stock_out', 'LS-SC', 'BRG', 1, 0, '钱敏（收发）'],
    ['stock_in', 'LS-SC', 'SEAL', 4, -1, '钱敏（收发）'],
  ];
  for (const [index, [type, stock, materialKey, qty, offset, operator]] of txDefs.entries()) {
    const material = MATERIALS.find((m) => m.key === materialKey)!;
    await create(
      R.inventoryTransaction,
      {
        transactionNo: `IT-${YM}-${String(index + 1).padStart(3, '0')}`,
        stockId: stockId.get(stock),
        transactionType: type,
        partCode: material.materialNo,
        partName: material.name,
        quantity: qty,
        operatorName: operator,
        transactionTime: at(offset, 9 + (index % 8), 20),
        remark: type === 'stock_in' ? '入库' : type === 'stock_out' ? '出库' : '库内转移',
      },
      `出入库流水 ${index + 1}`,
    );
  }
  log(`线边库 3 类、库存物料 ${stockItems.length} 条、流水 ${txDefs.length} 条`);

  /* ── 5.14 形迹盘模版（分拣可视化引导） ── */
  section('形迹盘模版（分拣副屏可视化引导）');
  const trayNodeClassId = bomNodeId.get('BOM-MLG:strut');
  const trayTemplatePk = await create(
    R.trayTemplate,
    {
      templateCode: 'TRAY-MLG-001',
      templateName: 'A320 主起落架主支柱形迹托盘',
      workstationType: 'sorting',
      bopSchemeId: bopId.get('BOP-MLG-OVHL'),
      materialClassId: trayNodeClassId,
      photoObjectId: trayImageId ?? undefined,
      status: 'published',
    },
    '形迹盘模版 TRAY-MLG-001',
  );
  const slotZones = [
    { x: 0.1, y: 0.225, w: 0.15, h: 0.175 },
    { x: 0.3167, y: 0.225, w: 0.15, h: 0.175 },
    { x: 0.5333, y: 0.225, w: 0.15, h: 0.175 },
    { x: 0.75, y: 0.225, w: 0.15, h: 0.175 },
    { x: 0.1, y: 0.575, w: 0.15, h: 0.175 },
    { x: 0.3167, y: 0.575, w: 0.15, h: 0.175 },
    { x: 0.5333, y: 0.575, w: 0.15, h: 0.175 },
    { x: 0.75, y: 0.575, w: 0.15, h: 0.175 },
  ];
  const traySlots: Array<[string, number]> = [
    ['OUTCYL', 1],
    ['INNCYL', 1],
    ['SEAL', 2],
    ['PIN', 2],
    ['BRG', 1],
    ['TORQUE', 1],
  ];
  let slotIndex = 0;
  for (const [materialKey, qty] of traySlots) {
    const material = MATERIALS.find((m) => m.key === materialKey);
    if (!material) throw new Error(`形迹盘槽位引用了未知物料: ${materialKey}`);
    for (let i = 1; i <= qty; i += 1) {
      const zone = slotZones[slotIndex % slotZones.length];
      await create(
        R.traySlot,
        {
          templateId: trayTemplatePk,
          slotCode: `SLOT-${String(slotIndex + 1).padStart(2, '0')}`,
          partCode: material.materialNo,
          materialId: materialId.get(material.key),
          instanceNo: i,
          sortOrder: slotIndex + 1,
          hotZone: JSON.stringify({ shape: 'square', ...zone }),
          required: true,
          slotStatus: slotIndex < 3 ? 'occupied' : 'empty',
        },
        `形迹盘槽位 ${slotIndex + 1}`,
      );
      slotIndex += 1;
    }
  }
  const draftTemplatePk = await create(
    R.trayTemplate,
    {
      templateCode: 'TRAY-NLG-001',
      templateName: 'A320 前起落架形迹托盘（草稿）',
      workstationType: 'sorting',
      bopSchemeId: bopId.get('BOP-NLG-CHK'),
      materialClassId: bomNodeId.get('BOM-NLG:strut'),
      status: 'draft',
    },
    '形迹盘模版 TRAY-NLG-001',
  );
  for (let i = 0; i < 4; i += 1) {
    const zone = slotZones[i];
    await create(
      R.traySlot,
      {
        templateId: draftTemplatePk,
        slotCode: `D-SLOT-${i + 1}`,
        partCode: MATERIALS.find((m) => m.key === 'NLG-STRUT')?.materialNo,
        materialId: materialId.get('NLG-STRUT'),
        instanceNo: 1,
        sortOrder: i + 1,
        hotZone: i === 0 ? JSON.stringify({ shape: 'square', ...zone }) : undefined,
        required: true,
        slotStatus: 'empty',
      },
      `草稿槽位 ${i + 1}`,
    );
  }
  log(`形迹盘 2 个（published 1 / draft 1），槽位 ${slotIndex + 4} 个`);

  /* ── 5.15 呼叫类型 / 呼叫流水 / AGV ── */
  section('异常呼叫与 AGV 物流');
  const callTypes: Array<[string, string, string, 'red' | 'yellow']> = [
    ['tool_fault', '测量工具故障', '测量工具断连、读数异常或采集失败', 'red'],
    ['equipment_fault', '修理设备故障', '修理设备、工装故障需维修支持', 'red'],
    ['tech_help', '技术求助', '工艺疑问、判定标准争议、技术支援', 'yellow'],
    ['personnel', '人员异常', '人员不足、受伤或需班组长协调', 'yellow'],
    ['material', '物料异常', '缺件、错件、物料质量异常', 'yellow'],
  ];
  // roleIds 留空表示所有角色都收：演示库通常只有管理员角色，写死 role-technician 之类
  // 的编码会让通知程序把所有呼叫都过滤掉（roleIds 必须是 EADAF /api/v1/roles 的角色 id）。
  for (const [code, name, desc, color] of callTypes) {
    await create(
      R.callType,
      {
        typeCode: code,
        typeName: name,
        enabled: true,
        lightColor: color,
        roleIds: '[]',
      },
      `呼叫类型 ${code}`,
    );
  }

  const calls: Array<[string, string, string, string, number, string, string?]> = [
    ['OP01', 'material', '形迹托盘 SLOT-03 缺缓冲密封圈 2 件，请补料', 'sent', 0, '张伟', undefined],
    ['OP02-1', 'tech_help', '内筒镀层剥落判定是否需厂内修理，请技术员确认', 'accepted', 0, '王芳', '刘技术员'],
    ['OP02-2', 'tool_fault', '涡流探伤仪 ET-900 通信超时，无法采集', 'accepted', -1, '李强', '刘技术员'],
    ['OP03', 'equipment_fault', '压力试验台液压泵异响，申请维修', 'completed', -2, '赵明', '设备科'],
    ['OP04', 'material', '委外件返回数量与委外单不一致（差 1 件）', 'completed', -3, '钱敏', '器材保管'],
    ['OP01', 'personnel', '分拣班组临时缺 1 人，请组长协调', 'completed', -4, '张伟', '李组长'],
    ['OP02-1', 'tech_help', '三坐标测量程序与工卡检测项版本不一致', 'cancelled', -5, '王芳', undefined],
    ['OP03', 'material', '电镀协作件未按计划返回，影响装配', 'completed', -6, '赵明', '器材保管'],
    ['OP02-2', 'tool_fault', '气动量仪读数漂移，已重新校零', 'completed', -7, '李强', '计量室'],
    ['OP04', 'equipment_fault', '打码打印机标签卡纸', 'completed', -8, '钱敏', '设备科'],
  ];
  for (const [stationKey, type, content, status, offset, caller, acceptedBy] of calls) {
    const ws = STATIONS.find((s) => s.key === stationKey)!;
    await create(
      R.notificationLog,
      {
        workstationId: stationId.get(stationKey),
        callType: type,
        callContent: content,
        callTime:
          status === 'sent'
            ? new Date(Date.now() + 30 * 60 * 1000).toISOString() // 演示用：让工位端喇叭在当天可见
            : offset === 0
              ? at(0, 9, 5)
              : at(offset, 14, 30),
        callerName: caller,
        isResponded: status !== 'sent',
        status,
        acceptedBy: acceptedBy,
        acceptedAt: acceptedBy ? at(offset, 14, 35) : undefined,
        completedAt: status === 'completed' ? at(offset, 15, 10) : undefined,
        remark: `工位 ${ws.stationNo} 发起`,
      },
      `呼叫 ${stationKey}/${type}`,
    );
  }

  const agvDefs: Array<[string, string, string, string, string | undefined]> = [
    ['AGV-001', 'OP01', 'OP02-1', 'pending', 'M02'],
    ['AGV-002', 'OP01', 'OP02-2', 'in_transit', 'M04'],
    ['AGV-003', 'OP02-1', 'OP03', 'arrived', 'M05'],
    ['AGV-004', 'OP03', 'OP02-1', 'in_transit', 'M08'],
    ['AGV-005', 'OP03', 'OP04', 'arrived', 'M19'],
    ['AGV-006', 'OP04', 'WS-STORE-01', 'completed', 'M20'],
    ['AGV-007', 'OP02-2', 'OP03', 'pending', 'M09'],
    ['AGV-008', 'OP04', 'OP03', 'cancelled', undefined],
  ];
  for (const [taskNo, from, to, status, cardKey] of agvDefs) {
    await create(
      R.agvTask,
      {
        taskNo,
        fromStation: from,
        toStation: to,
        status,
        workCardId: cardKey ? cardId.get(cardKey) : undefined,
      },
      `AGV 任务 ${taskNo}`,
    );
  }
  log(`呼叫类型 5、呼叫流水 ${calls.length}、AGV 任务 ${agvDefs.length}`);

  /* ── 5.16 预警 / 统计 ── */
  section('预警与统计分析');
  const alerts: Array<[string, string, string, string, boolean, number, string]> = [
    ['ALT-KIT-001', '工卡 WC-M03 齐套缺缓冲密封圈，已挂起 1 个班次', 'KIT_SHORTAGE', 'HIGH', false, 0, 'M03'],
    ['ALT-LOAD-001', '故检2工位未来 7 天负荷 118%，建议调整排产', 'OVERLOAD', 'URGENT', false, 0, 'OP02-2'],
    ['ALT-BOT-001', 'NDT 荧光渗透工位为瓶颈工序，在制 3 张工卡', 'BOTTLENECK', 'NORMAL', false, 0, 'OP-NDT-001'],
    ['ALT-DELAY-001', `令号 ${ORDERS[0].workshopOrderNo} 电镀委外延误，存在交付风险`, 'DELAY_RISK', 'URGENT', false, -1, ORDERS[0].workshopOrderNo],
    ['ALT-RES-001', '修理站打磨设备与紧急返修工卡资源冲突', 'RESOURCE_CONFLICT', 'HIGH', false, -1, 'OP03'],
    ['ALT-KIT-002', '委外件 OS-2611-003 已返回待验收，齐套可恢复', 'KIT_SHORTAGE', 'LOW', true, -2, 'M02'],
    ['ALT-LOAD-002', '分拣工位今日上午负荷 92%，接近满容', 'OVERLOAD', 'NORMAL', true, -2, 'OP01'],
    ['ALT-DELAY-002', `令号 ${ORDERS[1].workshopOrderNo} 计划窗口偏紧`, 'DELAY_RISK', 'NORMAL', false, -2, ORDERS[1].workshopOrderNo],
    ['ALT-BOT-002', '故检1工位等待技术判定，队列积压 2 张', 'BOTTLENECK', 'LOW', true, -3, 'OP02-1'],
    ['ALT-RES-002', '三坐标测量机校准即将到期（剩余 15 天）', 'RESOURCE_CONFLICT', 'NORMAL', false, -3, 'MT-CMM-01'],
  ];
  for (const [code, content, type, level, resolved, offset, source] of alerts) {
    await create(
      R.alertRecord,
      {
        alert_code: code,
        alert_content: content,
        alert_type: type,
        alert_level: level,
        alert_time: at(offset, 11, 0),
        source_entity_code: source,
        is_resolved: resolved,
        resolution: resolved ? '已处理并验证' : undefined,
      },
      `预警 ${code}`,
    );
  }

  const stats: Array<[string, string, number, number, number, number, number]> = [
    ['AHS-A320-OVHL-INS', 'OVERHAUL', 5, 5.4, 4.2, 7.1, 38],
    ['AHS-A320-OVHL-NDT', 'OVERHAUL', 6, 5.6, 4.5, 8, 42],
    ['AHS-A320-OVHL-REP', 'OVERHAUL', 6, 6.8, 5.5, 9.5, 33],
    ['AHS-A320-CHK-INS', 'CHECK', 4, 4.2, 3.5, 5.6, 24],
    ['AHS-B737-OVHL-REP', 'DEPTH_OVERHAUL', 8, 8.9, 7.2, 11, 19],
    ['AHS-A320-REG-IO', 'REGULAR_MAINTENANCE', 2, 1.8, 1.5, 2.5, 16],
  ];
  for (const [code, repairType, standard, avg, min, max, samples] of stats) {
    await create(
      R.actualHoursStats,
      {
        stats_code: code,
        aircraft_model: 'A320',
        repair_type: repairType,
        card_template_code: 'WCT-INS-01',
        standard_hours: standard,
        average_actual_hours: avg,
        min_actual_hours: min,
        max_actual_hours: max,
        sample_count: samples,
        variance: Math.round((avg - standard) * 100) / 100,
        suggested_standard: Math.round(avg * 10) / 10,
        remark: '由历史工卡执行数据统计（演示）',
      },
      `实际工时统计 ${code}`,
    );
  }

  await create(
    R.processTemplate,
    {
      template_code: 'PT-A320-MLG-OVHL',
      template_name: 'A320 主起落架大修工艺路线模板',
      aircraft_model: 'A320',
      gear_model: 'MLG',
      repair_type: 'DEPTH_OVERHAUL',
      version: 'V1.0',
      total_standard_hours: 108,
      description: '覆盖故检修理线分拣-故检-修理-收发全流程',
      is_active: true,
    },
    '工艺路线模板',
  );
  await create(
    R.workCardTemplate,
    {
      card_template_code: 'WCT-INS-01',
      card_template_name: '故检检测工卡模板',
      card_type: 'KIT_REQUIRED',
      description: '故检工位检测工卡标准模板',
      kit_check_dimensions: 'MATERIAL,EQUIPMENT',
      required_staff_count: 2,
      skill_requirement: '故检员（NDT II 级优先）',
      sort_order: 1,
      standard_hours: 4,
      work_step_count: 3,
      is_active: true,
    },
    '工卡模板',
  );
  log(`预警 ${alerts.length} 条、工时统计 ${stats.length} 条、工艺/工卡模板各 1`);

  /* ── 5.17 fmms 工步（web 端工步 Tab） ── */
  if (SEED_FMMS) {
    section('工步（fmms 域，供工位客户端工步 Tab 展示）');
    const fmms = await getFmmsToken();
    if (fmms) {
      let count = 0;
      for (const [index, spec] of CARDS.entries()) {
        const op = OPS.find((o) => o.operationNo === spec.opNo);
        if (!op) continue;
        const wbsNodeId = cardWbsNodeId.get(spec.key);
        if (!wbsNodeId) continue;
        const stepDefs: Array<[string, string, string]> = [
          ['S01', `${op.name}—准备`, '核对工卡、零件、量具与工艺文件，确认上道工序已完成'],
          ['S02', `${op.name}—作业`, '按工艺规程执行作业，记录关键参数与异常'],
          ['S03', `${op.name}—检验确认`, '按检验项与公差判定，完成签认并提交执行结果'],
        ];
        for (const [no, name, content] of stepDefs) {
          const res = await fetchJson<{ data?: { item?: { id?: string } } }>(
            `${fmms.base}/api/v1/data/fmms/production/WorkStepCreate`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${fmms.token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                body: {
                  step_code: `STEP-DEMO-${String(index + 1).padStart(3, '0')}-${no}`,
                  step_name: name,
                  wbs_node_id: wbsNodeId,
                  operation_content: content,
                  quality_standard: '按工艺规程与检验项公差',
                  tool_code: 'MT-CMM-01',
                  sort_order: Number(no.slice(1)),
                },
              }),
            },
          );
          if (res.data?.item?.id) count += 1;
        }
      }
      log(`工步 ${count} 条（挂在工卡对应 WBS 节点，供 web 工步 Tab）`);
    }
  }

  /* ── 5.18 汇总 ── */
  section('数据汇总校验');
  const summaryRoutes: Array<[string, string]> = [
    [R.workstation, '工位'],
    [R.product, '产品'],
    [R.material, '物料'],
    [R.materialTag, '物料标签'],
    [R.materialSeries, '物料族'],
    [R.materialSubstitution, '替代关系'],
    [R.processOperation, '工序'],
    [R.processStep, '工步'],
    [R.bomScheme, 'BOM 方案'],
    [R.bomSchemeNode, 'BOM 节点'],
    [R.bopScheme, 'BOP 方案'],
    [R.bopOperationNode, 'BOP 节点'],
    [R.workshopOrder, '令号'],
    [R.bopInstance, 'BOP 实例'],
    [R.operationInstance, '工序实例'],
    [R.stepInstance, '工步实例'],
    [R.workCard, '工卡'],
    [R.workCardPart, '工卡零件'],
    [R.workCardTask, '工卡任务'],
    [R.workCardPlanSlot, '计划时段'],
    [R.workCardEdge, '工卡边'],
    [R.workCardKitRequirement, '齐套需求'],
    [R.workCardOutsourcing, '委外'],
    [R.scrapRecord, '报废'],
    [R.wbsNode, 'WBS 节点'],
    [R.inspectionItem, '检验项'],
    [R.inspectionRecord, '检验记录'],
    [R.measurementEquipment, '测量设备'],
    [R.lineStock, '线边库'],
    [R.lineStockItem, '库存物料'],
    [R.inventoryTransaction, '出入库流水'],
    [R.trayTemplate, '形迹盘'],
    [R.traySlot, '形迹盘槽位'],
    [R.notificationLog, '呼叫'],
    [R.agvTask, 'AGV 任务'],
    [R.alertRecord, '预警'],
    [R.workHourMedian, '工时中位数'],
  ];
  const rows: string[] = [];
  for (const [route, label] of summaryRoutes) {
    const res = await eadafClient.find<Row>(route, { limit: 1 });
    rows.push(`${label}=${res.total}`);
  }
  console.log(`   ${rows.join('  ')}`);

  console.log('\n════════════════════════════════════════════════════');
  if (droppedFields.size) {
    console.log(` 已自动剔除未建模字段 ${droppedFields.size} 个：${[...droppedFields].join(', ')}`);
  }
  console.log(' Demo 数据重建完成');
  console.log(` 主令号：${ORDERS[0].workshopOrderNo}`);
  console.log(` 基准日期：${ymd(TODAY)}（工卡计划/时段/呼叫时间均相对今天生成）`);
  console.log(' 提示：隔天演示前重跑一次即可刷新时效数据。');
  console.log('════════════════════════════════════════════════════');
}

main().catch((e) => {
  console.error('\n[seed-demo] 失败：', e);
  process.exit(1);
});
