/**
 * 物料主数据 / BOM 增强：EADAF 建模 + 数据 API 服务（幂等，默认 dry-run）
 *
 * 背景：见 docs/BOM与物料主数据重构方案.md
 * - 新实体：MaterialTag（标签字典）、MaterialSeries（物料族）、MaterialSubstitution（替代关系）
 * - 扩展实体：Material +8、BomScheme +2、BomSchemeNode +6、BomInstanceNode +4、ProcessOperationMaterial +1
 * - 每个新实体需要 4 个数据 API 服务（Find/Create/Update/Delete），本脚本按既有 RepairRecord 模板克隆
 *
 * 用法（在 IPS/backend 下）：
 *   pnpm exec tsx src/scripts/provision-material-bom-model.ts            # 只看计划
 *   pnpm exec tsx src/scripts/provision-material-bom-model.ts --apply    # 写模型 + 物化 + 建服务 + 发布
 *   pnpm exec tsx src/scripts/provision-material-bom-model.ts --apply --skip-materialize
 *   pnpm exec tsx src/scripts/provision-material-bom-model.ts --apply --skip-services
 *
 * 鉴权：建模接口不接受应用令牌，必须平台用户令牌。二选一：
 *   - 环境变量 EADAF_ADMIN_TOKEN（已有用户令牌）
 *   - EADAF_ADMIN_USER / EADAF_ADMIN_PASSWORD（开发模式默认 admin/123456）
 *
 * 说明：本仓 IPS 域的数据 API 服务都绑定了实体（tableName），写操作走 Gateway 自动生成 SQL；
 * 因此新增字段无需改 Create/Update 的 definition_script，物化后即可读写（Find 均为 SELECT *）。
 */
import { config } from '../config/env.js';

const API = config.eadaf.apiBaseUrl;
const TARGET_SCHEMA = 'bizdata_mat';
const LOCAL_CONNECTION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface TypeormConfig {
  type: string;
  length?: number;
  precision?: number;
  scale?: number;
  nullable?: boolean;
  unique?: boolean;
  primary?: boolean;
  default?: unknown;
}

interface FieldDef {
  key: string;
  label: string;
  typeormConfig: TypeormConfig;
}

const v = (length: number, extra: Partial<TypeormConfig> = {}): TypeormConfig => ({
  type: 'varchar',
  length,
  nullable: true,
  ...extra,
});
const uuid = (): TypeormConfig => ({ type: 'uuid', nullable: true });
const text = (): TypeormConfig => ({ type: 'text', nullable: true });
const int = (): TypeormConfig => ({ type: 'int', nullable: true });
const bool = (): TypeormConfig => ({ type: 'boolean', nullable: true });
const ts = (): TypeormConfig => ({ type: 'timestamptz', nullable: true });

/** 基类字段（与 IPS 其他实体保持一致） */
const BASE_FIELDS: FieldDef[] = [
  { key: 'bizNo', label: '业务编号', typeormConfig: v(128) },
  { key: 'name', label: '名称', typeormConfig: v(256) },
  { key: 'remark', label: '备注', typeormConfig: text() },
];

interface NewEntityDef {
  code: string;
  label: string;
  tableName: string;
  fields: FieldDef[];
}

const NEW_ENTITIES: NewEntityDef[] = [
  {
    code: 'IPS:master:MaterialTag',
    label: '物料标签',
    tableName: 'ips_master_material_tag',
    fields: [
      ...BASE_FIELDS,
      { key: 'tagCode', label: '标签编码', typeormConfig: v(64, { nullable: false, unique: true }) },
      { key: 'tagName', label: '标签名称', typeormConfig: v(128, { nullable: false }) },
      { key: 'tagGroup', label: '标签分组', typeormConfig: v(32) },
      { key: 'exclusive', label: '组内互斥', typeormConfig: bool() },
      { key: 'color', label: '颜色', typeormConfig: v(16) },
      { key: 'sortOrder', label: '排序', typeormConfig: int() },
      { key: 'enabled', label: '启用', typeormConfig: bool() },
    ],
  },
  {
    code: 'IPS:master:MaterialSeries',
    label: '物料族',
    tableName: 'ips_master_material_series',
    fields: [
      ...BASE_FIELDS,
      { key: 'seriesCode', label: '族编码', typeormConfig: v(64, { nullable: false, unique: true }) },
      { key: 'seriesName', label: '族名称', typeormConfig: v(128) },
      { key: 'baseNo', label: '基础件号', typeormConfig: v(64) },
      { key: 'category', label: '归类', typeormConfig: v(32) },
      { key: 'enabled', label: '启用', typeormConfig: bool() },
    ],
  },
  {
    code: 'IPS:master:MaterialSubstitution',
    label: '物料替代关系',
    tableName: 'ips_master_material_substitution',
    fields: [
      ...BASE_FIELDS,
      { key: 'substitutionNo', label: '关系编号', typeormConfig: v(64, { nullable: false }) },
      { key: 'fromMaterialId', label: '原物料', typeormConfig: uuid() },
      { key: 'toMaterialId', label: '替代物料', typeormConfig: uuid() },
      { key: 'relationType', label: '关系类型', typeormConfig: v(32) },
      { key: 'scopeModel', label: '适用机型', typeormConfig: v(64) },
      { key: 'scopeBatch', label: '适用批架次', typeormConfig: v(64) },
      { key: 'effectiveFrom', label: '生效日期', typeormConfig: ts() },
      { key: 'effectiveTo', label: '失效日期', typeormConfig: ts() },
      { key: 'approvalNo', label: '依据/审批文号', typeormConfig: v(64) },
      { key: 'enabled', label: '启用', typeormConfig: bool() },
    ],
  },
];

/** 既有实体扩展字段（只增不改） */
const EXTENSIONS: Record<string, FieldDef[]> = {  'IPS:master:Material': [
    { key: 'industryCode', label: '行业统一编码', typeormConfig: v(64) },
    { key: 'manufacturer', label: '生产单位', typeormConfig: v(128) },
    { key: 'unit', label: '计量单位', typeormConfig: v(16) },
    { key: 'spec', label: '规格', typeormConfig: v(128) },
    { key: 'modelNo', label: '型号/图号', typeormConfig: v(64) },
    { key: 'tagCodes', label: '标签编码', typeormConfig: text() },
    { key: 'seriesId', label: '所属物料族', typeormConfig: uuid() },
    { key: 'enabled', label: '启用', typeormConfig: bool() },
  ],
  'IPS:bom:BomScheme': [
    { key: 'bomNo', label: 'BOM方案编码', typeormConfig: v(64) },
    { key: 'rootMaterialId', label: '适用主体物料', typeormConfig: uuid() },
  ],
  'IPS:bom:BomSchemeNode': [
    { key: 'nodeKind', label: '节点种类', typeormConfig: v(16) },
    { key: 'refBomSchemeId', label: '引用方案', typeormConfig: uuid() },
    { key: 'refBomNodeId', label: '引用节点', typeormConfig: uuid() },
    { key: 'unit', label: '用量单位', typeormConfig: v(16) },
    { key: 'sortOrder', label: '同级排序', typeormConfig: int() },
    { key: 'sourceManufacturer', label: '生产单位覆盖', typeormConfig: v(128) },
  ],
  'IPS:production:BomInstanceNode': [
    { key: 'occurrencePath', label: '出现路径', typeormConfig: v(256) },
    { key: 'refSchemeId', label: '来源方案', typeormConfig: uuid() },
    { key: 'depth', label: '展开深度', typeormConfig: int() },
    { key: 'unit', label: '单位', typeormConfig: v(16) },
  ],
  'IPS:process:ProcessOperationMaterial': [
    { key: 'unit', label: '单位', typeormConfig: v(16) },
  ],
};

/**
 * 已下线字段：从实体模型中移除（幂等）。
 * 物理列需一次性 DDL（脚本只打印，不执行）：
 *   ALTER TABLE bizdata_mat.<table> DROP COLUMN IF EXISTS "<field>";
 */
const REMOVED_FIELDS: Record<string, string[]> = {
  // 协作性改由物料标签 SRC_COLLAB 承载（2026-11-23 下线）
  'IPS:process:ProcessOperationMaterial': ['isCollaboration'],
};

/** 每个新实体的 4 个数据 API 服务 */
const SERVICE_OPS = [
  { slug: 'Find', label: '列表查询', operation: 'find' },
  { slug: 'Create', label: '创建', operation: 'create' },
  { slug: 'Update', label: '更新', operation: 'updateOne' },
  { slug: 'Delete', label: '删除', operation: 'deleteOne' },
] as const;

interface EadafEntityField {
  id?: string;
  fieldKey: string;
  columnInfo?: Record<string, unknown>;
  typeormConfig?: Record<string, unknown>;
  sortOrder?: number;
}

interface EadafEntity {
  id: string;
  code: string;
  label: string;
  version: number;
  isLocked?: boolean;
  tableName?: string;
  fields?: EadafEntityField[];
}

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const skipMaterialize = args.has('--skip-materialize');
const skipServices = args.has('--skip-services');

interface Envelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

async function request<T>(
  path: string,
  init: RequestInit & { token: string },
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${init.token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const raw = await res.text();
  let json: Envelope<T> | null = null;
  try {
    json = JSON.parse(raw) as Envelope<T>;
  } catch {
    // 非 JSON
  }
  if (!res.ok || (json && json.code != null && json.code !== 200 && json.code !== 201)) {
    throw new Error(
      `${init.method ?? 'GET'} ${path} 失败: HTTP ${res.status} ${json?.message ?? raw.slice(0, 300)}`,
    );
  }
  return (json?.data ?? ({} as T)) as T;
}

/**
 * 建模令牌：优先应用令牌（IPS 应用已具备 business-data / admin/api-services 权限，实测可读写发布），
 * 其次 EADAF_ADMIN_TOKEN，最后才走 admin 账号密码（平台开启登录验证码时会失败）。
 */
async function getAdminToken(): Promise<string> {
  if (process.env.EADAF_ADMIN_TOKEN) return process.env.EADAF_ADMIN_TOKEN;
  try {
    const res = await fetch(`${API}/api/v1/applications/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        application_id: config.eadaf.applicationId,
        app_secret: config.eadaf.appSecret,
      }),
    });
    const json = (await res.json()) as Envelope<{ token?: string }>;
    if (res.ok && json.data?.token) return json.data.token;
  } catch {
    // 回退到账号密码
  }
  const username = process.env.EADAF_ADMIN_USER ?? 'admin';
  const password = process.env.EADAF_ADMIN_PASSWORD ?? '123456';
  const res = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, dev: true }),
  });
  const json = (await res.json()) as Envelope<{ token?: string }>;
  if (!res.ok || !json.data?.token) {
    throw new Error(
      `平台登录失败（HTTP ${res.status} ${json.message ?? ''}）。可设置 EADAF_ADMIN_TOKEN，或确认应用令牌可用。`,
    );
  }
  return json.data.token;
}

async function listEntities(token: string, codePrefix: string): Promise<EadafEntity[]> {
  const data = await request<{ items?: EadafEntity[] }>(
    `/api/v1/business-data/entities?codePrefix=${encodeURIComponent(codePrefix)}&size=500`,
    { method: 'GET', token },
  );
  return data?.items ?? [];
}

async function getEntity(token: string, id: string): Promise<EadafEntity> {
  return request<EadafEntity>(`/api/v1/business-data/entities/${id}`, { method: 'GET', token });
}

async function createEntity(
  token: string,
  def: NewEntityDef,
): Promise<EadafEntity> {
  return request<EadafEntity>('/api/v1/business-data/entities', {
    method: 'POST',
    token,
    body: JSON.stringify({
      code: def.code,
      label: def.label,
      entityKind: 'er_table',
      tableName: def.tableName,
    }),
  });
}

async function saveFields(
  token: string,
  entityId: string,
  fields: EadafEntityField[],
): Promise<void> {
  await request(`/api/v1/business-data/entities/${entityId}/fields`, {
    method: 'PUT',
    token,
    body: JSON.stringify({
      fields: fields.map((f, index) => ({
        fieldKey: f.fieldKey,
        columnInfo: f.columnInfo ?? {},
        typeormConfig: f.typeormConfig ?? {},
        sortOrder: f.sortOrder ?? index,
      })),
    }),
  });
}

async function materialize(token: string, entityIds: string[]): Promise<void> {
  await request('/api/v1/business-data/materialization/execute', {
    method: 'POST',
    token,
    body: JSON.stringify({
      entityIds,
      targetSchema: TARGET_SCHEMA,
      connectionId: LOCAL_CONNECTION_ID,
      dryRun: false,
      createTargetIfMissing: false,
    }),
  });
}

interface EadafService {
  id: string;
  code: string;
  status: string;
  entityId?: string;
}

async function listServices(token: string, codePrefix: string): Promise<EadafService[]> {
  const data = await request<{ items?: EadafService[] }>(
    `/api/v1/admin/api-services?codePrefix=${encodeURIComponent(codePrefix)}&size=100`,
    { method: 'GET', token },
  );
  return data?.items ?? [];
}

function buildServicePayload(def: NewEntityDef, entity: EadafEntity, slug: string) {
  const table = `"${TARGET_SCHEMA}"."${def.tableName}"`;
  const op = SERVICE_OPS.find((o) => o.slug === slug)!;
  let script: string;
  if (op.operation === 'find') {
    script = `SELECT *\nFROM ${table}\nWHERE 1 = 1\nORDER BY id DESC`;
  } else if (op.operation === 'create') {
    script = `-- create 操作：Gateway 将基于请求体生成 INSERT\nSELECT *\nFROM ${table}\nWHERE 1 = 0`;
  } else if (op.operation === 'updateOne') {
    script = `UPDATE ${table}\nSET updated_at = NOW()\nWHERE id = :id\nRETURNING *`;
  } else {
    script = `DELETE FROM ${table}\nWHERE id = :id\nRETURNING id`;
  }
  return {
    code: `${def.code}${slug}`,
    name: `${def.label} - ${op.label}`,
    entityId: entity.id,
    connectionId: LOCAL_CONNECTION_ID,
    scriptMode: 'sql',
    definitionScript: script,
    enabledOperations: [op.operation],
    transportProtocols: ['http'],
  };
}

async function main(): Promise<void> {
  console.log(`EADAF: ${API}  模式: ${apply ? 'APPLY（写模型/建服务）' : 'DRY-RUN（只打印计划）'}`);
  const token = await getAdminToken();

  const ipsEntities = await listEntities(token, 'IPS');
  const byCode = new Map(ipsEntities.map((e) => [e.code, e]));

  const changedEntityIds: string[] = [];
  const plannedServices: Array<{ def: NewEntityDef; entity: EadafEntity }> = [];
  const removedFieldUpdates: Array<{ code: string; tableName: string; removed: string[] }> = [];

  // ── 1. 新实体 + 字段 ──
  for (const def of NEW_ENTITIES) {
    let entity = byCode.get(def.code);
    if (!entity) {
      console.log(`\n== 新建实体 ${def.code}（${def.label}，表 ${def.tableName}）`);
      if (apply) {
        entity = await createEntity(token, def);
        byCode.set(def.code, entity);
      } else {
        console.log('   [dry-run] 将 POST /business-data/entities');
        continue;
      }
    } else {
      console.log(`\n== 实体已存在 ${def.code}（version ${entity.version}）`);
    }
    if (entity.isLocked) throw new Error(`实体已锁定: ${def.code}`);

    const detail = await getEntity(token, entity.id);
    const existing = detail.fields ?? [];
    const existingKeys = new Set(existing.map((f) => f.fieldKey));
    const missing = def.fields.filter((f) => !existingKeys.has(f.key));

    console.log(`   现有 ${existing.length} 字段，缺 ${missing.length}`);
    for (const f of missing) console.log(`   + ${f.key}  ${JSON.stringify(f.typeormConfig)}  // ${f.label}`);

    if (missing.length > 0) {
      const next: EadafEntityField[] = [
        ...existing.map((f, i) => ({
          fieldKey: f.fieldKey,
          columnInfo: f.columnInfo ?? {},
          typeormConfig: (f.typeormConfig ?? {}) as unknown as Record<string, unknown>,
          sortOrder: f.sortOrder ?? i,
        })),
        ...missing.map((f, i) => ({
          fieldKey: f.key,
          columnInfo: { label: f.label },
          typeormConfig: f.typeormConfig as unknown as Record<string, unknown>,
          sortOrder: existing.length + i,
        })),
      ];
      if (apply) await saveFields(token, entity.id, next);
      changedEntityIds.push(entity.id);
    }
    plannedServices.push({ def, entity });
  }

  // ── 2. 既有实体扩字段 ──
  for (const code of [
    ...new Set([...Object.keys(EXTENSIONS), ...Object.keys(REMOVED_FIELDS)]),
  ]) {
    const defs = EXTENSIONS[code] ?? [];
    const removed = new Set(REMOVED_FIELDS[code] ?? []);
    const entity = byCode.get(code);
    if (!entity) throw new Error(`实体不存在: ${code}（EADAF 模型未初始化）`);
    if (entity.isLocked) throw new Error(`实体已锁定: ${code}`);
    const detail = await getEntity(token, entity.id);
    const existing = detail.fields ?? [];
    const existingKeys = new Set(existing.map((f) => f.fieldKey));
    const missing = defs.filter((f) => !existingKeys.has(f.key));

    const existingMapped: EadafEntityField[] = existing.map((f, i) => ({
      fieldKey: f.fieldKey,
      columnInfo: f.columnInfo ?? {},
      typeormConfig: (f.typeormConfig ?? {}) as Record<string, unknown>,
      sortOrder: f.sortOrder ?? i,
    }));
    const kept = existingMapped.filter((f) => !removed.has(f.fieldKey));
    const removedNow = existingMapped.filter((f) => removed.has(f.fieldKey)).map((f) => f.fieldKey);

    console.log(`\n== ${code}（version ${detail.version}，现有 ${existing.length} 字段）`);
    if (missing.length === 0 && removedNow.length === 0) {
      console.log('   已是最新，无需修改');
      continue;
    }
    for (const key of removedNow) console.log(`   - ${key}（从实体模型下线）`);
    for (const f of missing) console.log(`   + ${f.key}  ${JSON.stringify(f.typeormConfig)}  // ${f.label}`);
    const next: EadafEntityField[] = [
      ...kept,
      ...missing.map((f, i) => ({
        fieldKey: f.key,
        columnInfo: { label: f.label },
        typeormConfig: f.typeormConfig as unknown as Record<string, unknown>,
        sortOrder: kept.length + i,
      })),
    ];
    if (apply) await saveFields(token, entity.id, next);
    changedEntityIds.push(entity.id);
    removedFieldUpdates.push({ code, tableName: entity.tableName ?? '', removed: removedNow });
  }

  // ── 3. 物化 ──
  if (changedEntityIds.length > 0 && !skipMaterialize) {
    const ids = [...new Set(changedEntityIds)];
    console.log(`\n== 物化 ${ids.length} 个实体到 ${TARGET_SCHEMA} …`);
    if (apply) {
      await materialize(token, ids);
      console.log('   物化完成');
    } else {
      console.log('   [dry-run] 将 POST /business-data/materialization/execute');
    }
  } else if (changedEntityIds.length > 0) {
    console.log('\n== 已跳过物化（--skip-materialize）；物化前新字段不会出现在物理表');
  }

  // ── 3.5 已下线字段的物理列 DDL 提示（脚本不执行 DDL）──
  if (removedFieldUpdates.length > 0) {
    console.log('\n== 已下线字段：物理列需手工执行 DDL（物化只建表/加列，不会删列）');
    for (const item of removedFieldUpdates) {
      for (const field of item.removed) {
        console.log(
          `   ALTER TABLE "${TARGET_SCHEMA}"."${item.tableName}" DROP COLUMN IF EXISTS "${field}";  -- ${item.code}`,
        );
      }
    }
    console.log('   执行后：pnpm exec tsx src/scripts/sync-service-interfaces.ts --apply（清掉接口里的字段）');
  }

  // ── 4. 数据 API 服务 ──
  if (skipServices) {
    console.log('\n== 已跳过数据 API 服务（--skip-services）');
    return;
  }
  for (const { def, entity } of plannedServices) {
    const services = await listServices(token, def.code);
    const existingCodes = new Set(services.map((s) => s.code));
    console.log(`\n== ${def.code} 数据 API 服务（现有 ${services.length}）`);
    for (const op of SERVICE_OPS) {
      const code = `${def.code}${op.slug}`;
      if (existingCodes.has(code)) {
        console.log(`   = ${code} 已存在`);
        continue;
      }
      console.log(`   + ${code}（${op.operation}）`);
      if (!apply) continue;
      const created = await request<EadafService>('/api/v1/admin/api-services', {
        method: 'POST',
        token,
        body: JSON.stringify(buildServicePayload(def, entity, op.slug)),
      });
      if (created?.id) {
        await request(`/api/v1/admin/api-services/${created.id}/publish`, {
          method: 'POST',
          token,
          body: JSON.stringify({}),
        });
        console.log('     已发布');
      }
    }
  }

  if (!apply) {
    console.log('\nDRY-RUN 结束；加 --apply 才会写入。');
    return;
  }
  console.log('\n完成。下一步：pnpm exec tsx src/scripts/migrate-material-bom-model.ts');
}

main().catch((e: unknown) => {
  console.error(`\n失败: ${(e as Error).message}`);
  process.exit(1);
});
