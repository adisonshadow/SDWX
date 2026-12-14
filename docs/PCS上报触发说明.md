# PCS 上报触发说明

> **状态：BFF 主动推送已实现，协议字段待 PCS 侧联调（2026-12-14）**。原约定为 EADAF Hook 监听下列 API；现改为 **IPS BFF / OPWeb BFF 在业务事件后主动推送**（`lib/pcsReporter.ts`），配置 `PCS_CALLBACK_URL`（可选 `PCS_CALLBACK_TOKEN`）或 `data/pcs-callback.json` 即启用，未配置时静默跳过。PCS 接口协议最终确定后，按需调整 `pcsReporter.ts` 调用处的字段映射即可，并同步更新 [v0.6 §11.2](故检修理线系统技术方案v0.6-IPS实现版.md) 的差距表。

> **2026-11-01：** 工位执行写入 IPS，不再写 `fmms` 工卡。需要上报 PCS 的事件，改为监听下面这些 IPS API。BFF 对页面仍用 `pending` / `completed` 这类词，写入前换成 IPS 枚举。
>
> FMMS 不直接对接 PCS。由 EADAF 的数据变更 Hook 在这些 API 调用之后通知 PCS。

---

## 1. 工卡执行结果上报

**触发 API**：`IPS/production/WorkCardUpdate`（`PATCH /api/v1/data/IPS/production/WorkCardUpdate/:id`）

**触发条件**：`status` 被更新为 `REPAIR_DONE`（页面对应 `completed`）

**上报 PCS 时建议带上**：`workCardNo`、`status`、`repairFinishedAt`、`stationType`、`qualifiedCount`、`unqualifiedCount`。

---

## 2. 工卡接受上报

**触发 API**：`IPS/production/WorkCardUpdate`

**触发条件**：`status` 变为 `REPAIRING`，同时写入 `acceptedAt`、`repairStartedAt`、`acceptOperatorName`（页面对应接受工卡、`in_progress`）。

---

## 3. 零部件处置结果上报

**触发 API**：`IPS/production/WorkCardPartUpdate`

**触发条件**：`disposalResult` 变更（合格 / 修理 / 委外 / 报废）。

---

## 4. 委外单创建上报

**触发 API**：`IPS/production/WorkCardOutsourcingCreate`（`POST /api/v1/data/IPS/production/WorkCardOutsourcingCreate`）

**触发条件**：创建委外记录。状态写入 `ISSUED`（页面对应 `created`）。

**上报 PCS 时建议带上**：`orderNo`、`partCode`、`quantity`、`workCardId`。

---

## 5. 报废登记上报

**触发 API**：`IPS/production/ScrapRecordCreate`

**触发条件**：创建报废记录。

---

## 6. 线边出入库上报

**触发 API**：`IPS/logistics/InventoryTransactionCreate`

**触发条件**：创建出入库流水。

---

## 汇总表

| # | 业务事件 | 监听的 EADAF API | 触发条件 | PCS 动作 |
|---|---------|-----------------|---------|---------|
| 1 | 工卡完成 | `IPS/production/WorkCardUpdate` | `status` → `REPAIR_DONE` | 上报执行结果 |
| 2 | 工卡接受 | `IPS/production/WorkCardUpdate` | `status` → `REPAIRING`，并写入 `acceptedAt` | 通知 PCS 工卡已开工 |
| 3 | 零件处置 | `IPS/production/WorkCardPartUpdate` | `disposalResult` 变更 | 上报处置结论 |
| 4 | 委外创建 | `IPS/production/WorkCardOutsourcingCreate` | Create，`status` = `ISSUED` | 上报委外发运 |
| 5 | 报废登记 | `IPS/production/ScrapRecordCreate` | Create | 触发缺件申领 |
| 6 | 出入库 | `IPS/logistics/InventoryTransactionCreate` | Create | 更新线边库存账 |

---

Hook 里调用 PCS 的协议由 EADAF 侧实现。不要再监听 `fmms/WorkCardUpdate`、`fmms/OutsourceOrderCreate` 这些旧路径。

---

## BFF 主动推送实现（2026-12-14，IPS-077）

- 实现文件：`IPS/backend/src/lib/pcsReporter.ts`、`web/backend/src/lib/pcsReporter.ts`（逻辑一致）。
- 触发点：
  - IPS BFF：`POST /workcards/:id/accept`（`workcard.accepted`）、`POST /workcards/:id/submit`（`workcard.completed`）。
  - OPWeb BFF：`POST /api/op/workcards/:id/accept`、`/submit`；`PATCH /api/op/parts/:partId`（`part.disposed`，仅当传 `disposal_result`）；`outsourceRepo.create`（`outsourcing.created`）、`scrapRepo.create`（`scrap.created`）、`inventoryTxRepo.create`（`inventory.transaction.created`）。
- 配置（二选一，环境变量优先）：
  - 环境变量：`PCS_CALLBACK_URL`、`PCS_CALLBACK_TOKEN`（如配置，将作为 `x-pcs-token` 请求头发送）。
  - 本地联调：在 BFF 工作目录放 `data/pcs-callback.json`：`{ "url": "http://pcs-host/callback", "token": "..." }`（无需重启，每次上报前读取；BFF 进程工作目录分别为 `IPS/backend`、`web/backend`）。
- 请求：`POST {url}`，JSON `{ event, occurredAt, data }`；成功判定 HTTP 2xx；失败重试 3 次（200ms/600ms 退避）；最终失败只记录 `[pcs-report]` 日志，不阻塞业务。
- 事件载荷（当前约定，联调可调）：
  - `workcard.accepted`：`workCardNo`、`status`、`acceptedAt`、`repairStartedAt`、`acceptOperatorName`、`stationType`
  - `workcard.completed`：`workCardNo`、`status`、`repairFinishedAt`、`stationType`、`qualifiedCount`、`unqualifiedCount`
  - `part.disposed`：`partId`、`workCardId`、`partCode`、`partName`、`quantity`、`disposalResult`
  - `outsourcing.created`：`orderNo`、`partCode`、`quantity`、`workCardId`、`status`
  - `scrap.created`：`scrapNo`、`partCode`、`quantity`、`workCardId`、`reason`
  - `inventory.transaction.created`：`transactionNo`、`partCode`、`transactionType`、`quantity`、`workCardId`、`stockId`
- 验证：`pnpm --filter @ips/backend run qa:regression` 会临时起本地 Mock 回调并写入两 BFF 的 `data/pcs-callback.json`，断言收到 `workcard.accepted`/`workcard.completed`/`part.disposed` 且 token 正确，测试后恢复/清理配置（结果见问题清单 §20.1）。`outsourcing/scrap/inventory` 三类事件已接线，待联调时用实际库存/委外/报废操作验证。
