/**
 * 故检修理线组织 / 角色 / 权限模型（与 EADAF 平台组织-角色-权限模型对齐）
 *
 * 依据：
 * - 组织：用户 2026-12-15 需求「独立的 Top 部门 故检修理线 + 7 个下级组织单位」，参考「奈丽生产部」模式；
 * - 角色：docs/故检修理线系统技术方案v0.5.md §五 用户操作用例（8 个业务角色）；
 * - 权限矩阵：v0.5 §5.1 角色权限矩阵 + IPS 单台计划/WBS 操作权限（ips:wbs:write）。
 *
 * 说明：
 * - 组织绑定平台应用 IPS（修理车间智能排产系统）；下级组织继承根组织的应用绑定。
 * - 与奈丽生产部一致：角色按岗位直接授予成员（用户-角色），组织本身不绑定角色，
 *   避免多岗位班组（如技术专家组含产品技术员/试验员/检验员）因组织角色继承而“一人多岗全量权限”。
 * - 「操作员(组长)」按 v0.5 说明不单设账号角色，统一为 ips:operator；
 *   组长职责（异常通知接收）由操作员角色上的 ips:call:receive 权限承载。
 */

export const IPS_APP_CODE = 'IPS';

/**
 * IPS 应用需要的内置 API 权限（用于「系统管理 → 组织与用户」经应用令牌读写 EADAF IAM）：
 * - 组织：查询树、新增下级、编辑；
 * - 用户：查询/新增/编辑/分配角色；
 * - 角色：列表（与平台 NAILIPCS 应用同口径）。
 * 由 `org:setup --apply` 幂等写入应用 builtin_api_scope（不会移除已有权限码）。
 */
export const IPS_APP_BUILTIN_PERMISSION_CODES = [
  'authorization:role:list',
  'organization:department:create',
  'organization:department:tree',
  'organization:department:update',
  'user:account:assign_roles',
  'user:account:create',
  'user:account:get',
  'user:account:list',
  'user:account:update',
];

export interface OrgUnitDef {
  key: string;
  name: string;
  description: string;
  /** 该组织下常见岗位/对应角色（写入 description，便于 EADAF 组织管理识别） */
  roles: string[];
}

export interface RoleDef {
  code: string;
  name: string;
  description: string;
  /** 对应 v0.5 §五 用例编号 */
  useCases: string[];
}

export interface PermissionDef {
  code: string;
  description: string;
  resourceType: 'MENU' | 'BUTTON';
  actions: Array<'read' | 'create' | 'update' | 'delete'>;
}

export const ORG_ROOT: OrgUnitDef = {
  key: 'root',
  name: '故检修理线',
  description:
    '航空 MRO 故检修理线独立组织（Top 级，独立于其他业务组织）；绑定平台应用 IPS（修理车间智能排产系统）。' +
    '下设产线管理组、技术专家组、分拣班组、故检1班组、故检2班组、修理班组、收发班组；' +
    '业务角色按 v0.5 §五 用户操作用例设置，成员角色在 EADAF 用户管理中按岗位授予。',
  roles: [],
};

export const ORG_UNITS: OrgUnitDef[] = [
  {
    key: 'line-mgmt',
    name: '产线管理组',
    description:
      '职责：产线统筹、系统配置与用户权限、测量工具配置与注册、工装夹具与生产准备；' +
      '岗位：生产准备技术员（ips:prep-tech，UC-002）、生产准备工（ips:prep-worker，UC-010）',
    roles: ['ips:prep-tech', 'ips:prep-worker'],
  },
  {
    key: 'tech-expert',
    name: '技术专家组',
    description:
      '职责：工艺配置与托盘模板、BOP 数据包与质量数据、试验验证、质量审核、技术类异常响应；' +
      '岗位：产品技术员（ips:product-tech，UC-001）、试验员（ips:tester，UC-008）、检验员（ips:quality，UC-009）',
    roles: ['ips:product-tech', 'ips:tester', 'ips:quality'],
  },
  {
    key: 'sorting',
    name: '分拣班组',
    description: '职责：分拣工位接卡、对照形迹托盘码放、齐套校验、AGV 转运申请；岗位：操作员（分拣，ips:operator，UC-003）',
    roles: ['ips:operator'],
  },
  {
    key: 'inspect-1',
    name: '故检1班组',
    description: '职责：初检工卡执行、测量/人工判定、不合格分类打码流转；岗位：故检员（ips:inspector，UC-004）',
    roles: ['ips:inspector'],
  },
  {
    key: 'inspect-2',
    name: '故检2班组',
    description: '职责：复检/深度故检工卡执行、NDT/测量与拍照、异常呼叫；岗位：故检员（ips:inspector，UC-004）',
    roles: ['ips:inspector'],
  },
  {
    key: 'repair',
    name: '修理班组',
    description:
      '职责：厂内修理、委外登记、报废处置、试验工位执行、班组长异常通知接收与响应；' +
      '岗位：操作员（修理/组长，ips:operator，UC-005/UC-007）',
    roles: ['ips:operator'],
  },
  {
    key: 'receive-send',
    name: '收发班组',
    description:
      '职责：线边库三类库存管理、委外零件收发、合格件入立库交接、AGV 申请；' +
      '岗位：器材保管工（ips:keeper，UC-006）、操作员（收发，ips:operator，UC-003/UC-007）',
    roles: ['ips:keeper', 'ips:operator'],
  },
];

export const ROLES: RoleDef[] = [
  {
    code: 'ips:product-tech',
    name: '产品技术员',
    description:
      'UC-001：配置形迹托盘模板、测量工具与工艺参数，查询 BOP/质量数据，接收并响应现场技术类异常通知',
    useCases: ['UC-001'],
  },
  {
    code: 'ips:prep-tech',
    name: '生产准备技术员',
    description: 'UC-002：测量工具注册配置、系统参数、用户权限管理，以及单台计划（WBS）计划调整/工时切换/顺延',
    useCases: ['UC-002'],
  },
  {
    code: 'ips:inspector',
    name: '故检员',
    description: 'UC-004：执行初检/复检工卡，使用测量工具或人工判定，不合格件分类打码流转',
    useCases: ['UC-004'],
  },
  {
    code: 'ips:operator',
    name: '操作员',
    description:
      'UC-003/UC-005/UC-007：分拣码盘与齐套、修理/委外/报废处置、AGV 申请与异常呼叫；' +
      '班组长（操作员(组长)）另具异常通知接收与响应职责（统一归属操作员角色）',
    useCases: ['UC-003', 'UC-005', 'UC-007'],
  },
  {
    code: 'ips:tester',
    name: '试验员',
    description: 'UC-008：试验工位接卡、试验设备/参数设置、试验数据采集与报告、合格/不合格判定',
    useCases: ['UC-008'],
  },
  {
    code: 'ips:quality',
    name: '检验员',
    description: 'UC-009：对故检/修理/试验结果质量审核，查阅 BOP 数据包，确认最终质量状态，查看产线大屏',
    useCases: ['UC-009'],
  },
  {
    code: 'ips:keeper',
    name: '器材保管工',
    description: 'UC-006：线边库三类库存管理、委外零件收发、合格件入立库交接，维护账实一致',
    useCases: ['UC-006'],
  },
  {
    code: 'ips:prep-worker',
    name: '生产准备工',
    description: 'UC-010：测量工具日常维护、点检/保养/校准、工装夹具准备，确保生产前量具与工装就绪',
    useCases: ['UC-010'],
  },
];

export const PERMISSIONS: PermissionDef[] = [
  { code: 'ips:access', description: 'IPS 业务应用访问（角色基础权限）', resourceType: 'MENU', actions: ['read'] },
  { code: 'ips:screen:view', description: '产线监控大屏查看', resourceType: 'MENU', actions: ['read'] },
  { code: 'ips:workcard:view', description: '工卡管理查看（只读）', resourceType: 'MENU', actions: ['read'] },
  { code: 'ips:workcard:execute', description: '工卡管理执行（接受/执行/提交等）', resourceType: 'BUTTON', actions: ['create', 'update'] },
  { code: 'ips:tools:config', description: '测量工具配置', resourceType: 'BUTTON', actions: ['create', 'update'] },
  { code: 'ips:tools:use', description: '测量工具使用（采集/读数）', resourceType: 'BUTTON', actions: ['create'] },
  { code: 'ips:tools:maintain', description: '测量工具维护（点检/保养/校准）', resourceType: 'BUTTON', actions: ['create', 'update'] },
  { code: 'ips:tray:config', description: '形迹托盘模板配置', resourceType: 'BUTTON', actions: ['create', 'update', 'delete'] },
  { code: 'ips:agv:request', description: 'AGV 物流申请', resourceType: 'BUTTON', actions: ['create'] },
  { code: 'ips:inventory:view', description: '线边库查看', resourceType: 'MENU', actions: ['read'] },
  { code: 'ips:inventory:manage', description: '线边库管理（出入库/盘点/报废出库）', resourceType: 'BUTTON', actions: ['create', 'update'] },
  { code: 'ips:disposal:view', description: '修理/委外/报废处置查看', resourceType: 'MENU', actions: ['read'] },
  { code: 'ips:disposal:execute', description: '修理/委外/报废处置执行', resourceType: 'BUTTON', actions: ['create', 'update'] },
  { code: 'ips:call:request', description: '异常呼叫发起', resourceType: 'BUTTON', actions: ['create'] },
  { code: 'ips:call:receive', description: '异常通知接收与响应（含操作员(组长)）', resourceType: 'BUTTON', actions: ['update'] },
  { code: 'ips:config:manage', description: '系统配置（参数/班次/工位等）', resourceType: 'MENU', actions: ['create', 'update'] },
  { code: 'ips:user:manage', description: '用户与权限管理', resourceType: 'MENU', actions: ['create', 'update'] },
  { code: 'ips:bop:view', description: 'BOP 数据包与质量数据查看', resourceType: 'MENU', actions: ['read'] },
  { code: 'ips:wbs:write', description: '单台计划（WBS）计划调整、工时切换、批量顺延', resourceType: 'BUTTON', actions: ['update'] },
];

/** 角色 → 权限码（依据 v0.5 §5.1 权限矩阵；ips:wbs:write 为本轮新增的 IPS 单台计划操作权限） */
export const ROLE_PERMISSIONS: Record<string, string[]> = {
  'ips:product-tech': [
    'ips:access',
    'ips:screen:view',
    'ips:workcard:view',
    'ips:tools:config',
    'ips:tray:config',
    'ips:inventory:view',
    'ips:disposal:view',
    'ips:call:receive',
    'ips:bop:view',
    'ips:wbs:write',
  ],
  'ips:prep-tech': [
    'ips:access',
    'ips:screen:view',
    'ips:workcard:view',
    'ips:tools:config',
    'ips:config:manage',
    'ips:user:manage',
    'ips:bop:view',
    'ips:wbs:write',
  ],
  'ips:inspector': ['ips:access', 'ips:workcard:execute', 'ips:tools:use', 'ips:agv:request', 'ips:call:request'],
  'ips:operator': [
    'ips:access',
    'ips:workcard:execute',
    'ips:tools:use',
    'ips:agv:request',
    'ips:disposal:execute',
    'ips:call:request',
    'ips:call:receive',
  ],
  'ips:tester': ['ips:access', 'ips:workcard:execute', 'ips:tools:use', 'ips:agv:request', 'ips:call:request'],
  'ips:quality': ['ips:access', 'ips:screen:view', 'ips:workcard:view', 'ips:disposal:view', 'ips:bop:view'],
  'ips:keeper': ['ips:access', 'ips:workcard:execute', 'ips:inventory:manage', 'ips:agv:request', 'ips:call:request'],
  'ips:prep-worker': ['ips:access', 'ips:tools:maintain'],
};

export interface DemoUserDef {
  username: string;
  name: string;
  orgKey: string;
  roleCode: string;
}

/**
 * 演示账号（参考奈丽生产部的 test_* 岗位账号）：每个角色至少 1 个，
 * 覆盖 7 个组织单位；默认密码 123456（可用环境变量 IPS_DEMO_PASSWORD 覆盖）。
 * 可在 EADAF 控制台改密/停用/删除，或直接替换为真实人员。
 */
export const DEMO_USERS: DemoUserDef[] = [
  { username: 'ips_product_tech', name: '产品技术员（演示）', orgKey: 'tech-expert', roleCode: 'ips:product-tech' },
  { username: 'ips_tester', name: '试验员（演示）', orgKey: 'tech-expert', roleCode: 'ips:tester' },
  { username: 'ips_quality', name: '检验员（演示）', orgKey: 'tech-expert', roleCode: 'ips:quality' },
  { username: 'ips_prep_tech', name: '生产准备技术员（演示）', orgKey: 'line-mgmt', roleCode: 'ips:prep-tech' },
  { username: 'ips_prep_worker', name: '生产准备工（演示）', orgKey: 'line-mgmt', roleCode: 'ips:prep-worker' },
  { username: 'ips_inspector1', name: '故检员1（演示）', orgKey: 'inspect-1', roleCode: 'ips:inspector' },
  { username: 'ips_inspector2', name: '故检员2（演示）', orgKey: 'inspect-2', roleCode: 'ips:inspector' },
  { username: 'ips_sort_op', name: '分拣操作员（演示）', orgKey: 'sorting', roleCode: 'ips:operator' },
  { username: 'ips_repair_op', name: '修理操作员（演示）', orgKey: 'repair', roleCode: 'ips:operator' },
  { username: 'ips_team_lead', name: '修理班组长（演示）', orgKey: 'repair', roleCode: 'ips:operator' },
  { username: 'ips_keeper', name: '器材保管工（演示）', orgKey: 'receive-send', roleCode: 'ips:keeper' },
  { username: 'ips_io_op', name: '收发操作员（演示）', orgKey: 'receive-send', roleCode: 'ips:operator' },
];

export const IPS_WBS_WRITE_PERMISSION = 'ips:wbs:write';
export const IPS_USER_MANAGE_PERMISSION = 'ips:user:manage';
export const IPS_SUPER_ADMIN_CODE = 'SUPER_ADMIN';
