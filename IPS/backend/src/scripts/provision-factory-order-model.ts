/**
 * 工厂令号（FactoryOrder）扩展字段建模（幂等，默认 dry-run）
 *
 * 新增字段：
 * - source               来源：MES / PCS / MANUAL（手工创建）
 * - model                型号
 * - historyBookNo        履历本编号（旧版/外部系统同步兼容；页面「质量履历本」改为文件上传）
 * - historyBookObjectId  质量履历本文件（EADAF 对象存储 objectId）
 * - historyBookFileName  质量履历本文件名
 * - extInfo              扩展信息（可变 JSON 字符串，不同厂家字段不同）
 * - syncedAt             最近同步时间
 *
 * 用法（在 IPS/backend 下）：
 *   pnpm exec tsx src/scripts/provision-factory-order-model.ts            # 只看计划
 *   pnpm exec tsx src/scripts/provision-factory-order-model.ts --apply    # 写字段 + 物化
 * 之后依次执行：
 *   pnpm run model:sync-ifaces -- --entity IPS:production:FactoryOrder --apply
 *   重启 EADAF 后端；刷新 docs/apis.json；pnpm run schema:meta；pnpm run fields:meta
 */
import { config } from '../config/env.js';

const API = config.eadaf.apiBaseUrl;
const TARGET_SCHEMA = 'bizdata_mat';
const LOCAL_CONNECTION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENTITY_CODE = 'IPS:production:FactoryOrder';

interface EadafField {
  fieldKey: string;
  columnInfo?: Record<string, unknown>;
  typeormConfig?: Record<string, unknown>;
  sortOrder?: number;
}

interface EadafEntity {
  id: string;
  code: string;
  label: string;
  tableName?: string;
  fields?: EadafField[];
}

interface Envelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

const NEW_FIELDS: Array<{
  key: string;
  label: string;
  typeormConfig: Record<string, unknown>;
}> = [
  {
    key: 'source',
    label: '来源（MES/PCS/MANUAL）',
    typeormConfig: { type: 'varchar', length: 16, nullable: true },
  },
  {
    key: 'model',
    label: '型号',
    typeormConfig: { type: 'varchar', length: 128, nullable: true },
  },
  {
    key: 'historyBookNo',
    label: '履历本编号（旧版/同步兼容）',
    typeormConfig: { type: 'varchar', length: 128, nullable: true },
  },
  {
    key: 'historyBookObjectId',
    label: '质量履历本文件（对象存储 id）',
    typeormConfig: { type: 'varchar', length: 64, nullable: true },
  },
  {
    key: 'historyBookFileName',
    label: '质量履历本文件名',
    typeormConfig: { type: 'varchar', length: 255, nullable: true },
  },
  {
    key: 'extInfo',
    label: '扩展信息（JSON）',
    typeormConfig: { type: 'text', nullable: true },
  },
  {
    key: 'syncedAt',
    label: '最近同步时间',
    typeormConfig: { type: 'timestamptz', nullable: true },
  },
];

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');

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
  const res = await fetch(`${API}/api/v1/applications/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      application_id: config.eadaf.applicationId,
      app_secret: config.eadaf.appSecret,
    }),
  });
  const json = (await res.json()) as Envelope<{ token?: string }>;
  if (!res.ok || !json.data?.token) {
    throw new Error(`获取应用令牌失败: HTTP ${res.status} ${json?.message ?? ''}`);
  }
  return json.data.token;
}

async function main(): Promise<void> {
  console.log(`== 工厂令号字段扩展（${apply ? 'APPLY' : 'DRY-RUN'}）`);
  const token = await getToken();
  const list = await request<{ items?: EadafEntity[] }>(
    `/api/v1/business-data/entities?codePrefix=IPS:production&size=500`,
    { method: 'GET', token },
  );
  const entity = (list.items ?? []).find((e) => e.code === ENTITY_CODE);
  if (!entity) throw new Error(`未找到实体 ${ENTITY_CODE}`);
  const detail = await request<EadafEntity>(`/api/v1/business-data/entities/${entity.id}`, {
    method: 'GET',
    token,
  });
  const existing = detail.fields ?? [];
  const existingKeys = new Set(existing.map((f) => f.fieldKey));
  const missing = NEW_FIELDS.filter((f) => !existingKeys.has(f.key));

  console.log(`实体：${ENTITY_CODE}（${entity.id}，表 ${entity.tableName ?? '-'}）`);
  console.log(`已有字段：${existing.map((f) => f.fieldKey).join(', ')}`);
  if (!missing.length) {
    console.log('字段已全部存在，无需变更。');
    return;
  }
  console.log(`将新增字段：${missing.map((f) => `${f.key}(${f.label})`).join('、')}`);
  if (!apply) {
    console.log('\n加 --apply 才会写入并物化。');
    return;
  }

  let sort = existing.reduce((max, f) => Math.max(max, f.sortOrder ?? 0), 0);
  const nextFields: EadafField[] = [
    ...existing.map((f, index) => ({
      fieldKey: f.fieldKey,
      columnInfo: f.columnInfo ?? {},
      typeormConfig: f.typeormConfig ?? {},
      sortOrder: f.sortOrder ?? index,
    })),
    ...missing.map((f) => {
      sort += 1;
      return {
        fieldKey: f.key,
        columnInfo: { label: f.label },
        typeormConfig: f.typeormConfig,
        sortOrder: sort,
      };
    }),
  ];
  await request(`/api/v1/business-data/entities/${entity.id}/fields`, {
    method: 'PUT',
    token,
    body: JSON.stringify({ fields: nextFields }),
  });
  console.log('字段已保存，开始物化…');
  await request('/api/v1/business-data/materialization/execute', {
    method: 'POST',
    token,
    body: JSON.stringify({
      entityIds: [entity.id],
      targetSchema: TARGET_SCHEMA,
      connectionId: LOCAL_CONNECTION_ID,
      dryRun: false,
      createTargetIfMissing: false,
    }),
  });
  console.log('物化完成。下一步：model:sync-ifaces → 重启 EADAF → 刷新 apis.json → schema:meta / fields:meta。');
}

main().catch((e: unknown) => {
  console.error(`失败：${(e as Error).message}`);
  process.exit(1);
});
