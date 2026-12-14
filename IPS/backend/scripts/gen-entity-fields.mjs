/**
 * 从 docs/apis.json 生成 IPS 实体已建模字段表（src/scripts/demo-fields.ts）。
 * 用途：seed 等脚本写入 EADAF 前剔除未建模字段（EADAF 拒未建模列）。
 * 用法：pnpm --filter @ips/backend run fields:meta
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const docsPath = path.resolve(here, '../../../docs/apis.json');
const outPath = path.resolve(here, '../src/scripts/demo-fields.ts');
const apis = JSON.parse(fs.readFileSync(docsPath, 'utf8'));

const fields = {};
for (const [route, methods] of Object.entries(apis.paths ?? {})) {
  const match = route.match(/^\/api\/v1\/data\/(.+?)Create$/);
  if (!match || !match[1].startsWith('IPS/')) continue;
  const bodySchema =
    methods.post?.requestBody?.content?.['application/json']?.schema?.properties?.body;
  if (!bodySchema) continue;
  fields[match[1]] = Object.keys(bodySchema.properties ?? {});
}

const keys = Object.keys(fields).sort((a, b) => a.localeCompare(b));
const lines = keys.map(
  (k) => `  '${k}': [${fields[k].map((f) => `'${f}'`).join(', ')}],`,
);

const out = `/**
 * EADAF IPS 实体的已建模字段（由 docs/apis.json 的 Create requestBody 生成）。
 *
 * seed 脚本在写入前据此剔除未建模字段，避免 EADAF 直接 400（拒绝未建模列）。
 * 生成：pnpm --filter @ips/backend run fields:meta
 */
export const ENTITY_FIELDS: Record<string, string[]> = {
${lines.join('\n')}
};
`;

fs.writeFileSync(outPath, out, 'utf8');
console.log(`demo-fields.ts generated: ${keys.length} entities -> ${outPath}`);
