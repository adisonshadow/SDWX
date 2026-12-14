/**
 * 单台计划 WBS 五层归类（L2 阶段 / L3 作业包 / L4 工位分组）。
 *
 * 设计文档（IPS/docs/单台计划 WBS 完整示例.md）要求：
 *   ROOT(L1/level0) → PHASE(L2/level1) → PACKAGE(L3/level2) → GROUP(L4/level3) → TASK(L5/level4)
 * 归类原则：阶段按业务段（准备清洗 / 故检修理 / 复装试验交付），
 * 作业包按「区站/工位类型集合」，工位分组成员为同一工位上的工卡任务。
 */

export interface WbsPhaseDef {
  code: string;
  name: string;
  description: string;
  sortOrder: number;
}

export interface WbsPackageDef {
  code: string;
  phaseCode: string;
  name: string;
  description: string;
  sortOrder: number;
}

export const WBS_PHASE_DEFS: Record<string, WbsPhaseDef> = {
  'L2-01': {
    code: 'L2-01',
    name: '准备与清洗阶段',
    description: '入厂清点、分解、清洗与齐套准备',
    sortOrder: 1,
  },
  'L2-02': {
    code: 'L2-02',
    name: '故检与修理阶段',
    description: '外观/尺寸/无损检测、缺陷评估、修理与处置',
    sortOrder: 2,
  },
  'L2-03': {
    code: 'L2-03',
    name: '复装试验与交付阶段',
    description: '总装、收放试验、收发交接与封存交付',
    sortOrder: 3,
  },
};

export const WBS_PACKAGE_DEFS: Record<string, WbsPackageDef> = {
  'L3-01': {
    code: 'L3-01',
    phaseCode: 'L2-01',
    name: '入厂清点与分拣作业包',
    description: '清点、标识、形迹盘码盘与齐套校验',
    sortOrder: 1,
  },
  'L3-02': {
    code: 'L3-02',
    phaseCode: 'L2-02',
    name: '故检检测作业包',
    description: '外观、尺寸、无损探伤与缺陷评估',
    sortOrder: 2,
  },
  'L3-03': {
    code: 'L3-03',
    phaseCode: 'L2-02',
    name: '修理处置作业包',
    description: '厂内修理、委外、报废三路处置',
    sortOrder: 3,
  },
  'L3-04': {
    code: 'L3-04',
    phaseCode: 'L2-03',
    name: '收发与线边库作业包',
    description: '线边库出入库、委外收发、立库交接',
    sortOrder: 4,
  },
  'L3-05': {
    code: 'L3-05',
    phaseCode: 'L2-01',
    name: '分解清洗作业包',
    description: '整机分解、零件清洗与防护',
    sortOrder: 5,
  },
  'L3-06': {
    code: 'L3-06',
    phaseCode: 'L2-03',
    name: '复装试验作业包',
    description: '总装、压力试验与收放循环试验',
    sortOrder: 6,
  },
  'L3-07': {
    code: 'L3-07',
    phaseCode: 'L2-02',
    name: '其他作业包',
    description: '未归入标准阶段/作业包的工序（兜底）',
    sortOrder: 7,
  },
};

export interface WbsStationLike {
  stationNo?: string | null;
  stationType?: string | null;
  name?: string | null;
}

export interface WbsBucket {
  phase: WbsPhaseDef;
  pkg: WbsPackageDef;
  /** 工位分组键（同一阶段/作业包内按工位归组） */
  stationKey: string;
  groupName: string;
}

function normalizeStationNo(stationNo?: string | null): string {
  return String(stationNo ?? '').trim().toUpperCase();
}

/** 依据工位编号（优先）与工位类型解析 WBS 阶段/作业包；无法识别时归入「其他作业包」 */
export function resolveWbsBucket(station?: WbsStationLike | null): WbsBucket {
  const no = normalizeStationNo(station?.stationNo);
  const type = String(station?.stationType ?? '').trim().toLowerCase();
  let pkgCode = 'L3-07';
  if (/^WS-(DIS|WASH)/.test(no)) pkgCode = 'L3-05';
  else if (/^WS-(ASM|TEST)/.test(no)) pkgCode = 'L3-06';
  else if (/^WS-EXC/.test(no)) pkgCode = 'L3-03';
  else if (/^WS-STORE/.test(no)) pkgCode = 'L3-04';
  else if (/^OP01/.test(no) || type === 'sorting') pkgCode = 'L3-01';
  else if (/^OP02/.test(no) || type.startsWith('inspection')) pkgCode = 'L3-02';
  else if (/^OP03/.test(no) || type === 'repair') pkgCode = 'L3-03';
  else if (/^OP04/.test(no) || type === 'receive_send') pkgCode = 'L3-04';
  const pkg = WBS_PACKAGE_DEFS[pkgCode] ?? WBS_PACKAGE_DEFS['L3-07'];
  const phase = WBS_PHASE_DEFS[pkg.phaseCode] ?? WBS_PHASE_DEFS['L2-02'];
  const stationKey = no.replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'UNASSIGNED';
  const groupName = `${station?.name?.trim() || station?.stationNo?.trim() || '未分配工位'}作业组`;
  return { phase, pkg, stationKey, groupName };
}
