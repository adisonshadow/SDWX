/**
 * 故检修理线组织 / 角色 / 权限 / 演示账号 / WBS 权限校验（只读，幂等）
 *
 * 用法（IPS/backend）：pnpm run org:verify
 * 依赖：org:setup --apply 已执行；EADAF、IPS BFF（6081）在线。
 */
import { config } from '../config/env.js';
import {
  ORG_ROOT,
  ORG_UNITS,
  ROLES,
  ROLE_PERMISSIONS,
  DEMO_USERS,
  IPS_APP_CODE,
} from '../lib/ipsOrgModel.js';

const BASE = config.eadaf.apiBaseUrl;
const APP_ID = config.eadaf.applicationId;
const API = 'http://127.0.0.1:6081/api/ips';
const DEMO_PASSWORD = process.env.IPS_DEMO_PASSWORD ?? '123456';

type Json = Record<string, any>;
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
};

async function api(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: Json = {};
  try {
    json = (await res.json()) as Json;
  } catch {
    json = {};
  }
  return { status: res.status, body: json };
}

async function adminToken(): Promise<string> {
  const r = await api('POST', '/api/v1/auth/login', {
    username: process.env.EADAF_ADMIN_USER ?? 'admin',
    password: process.env.EADAF_ADMIN_PASSWORD ?? '123456',
    application_id: APP_ID,
  });
  const token = r.body?.data?.token;
  if (!token) throw new Error(`管理员登录失败：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return token as string;
}

async function userToken(username: string): Promise<string | null> {
  const r = await api('POST', '/api/v1/auth/login', {
    username,
    password: DEMO_PASSWORD,
    application_id: APP_ID,
  });
  return (r.body?.data?.token as string | undefined) ?? null;
}

async function bff(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: Json = {};
  try {
    json = (await res.json()) as Json;
  } catch {
    json = {};
  }
  return { status: res.status, body: json };
}

async function main(): Promise<void> {
  console.log('== 故检修理线组织/角色/权限校验 ==');
  const admin = await adminToken();
  const H = admin;

  // 1) 应用与组织
  const apps = (await api('GET', '/api/v1/applications?page=1&size=100', undefined, H)).body?.data?.items ?? [];
  const ipsApp = apps.find((a: Json) => a.code === IPS_APP_CODE);
  check('平台应用 IPS 存在且启用', !!ipsApp && ipsApp.status === 'ACTIVE', ipsApp ? `${ipsApp.code} ${ipsApp.name}` : '未找到');

  const tree = (await api('GET', '/api/v1/departments/tree', undefined, H)).body?.data?.items ?? [];
  const root = tree.find((d: Json) => d.name === ORG_ROOT.name && !d.parent_id);
  check('Top 部门「故检修理线」为独立顶级组织', !!root && !root.parent_id, root ? `id=${root.department_id}` : '未找到');
  const boundAppIds: string[] = root?.application_ids ?? [];
  check(
    '根组织已绑定平台应用 IPS',
    boundAppIds.includes(String(ipsApp?.application_id ?? APP_ID)),
    `application_ids=${boundAppIds.map((id) => (id === ipsApp?.application_id ? 'IPS' : id)).join(',') || '无'}`,
  );
  const children: Json[] = root?.children ?? [];
  const childNames = children.map((c) => c.name);
  const missingUnits = ORG_UNITS.filter((u) => !childNames.includes(u.name)).map((u) => u.name);
  check(
    `下设 ${ORG_UNITS.length} 个组织单位齐全`,
    missingUnits.length === 0 && children.length === ORG_UNITS.length,
    missingUnits.length ? `缺少：${missingUnits.join(',')}；现有：${childNames.join(',')}` : childNames.join('、'),
  );
  const descOk = ORG_UNITS.every((u) => {
    const hit = children.find((c) => c.name === u.name);
    return hit && String(hit.description ?? '').length > 10;
  });
  check('各组织单位描述（职责/岗位/角色）已写入', descOk);
  check('下级组织未直接绑定应用（继承根组织 IPS 绑定）', children.every((c) => (c.application_ids ?? []).length === 0));
  check('下级组织未绑定组织级角色（角色按成员岗位授予，避免多岗位班组串权）', children.every((c) => (c.roles ?? []).length === 0));

  // 2) 角色与权限
  const roles = (await api('GET', '/api/v1/roles?page=1&size=200', undefined, H)).body?.data?.items ?? [];
  const roleByCode = new Map<string, Json>(roles.map((r: Json) => [String(r.code), r]));
  const missingRoles = ROLES.filter((r) => !roleByCode.has(r.code)).map((r) => r.code);
  check(
    `v0.5 §五 角色 ${ROLES.length} 个齐全`,
    missingRoles.length === 0,
    missingRoles.length ? `缺少：${missingRoles.join(',')}` : ROLES.map((r) => `${r.name}(${r.code})`).join('、'),
  );
  const permMismatch: string[] = [];
  for (const def of ROLES) {
    const row = roleByCode.get(def.code) as Json | undefined;
    if (!row?.role_id) continue;
    const detail = (await api('GET', `/api/v1/roles/${row.role_id}`, undefined, H)).body?.data ?? {};
    const have = new Set((detail.Permissions ?? []).map((p: Json) => String(p.code)));
    const want = new Set(ROLE_PERMISSIONS[def.code] ?? []);
    if (have.size !== want.size || [...want].some((c) => !have.has(c))) {
      permMismatch.push(`${def.code}:期望[${[...want].join(',')}]实际[${[...have].join(',')}]`);
    }
    if (String(detail.role_name ?? '') !== def.name) permMismatch.push(`${def.code}:名称不一致`);
  }
  check('角色-权限矩阵与 v0.5 §5.1/ipsOrgModel 一致', permMismatch.length === 0, permMismatch.slice(0, 3).join('；') || '全部一致');
  const productRole = roleByCode.get('ips:product-tech');
  const prepRole = roleByCode.get('ips:prep-tech');
  const operatorRole = roleByCode.get('ips:operator');
  check(
    '单台计划写权限 ips:wbs:write 仅授予产品技术员/生产准备技术员',
    !!productRole && !!prepRole && !!operatorRole && (ROLE_PERMISSIONS['ips:product-tech'] ?? []).includes('ips:wbs:write') &&
      (ROLE_PERMISSIONS['ips:prep-tech'] ?? []).includes('ips:wbs:write') &&
      !(ROLE_PERMISSIONS['ips:operator'] ?? []).includes('ips:wbs:write'),
  );
  check(
    '异常通知接收（ips:call:receive）授予产品技术员与操作员（组长，归属操作员角色）',
    (ROLE_PERMISSIONS['ips:product-tech'] ?? []).includes('ips:call:receive') &&
      (ROLE_PERMISSIONS['ips:operator'] ?? []).includes('ips:call:receive'),
  );

  // 3) 演示账号
  const users: Json[] = [];
  for (let page = 1; page <= 5; page += 1) {
    const list = (await api('GET', `/api/v1/users?page=${page}&size=100`, undefined, H)).body?.data?.items ?? [];
    users.push(...list);
    if (list.length < 100) break;
  }
  const userByName = new Map(users.map((u: Json) => [String(u.username), u]));
  const deptName = new Map<string, string>();
  const flat: Json[] = [];
  const walk = (rows: Json[]) => {
    for (const r of rows ?? []) {
      flat.push(r);
      walk(r.children ?? []);
    }
  };
  walk(tree);
  for (const d of flat) deptName.set(String(d.department_id), String(d.name));
  const expectedOrgNames = new Map(ORG_UNITS.map((u) => [u.key, u.name]));
  const userProblems: string[] = [];
  for (const du of DEMO_USERS) {
    const row = userByName.get(du.username);
    if (!row) {
      userProblems.push(`${du.username} 缺失`);
      continue;
    }
    const wantDept = expectedOrgNames.get(du.orgKey);
    const haveDept = deptName.get(String(row.department_id));
    const haveRoles = (row.Roles ?? row.roles ?? []).map((r: Json) => String(r.code));
    if (haveDept !== wantDept) userProblems.push(`${du.username} 组织=${haveDept}≠${wantDept}`);
    if (haveRoles.length !== 1 || haveRoles[0] !== du.roleCode) userProblems.push(`${du.username} 角色=${haveRoles.join(',')}≠${du.roleCode}`);
    if (row.status !== 'ACTIVE') userProblems.push(`${du.username} 状态=${row.status}`);
  }
  check(
    `演示账号 ${DEMO_USERS.length} 个（每角色至少 1 个、覆盖 7 个组织单位、直接授予角色）`,
    userProblems.length === 0,
    userProblems.slice(0, 4).join('；') ||
      DEMO_USERS.map((u) => `${u.username}→${expectedOrgNames.get(u.orgKey)}/${u.roleCode}`).join('、'),
  );

  // 4) 登录与 SSO 绑定（成员可登录 IPS；角色带入 auth/check）
  const repairToken = await userToken('ips_repair_op');
  const prepToken = await userToken('ips_prep_tech');
  check('演示账号可通过 SSO 登录 IPS（操作员/生产准备技术员）', !!repairToken && !!prepToken);
  const repairCheck = repairToken
    ? (await api('GET', `/api/v1/auth/check?app=${encodeURIComponent(APP_ID)}`, undefined, repairToken)).body?.data
    : null;
  check(
    '操作员（修理）登录后角色仅 ips:operator（未被组织/其他角色串权）',
    Array.isArray(repairCheck?.role_codes) && repairCheck.role_codes.length === 1 && repairCheck.role_codes[0] === 'ips:operator',
    `role_codes=${JSON.stringify(repairCheck?.role_codes ?? [])}`,
  );

  // 5) WBS 写权限：操作员 403；预准备技术员通过权限校验（非 403）
  if (repairToken && prepToken) {
    const orderData = (await api('GET', '/api/v1/data/IPS/production/WorkshopOrderFind?limit=1', undefined, H)).body?.data ?? {};
    const orderRows: Json[] = orderData.items ?? orderData.preview?.items ?? [];
    const orderId = orderRows[0]?.id;
    if (orderId) {
      const repairTree = await bff('GET', `/wbs/trees/${orderId}`, repairToken);
      const prepTree = await bff('GET', `/wbs/trees/${orderId}`, prepToken);
      const dummy = '00000000-0000-0000-0000-000000000000';
      const repairPlan = await bff('PATCH', `/wbs/nodes/${dummy}/plan`, repairToken, { plannedDate: '2030-01-01', plannedHalfDay: 'AM' });
      const repairPo = await bff('POST', '/wbs/nodes/postpone', repairToken, { nodeIds: [dummy], days: 1 });
      const prepPlan = await bff('PATCH', `/wbs/nodes/${dummy}/plan`, prepToken, { plannedDate: '2030-01-01', plannedHalfDay: 'AM' });
      const prepPo = await bff('POST', '/wbs/nodes/postpone', prepToken, { nodeIds: [dummy], days: 1 });
      check(
        'WBS 写权限：操作员 canWrite=false 且调整/顺延均 403',
        repairTree.body?.data?.canWrite === false && repairPlan.status === 403 && repairPo.status === 403,
        `canWrite=${repairTree.body?.data?.canWrite}；plan=${repairPlan.status}/${repairPlan.body?.message?.slice(0, 40)}；postpone=${repairPo.status}`,
      );
      check(
        'WBS 写权限：生产准备技术员/产品技术员 canWrite=true 且通过权限校验（非 403）',
        prepTree.body?.data?.canWrite === true && prepPlan.status !== 403 && prepPo.status !== 403,
        `canWrite=${prepTree.body?.data?.canWrite}；plan=${prepPlan.status}（应为 400/404 业务校验）；postpone=${prepPo.status}`,
      );
    } else {
      check('WBS 写权限校验（需要至少 1 个令号）', false, '未找到令号');
    }
  } else {
    check('WBS 写权限校验（需要演示账号登录）', false, '演示账号登录失败');
  }

  // 6) 系统管理 → 组织与用户（/system/org 页面 BFF 接口；需 ips:user:manage）
  {
    const appDetail = (await api('GET', `/api/v1/applications/${encodeURIComponent(APP_ID)}`, undefined, H)).body?.data ?? {};
    const needCodes = [
      'organization:department:tree',
      'organization:department:create',
      'organization:department:update',
      'user:account:list',
      'user:account:get',
      'user:account:create',
      'user:account:update',
      'user:account:assign_roles',
      'authorization:role:list',
    ];
    const haveCodes = new Set<string>(appDetail?.builtin_api_scope?.permissionCodes ?? []);
    const boundRoleIds = new Set<string>(appDetail?.role_ids ?? []);
    const ipsRoleIds = ROLES.map((r) => roleByCode.get(r.code)?.role_id).filter(Boolean) as string[];
    check(
      'IPS 应用已开通组织/用户/角色内置 API 权限',
      needCodes.every((c) => haveCodes.has(c)),
      needCodes.filter((c) => !haveCodes.has(c)).join(',') || '全部已开通',
    );
    check(
      'IPS 应用已绑定 8 个 IPS 业务角色（可分配角色范围）',
      ipsRoleIds.length === 8 && ipsRoleIds.every((id) => boundRoleIds.has(String(id))),
      `bound=${boundRoleIds.size}，ipsRoles=${ipsRoleIds.length}`,
    );
    if (prepToken && repairToken) {
      const prepTree = await bff('GET', '/system/departments/tree', prepToken);
      const prepUsers = await bff('GET', '/system/users', prepToken);
      const prepRoles = await bff('GET', '/system/roles', prepToken);
      const repairTree = await bff('GET', '/system/departments/tree', repairToken);
      const root = prepTree.body?.data?.items?.[0];
      const userNames: string[] = (prepUsers.body?.data?.items ?? []).map((u: Json) => String(u.username));
      check(
        '组织与用户接口：仅显示故检修理线及其 7 个下级组织，IPS 应用 8 角色可分配',
        prepTree.status === 200 &&
          root?.name === ORG_ROOT.name &&
          (root?.children ?? []).length === ORG_UNITS.length &&
          prepUsers.status === 200 &&
          userNames.includes('ips_prep_tech') &&
          !userNames.includes('test_operator') &&
          prepRoles.status === 200 &&
          (prepRoles.body?.data?.items ?? []).length === ROLES.length,
        `tree=${prepTree.status}/${root?.name}/${(root?.children ?? []).length} 个下级；users=${prepUsers.status}/${userNames.length} 个；roles=${prepRoles.status}/${(prepRoles.body?.data?.items ?? []).length} 个`,
      );
      check(
        '组织与用户接口：无 ips:user:manage 的操作员访问被拒（403）',
        repairTree.status === 403,
        `operator=${repairTree.status}/${repairTree.body?.message?.slice(0, 50)}`,
      );
    } else {
      check('组织与用户接口校验（需要演示账号登录）', false, '演示账号登录失败');
    }
  }

  console.log(`\n结果：${failed === 0 ? 'PASS（全部通过）' : `FAIL（${failed} 项未通过）`}`);
  if (failed > 0) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(`失败：${(e as Error).message}`);
  process.exit(1);
});
