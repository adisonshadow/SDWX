# EADAF 数据结构设计 — 工位执行并入 IPS

> **内容范围**：**只有第 1、2 节是现行约定**（IPS 域实体与调用约定）；第 3 节起是 2026-11-01 之前 `fmms` 域的旧草案，仅作对照，不要按它建模。
>
> **2026-11-21 补充**：IPS 域共 51 个实体（14 个子域），完整 routePath 清单见 [v0.6 附录 A](故检修理线系统技术方案v0.6-IPS实现版.md)；机器可读契约见 [apis.json](apis.json)（快照，以 EADAF 实际发布为准）。

> **2026-11-01 起，工位执行不再使用 `fmms:*` 数据模型。** EADAF 上只保留 IPS 这一套实体和已发布 API。FMMS、IPS 仍是两个应用：排产用 IPS 应用，工位登录和采集回调用 FMMS 应用。FMMS 应用的数据范围已包含域 `IPS`，工位令牌可以直接调用 IPS 的 Find/Create/Update/Delete。
>
> 本仓库目录由 `admin` 改为 `web`（`web/backend` 包名 `@fmms/web-bff`，`web/frontend` 包名 `@fmms/web`）。端口不变：BFF `5180`，工位页 `5181`。
>
> **应用**：FMMS，id `10000000-0001-4000-8000-000000000006`。EADAF API `http://localhost:29526`，管理台 `http://localhost:29527`。
>
> 下文 §3 起是并入之前的 `fmms` 字段设计，只作对照，不再按那些 routePath 写入。

## 1. 现行实体

工位 BFF 对页面仍返回原来的字段名。写入 EADAF 之前换成 IPS 的 camelCase。已发布服务的路径是 `/api/v1/data/{routePath}{Find|Create|Update|Delete}`。

| 工位概念 | IPS routePath | 说明 |
|----------|---------------|------|
| 工卡 | `IPS/production/WorkCard` | 与排产同一张工卡。补了 `progress`、`qualifiedCount`、`unqualifiedCount`、`acceptOperatorName`、`stationType`、`wbsNodeId` |
| 工位 | `IPS/master/Workstation` | 补了 `stationType`、`location`、`ipAddress`。`areaType` 写入 `FAULT_REPAIR`，工位五种类型写在 `stationType` |
| WBS | `IPS/wbs/WbsNode` | 补了 `processName`、`processDescription`、`estimatedMinutes`、`workstationType` |
| 检验项 | `IPS/inspection/InspectionItem` | 补了 `itemCode`、`partCode`、`wbsNodeId`、`measureToolCode`、`requirePhoto`、`inspectionMethod`、`qualityCriteria` |
| 检验记录 | `IPS/inspection/InspectionRecord` | 补了 `photoObjectId`、`workCardId` |
| 测量设备 | `IPS/master/MeasurementEquipment` | 连接参数在 `connectionParams`（JSON 文本） |
| 工卡零件 | `IPS/production/WorkCardPart` | |
| 委外 | `IPS/production/WorkCardOutsourcing` | 不再写 `fmms/service/OutsourceOrder`。补了 `orderNo`、`partCode`、`partName`、`quantity`、`operatorName` |
| 报废 | `IPS/production/ScrapRecord` | |
| 线边库 / 物料 / 流水 | `IPS/logistics/LineStock`、`LineStockItem`、`InventoryTransaction` | 2026-11-22 已扩展件级/单据字段：`LineStockItem` 增条码/来源工卡/来源零件/状态/单位/货位；`InventoryTransaction` 增工卡/零件/单据/动作/目标库；`WorkCardPart` 增收发状态；`Material` 增 `binCode`（默认货位，C9）。字段清单与迁移脚本见 `docs/部署与联调手册.md` §10.1 |
| 形迹盘 | `IPS/logistics/TrayTemplate`、`TraySlot` | 槽位状态字段是 `slotStatus` |
| 现场呼叫 | `IPS/service/NotificationLog` | 补了 `workstationId` |
| AGV | `IPS/service/AgvTask` | |
| 采集管道 | `IPS/digital_measure` | `POST /api/v1/ingest/IPS/digital_measure`，写入 IPS 检验记录 |

工步（`fmms/production/WorkStep`）和修理记录（`fmms/production/Bop`）仍走原来的 `fmms` 接口。IPS 的工序实例还盖不住这两项。`fmms:*` 实体没有在这一步删除。

页面状态和 IPS 枚举的对应：

| 页面 | IPS |
|------|-----|
| 工卡 `pending` | `PENDING_ACCEPT`（读回时 `PENDING_REPAIR`、`PENDING_EFFECTIVE`、`KIT_SUSPENDED`、`LOAD_SUSPENDED` 也显示为待执行） |
| 工卡 `in_progress` / `completed` / `cancelled` | `REPAIRING` / `REPAIR_DONE` / `CANCELLED` |
| 委外 `created` | `ISSUED` |
| 委外 `received` / `completed` / `cancelled` | `RETURNED` / `ACCEPTED` / `CANCELLED` |
| 测量设备 `online` / `offline` | `normal` / `fault` |

不再把 IPS 工卡复制到 `fmms/production/WorkCard`。`POST /api/hooks/ips-workcard` 和 `IPS_HOOK_TOKEN` 已去掉。派工就是 IPS 工卡变为可执行，工位直接改这张工卡。

IPS 仓库的类型和路径在根 `packages/shared/src/ips/types.ts`、`routes.ts`（包入口 `@fmms/shared/ips`）。

---

## 2. 调用约定（仍有效）

### 2.0 routePath 规则
每个实体自动生成 4 个 routePath，格式为 `{domain}/{Entity}{Operation}`：

| 操作 | Operation 后缀 | HTTP 方法 | 路径 | 说明 |
|------|---------------|-----------|------|------|
| 查询 | `Find` | GET | `/api/v1/data/{routePath}Find` | 分页查询，参数 `limit`/`skip`/`filter`/字段级过滤 |
| 创建 | `Create` | POST | `/api/v1/data/{routePath}Create` | body 为 `{ body: { ...字段 } }`，响应 `data.item` 返回创建记录 |
| 更新 | `Update` | PATCH | `/api/v1/data/{routePath}Update/:id` | 多字段 `{ id, body: {...} }`；单字段 `{ id, field, set }` |
| 删除 | `Delete` | DELETE | `/api/v1/data/{routePath}Delete/:id` | `id` 在 URL path，无 body |

> ⚠️ 当前**无 `aggregate` 操作**；统计需 find 后客户端聚合或后续申请。

### 2.1 命名

IPS 主业务字段是 camelCase。工位页面和 BFF 对外接口仍用原来的字段名，只在 BFF 写 EADAF 时转换。不要下发 `created_at` / `updated_at`，这两项由平台填写。

### 2.2 调用方式
```
GET    /api/v1/data/{routePath}Find?limit=20&skip=0&status=in_progress
POST   /api/v1/data/{routePath}Create                 body: { body: { ...字段 } }
PATCH  /api/v1/data/{routePath}Update/{id}            body: { id, body: { ...字段 } }   # 或 { id, field, set }
DELETE /api/v1/data/{routePath}Delete/{id}
Header: Authorization: Bearer {application_token}
```

- **过滤**：优先使用顶层字段级参数，字段名用 IPS 的 camelCase（例如 `?stationType=sorting&status=PENDING_ACCEPT`）。也支持 filter 对象，顶层参数优先级更高
- Find 响应 `data`：`{ items, pagination }`。旧形态 `{ preview: { count, items } }` 不再作为现行约定
- Create 响应 `data`：`{ item: { ...创建的记录 } }`
- 删除请求无 body，`id` 仅通过 URL path 传递

响应统一封装：`{ code: 200, message: "success", data: {...} }`

### 2.3 文件存储
- 上传：`POST /api/v1/storage/objects/upload`（multipart，字段 `bucketId` + `file`）→ 返回 objectId
- 下载：`GET /api/v1/storage/objects/{objectId}/download`
- 预览：`GET /api/v1/storage/objects/{objectId}/preview`
- 实体中以 `*_object_id` 字段存储 objectId（如检测图片、托盘照片）

---

---

> **旧草案已归档**：第 3 节起“并入前的 fmms 设计 / 旧实体清单 / 旧字段 / 旧 routePath”已移到 [bak/EADAF数据结构设计-fmms旧草案.md](bak/EADAF数据结构设计-fmms旧草案.md)，仅作历史对照，**不要按它建模**。
