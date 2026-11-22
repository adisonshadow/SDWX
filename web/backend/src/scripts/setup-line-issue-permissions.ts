/**
 * C6：在 EADAF 创建「串件申请 / 串件审批」两个权限（幂等，不分配角色）。
 *
 * 分配由管理员在 EADAF 控制台「权限管理」里勾给角色/用户；
 * platform 里 SUPER_ADMIN 角色在 BFF 侧直通，便于首次配置前演示。
 *
 * 用法（web/backend）：
 *   pnpm exec tsx src/scripts/setup-line-issue-permissions.ts          # 只检查
 *   pnpm exec tsx src/scripts/setup-line-issue-permissions.ts --apply  # 创建缺失项
 */
const BASE = (process.env.EADAF_API_BASE_URL ?? 'http://localhost:29526').replace(/\/$/, '');

interface PermissionRow {
  permission_id?: string;
  code?: string;
  resource_type?: string;
  actions?: string[];
}

const DEFS = [
  {
    code: 'line_issue:request',
    description: '串件申请（发起）：允许对本卡在库零件发起串件申请',
    resource_type: 'BUTTON',
    actions: ['create'],
  },
  {
    code: 'line_issue:approve',
    description: '串件审批（通过/驳回）：允许审批串件申请；审批通过后才可串件出库',
    resource_type: 'BUTTON',
    actions: ['update'],
  },
];

async function adminToken(): Promise<string> {
  if (process.env.EADAF_ADMIN_TOKEN) return process.env.EADAF_ADMIN_TOKEN;
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: process.env.EADAF_ADMIN_USER ?? 'admin',
      password: process.env.EADAF_ADMIN_PASSWORD ?? '123456',
      dev: true,
    }),
  });
  const json = (await res.json()) as { data?: { token?: string } };
  if (!res.ok || !json.data?.token) throw new Error('EADAF 管理员登录失败');
  return json.data.token;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const token = await adminToken();
  const listRes = await fetch(`${BASE}/api/v1/permissions?page=1&size=200`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const listJson = (await listRes.json()) as { data?: { items?: PermissionRow[] } };
  const existing = new Map((listJson.data?.items ?? []).filter((p) => p.code).map((p) => [p.code as string, p]));

  for (const def of DEFS) {
    const hit = existing.get(def.code);
    console.log(`\n${def.code}（${def.resource_type} / ${def.actions.join(',')}）`);
    if (hit) {
      console.log(`  已存在：${hit.permission_id}`);
      continue;
    }
    if (!apply) {
      console.log('  缺失（加 --apply 创建）');
      continue;
    }
    const res = await fetch(`${BASE}/api/v1/permissions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(def),
    });
    const json = (await res.json()) as { code?: number; message?: string; data?: { permission_id?: string } };
    if (!res.ok || json.code !== 200) throw new Error(`创建 ${def.code} 失败: ${json.message ?? res.status}`);
    console.log(`  已创建：${json.data?.permission_id}`);
  }

  console.log('\n下一步（需管理员在 EADAF 控制台操作）：');
  console.log('  1) 打开「权限管理」，把 line_issue:request 勾给发起人角色（如器材保管工/生产准备工）；');
  console.log('  2) 把 line_issue:approve 勾给审批人角色（如生产准备技术员/组长）；');
  console.log('  3) 两个权限不能互相替代；SUPER_ADMIN 在 BFF 侧直通，便于首次演示。');
}

main().catch((e: unknown) => {
  console.error(`失败: ${(e as Error).message}`);
  process.exit(1);
});
