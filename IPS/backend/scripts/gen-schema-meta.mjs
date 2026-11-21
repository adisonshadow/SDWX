/**
 * 从 docs/apis.json 生成 IPS 实体字段约束（src/eadaf/schemaMeta.ts）。
 * 用途：CRUD 代理写入 EADAF 前做必填/枚举校验。
 * 用法：pnpm --filter @ips/backend run schema:meta
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const docsPath = path.resolve(here, '../../../docs/apis.json');
const outPath = path.resolve(here, '../src/eadaf/schemaMeta.ts');
const apis = JSON.parse(fs.readFileSync(docsPath, 'utf8'));

const entries = {};
for (const [route, methods] of Object.entries(apis.paths ?? {})) {
  const match = route.match(/^\/api\/v1\/data\/(.+?)Create$/);
  if (!match || !match[1].startsWith('IPS/')) continue;
  const bodySchema = methods.post?.requestBody?.content?.['application/json']?.schema?.properties?.body;
  if (!bodySchema) continue;
  const required = Array.isArray(bodySchema.required) ? bodySchema.required : [];
  const enums = {};
  const types = {};
  for (const [field, def] of Object.entries(bodySchema.properties ?? {})) {
    if (Array.isArray(def.enum)) enums[field] = def.enum;
    if (def.type) types[field] = def.type;
  }
  entries[match[1]] = { required, enums, types };
}

const out = `/**
 * 由 docs/apis.json 生成的实体字段约束（仅 IPS 域）。
 * 重新生成：pnpm --filter @ips/backend run schema:meta
 */
export interface EntitySchemaMeta {
  required: string[];
  enums: Record<string, string[]>;
  types: Record<string, string>;
}

export const ENTITY_SCHEMA_META: Record<string, EntitySchemaMeta> = ${JSON.stringify(entries, null, 2)} as const;
`;
fs.writeFileSync(outPath, out, 'utf8');
console.log(`schemaMeta.ts generated: ${Object.keys(entries).length} entities -> ${outPath}`);
