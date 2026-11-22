/**
 * 扩展线边库相关 EADAF 实体字段（幂等；默认 dry-run）。
 *
 * 背景：线边库需要件级/单据级追溯，Model 中缺以下字段；本脚本按官方建模接口
 * （`PUT /api/v1/business-data/entities/:id/fields` 保存完整字段列表 →
 * `POST /api/v1/business-data/materialization/execute` 物化）补齐，不改任何已有字段。
 *
 * 鉴权：建模接口不接受应用令牌，必须平台用户令牌。二选一：
 *   - 环境变量 `EADAF_ADMIN_TOKEN`（已有用户令牌，最省事）
 *   - 环境变量 `EADAF_ADMIN_USER` / `EADAF_ADMIN_PASSWORD`（默认 admin/123456，
 *     仅 EADAF 开发模式可用；生产禁止使用默认口令）
 *
 * 用法（在 web/backend 下）：
 *   pnpm exec tsx src/scripts/extend-inventory-model.ts            # 只看差异
 *   pnpm exec tsx src/scripts/extend-inventory-model.ts --apply    # 写模型 + 物化
 *   pnpm exec tsx src/scripts/extend-inventory-model.ts --apply --skip-materialize
 *
 * 换新环境/重装 EADAF 后需要重新执行（同 docs/部署与联调手册.md §10）。
 */
import { config } from '../config/env.js';

const API = config.eadaf.apiBaseUrl;
const LOCAL_CONNECTION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TARGET_SCHEMA = 'bizdata_mat';

interface FieldDef {
  key: string;
  label: string;
  type: 'varchar' | 'uuid' | 'text' | 'int' | 'boolean' | 'timestamptz';
  length?: number;
}

/** 新增字段清单（只增不改；key 必须与业务代码一致） */
const EXTENSIONS: Record<string, FieldDef[]> = {
  'IPS:logistics:LineStockItem': [
    { key: 'barcode', label: '件条码', type: 'varchar', length: 128 },
    { key: 'sourceCardId', label: '来源工卡', type: 'uuid' },
    { key: 'sourcePartId', label: '来源工卡零件', type: 'uuid' },
    { key: 'status', label: '库存状态', type: 'varchar', length: 32 },
    { key: 'unit', label: '计量单位', type: 'varchar', length: 32 },
    { key: 'binCode', label: '货位', type: 'varchar', length: 64 },
  ],
  'IPS:logistics:InventoryTransaction': [
    { key: 'workCardId', label: '工卡', type: 'uuid' },
    { key: 'workCardPartId', label: '工卡零件', type: 'uuid' },
    { key: 'stockItemId', label: '库存明细', type: 'uuid' },
    { key: 'sourceDocType', label: '来源单据类型', type: 'varchar', length: 32 },
    { key: 'sourceDocNo', label: '来源单据号', type: 'varchar', length: 64 },
    { key: 'targetStockId', label: '目标线边库', type: 'uuid' },
    { key: 'reason', label: '业务动作', type: 'varchar', length: 32 },
    { key: 'operatorId', label: '经办人ID', type: 'varchar', length: 64 },
    { key: 'relatedBarcode', label: '相关条码', type: 'varchar', length: 128 },
  ],
  'IPS:production:WorkCardPart': [
    { key: 'logisticsStatus', label: '收发状态', type: 'varchar', length: 32 },
    { key: 'stockItemId', label: '当前库存明细', type: 'uuid' },
    { key: 'model', label: '零件型号', type: 'varchar', length: 64 },
  ],
  // C9：大件判定沿用 Material.nodeType=PART_LARGE；货位默认值放物料主数据（IPS 物料）
  'IPS:master:Material': [
    { key: 'binCode', label: '默认货位', type: 'varchar', length: 64 },
  ],
  // 安灯：呼叫类型对应的灯色（red / yellow），替代原来的声音配置
  'IPS:service:CallType': [
    { key: 'lightColor', label: '安灯颜色', type: 'varchar', length: 16 },
  ],
};

interface EadafEntityField {
  id: string;
  fieldKey: string;
  columnInfo?: Record<string, unknown>;
  typeormConfig?: Record<string, unknown>;
  sortOrder?: number;
}

interface EadafEntity {
  id: string;
  code: string;
  version: number;
  isLocked?: boolean;
  fields?: EadafEntityField[];
}

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const skipMaterialize = args.has('--skip-materialize');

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
  const text = await res.text();
  let json: { code?: number; message?: string; data?: unknown } | null = null;
  try {
    json = JSON.parse(text) as { code?: number; message?: string; data?: unknown };
  } catch {
    // 非 JSON 响应
  }
  if (!res.ok || (json && json.code != null && json.code !== 200)) {
    throw new Error(`${init.method ?? 'GET'} ${path} 失败: HTTP ${res.status} ${json?.message ?? text.slice(0, 300)}`);
  }
  return json?.data as T;
}

async function getAdminToken(): Promise<string> {
  if (process.env.EADAF_ADMIN_TOKEN) return process.env.EADAF_ADMIN_TOKEN;
  const username = process.env.EADAF_ADMIN_USER ?? 'admin';
  const password = process.env.EADAF_ADMIN_PASSWORD ?? '123456';
  const res = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, dev: true }),
  });
  const json = (await res.json()) as { code?: number; message?: string; data?: { token?: string } };
  if (!res.ok || !json.data?.token) {
    throw new Error(
      `平台登录失败（HTTP ${res.status} ${json.message ?? ''}）。请设置 EADAF_ADMIN_TOKEN，或确认 EADAF 为开发模式且账号口令正确。`,
    );
  }
  return json.data.token;
}

function typeormConfigOf(def: FieldDef): Record<string, unknown> {
  if (def.type === 'varchar') return { type: 'varchar', length: def.length ?? 64, nullable: true };
  return { type: def.type, nullable: true };
}

async function listEntities(token: string, codePrefix: string): Promise<EadafEntity[]> {
  const data = await request<{ items?: EadafEntity[]; total?: number }>(
    `/api/v1/business-data/entities?codePrefix=${encodeURIComponent(codePrefix)}&size=200`,
    { method: 'GET', token },
  );
  return data?.items ?? [];
}

async function saveFields(token: string, entity: EadafEntity, fields: EadafEntityField[]): Promise<EadafEntity> {
  return request<EadafEntity>(`/api/v1/business-data/entities/${entity.id}/fields`, {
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

async function main(): Promise<void> {
  console.log(`EADAF: ${API}  模式: ${apply ? 'APPLY（写模型）' : 'DRY-RUN（只打印差异）'}`);
  const token = await getAdminToken();

  const changed: Array<{ entity: EadafEntity; added: FieldDef[]; fields: EadafEntityField[] }> = [];

  for (const [code, defs] of Object.entries(EXTENSIONS)) {
    const prefix = code.split(':').slice(0, 2).join(':');
    const entities = await listEntities(token, prefix);
    const entity = entities.find((e) => e.code === code);
    if (!entity) {
      throw new Error(`实体不存在: ${code}（EADAF 模型未初始化）`);
    }
    if (entity.isLocked) {
      throw new Error(`实体已锁定，无法改字段: ${code}`);
    }
    const existing = new Set((entity.fields ?? []).map((f) => f.fieldKey));
    const added = defs.filter((d) => !existing.has(d.key));
    const fields: EadafEntityField[] = (entity.fields ?? []).map((f) => ({
      ...f,
      typeormConfig: f.typeormConfig ?? {},
      columnInfo: f.columnInfo ?? {},
    }));
    let nextSort = fields.reduce((max, f) => Math.max(max, f.sortOrder ?? 0), -1) + 1;
    for (const def of added) {
      fields.push({
        id: '',
        fieldKey: def.key,
        columnInfo: { label: def.label },
        typeormConfig: typeormConfigOf(def),
        sortOrder: nextSort++,
      });
    }
    console.log(`\n== ${code}（版本 ${entity.version}，现有 ${existing.size} 字段）`);
    if (added.length === 0) {
      console.log('   已是最新，无需修改');
      continue;
    }
    for (const def of added) {
      console.log(`   + ${def.key}  ${JSON.stringify(typeormConfigOf(def))}  // ${def.label}`);
    }
    changed.push({ entity, added, fields });
    if (apply) {
      const saved = await saveFields(token, entity, fields);
      console.log(`   已保存，版本 → ${saved?.version ?? '(未知)'}`);
    }
  }

  if (changed.length === 0) {
    console.log('\n没有字段变更，结束。');
    return;
  }
  if (!apply) {
    console.log('\nDRY-RUN 结束；加 --apply 才会写入并物化。');
    return;
  }
  if (skipMaterialize) {
    console.log('\n已跳过物化（--skip-materialize）；物化前新字段写不进数据库。');
    return;
  }
  const ids = changed.map((c) => c.entity.id);
  console.log(`\n物化 ${ids.length} 个实体到 ${TARGET_SCHEMA} …`);
  await materialize(token, ids);
  console.log('物化完成。');
  console.log('\n下一步：验证读写出新字段（pnpm exec tsx src/scripts/verify-inventory-model.ts）。');
}

main().catch((e: unknown) => {
  console.error(`\n失败: ${(e as Error).message}`);
  process.exit(1);
});
