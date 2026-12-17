# EADAF 数据结构设计 — 工位执行并入 IPS

> **内容范围**：**只有第 1、2 节是现行约定**（IPS 域实体与调用约定）；第 3 节起是 2026-11-01 之前 `fmms` 域的旧草案，仅作对照，不要按它建模。
>
> **2026-11-21 补充**：IPS 域共 51 个实体（14 个子域），完整 routePath 清单见 [v0.6 附录 A](故检修理线系统技术方案v0.6-IPS实现版.md)；机器可读契约见 [apis.json](apis.json)（快照，以 EADAF 实际发布为准）。
>
> **2026-12-17 补充**：IPS 域共 56 个实体；新增复检记录实体 `IPS/inspection/ReinspectionRecord`，`IPS/service/AgvTask` 增 `action`（in/out）与 `carrierInfo`（载具/转运信息）；`apis.json`、`schemaMeta.ts`、`demo-fields.ts` 已同步。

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
| 工厂令号 | `IPS/production/FactoryOrder` | 2026-12-14 补 `source`（MES/PCS/MANUAL）、`model`（型号）、`historyBookNo`（履历本编号，旧数据/同步兼容）、`extInfo`（可变 JSON 文本）、`syncedAt`（最近同步时间）；2026-12-15 补 `historyBookObjectId`（质量履历本文件，EADAF 对象存储 id）、`historyBookFileName`（文件名）——页面「质量履历本」为文件上传，不再手填文本；`historyBookObjectId` 在 Update 服务接口中省略（passthrough）以支持传 `null` 解除文件。MES/PCS 同步接口按 `factoryOrderNo` upsert，页面新建为 `MANUAL` |
| 工位 | `IPS/master/Workstation` | 补了 `stationType`、`location`、`ipAddress`。`areaType` 写入 `FAULT_REPAIR`，工位类型写在 `stationType`：五类执行工位（`sorting`/`inspection_small`/`inspection_large`/`repair`/`receive_send`）+ 第六类 `special`（专机工位：WS-DIS/WASH/ASM/TEST/STORE/EXC） |
| 物料主数据 | `IPS/master/Material` | 2026-11-23 补 `spec`、`modelNo`、`industryCode`、`manufacturer`、`unit`、`tagCodes`、`seriesId`、`enabled`；`nodeType` 降级为兼容列（由标签派生）。2026-12-14：`MaterialUpdate` 服务接口省略 `seriesId` 以支持 `seriesId=null` 清空物料族归属（实体列可空；BFF 校验物料族存在） |
| 物料标签 | `IPS/master/MaterialTag` | 标签字典（ROLE/SIZE/SOURCE/CRITICALITY/OTHER，含 `exclusive`）；16 条初始数据；自定义标签可新增并赋给物料；停用标签不可再赋 |
| 物料族 | `IPS/master/MaterialSeries` | 同一件的不同年份型号容器；`DELETE /material-series/:id` 被物料引用时 400；物料 `seriesId=null` 解除归属 |
| 物料替代 | `IPS/master/MaterialSubstitution` | 等效互换（双向）/新版替旧/临时替代，带适用范围与依据 |
| BOM 方案 | `IPS/bom/BomScheme` | 补 `bomNo`（唯一方案编码）、`rootMaterialId`（适用主体物料） |
| BOM 节点 | `IPS/bom/BomSchemeNode` | 补 `nodeKind`（PART/ASSEMBLY/REF）、`refBomSchemeId`/`refBomNodeId`（引用其它方案非叶节点）、`unit`、`sortOrder`、`sourceManufacturer` |
| BOM 实例节点 | `IPS/production/BomInstanceNode` | 补 `occurrencePath`、`refSchemeId`、`depth`、`unit`（投产按展开表冻结） |
| 工序物料 | `IPS/process/ProcessOperationMaterial` | 补 `unit`；`isCollaboration` 已删除（2026-11-23，协作性由物料标签 `SRC_COLLAB` 定义） |
| WBS | `IPS/wbs/WbsNode` | 补了 `processName`、`processDescription`、`estimatedMinutes`、`workstationType`；五层 ROOT(0)→PHASE(1)→PACKAGE(2)→GROUP(3)→TASK(4)，TASK 必须挂 GROUP 且 `workCardTaskId/operationInstanceId` 回填；`isRoutine/isMaterialBundle` 与工卡/工序一致；历史平铺可用 `pnpm run wbs:backfill --apply` 补齐 |
| 检验项 | `IPS/inspection/InspectionItem` | 补了 `itemCode`、`partCode`、`wbsNodeId`、`measureToolCode`、`requirePhoto`、`inspectionMethod`、`qualityCriteria` |
| 检验记录 | `IPS/inspection/InspectionRecord` | 补了 `photoObjectId`、`workCardId` |
| 复检记录 | `IPS/inspection/ReinspectionRecord` | 2026-12-17 新增：`workCardId`、`workCardPartId`、`outsourceOrderId`、`orderNo`、`partCode`、`partName`、`quantity`、`result`（复用 `IPS:production:InspectionResult`，业务只登记 PASS/FAIL）、`inspector`、`inspectedAt`；由 OPWeb 收发站“登记复检”写入，复检合格接收要求当前委外单最新一条为 PASS |
| 测量设备 | `IPS/master/MeasurementEquipment` | 连接参数在 `connectionParams`（JSON 文本） |
| 维修资源 / 修理方法 | `IPS/master/RepairResource` | 资源类型枚举 `IPS:master:ResourceType`：`REPAIR_METHOD`（修理方法）、`EQUIPMENT`（设备）、`TOOLING`（工装工具）、`GAUGE`（量具）、`CONSUMABLE`（辅料耗材）。OPWeb 修理执行弹窗「修理方法」取 `REPAIR_METHOD`，「修理设备/工装」取 `EQUIPMENT`/`TOOLING`；在 IPS「基础配置 → 维修资源」维护；初始化用 `IPS/backend/src/scripts/setup-repair-options.ts` |
| 修理记录 | `IPS/production/RepairRecord` | `repairMethod` / `equipmentTooling` 为字符串字段（64 / 256）；OPWeb 多选多个值用「、」连接保存，超长由前端拦截。字段 `recordNo`/`workCardId`/`partCode` 等见实体定义 |
| 工卡零件 | `IPS/production/WorkCardPart` | `partCode = Material.materialNo`（与 `InspectionItem.partCode` 对齐）；`status` 枚举为大写 `PENDING/REPAIRED/SCRAPPED/COMPLETED/PROCESSING`（历史演示数据存在小写 `pending/done`，BFF 读写归一）；2026-12-14 起投产后按工序材料 ∪ BOM 命中本卡检验项生成 |
| 委外 | `IPS/production/WorkCardOutsourcing` | 不再写 `fmms/service/OutsourceOrder`。补了 `orderNo`、`partCode`、`partName`、`quantity`、`operatorName` |
| 报废 | `IPS/production/ScrapRecord` | |
| 线边库 / 物料 / 流水 | `IPS/logistics/LineStock`、`LineStockItem`、`InventoryTransaction` | 2026-11-22 已扩展件级/单据字段：`LineStockItem` 增条码/来源工卡/来源零件/状态/单位/货位；`InventoryTransaction` 增工卡/零件/单据/动作/目标库；`WorkCardPart` 增收发状态；`Material` 增 `binCode`（默认货位，C9）。字段清单与迁移脚本见 `docs/部署与联调手册.md` §10.1 |
| 形迹盘 | `IPS/logistics/TrayTemplate`、`TraySlot` | 槽位状态字段是 `slotStatus` |
| 现场呼叫 | `IPS/service/NotificationLog` | 补了 `workstationId` |
| AGV | `IPS/service/AgvTask` | 2026-12-17 增 `action`（`in`=进站 / `out`=出站）、`carrierInfo`（载具/转运信息）；通用 AGV 弹窗与立库交接（`out`）都会落库这两个字段 |
| 采集管道 | `IPS/digital_measure` | `POST /api/v1/ingest/IPS/digital_measure`，写入 IPS 检验记录 |

工步已改读 IPS `StepInstance`、修理记录改读 IPS `RepairRecord`（`fmms` 历史数据保留不删）；`InspectionItem.name` 为 EADAF 必填字段（克隆/升版工序复制检验项时需带 `name`）。

页面状态和 IPS 枚举的对应：

| 页面 | IPS |
|------|-----|
| 工卡 `pending` | `PENDING_ACCEPT`（读回时 `PENDING_REPAIR`、`PENDING_EFFECTIVE`、`KIT_SUSPENDED`、`LOAD_SUSPENDED` 也显示为待执行；接受/提交守卫按原始状态区分） |
| 工卡 `in_progress` / `completed` / `cancelled` | `REPAIRING` / `REPAIR_DONE` / `CANCELLED` |
| 工卡零件 `pending` / `checking` / `done` | `PENDING` / `PROCESSING` / `COMPLETED`（`REPAIRED`/`SCRAPPED` 也映射为 `done`） |
| 委外 `created` | `ISSUED` |
| 委外 `received` / `completed` / `cancelled` | `RETURNED` / `ACCEPTED` / `CANCELLED` |
| 测量设备 `online` / `offline` | `normal` / `fault` |

专机工位（2026-12-14 起为独立类型 `special`）：`WS-DIS/WASH/ASM/TEST/STORE/EXC` 的 `stationType=special`；`seed-demo.ts` 同步，存量空 `stationType` 工卡已按工位回填。`mapWorkstation` 对空/未知 `stationType` 归 `special`。OPWeb 工位选择/切换工位入口自 2026-12-16 起只展示五类，不再展示「专机工位」；数据与 `special` 类型保留。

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
