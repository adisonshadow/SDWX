/**
 * 故检修理线「组织架构 + 角色 + 权限 + 演示账号」初始化（幂等）
 *
 * 目标（EADAF 平台）：
 * 1. 独立 Top 部门「故检修理线」，绑定平台应用 IPS；
 * 2. 下级组织单位：产线管理组、技术专家组、分拣班组、故检1班组、故检2班组、修理班组、收发班组；
 * 3. 角色（v0.5 §五 用户操作用例）：产品技术员、生产准备技术员、故检员、操作员、试验员、检验员、器材保管工、生产准备工；
 * 4. 权限矩阵（v0.5 §5.1 + IPS 单台计划 ips:wbs:write）并绑定到角色；
 * 5. 演示账号（参考奈丽生产部）：每个角色至少 1 个、覆盖 7 个组织单位，直接授予角色（不绑组织角色，避免多岗位班组继承串权）。
 *
 * 用法（IPS/backend，需本地 EADAF 管理台可用）：
 *   pnpm exec tsx src/scripts/setup-org-roles.ts              # 预览
 *   pnpm exec tsx src/scripts/setup-org-roles.ts --apply      # 写入（含演示账号，密码默认 123456，可用 IPS_DEMO_PASSWORD 覆盖）
 *   pnpm run org:setup -- --apply --no-users                  # 只建组织/角色/权限，不建演示账号
 *
 * 依赖环境：EADAF_API_BASE_URL、IPS_APPLICATION_ID；管理员账号 EADAF_ADMIN_USER/EADAF_ADMIN_PASSWORD（默认 admin/123456）
 * 或 EADAF_ADMIN_TOKEN。敏感值只从环境读取，不落盘。
 */
import {
  ORG_ROOT,
  ORG_UNITS,
  ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  DEMO_USERS,
  IPS_APP_CODE,
  IPS_APP_BUILTIN_PERMISSION_CODES,
} from '../lib/ipsOrgModel.js';
import { config } from '../config/env.js';

const BASE = config.eadaf.apiBaseUrl;
const APP_ID = config.eadaf.applicationId;
const APPLY = process.argv.includes('--apply');
const NO_USERS = process.argv.includes('--no-users');
const DEMO_PASSWORD = process.env.IPS_DEMO_PASSWORD ?? '123456';

type Json = Record<string, any>;
interface ApiResult {
  status: number;
  body: Json;
}

async function api(method: string, path: string, body?: unknown, token?: string): Promise<ApiResult> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Json = {};
  try {
    parsed = JSON.parse(text) as Json;
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  return { status: res.status, body: parsed };
}

function must(r: ApiResult, what: string): Json {
  if (r.status >= 400 || (r.body.code != null && r.body.code >= 400)) {
    throw new Error(`${what} 失败：HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  }
  return r.body;
}

async function adminToken(): Promise<string> {
  if (process.env.EADAF_ADMIN_TOKEN) return process.env.EADAF_ADMIN_TOKEN;
  const r = await api('POST', '/api/v1/auth/login', {
    username: process.env.EADAF_ADMIN_USER ?? 'admin',
    password: process.env.EADAF_ADMIN_PASSWORD ?? '123456',
    application_id: APP_ID || undefined,
    dev: true,
  });
  const token = r.body?.data?.token;
  if (!token) throw new Error(`EADAF 管理员登录失败：HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return token as string;
}

async function main(): Promise<void> {
  console.log(`== 故检修理线组织/角色初始化（${APPLY ? 'APPLY' : 'DRY-RUN'}）`);
  const token = await adminToken();
  const H = token;

  // 应用：优先环境里的 IPS application_id，其次按 code=IPS 查
  let ipsAppId = APP_ID;
  const apps = must(await api('GET', '/api/v1/applications?page=1&size=100', undefined, H), '查询应用列表');
  const appRows: Json[] = apps.data?.items ?? [];
  const ipsApp = appRows.find((a) => a.code === IPS_APP_CODE) ?? appRows.find((a) => a.application_id === APP_ID);
  if (!ipsApp?.application_id) throw new Error('未找到平台应用 IPS（请检查 IPS_APPLICATION_ID 或应用 code）');
  ipsAppId = String(ipsApp.application_id);
  console.log(`应用：${ipsApp.code} ${ipsApp.name}（${ipsAppId}）`);

  // ── 1. 组织 ──
  const treeRes = must(await api('GET', '/api/v1/departments/tree', undefined, H), '查询组织树');
  const flat: Json[] = [];
  const walk = (rows: Json[], parent: Json | null) => {
    for (const row of rows ?? []) {
      flat.push({ ...row, _parent: parent });
      walk(row.children ?? [], row);
    }
  };
  walk(treeRes.data?.items ?? [], null);
  let root = flat.find((d) => d.name === ORG_ROOT.name && !d.parent_id) ?? null;
  if (root && root._parent) throw new Error(`已存在同名但非 Top 级的组织：${ORG_ROOT.name}`);

  if (!root) {
    console.log(`+ 新建 Top 部门：${ORG_ROOT.name}（绑定应用 IPS）`);
    if (APPLY) {
      const created = must(
        await api(
          'POST',
          '/api/v1/departments',
          {
            name: ORG_ROOT.name,
            description: ORG_ROOT.description,
            application_ids: [ipsAppId],
            department_type: 'BUSINESS',
            status: 'ACTIVE',
          },
          H,
        ),
        '创建根组织',
      );
      root = created.data ?? null;
      if (!root?.department_id) throw new Error('创建根组织未返回 department_id');
    }
  } else {
    const needApp = !(root.application_ids ?? []).includes(ipsAppId);
    const needDesc = String(root.description ?? '') !== ORG_ROOT.description;
    if (needApp || needDesc) {
      console.log(`~ 更新 Top 部门：${ORG_ROOT.name}${needApp ? '（绑定应用 IPS）' : ''}${needDesc ? '（更新描述）' : ''}`);
      if (APPLY) {
        must(
          await api(
            'PUT',
            `/api/v1/departments/${root.department_id}`,
            { name: ORG_ROOT.name, description: ORG_ROOT.description, application_ids: [ipsAppId], status: 'ACTIVE' },
            H,
          ),
          '更新根组织',
        );
      }
    } else {
      console.log(`= Top 部门已存在：${ORG_ROOT.name}（${root.department_id}，已绑定 IPS）`);
    }
  }
  const rootId = root?.department_id as string | undefined;

  const orgIds = new Map<string, string | undefined>();
  orgIds.set('root', rootId);
  for (const unit of ORG_UNITS) {
    const existing = flat.find((d) => d.name === unit.name && d.parent_id && rootId && d.parent_id === rootId) ?? null;
    if (!existing) {
      console.log(`+ 新建组织单位：${unit.name}`);
      if (APPLY && rootId) {
        const created = must(
          await api(
            'POST',
            '/api/v1/departments',
            {
              name: unit.name,
              description: unit.description,
              parent_id: rootId,
              department_type: 'BUSINESS',
              status: 'ACTIVE',
            },
            H,
          ),
          `创建组织 ${unit.name}`,
        );
        orgIds.set(unit.key, created.data?.department_id);
      }
    } else {
      orgIds.set(unit.key, existing.department_id);
      if (String(existing.description ?? '') !== unit.description) {
        console.log(`~ 更新组织单位描述：${unit.name}`);
        if (APPLY) {
          must(
            await api(
              'PUT',
              `/api/v1/departments/${existing.department_id}`,
              { name: unit.name, description: unit.description, status: 'ACTIVE' },
              H,
            ),
            `更新组织 ${unit.name}`,
          );
        }
      } else {
        console.log(`= 组织单位已存在：${unit.name}（${existing.department_id}）`);
      }
    }
  }

  if (!APPLY) {
    console.log('\n（DRY-RUN）跳过角色/权限/账号写入；加 --apply 执行。');
    return;
  }

  // 刷新组织树（获取新建后的 id）
  const tree2 = must(await api('GET', '/api/v1/departments/tree', undefined, H), '查询组织树');
  const flat2: Json[] = [];
  const walk2 = (rows: Json[]) => {
    for (const row of rows ?? []) {
      flat2.push(row);
      walk2(row.children ?? []);
    }
  };
  walk2(tree2.data?.items ?? []);
  const root2 = flat2.find((d) => d.name === ORG_ROOT.name && !d.parent_id);
  if (!root2?.department_id) throw new Error('根组织创建后未找到，请检查 EADAF');
  for (const unit of ORG_UNITS) {
    const hit = flat2.find((d) => d.name === unit.name && d.parent_id === root2.department_id);
    if (hit) orgIds.set(unit.key, hit.department_id);
    if (!hit) throw new Error(`组织单位未找到：${unit.name}`);
  }

  // ── 2. 权限 ──
  const permRows: Json[] = (must(await api('GET', '/api/v1/permissions?page=1&size=200', undefined, H), '查询权限').data?.items ?? []);
  const permByCode = new Map(permRows.filter((p) => p.code).map((p) => [String(p.code), p]));
  for (const def of PERMISSIONS) {
    const hit = permByCode.get(def.code);
    if (!hit) {
      console.log(`+ 新建权限：${def.code}`);
      const created = must(
        await api(
          'POST',
          '/api/v1/permissions',
          { code: def.code, description: def.description, resource_type: def.resourceType, actions: def.actions },
          H,
        ),
        `创建权限 ${def.code}`,
      );
      const row = created.data ?? {};
      permByCode.set(def.code, { ...row, permission_id: row.permission_id ?? row.permissionId });
    } else {
      const sameDesc = String(hit.description ?? '') === def.description;
      const sameType = String(hit.resource_type ?? '') === def.resourceType;
      const sameActions = JSON.stringify([...(hit.actions ?? [])].sort()) === JSON.stringify([...def.actions].sort());
      if (!sameDesc || !sameType || !sameActions) {
        console.log(`~ 更新权限：${def.code}`);
        must(
          await api(
            'PUT',
            `/api/v1/permissions/${hit.permission_id}`,
            { description: def.description, resource_type: def.resourceType, actions: def.actions },
            H,
          ),
          `更新权限 ${def.code}`,
        );
      } else {
        console.log(`= 权限已存在：${def.code}`);
      }
    }
  }
  // 重新拉一次确保 id 完整
  const permRows2: Json[] = (must(await api('GET', '/api/v1/permissions?page=1&size=200', undefined, H), '查询权限').data?.items ?? []);
  const permIdByCode = new Map(permRows2.filter((p) => p.code).map((p) => [String(p.code), String(p.permission_id)]));
  for (const def of PERMISSIONS) {
    if (!permIdByCode.has(def.code)) throw new Error(`权限 ${def.code} 创建后未找到`);
  }

  // ── 3. 角色 ──
  const roleRows: Json[] = (must(await api('GET', '/api/v1/roles?page=1&size=200', undefined, H), '查询角色').data?.items ?? []);
  const roleByCode = new Map(roleRows.filter((r) => r.code).map((r) => [String(r.code), r]));
  for (const def of ROLES) {
    const hit = roleByCode.get(def.code);
    if (!hit) {
      console.log(`+ 新建角色：${def.name}（${def.code}）`);
      const created = must(
        await api('POST', '/api/v1/roles', { role_name: def.name, code: def.code, description: def.description }, H),
        `创建角色 ${def.code}`,
      );
      const row = created.data ?? {};
      roleByCode.set(def.code, { ...row, role_id: row.role_id ?? row.roleId });
    } else {
      const sameName = String(hit.role_name ?? '') === def.name;
      const sameDesc = String(hit.description ?? '') === def.description;
      if (!sameName || !sameDesc) {
        console.log(`~ 更新角色：${def.name}（${def.code}）`);
        must(
          await api('PUT', `/api/v1/roles/${hit.role_id}`, { role_name: def.name, description: def.description, status: 'ACTIVE' }, H),
          `更新角色 ${def.code}`,
        );
      } else {
        console.log(`= 角色已存在：${def.name}（${def.code}）`);
      }
    }
  }
  const roleRows2: Json[] = (must(await api('GET', '/api/v1/roles?page=1&size=200', undefined, H), '查询角色').data?.items ?? []);
  const roleIdByCode = new Map(roleRows2.filter((r) => r.code).map((r) => [String(r.code), String(r.role_id)]));
  for (const def of ROLES) if (!roleIdByCode.has(def.code)) throw new Error(`角色 ${def.code} 创建后未找到`);

  // ── 4. 角色-权限绑定（整组替换，保证幂等） ──
  for (const def of ROLES) {
    const roleId = roleIdByCode.get(def.code) as string;
    const desired = (ROLE_PERMISSIONS[def.code] ?? []).map((c) => permIdByCode.get(c) as string).filter(Boolean);
    const detail = must(await api('GET', `/api/v1/roles/${roleId}`, undefined, H), `读取角色 ${def.code}`);
    const current = (detail.data?.Permissions ?? []).map((p: Json) => String(p.permission_id)).sort();
    const target = [...desired].sort();
    if (JSON.stringify(current) !== JSON.stringify(target)) {
      console.log(`~ 绑定权限：${def.name} ← ${(ROLE_PERMISSIONS[def.code] ?? []).join(', ')}`);
      must(await api('POST', `/api/v1/roles/${roleId}/permissions`, { permission_ids: desired }, H), `绑定权限 ${def.code}`);
    } else {
      console.log(`= 角色权限已一致：${def.name}（${desired.length} 项）`);
    }
  }

  // ── 4.5 应用侧：绑定 8 个 IPS 角色 + 开通组织/用户内置 API 权限（供 /system/org 页面） ──
  {
    const detail = must(await api('GET', `/api/v1/applications/${ipsAppId}`, undefined, H), '读取 IPS 应用');
    const app = detail.data ?? {};
    const currentCodes: string[] = app.builtin_api_scope?.permissionCodes ?? [];
    const mergedCodes = [...new Set([...currentCodes, ...IPS_APP_BUILTIN_PERMISSION_CODES])];
    const currentRoleIds: string[] = app.role_ids ?? [];
    const ipsRoleIds = ROLES.map((r) => roleIdByCode.get(r.code) as string).filter(Boolean);
    const mergedRoleIds = [...new Set([...currentRoleIds, ...ipsRoleIds])];
    const needScope = IPS_APP_BUILTIN_PERMISSION_CODES.some((c) => !currentCodes.includes(c));
    const needRoles = ipsRoleIds.some((id) => !currentRoleIds.includes(id));
    if (needScope || needRoles) {
      console.log(
        `~ 更新 IPS 应用配置：${needScope ? '开通组织/用户/角色内置 API 权限' : ''}${needScope && needRoles ? '、' : ''}${needRoles ? '绑定 8 个 IPS 角色' : ''}`,
      );
      must(
        await api(
          'PUT',
          `/api/v1/applications/${ipsAppId}`,
          {
            builtin_api_scope: { ...(app.builtin_api_scope ?? {}), permissionCodes: mergedCodes },
            role_ids: mergedRoleIds,
          },
          H,
        ),
        '更新 IPS 应用（内置 API 权限/可绑定角色）',
      );
    } else {
      console.log('= IPS 应用已开通组织/用户内置 API 权限并绑定 8 个角色');
    }
  }

  // ── 5. 演示账号 ──
  if (!NO_USERS) {
    const users: Json[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const list = must(await api('GET', `/api/v1/users?page=${page}&size=100`, undefined, H), '查询用户');
      users.push(...(list.data?.items ?? []));
      if ((list.data?.items ?? []).length < 100) break;
    }
    const userByName = new Map(users.filter((u) => u.username).map((u) => [String(u.username), u]));
    for (const du of DEMO_USERS) {
      const deptId = orgIds.get(du.orgKey);
      const roleId = roleIdByCode.get(du.roleCode);
      if (!deptId || !roleId) throw new Error(`演示账号 ${du.username} 缺少组织或角色`);
      const existing = userByName.get(du.username);
      if (!existing) {
        console.log(`+ 新建演示账号：${du.username}（${du.name} / ${du.roleCode}）`);
        const created = await api(
          'POST',
          '/api/v1/users',
          {
            username: du.username,
            password: DEMO_PASSWORD,
            name: du.name,
            department_id: deptId,
            role_ids: [roleId],
            status: 'ACTIVE',
          },
          H,
        );
        if (created.status >= 400 || (created.body.code != null && created.body.code >= 400)) {
          throw new Error(`创建用户 ${du.username} 失败：${JSON.stringify(created.body).slice(0, 300)}`);
        }
        // EADAF 新建用户默认 must_change_password=true（首次登录前所有内置/业务 API 返回 403）；
        // 演示账号用于本地验证/演示，创建后清除该标记（正式账号建议保留或由用户首次登录改密）。
        const createdId = created.body.data?.user_id ?? created.body.data?.user?.user_id;
        if (createdId) {
          must(
            await api('PUT', `/api/v1/users/${createdId}`, { must_change_password: false }, H),
            `清除演示账号首次改密限制 ${du.username}`,
          );
        }
      } else {
        const uid = String(existing.user_id);
        if (String(existing.name ?? '') !== du.name || String(existing.department_id ?? '') !== deptId) {
          console.log(`~ 更新演示账号资料：${du.username}（${du.name}）`);
          must(await api('PUT', `/api/v1/users/${uid}`, { name: du.name, department_id: deptId }, H), `更新用户 ${du.username}`);
        }
        const haveRoles = new Set((existing.Roles ?? existing.roles ?? []).map((r: Json) => String(r.role_id)));
        if (haveRoles.size !== 1 || !haveRoles.has(roleId)) {
          console.log(`~ 调整演示账号角色：${du.username} → ${du.roleCode}`);
          must(await api('PUT', `/api/v1/users/${uid}/roles`, { role_ids: [roleId] }, H), `分配用户角色 ${du.username}`);
        } else {
          console.log(`= 演示账号已存在：${du.username}（${du.name} / ${du.roleCode}）`);
        }
        // 兜底：演示账号不保留首次改密限制（幂等；正式人员账号请勿使用本脚本重置）
        await api('PUT', `/api/v1/users/${uid}`, { must_change_password: false }, H);
      }
    }
  } else {
    console.log('（--no-users）跳过演示账号');
  }

  // ── 6. 汇总 ──
  console.log('\n===== 汇总 =====');
  const t = must(await api('GET', '/api/v1/departments/tree', undefined, H), '查询组织树');
  const rootNode = (t.data?.items ?? []).find((d: Json) => d.name === ORG_ROOT.name && !d.parent_id);
  const print = (n: Json, depth = 0) => {
    console.log(
      `${'  '.repeat(depth)}- ${n.name} [${n.department_id}]${(n.application_ids ?? []).length ? ` app=${(n.application_ids ?? []).map((id: string) => (id === ipsAppId ? 'IPS' : id)).join(',')}` : ''}`,
    );
    for (const c of n.children ?? []) print(c, depth + 1);
  };
  if (rootNode) print(rootNode);
  const rr: Json[] = (must(await api('GET', '/api/v1/roles?page=1&size=200', undefined, H), '查询角色').data?.items ?? []);
  console.log('\n角色与权限：');
  for (const def of ROLES) {
    const row = rr.find((x) => x.code === def.code);
    console.log(`- ${def.name}（${def.code}）→ ${(ROLE_PERMISSIONS[def.code] ?? []).join(', ')}${row?.role_id ? ` [${row.role_id}]` : ''}`);
  }
  if (!NO_USERS) {
    console.log(`\n演示账号（初始密码：${DEMO_PASSWORD === '123456' ? '123456' : '（IPS_DEMO_PASSWORD）'}）：`);
    const uu: Json[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const list = must(await api('GET', `/api/v1/users?page=${page}&size=100`, undefined, H), '查询用户');
      uu.push(...(list.data?.items ?? []));
      if ((list.data?.items ?? []).length < 100) break;
    }
    const deptName = new Map(flat2.map((d) => [String(d.department_id), String(d.name)]));
    for (const du of DEMO_USERS) {
      const row = uu.find((u) => u.username === du.username);
      if (!row) continue;
      console.log(`- ${du.username} | ${row.name} | ${deptName.get(String(row.department_id)) ?? row.department_id} | ${(row.Roles ?? row.roles ?? []).map((r: Json) => r.code ?? r.role_name).join(',')}`);
    }
  }
  console.log('\n完成。');
}

main().catch((e: unknown) => {
  console.error(`失败：${(e as Error).message}`);
  process.exit(1);
});
