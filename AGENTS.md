# SDWX 仓库协作说明

航空 MRO 故检修理线：`IPS/`（管理端 BFF:6081 + 前端:6082）、`web/`（工位 BFF:5180 + 前端:5181）、`app-workstation-client/`、`app-notification-reciver/`、`measurement-exe/`、`docs/`。数据底座是 EADAF 低代码平台（API:29526/29527，管理台:29527），BFF 不持有数据库。

改动前先看 `docs/README.md`：现行方案、缺陷台账、部署手册都在 `docs/`；EADAF 实体/字段约定见 `docs/EADAF数据结构设计-IPS.md`。

---

## 一、用 IPS 应用身份调用 EADAF（默认做法）

需要读写 EADAF 模型或业务数据时，**用 IPS 应用令牌**，不要用 admin 账号密码登录（平台开了登录验证码会返回 `202 需要验证码`）。

### 1. 凭据位置

| 用途 | 文件 | 变量 |
| --- | --- | --- |
| IPS 管理端（主用） | `IPS/backend/.env.local`（密钥）+ `.env.development`（默认值） | `IPS_APPLICATION_ID`、`IPS_APP_SECRET`、`EADAF_API_BASE_URL` |
| 工位端（数据范围含 IPS 域） | `web/backend/.env.local` + `.env.development` | `FMMS_APPLICATION_ID`、`FMMS_APP_SECRET` |
| 平台用户令牌（可选兜底） | 环境变量 | `EADAF_ADMIN_TOKEN` |

敏感值只放 `.env.local`，不要写进代码、日志或 URL。

### 2. 换令牌

```http
POST {EADAF_API_BASE_URL}/api/v1/applications/token
Content-Type: application/json

{ "application_id": "<IPS_APPLICATION_ID>", "app_secret": "<IPS_APP_SECRET>" }
```

成功返回 `data.token`（JWT，默认 24h）与 `data.expires_in`。之后所有请求带 `Authorization: Bearer <token>`；遇 401 重新换一次并去重并发。

PowerShell（在 `IPS/backend` 下执行，自动读 `.env.development` + `.env.local`；两个文件都是 UTF-8，**必须带 `-Encoding UTF8`**，否则 PowerShell 5.1 会按 ANSI 解码、密钥读成空）：

```powershell
$envMap = @{}
Get-Content .env.development, .env.local -Encoding UTF8 | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$') { $envMap[$Matches[1]] = $Matches[2].Trim() }
}
$base = $envMap['EADAF_API_BASE_URL']
$body = @{ application_id = $envMap['IPS_APPLICATION_ID']; app_secret = $envMap['IPS_APP_SECRET'] } | ConvertTo-Json
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/v1/applications/token" -ContentType 'application/json' -Body $body).data.token
Invoke-RestMethod -Uri "$base/api/v1/data/IPS/master/MaterialFind?limit=2" -Headers @{ Authorization = "Bearer $token" }
```

Node / tsx（仓库内脚本的常规写法）：

```ts
import { eadafClient } from './src/eadaf/EADAFClient.js';
const res = await eadafClient.find('IPS/master/Material', { limit: 2 }); // 自动带令牌、401 重试
```

### 3. 确认权限是否够（两条探针）

返回 200 即 IPS 应用具备对应内置 API 权限，**不需要再配内置 API 白名单**：

```powershell
Invoke-RestMethod "$base/api/v1/business-data/entities?codePrefix=IPS&size=5" -Headers @{ Authorization = "Bearer $token" }
Invoke-RestMethod "$base/api/v1/admin/api-services?codePrefix=IPS&size=5" -Headers @{ Authorization = "Bearer $token" }
```

若 401/403：确认 `IPS_APP_SECRET` 正确、应用未被禁用；确认请求的是 `EADAF_API_BASE_URL`（本机 `http://localhost:29527`，Vite 代理到 `29526`）。

---

## 二、可用内置 API（IPS 应用实测可读、可写、可发布）

| 用途 | 方法与路径 |
| --- | --- |
| 实体列表/详情 | `GET /api/v1/business-data/entities?codePrefix=IPS&size=500`、`GET /api/v1/business-data/entities/:id` |
| 建实体 | `POST /api/v1/business-data/entities`，body `{ code, label, entityKind: "er_table", tableName? }` |
| 改字段（**传完整字段列表**） | `PUT /api/v1/business-data/entities/:id/fields`，body `{ fields: [{ fieldKey, columnInfo, typeormConfig, sortOrder }] }` |
| 物化（建表/加列） | `POST /api/v1/business-data/materialization/execute`，body `{ entityIds, targetSchema: "bizdata_mat", connectionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", dryRun: false, createTargetIfMissing: false }` |
| 数据 API 服务 | `GET /api/v1/admin/api-services?codePrefix=IPS`、`PATCH /:id`、`POST /:id/publish` |
| 业务数据 CRUD | `GET/POST /api/v1/data/{routePath}Find|Create`、`PATCH .../Update/:id`、`DELETE .../Delete/:id` |
| 应用契约快照 | `GET /api/v1/applications-public/IPS/apis.json`（更新后同步到 `docs/apis.json`） |

建模现成脚本（都在 `IPS/backend`）：

```powershell
pnpm run model:provision      # 实体/字段/服务（默认 dry-run，--apply 写入）
pnpm run model:sync-ifaces    # 重建服务 requestParameterInterface 并自动重新发布
pnpm run migrate:material-bom # 历史数据迁移（默认 dry-run）
pnpm run schema:meta          # 由 docs/apis.json 重生成 BFF 写入校验
pnpm run fields:meta          # 由 docs/apis.json 重生成 seed 字段白名单
```

---

## 三、必须知道的平台约束

1. **写入校验有三层**，改模型要一起对齐：① EADAF 实体模型（PUT fields）→ 物化 → 重启后端；② **服务级 `requestParameterInterface`**（平台以它为准重建 zod，加字段/改可空不会自动更新；`PATCH` 服务会置回 `draft`，**必须紧跟 publish**，否则调用方 403「API 服务未发布」）；③ BFF `schemaMeta.ts`。
2. **Find 只支持等值过滤**（`filter` 对象 / 顶层字段），无 LIKE/IN/聚合；`limit ≤ 100`、用 `skip` 翻页（`page` 参数别用）。关键字/多值检索在 BFF 内存里做。
3. **`null` 会被网关拒绝**：写 EADAF 前剔除 null（仓库统一用 `omitNullish`）；要清空字符串传 `''`，uuid/数字不传即不改。
4. **物化只建表/加列**，不改已有列属性、不删列。历史列改可空或字段下线要一次性 DDL（本地 PG `localhost:25432 / eadaf_db`，schema `bizdata_mat`）；下线字段顺序：`DROP COLUMN` → 实体移除（`provision` 的 `REMOVED_FIELDS`）→ `model:sync-ifaces --apply` → 重启后端。
5. **改完模型要重启 EADAF 后端**（当前是 `node src/app.js`，非 nodemon），否则实体字段缓存不刷新。
6. 平台数据范围：IPS 应用只能访问授权域（当前含 `IPS`）。要访问其它应用/域先在 EADAF 给该应用授权，不要绕过。

常见报错对照：

| 报错 | 含义 / 处理 |
| --- | --- |
| `202 需要验证码` / `need_captcha` | 用了 admin 密码登录；改用 IPS 应用令牌 |
| `403 API 服务未发布` | 服务被 PATCH 后没 publish；`model:sync-ifaces --apply` 会顺带发布 |
| `参数校验失败: body.x: expected nonoptional, received undefined` | 服务接口里该字段仍是必填；跑 `model:sync-ifaces` |
| `参数校验失败: body.x: expected string, received null` | 传了 null；`omitNullish` 过滤 |
| `null value in column "x" ... violates not-null constraint` | 模型可空但物理列 NOT NULL；按第 4 条补 DDL |
| `未建模字段` / `Invalid input: ... received undefined`（新增字段） | 实体字段没加或没物化；`model:provision --apply` |

---

## 四、调 IPS 自己的 BFF（`/api/ips/*`）

BFF 只认 **用户 JWT**（`SSO_JWT_SALT` 验签，等于 `IPS_APP_SECRET`），不认应用令牌：

- 正常链路：浏览器走 EADAF SSO（`/auth/login?app=IPS`）→ 回调 BFF `/auth/callback` → 之后页面请求带用户 token。
- 本地脚本/自动化：用 `SSO_JWT_SALT` 自签一个用户 JWT（**仅开发环境**；`jsonwebtoken` 在 `IPS/backend/node_modules` 里，必须在该目录下运行）：

```powershell
cd IPS/backend
$envMap = @{}
Get-Content .env.development, .env.local -Encoding UTF8 | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$') { $envMap[$Matches[1]] = $Matches[2].Trim() }
}
$env:SSO_SALT = $envMap['SSO_JWT_SALT']   # = IPS_APP_SECRET
$token = (node --input-type=module -e "import jwt from 'jsonwebtoken'; console.log(jwt.sign({user_id:'dev',username:'dev'}, process.env.SSO_SALT, {expiresIn:'8h'}))").Trim()
Invoke-RestMethod 'http://localhost:6081/api/ips/materials?pageSize=2' -Headers @{ Authorization = "Bearer $token" }
Remove-Item Env:SSO_SALT
```

BFF 侧的写入校验由 `schemaMeta.ts` 负责（必填 + 枚举），与 EADAF 侧校验互不替代。

---

## 五、提交前自检

- 改了实体/字段：`model:provision` → 物化 → `model:sync-ifaces --apply` → 重启 EADAF → 刷新 `docs/apis.json` → `schema:meta` + `fields:meta`；
- 改了演示数据：`pnpm --filter @ips/backend run seed:demo` 后必须 `demo:verify` 通过；
- 各包类型检查：`@fmms/shared`、`@ips/backend`、`@ips/frontend`、`@fmms/web-bff`、`@fmms/web` 的 `tsc --noEmit`；
- 文档同步：实体/字段 → `docs/EADAF数据结构设计-IPS.md`；路由/契约 → `docs/故检修理线系统技术方案v0.6-IPS实现版.md`；部署/端口/环境变量 → `docs/部署与联调手册.md`；缺陷/差距 → `docs/IPS-问题与风险清单.md`。
