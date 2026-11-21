/** 历史脏数据清洗：枚举大小写/非法值归一 + 预警去重。默认 dry-run，--fix 才写回。 */
import { eadafClient } from '../eadaf/EADAFClient.js';
import { ENTITY_SCHEMA_META } from '../eadaf/schemaMeta.js';

const FIX = process.argv.includes('--fix');
const report: Array<{ entity: string; id?: string; field: string; from: unknown; to?: unknown; action: string }> = [];

const normalize = (value: string): string =>
  value
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toUpperCase();

const SPECIAL: Record<string, string> = {
  QUALIFIED: 'PASS',
  UNQUALIFIED: 'FAIL',
  PASS: 'PASS',
  FAIL: 'FAIL',
  PENDING: 'PENDING',
  MEDIUM: 'HIGH',
  LOW: 'LOW',
  NORMAL: 'NORMAL',
  ASSEMBLY: 'ASSEMBLY',
  PART: 'PART',
  DRAFT: 'DRAFT',
  RELEASED: 'PUBLISHED',
  PUBLISHED: 'PUBLISHED',
  OVERHAUL: 'OVERHAUL',
  ROUTINE: 'ROUTINE',
  NON_ROUTINE: 'NON_ROUTINE',
};

/** 只处理有枚举约束的 IPS 实体；create 专用 route 去掉 Create 后缀 */
const ENTITIES = [
  'IPS/production/WorkCard',
  'IPS/production/WorkshopOrder',
  'IPS/process/BopScheme',
  'IPS/process/ProcessOperation',
  'IPS/process/ProcessStep',
  'IPS/craft/ProcessTemplate',
  'IPS/craft/WorkCardTemplate',
  'IPS/master/Material',
  'IPS/monitor/AlertRecord',
  'IPS/inspection/InspectionRecord',
  'IPS/inspection/InspectionItem',
  'IPS/production/WorkCardOutsourcing',
  'IPS/logistics/TrayTemplate',
  'IPS/service/NotificationLog',
  'IPS/wbs/WbsNode',
];

for (const routePath of ENTITIES) {
  const meta = ENTITY_SCHEMA_META[routePath];
  if (!meta || Object.keys(meta.enums).length === 0) continue;
  const res = await eadafClient.findAll<Record<string, unknown>>(routePath);
  for (const row of res.items) {
    const updates: Record<string, unknown> = {};
    for (const [field, allowed] of Object.entries(meta.enums)) {
      const raw = row[field];
      if (raw === undefined || raw === null || raw === '') continue;
      if (allowed.map(String).includes(String(raw))) continue;
      const normalized = normalize(String(raw));
      const target = allowed.map(String).find((x) => normalize(x) === normalized) ?? SPECIAL[normalized];
      if (target && allowed.map(String).includes(target)) {
        updates[field] = target;
        report.push({ entity: routePath, id: String(row.id ?? ''), field, from: raw, to: target, action: 'normalize' });
      } else {
        report.push({ entity: routePath, id: String(row.id ?? ''), field, from: raw, action: 'manual' });
      }
    }
    if (Object.keys(updates).length > 0 && FIX && row.id) {
      await eadafClient.update(routePath, String(row.id), updates);
    }
  }
}

// 预警去重：同一 alertNo 保留最新一条，其余标记已解决（不删除）
const alerts = await eadafClient.findAll<Record<string, unknown>>('IPS/monitor/AlertRecord');
const byNo = new Map<string, Array<Record<string, unknown>>>();
for (const row of alerts.items) {
  const key = String(row.alertNo ?? row.id ?? '');
  if (!key) continue;
  const list = byNo.get(key) ?? [];
  list.push(row);
  byNo.set(key, list);
}
for (const [key, list] of byNo) {
  if (list.length < 2) continue;
  list.sort((a, b) => String(b.createdAt ?? b.created_at ?? '').localeCompare(String(a.createdAt ?? a.created_at ?? '')));
  for (const stale of list.slice(1)) {
    if (stale.id) {
      report.push({ entity: 'IPS/monitor/AlertRecord', id: String(stale.id), field: 'duplicate', from: key, action: FIX ? 'resolved' : 'resolve' });
      if (FIX) await eadafClient.update('IPS/monitor/AlertRecord', String(stale.id), { isResolved: true });
    }
  }
}

const summary: Record<string, number> = {};
for (const item of report) {
  const key = `${item.entity}|${item.field}|${item.action}`;
  summary[key] = (summary[key] ?? 0) + 1;
}
console.log(
  JSON.stringify(
    {
      mode: FIX ? 'fix' : 'dry-run',
      total: report.length,
      summary,
      ...(process.argv.includes('--verbose') ? { report } : {}),
    },
    null,
    1,
  ),
);
