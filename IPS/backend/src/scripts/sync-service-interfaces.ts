/**
 * 同步数据 API 服务的请求参数接口（requestParameterInterface）与实体字段（幂等，默认 dry-run）
 *
 * 背景：
 * EADAF 的调用参数校验（`operationParameterSchemas.js`）在服务带 `requestParameterInterface` 时
 * 以接口为准（`mergeInterfaceIntoZod` 用接口的 body 字段重建 zod 容器）。因此实体字段变更后
 * 如果不同步接口，必填/类型仍按旧接口校验——表现为「模型已改可空，写入仍报 required」。
 *
 * 本脚本按实体字段重建 Create/Update 两个服务的 body 接口：
 * - 只处理 `scriptMode=sql` 且接口含「实体字段」生成标记（或明确传入 --force）的服务；
 * - Find 服务不改（其接口描述的是查询参数，与实体写入无关）；
 * - 实体字段 `nullable !== false` → `?:`，否则必填；类型按 typeormConfig 映射。
 *
 * 用法（在 IPS/backend 下）：
 *   pnpm exec tsx src/scripts/sync-service-interfaces.ts                     # dry-run，全部 IPS 实体
 *   pnpm exec tsx src/scripts/sync-service-interfaces.ts --apply             # 写入
 *   pnpm exec tsx src/scripts/sync-service-interfaces.ts --entity IPS:process:ProcessOperationMaterial --apply
 *
 * 鉴权：应用令牌（IPS_APPLICATION_ID/IPS_APP_SECRET）即可调用 /business-data 与 /admin/api-services。
 */
import { config } from '../config/env.js';

const API = config.eadaf.apiBaseUrl;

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
  version: number;
  fields?: EadafField[];
}

interface EadafService {
  id: string;
  code: string;
  name: string;
  scriptMode?: string;
  requestParameterInterface?: string | null;
  enabledOperations?: string[];
  operations?: Array<{ operation?: string }>;
}

interface Envelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const force = args.has('--force');
const entityArgIndex = process.argv.indexOf('--entity');
const entityOnly = entityArgIndex > 0 ? process.argv[entityArgIndex + 1] : undefined;

async function appToken(): Promise<string> {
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
    throw new Error(`应用令牌获取失败：HTTP ${res.status} ${json.message ?? ''}`);
  }
  return json.data.token;
}

async function request<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: Envelope<T> | null = null;
  try {
    json = JSON.parse(text) as Envelope<T>;
  } catch {
    // 非 JSON
  }
  if (!res.ok || (json && json.code != null && json.code !== 200 && json.code !== 201)) {
    throw new Error(`${init.method ?? 'GET'} ${path} 失败: HTTP ${res.status} ${json?.message ?? text.slice(0, 300)}`);
  }
  return (json?.data ?? ({} as T)) as T;
}

/** 字段类型 → TS 类型（枚举字段用 getADBEnumByCode 别名，保留原生成风格） */
interface EnumAlias {
  alias: string;
  enumCode: string;
}

function enumAliasOf(field: EadafField): EnumAlias | null {
  const info = field.columnInfo ?? {};
  const enumConfig = (info.enumConfig ?? {}) as Record<string, unknown>;
  const enumCode = String(enumConfig.enumCode ?? '');
  if (!enumCode) return null;
  const alias = enumCode.split(':').pop() || 'EnumType';
  return { alias, enumCode };
}

function tsTypeOf(field: EadafField, aliases: Map<string, EnumAlias>): string {
  const cfg = field.typeormConfig ?? {};
  const type = String(cfg.type ?? 'varchar').toLowerCase();
  const alias = enumAliasOf(field);
  if (alias) {
    aliases.set(alias.alias, alias);
    return alias.alias;
  }
  if (type.includes('bool')) return 'boolean';
  if (['int', 'integer', 'bigint', 'smallint', 'numeric', 'decimal', 'float', 'double', 'real'].some((t) => type.includes(t))) {
    return 'number';
  }
  if (type.includes('json')) return 'Record<string, unknown>';
  return 'string';
}

/** 从既有接口里取字段的注释与类型（保留人工/历史生成风格） */
function parseExistingBodyLines(interfaceText: string): Map<string, { doc?: string; type?: string }> {
  const out = new Map<string, { doc?: string; type?: string }>();
  let pendingDoc: string | undefined;
  for (const raw of interfaceText.split(/\r?\n/)) {
    const line = raw.trim();
    const docMatch = line.match(/^\/\*\*\s*(.*?)\s*\*\/$/);
    if (docMatch) {
      pendingDoc = docMatch[1];
      continue;
    }
    const fieldMatch = line.match(/^(\w+)(\??):\s*(.+);$/);
    if (fieldMatch) {
      out.set(fieldMatch[1], { doc: pendingDoc, type: fieldMatch[3].trim() });
      pendingDoc = undefined;
    }
  }
  return out;
}

function buildBodyLines(
  entity: EadafEntity,
  existing: Map<string, { doc?: string; type?: string }>,
  aliases: Map<string, EnumAlias>,
  indent = '    ',
  omitFields: Set<string> = new Set(),
): string[] {
  const fields = (entity.fields ?? [])
    .filter((f) => f.fieldKey && f.fieldKey !== 'id' && !SYSTEM_MANAGED.has(f.fieldKey) && !omitFields.has(f.fieldKey))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const lines: string[] = [];
  for (const field of fields) {
    const cfg = field.typeormConfig ?? {};
    // 可空、或带库默认值的字段都可以省略（省略即用默认值）
    const optional = cfg.nullable !== false || cfg.default !== undefined;
    const known = existing.get(field.fieldKey);
    const label = String((field.columnInfo ?? {}).label ?? field.fieldKey);
    const doc = known?.doc ?? label;
    // 枚举字段统一用别名类型（即使历史接口被写成 string 也纠正回来）
    const type = enumAliasOf(field) ? tsTypeOf(field, aliases) : known?.type ?? tsTypeOf(field, aliases);
    lines.push(`${indent}/** ${doc} */`);
    lines.push(`${indent}${field.fieldKey}${optional ? '?' : ''}: ${type};`);
  }
  return lines;
}

/**
 * 更新接口中刻意省略的字段：nullable 引用需要「传 null 清空」，而平台接口解析器不支持 `| null`。
 * 省略后 body 容器为 passthrough：BFF 仍可写正常值，也可传 null 清空（EADAF 实体列可空）。
 * 目前：
 * - IPS:master:Material.seriesId（解除物料族归属）
 * - IPS:production:FactoryOrder.historyBookObjectId（移除/替换质量履历本文件）
 */
const OMIT_FROM_UPDATE: Record<string, Set<string>> = {
  'IPS:master:Material': new Set(['seriesId']),
  'IPS:production:FactoryOrder': new Set(['historyBookObjectId']),
};

function buildInterface(entity: EadafEntity, operation: 'create' | 'update' | 'delete', currentText = ''): string {
  const aliases = new Map<string, EnumAlias>();
  const existingBody = parseExistingBodyLines(currentText);
  const omit = operation === 'update' ? OMIT_FROM_UPDATE[entity.code] ?? new Set<string>() : new Set<string>();
  const bodyLines = operation === 'delete' ? [] : buildBodyLines(entity, existingBody, aliases, '    ', omit);
  const aliasLines = [...aliases.values()].map(
    (a) => `type ${a.alias} = getADBEnumByCode<"${a.enumCode}">;`,
  );
  const header = aliasLines.length ? `${aliasLines.join('\n')}\n\n` : '';

  if (operation === 'create') {
    return [
      `${header}interface RequestParams {`,
      '  /** 新建记录的请求体（实体字段） */',
      '  body: {',
      ...bodyLines,
      '  };',
      '}',
      '',
    ].join('\n');
  }
  if (operation === 'update') {
    return [
      `${header}interface RequestParams {`,
      '  /** 资源 ID */',
      '  id: string;',
      '  /** 更新字段的请求体 */',
      '  body?: {',
      ...bodyLines,
      '  };',
      '}',
      '',
    ].join('\n');
  }
  return ['interface RequestParams {', '  /** 资源 ID */', '  id: string;', '}', ''].join('\n');
}

function operationOfService(service: EadafService): 'create' | 'update' | 'delete' | null {
  if (service.code.endsWith('Create')) return 'create';
  if (service.code.endsWith('Update')) return 'update';
  if (service.code.endsWith('Delete')) return 'delete';
  return null;
}

/** 服务 code 去掉操作后缀后的实体 code（用于精确匹配，避免 codePrefix 软前缀串到兄弟实体） */
function entityCodeOfService(service: EadafService): string {
  return service.code.replace(/(Find|Create|Update|Delete)$/, '');
}

const GENERATED_MARKER = '实体字段';

async function listEntities(token: string, prefix: string): Promise<EadafEntity[]> {
  const data = await request<{ items?: EadafEntity[] }>(
    `/api/v1/business-data/entities?codePrefix=${encodeURIComponent(prefix)}&size=500`,
    token,
  );
  return data?.items ?? [];
}

async function listServices(token: string, codePrefix: string): Promise<EadafService[]> {
  const data = await request<{ items?: EadafService[] }>(
    `/api/v1/admin/api-services?codePrefix=${encodeURIComponent(codePrefix)}&size=100`,
    token,
  );
  return (data?.items ?? []).filter((s) => (s.scriptMode ?? 'sql') !== 'typescript');
}

/** 平台托管字段：不写进请求接口（由平台填） */
const SYSTEM_MANAGED = new Set(['created_at', 'updated_at', 'createdAt', 'updatedAt']);

/** 语义比较：字段集合与可选性一致即视为已同步（忽略顺序/注释/类型文本措辞） */
function semanticallyEqual(currentText: string, nextText: string): boolean {
  const cur = parseExistingBodyLines(currentText);
  const next = parseExistingBodyLines(nextText);
  const curKeys = [...cur.keys()].filter((k) => !SYSTEM_MANAGED.has(k)).sort();
  const nextKeys = [...next.keys()].filter((k) => !SYSTEM_MANAGED.has(k)).sort();
  if (curKeys.join(',') !== nextKeys.join(',')) return false;
  for (const key of nextKeys) {
    const curOptional = new RegExp(`\\b${key}\\?\\s*:`).test(currentText);
    const nextOptional = new RegExp(`\\b${key}\\?\\s*:`).test(nextText);
    if (curOptional !== nextOptional) return false;
  }
  return true;
}

async function main(): Promise<void> {
  console.log(`EADAF: ${API}  模式: ${apply ? 'APPLY（写服务接口）' : 'DRY-RUN（只打印差异）'}`);
  const token = await appToken();

  let entities = await listEntities(token, 'IPS');
  if (entityOnly) entities = entities.filter((e) => e.code === entityOnly);
  if (entities.length === 0) throw new Error(`没有匹配实体：${entityOnly ?? 'IPS'}`);

  let updated = 0;
  let skipped = 0;
  for (const entity of entities) {
    const services = await listServices(token, entity.code);
    for (const service of services) {
      // codePrefix 是软前缀（会串到兄弟实体），这里必须按实体 code 精确匹配
      if (entityCodeOfService(service) !== entity.code) continue;
      const operation = operationOfService(service);
      if (!operation) continue;
      const current = String(service.requestParameterInterface ?? '');
      const generated = current.includes(GENERATED_MARKER) || current.includes('新建记录的请求体') || current.includes('更新字段的请求体');
      if (!generated && !force) {
        skipped += 1;
        continue;
      }
      const next = buildInterface(entity, operation, current);
      if (next.trim() === current.trim() || semanticallyEqual(current, next)) {
        skipped += 1;
        continue;
      }
      console.log(`\n== ${service.code}（${service.name}）`);
      const removed = current
        .split('\n')
        .filter((line) => line.includes('?:') || line.includes(': '))
        .filter((line) => !next.includes(line.trim()))
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('interface') && !line.startsWith('}'));
      if (removed.length) console.log('   变化字段行（旧→新）:', removed.slice(0, 6).join(' | '));
      console.log('   + 重建 RequestParams（Create/Update body 与实体字段对齐）');
      updated += 1;
      if (apply) {
        await request(`/api/v1/admin/api-services/${service.id}`, token, {
          method: 'PATCH',
          body: JSON.stringify({ requestParameterInterface: next }),
        });
        // PATCH 会把服务置回 draft；必须重新发布，否则调用方 403「API 服务未发布」
        await request(`/api/v1/admin/api-services/${service.id}/publish`, token, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        console.log('     已保存并重新发布');
      }
    }
  }

  console.log(`\n完成：待更新/已更新 ${updated} 个服务，跳过 ${skipped} 个。`);
  if (!apply && updated > 0) console.log('加 --apply 才会写入。');
}

main().catch((e: unknown) => {
  console.error(`\n失败: ${(e as Error).message}`);
  process.exit(1);
});
