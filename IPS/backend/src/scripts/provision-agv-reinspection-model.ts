/**
 * 线边库模型补齐：AGV 任务方向/载具字段 + 复检记录实体（幂等，默认 dry-run）。
 *
 * 背景（2026-12-17）：
 * - IPS/service/AgvTask 只有 taskNo/status/fromStation/toStation/workCardId，
 *   通用 AGV 弹窗的 action（进站/出站）和 carrier_info 无法落库；
 * - 委外返回后的“复检合格接收”没有复检记录模型可校验，只能让用户填一段备注。
 *   这里补一个 IPS/inspection/ReinspectionRecord（复检记录）实体，由收发站登记复检结果，
 *   复检合格接收动作校验当前委外单最近一条复检记录必须为 PASS。
 *
 * 用法（在 IPS/backend 下）：
 *   pnpm exec tsx src/scripts/provision-agv-reinspection-model.ts            # 只看计划
 *   pnpm exec tsx src/scripts/provision-agv-reinspection-model.ts --apply    # 写模型 + 物化 + 建服务 + 发布
 *   pnpm exec tsx src/scripts/provision-agv-reinspection-model.ts --apply --skip-materialize
 *   pnpm exec tsx src/scripts/provision-agv-reinspection-model.ts --apply --skip-services
 *
 * 鉴权：优先应用令牌（IPS 应用已具备 business-data / admin/api-services 权限），
 *       其次 EADAF_ADMIN_TOKEN，最后才走开发模式 admin 登录。
 */
import { config } from '../config/env.js';

const API = config.eadaf.apiBaseUrl;
const TARGET_SCHEMA = 'bizdata_mat';
const LOCAL_CONNECTION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface TypeormConfig {
  type: string;
  length?: number;
  nullable?: boolean;
}

interface FieldDef {
  key: string;
  label: string;
  typeormConfig: TypeormConfig;
  columnInfo?: Record<string, unknown>;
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
const ts = (): TypeormConfig => ({ type: 'timestamptz', nullable: true });

const BASE_FIELDS: FieldDef[] = [
  { key: 'bizNo', label: '业务编号', typeormConfig: v(128) },
  { key: 'name', label: '名称', typeormConfig: v(256) },
  { key: 'remark', label: '备注', typeormConfig: text() },
];

/** 复检结果复用检验结果枚举（PASS/FAIL/PENDING；业务只允许登记 PASS/FAIL） */
const REINSPECTION_RESULT_COLUMN: FieldDef = {
  key: 'result',
  label: '复检结果',
  typeormConfig: { type: 'varchar', nullable: false },
  columnInfo: {
    label: '复检结果',
    enumConfig: { enumCode: 'IPS:production:InspectionResult', isMultiple: false },
    extendType: 'adb-enum',
  },
};

interface NewEntityDef {
  code: string;
  label: string;
  tableName: string;
  fields: FieldDef[];
}

const NEW_ENTITIES: NewEntityDef[] = [
  {
    code: 'IPS:inspection:ReinspectionRecord',
    label: '复检记录',
    tableName: 'ips_inspection_reinspection_record',
    fields: [
      ...BASE_FIELDS,
      { key: 'workCardId', label: '来源工卡', typeormConfig: uuid() },
      { key: 'workCardPartId', label: '来源工卡零件', typeormConfig: uuid() },
      { key: 'outsourceOrderId', label: '委外单', typeormConfig: uuid() },
      { key: 'orderNo', label: '委外单号', typeormConfig: v(64) },
      { key: 'partCode', label: '零件编码', typeormConfig: v(64) },
      { key: 'partName', label: '零件名称', typeormConfig: v(128) },
      { key: 'quantity', label: '数量', typeormConfig: int() },
      REINSPECTION_RESULT_COLUMN,
      { key: 'inspector', label: '复检人', typeormConfig: v(128) },
      { key: 'inspectedAt', label: '复检时间', typeormConfig: ts() },
    ],
  },
];

/** 既有实体扩展字段（只增不改） */
const EXTENSIONS: Record<string, FieldDef[]> = {
  'IPS:service:AgvTask': [
    { key: 'action', label: '任务方向（in/out）', typeormConfig: v(16) },
    { key: 'carrierInfo', label: '载具/转运信息', typeormConfig: v(255) },
  ],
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

interface EadafService {
  id: string;
  code: string;
  status: string;
  entityId?: string;
}

interface Envelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const skipMaterialize = args.has('--skip-materialize');
const skipServices = args.has('--skip-services');

async function request<T>(path: string, init: RequestInit & { token: string }): Promise<T> {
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

async function getToken(): Promise<string> {
  if (process.env.EADAF_ADMIN_TOKEN) return process.env.EADAF_ADMIN_TOKEN;
  try {
    const res = await fetch(`${API}/api/v1/applications/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ application_id: config.eadaf.applicationId, app_secret: config.eadaf.appSecret }),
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
    throw new Error(`平台登录失败（HTTP ${res.status} ${json.message ?? ''}）`);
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

async function createEntity(token: string, def: NewEntityDef): Promise<EadafEntity> {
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

async function saveFields(token: string, entityId: string, fields: EadafEntityField[]): Promise<void> {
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

function mapExistingFields(fields: EadafEntityField[] | undefined): EadafEntityField[] {
  return (fields ?? []).map((f, index) => ({
    fieldKey: f.fieldKey,
    columnInfo: f.columnInfo ?? {},
    typeormConfig: f.typeormConfig ?? {},
    sortOrder: f.sortOrder ?? index,
  }));
}

function appendMissing(existing: EadafEntityField[], defs: FieldDef[]): EadafEntityField[] {
  const keys = new Set(existing.map((f) => f.fieldKey));
  const next = [...existing];
  let sort = existing.reduce((max, f) => Math.max(max, f.sortOrder ?? 0), -1) + 1;
  for (const def of defs) {
    if (keys.has(def.key)) continue;
    next.push({
      fieldKey: def.key,
      columnInfo: def.columnInfo ?? { label: def.label },
      typeormConfig: def.typeormConfig as unknown as Record<string, unknown>,
      sortOrder: sort++,
    });
  }
  return next;
}

async function main(): Promise<void> {
  console.log(`EADAF: ${API}  模式: ${apply ? 'APPLY（写模型/建服务）' : 'DRY-RUN（只打印计划）'}`);
  const token = await getToken();
  const ipsEntities = await listEntities(token, 'IPS');
  const byCode = new Map(ipsEntities.map((e) => [e.code, e]));

  const changedEntityIds: string[] = [];
  const newServices: Array<{ def: NewEntityDef; entity: EadafEntity }> = [];

  // ── 1. 新实体 ──
  for (const def of NEW_ENTITIES) {
    let entity = byCode.get(def.code);
    if (!entity) {
      console.log(`\n== 新建实体 ${def.code}（${def.label}，表 ${def.tableName}）`);
      if (!apply) {
        console.log('   [dry-run] 将 POST /business-data/entities 并保存字段');
        continue;
      }
      entity = await createEntity(token, def);
      byCode.set(def.code, entity);
    } else {
      console.log(`\n== 实体已存在 ${def.code}（version ${entity.version}）`);
    }
    if (entity.isLocked) throw new Error(`实体已锁定: ${def.code}`);
    const detail = await getEntity(token, entity.id);
    const existing = mapExistingFields(detail.fields);
    const next = appendMissing(existing, def.fields);
    const added = next.length - existing.length;
    console.log(`   现有 ${existing.length} 字段，缺 ${added}`);
    for (const f of next.slice(existing.length)) {
      console.log(`   + ${f.fieldKey}  ${JSON.stringify(f.typeormConfig)}  // ${String(f.columnInfo?.label ?? '')}`);
    }
    if (added > 0) {
      if (apply) await saveFields(token, entity.id, next);
      changedEntityIds.push(entity.id);
    }
    newServices.push({ def, entity });
  }

  // ── 2. 既有实体扩字段 ──
  for (const [code, defs] of Object.entries(EXTENSIONS)) {
    const entity = byCode.get(code);
    if (!entity) throw new Error(`实体不存在: ${code}`);
    if (entity.isLocked) throw new Error(`实体已锁定: ${code}`);
    const detail = await getEntity(token, entity.id);
    const existing = mapExistingFields(detail.fields);
    const next = appendMissing(existing, defs);
    const added = next.length - existing.length;
    console.log(`\n== ${code}（version ${detail.version}，现有 ${existing.length} 字段，缺 ${added}）`);
    for (const f of next.slice(existing.length)) {
      console.log(`   + ${f.fieldKey}  ${JSON.stringify(f.typeormConfig)}  // ${String(f.columnInfo?.label ?? '')}`);
    }
    if (added > 0) {
      if (apply) await saveFields(token, entity.id, next);
      changedEntityIds.push(entity.id);
    }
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
    console.log('\n== 已跳过物化（--skip-materialize）');
  }

  // ── 4. 新实体的数据 API 服务 ──
  if (skipServices) {
    console.log('\n== 已跳过数据 API 服务（--skip-services）');
    return;
  }
  for (const { def, entity } of newServices) {
    const services = await listServices(token, def.code);
    const existingCodes = new Set(services.map((s) => s.code));
    console.log(`\n== ${def.code} 数据 API 服务（现有 ${services.length}）`);
    for (const op of SERVICE_OPS) {
      const code = `${def.code}${op.slug}`;
      if (existingCodes.has(code)) {
        const svc = services.find((s) => s.code === code);
        if (svc && svc.status !== 'published' && apply) {
          console.log(`   = ${code} 已存在但未发布，重新发布`);
          await request(`/api/v1/admin/api-services/${svc.id}/publish`, {
            method: 'POST',
            token,
            body: JSON.stringify({}),
          });
        } else {
          console.log(`   = ${code} 已存在（${svc?.status ?? '未知状态'}）`);
        }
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
  console.log('\n完成。');
}

main().catch((e: unknown) => {
  console.error(`\n失败: ${(e as Error).message}`);
  process.exit(1);
});
