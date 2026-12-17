# IPS / 工位客户端 问题与风险清单

> **范围**：`IPS/`（修理车间智能排产系统，EADAF 上的产线管控端）、`web/`（工位客户端）、`packages/shared`（@fmms/shared）、EADAF `IPS/**` 实体与已发布 API。
> **产生方式**：2026-11-21 对本仓库源码逐文件走查 + 对本地 EADAF（`http://localhost:29527`，应用 `IPS` id `…0005` / `FMMS` id `…0006`）做只读 `Find` 探测；所有结论均附代码位置或实测证据。
> **最近更新**：2026-11-22（线边库 §十二、故检数据 §十三、C1~C12 决策 §十四、P2~P12 收口、安灯颜色/轮询 §十五；shared 已合并、EADAF 增加高级写入校验、`fmms` 旧演示数据已清理）。
> **状态图例**：`待修` 未处理；`不做` 已决策不做；`数据侧规避` 历史状态（仅旧条目保留）；`设计待确认` 需产品/架构决策；`记录` 仅登记（多为需平台/产品决定）；`已修复` 已完成并有实测证据。
> **配套文档**：[故检修理线系统技术方案v0.6-IPS实现版](./故检修理线系统技术方案v0.6-IPS实现版.md)、[demo 数据说明](#九demo-数据重建说明)。

## 严重度定义

| 级别 | 含义 |
| --- | --- |
| **P0** | 主链断裂 / 页面全空 / 演示不可用，必须优先处理 |
| **P1** | 数据或逻辑错误，结果不可信、流程会被绕过或单据失真 |
| **P2** | 一致性、健壮性、体验问题，短期可演示但会在联调/验收暴露 |

## 状态汇总（2026-11-22，全部决策收口）

> 上一版为 2026-11-21 基线（57 条）。本日完成：线边库整改（§十二）、故检数据整改（§十三）、C1~C12 决策落地（§十四）、P2~P12 决策收口，并清理 `fmms` 旧演示数据 296 条。**当前无 `待修` / `待实现` / 待决策项。**

| 状态 | 数量 | 说明 |
| --- | ---: | --- |
| `待修` | 0 | 无已知未开工的代码缺陷 |
| `已修复` | 61 | 49 条标题级 + §12 的 11 条（067~072、073、074、075、078、079）+ IPS-040 合并 shared |
| `不做` | 9 | IPS-001（平台清表不处理）、IPS-041（两套应用保持）、IPS-044（数据保留）、IPS-046（副屏保持）、IPS-051（呼叫保持）、IPS-058（v0.5 不动）、IPS-076（盘点）、IPS-077（账权分离）、WES 回执（C4） |
| `记录` | 1 | IPS-059（演示前重跑约定） |
| `设计待确认` | 0 | 无 |
| **合计** | **71** | 57 条标题级 + §12 表内 13 条 + 未编号的 WES 回执 1 条 |

### C1~C12 决策落地（2026-11-22）

| # | 你的决定 | 落地情况 |
| --- | --- | --- |
| C1 | 报废在收发实物确认后入账 | 报废入库仍由收发执行；`SCRAP_IN` 按工卡+物料回填 `ScrapRecord.scrapNo`，流水记经办人/时间/物料/数量（§14.1） |
| C2 | 发运→委外中、返回→已返回、复检→已接受 | 收发三个动作回写 `WorkCardOutsourcing`：`IN_PROGRESS` / `RETURNED` / `ACCEPTED`；新增「复检合格接收」动作；缺单时发运自动建单（§14.2） |
| C3 | 线边库暂不隔离 | 库存键维持件级（来源工卡 + 零件 + 条码），未加令号维度 |
| C4 | 暂不考虑 WES 回执 | 不做；AGV 任务只到「创建」 |
| C5 | 不做报废出库凭证，只记谁/何时/什么出库 | 出库流水即凭证：`operator`/`transaction_time`/`part_code`/`quantity`/`reason` 全落库（§14.1） |
| C6 | 不允许先出后补账；串件审批，发起/审批两个权限 | 新增 `LINE_ISSUE_REQUEST / APPROVE / REJECT`；未审批出库返回 409；两个权限 `line_issue:request`（create）、`line_issue:approve`（update）已在 EADAF 创建，角色分配待管理员；`SUPER_ADMIN` 直通（§14.3） |
| C7 | 暂不考虑盘点 | 不做盘点单；保留 `inventory:reconcile` 运维对账 |
| C8 | 不考虑账权分离 | 不做双人复核/账权分离 |
| C9 | 货位/大件在 IPS 物料里考虑 | 大件改按 `Material.nodeType=PART_LARGE`；`Material` 新增 `binCode`（已物化、已回填），入库写入批次货位（§14.4） |
| C10 | 呼叫窗口不用改；槽位不需要 reserved | 呼叫铃铛保持 10 分钟；`slotStatus` 只允许 `empty/occupied`（§14.5） |
| C11 | 工作台口径补全 | 工作台补全 8 状态卡片：待生效/待接受/待修理/修理中/齐套挂起/负荷挂起/已完成/已取消（§14.6） |
| C12 | 现在就解析真实实例 | 删除 `PLACEHOLDER_WORKSHOP_ORDER` 与 `randomUUID()`；创建工卡/委外/WBS 必须带真实令号/工序实例，否则报错；旧 web seed 默认停用（§14.7） |

### P1~P12 决策与平台动作（已收口）

| # | 事项 | 状态 |
| --- | --- | --- |
| P2 | EADAF 平台侧 schema 校验 | **已完成**：EADAF 增加「写入校验（高级）」开关，默认关闭 |
| P3 | 新环境重放模型 + 迁移 + 对账 | 本机已执行；换环境按部署手册 §10.5/10.6 |
| P4 | `fmms` 旧演示数据清理 | **已完成**：删除 296 条；剩 7 条 `id=null` 的旧记录无法按 id 删除，应用已不读 |
| P5 | 平台清表根因与备份策略 | **已决定：不处理**（demo 数据坏了重跑 seed） |
| P6 | 双 shared 包收敛 | **已完成：合并为一个包**（`@fmms/shared/ips`） |
| P7 | 无页面实体：补页面或裁剪 | **已决定：保留数据不动**（不补页面、不裁剪） |
| P8 | 演示数据刷新约定 | **已决定：演示前重跑** seed + 迁移/对账 |
| P9 | v0.5/v0.6 文档口径 | **已决定：v0.6 为实现版，v0.5 不动** |
| P10 | 旧 `web/backend/src/scripts/seed.ts` | **已完成**：默认停用，仅 `--legacy` 可运行 |
| P11 | 两套 EADAF 地址/应用 | **已决定：保持现状**（管理台 29527 / 工位端 29526） |
| P12 | 副屏是否支持独立打开 | **已决定：保持现状**（仍由主屏广播打开） |

> 原 P1「EADAF 应用密钥轮换」：**demo 项目不处理**；实际部署时更新 `.env.local` 中的密钥即可。按 demo 约定，`.env.local` 已从 `.gitignore` 移出、随仓库保存。

> 原 P7「无页面实体」：**已决定保留数据不动**（不补页面、不裁剪）。

> 原 P9「文档口径」：**v0.6 为实现版，v0.5 不动**；原 P11「两套应用」：**保持现状**。

> 原 P5「平台清表」：**不处理**；demo 数据异常时重跑 `seed:demo`。

> 维护约定：新增问题按 P0/P1/P2 归入对应章节，编号不复用；修复后在条目标题标注 `已修复` 并补“现状/实测”，不要删除历史条目。

---

## 一、P0 — 主链断裂与演示阻断

### IPS-001 四张核心表被清零，派生表全部悬空 `不做`
- **现象**：EADAF `IPS` 域实测 `Workstation=0`、`WorkCard=0`、`MeasurementEquipment=0`、`InspectionRecord=0`；而 `WorkCardTask=49`、`WorkCardPlanSlot=49`、`WorkCardEdge=25`、`WorkCardKitRequirement=6`、`StepInstance=19`、`WorkstationCapacity=7` 仍在，全部指向已不存在的工位/工卡。
- **影响**：IPS 工作台、工卡作业、管道、齐套、甘特、负荷、效能、检验记录、量具全部空；web 工位选择第一步即空。
- **证据**：`IPS/backend/src/scripts/seed.ts:722-726`（缺工位即 throw）；实测计数（见附录 A）。
- **现状**：已用 `seed-demo.ts` 全量重建（46 工卡/11 工位/138 工步实例/13 检验记录，校验 PASS），演示可用；**根因未消除**（平台侧清表/导入回滚），仍需孤儿清理与引用完整性巡检。
- **建议**：seed 必须「从 0 自愈」；增加引用完整性检查脚本（本次 `verify-demo.ts` 已覆盖主要 FK）。
- **待你/平台确认（P5）**：查清 2026-11-21 前为何 `Workstation/WorkCard/MeasurementEquipment/InspectionRecord` 被清空（导入回滚？手工清库？），并确认备份/恢复策略；代码侧无法防平台层清表。
- **决定（2026-11-22）**：**不处理**；demo 数据出问题直接重跑 `seed:demo`，不做平台根因排查与备份脚本。

### IPS-002 旧 seed 硬依赖外部工位 F01~F05 `已修复`
- **现象**：`seed.ts` 查 F01~F05，任一缺失直接抛错退出；现网曾 Workstation=0，故 `pnpm seed` 永久失败。
- **影响**：任何新环境/清库后无法重新造数；与文件头注释「不新增工位」（`seed.ts:9-11`）自相矛盾（脚本实际又建 WS-DIS-01/WS-INS-01）。
- **现状**：新脚本 `seed-demo.ts` 自行创建全部工位（11 个），不依赖外部数据；旧 `seed.ts` 已于 2026-11-22 默认停用（见下）。
- **建议**：以 `seed-demo.ts` 为唯一演示数据入口，旧 seed 标记废弃或改造为自适应。
- **修复（2026-11-22，C12）**：旧 `web/backend/src/scripts/seed.ts` 默认停用（直接运行只打印提示），确需运行需加 `--legacy`；演示统一走 `pnpm --filter @ips/backend run seed:demo`。旧脚本不再写占位 UUID 数据。

### IPS-003 令号投产 `POST /orders/launch` 创建工卡必失败 `已修复`
- **现象**：`op.routes.ts:118-128` 创建 `WorkCard` 时缺 EADAF 必填字段 `occupiesPipeline`（另 required：`workCardNo/workshopOrderId/operationInstanceId/status/isRoutine/kitRequired/priority`），首张卡即 400/500，后续「单台计划 + WBS 根」不会执行。
- **影响**：投产向导点了必失败；即使补字段，也不写 `workstationId/plannedDate/WorkCardTask/PlanSlot/WorkCardEdge/StepInstance/WBS 子节点/BomInstance`，工卡不会进入管道、甘特、负荷。
- **证据**：`IPS/backend/src/routes/op.routes.ts:101-149`；实体 required 见 `docs/apis.json`（`WorkCardCreate`）。
- **建议**：补齐必填 + 按 BOP 节点批量生成配套实例/任务/时段/WBS 子节点，并加集成测试。

### IPS-004 工位端历史演示数据滞留在 `fmms` 域，未迁移 `已修复`
- **现象**：web BFF 按新架构读写 `IPS/**`，但旧演示数据仍在 `fmms/**`：`fmms/tooling/Workstation=5`（OP01~OP04，snake_case）、`fmms/production/WorkCardPart=59`、`fmms/quality/InspectionRecord=32`、`fmms/service/AgvTask=8`、`fmms/logistics/LineStock=7` 等；IPS 域对应表为 0。
- **影响**：web 页面全空；两套字段命名（snake_case vs camelCase）并存，BFF 映射只覆盖一部分。
- **证据**：`web/backend/.env.development`（FMMS 应用）；`web/backend/src/eadaf/ipsMap.ts`；实测计数。
- **现状**：`seed-demo.ts` 已把全量演示数据写入 IPS 域，web 页面可直接使用；`fmms` 旧数据已于 2026-11-22 清理（见下）。
- **建议**：明确「IPS 为唯一数据源」后清理/归档 `fmms` 域旧数据；在 EADAF 控制台停止旧服务发布。
- **修复（2026-11-22，P4）**：新增 `cleanup-legacy-demo.ts`，已删除 `fmms/**` 旧演示数据 296 条（删除前整表备份到 `web/backend/data/legacy-demo-backup-*.json`）；剩 7 条 `id=null` 的旧记录无法按 id 删除，但应用已不读取。代码侧已无任何 `fmms/**` 路由引用。

### IPS-005 按 id 取单条只能扫前 100/500 行 `已修复`
- **现象**：EADAF `Find` 不支持 `id` 过滤，`repositories.findItemById` 先 `limit:100` 拉一页本地匹配（`repositories.ts:45-65`）；`EADAFClient.find` 把所有 `limit` 钳到 100（`EADAFClient.ts:119-121`），代码里 `limit:200/500` 实际都是 100。
- **影响**：工卡/工步/BOM/BOP 超过 100 条后，详情 404、列表截断、甘特 DAG 漏边；属于「越用越坏」的隐性缺陷。
- **建议**：统一分页遍历；或推动 EADAF 支持 `id` 精确过滤 / `in` 查询。

### IPS-006 排产引擎是空壳 `已修复`
- **现象**：`op.routes.ts:643-680` 的 `/engine/run` 只把 `PENDING_EFFECTIVE` 改成 `PENDING_ACCEPT` 并广播日志；不读 `ScheduleConfig / WorkstationCapacity / WorkHourMedian / WorkCardEdge`，不生成 `WorkCardPlanSlot`，不改计划日期。
- **影响**：「排产引擎」「排产规则配置」「引擎监控」三页语义空转；负荷图/甘特不会随引擎变化。
- **建议**：实现或降级为「派工/生效」并改名；演示口径需与客户确认。

### IPS-007 负荷与利用率口径错误 `已修复`
- **现象**：`/load/workstations?days=` 的 `days` 只回显不过滤（`op.routes.ts:779-793`）；`/analytics/utilization` 用「全部时段工时 ÷ 单日负荷」(`op.routes.ts:809-835`)，不按 horizon、不读产能配置。
- **影响**：未来 7 天负荷实为全期；利用率动辄 >100%；与「工位负荷图」「工作台负荷速览」文案不符。
- **建议**：按 `slotDate ∈ [今天, 今天+days]` 聚合，产能取 `WorkstationCapacity`/`CapacityConfig`，并统一管道容量口径（见 IPS-030）。

---

## 二、P1 — 数据契约与业务逻辑

### IPS-010 EADAF 不校验枚举/必填，脏数据可写入 `已修复`
- **现象**：实测 `InspectionRecord.result='qualified'`、`ProcessTemplate.repair_type='OVERHAUL'`、`WorkCardTemplate.card_type='ROUTINE'` 等非法枚举值均创建成功；现网还存在 `WorkshopOrder.status=pending/in_progress/completed`、`BopScheme.versionStatus=draft/released`、`Material.nodeType=assembly/part`、`AlertRecord.alert_level=MEDIUM` 等遗留数据。
- **影响**：契约（apis.json）与库内数据不一致；前端枚举映射回退原文，版本操作按钮（只认 `DRAFT/PUBLISHED`）失效。
- **建议**：平台层启用 schema 校验；IPS 侧对历史数据做一次清洗（或加「仅 IPS 前缀/大写枚举」过滤）。
- **修复（2026-11-22）**：BFF 侧校验 + 数据清洗此前已上线；**EADAF 平台侧新增可选的高级写入校验**（系统设置 → API 服务 → 写入校验，模式 `off/warn/reject`，默认 `off`），校验必填/类型/长度/枚举，只作用于网关实体 `create/updateOne`，不影响自定义 SQL 与 TypeScript Handler。EADAF 侧文档见 `D:\DEV\EADAF\docs\advanced-write-validation.md`。

### IPS-011 测量设备状态枚举前后端不一致 `已修复`
- **现象**：`@fmms/shared/ips` 定义 `ACTIVE / IN_CALIBRATION / DISABLED`（`packages/shared/src/ips/enums.ts:164-172`），EADAF 实体与 apis.json 是 `normal / fault / pending_calibration`；`web` BFF 又映射 `normal↔online、fault↔offline`（`ipsMap.ts:369-405`）。
- **影响**：同一字段三套语义；IPS 量具页用前端枚举筛选/着色，按实体值写入时显示原文；web 设备状态无法与 IPS 对齐。
- **建议**：先定一套（建议实体枚举），统一 shared 与 BFF；本次 demo 采用实体枚举 `normal/fault/pending_calibration`。

### IPS-012 检验结果枚举：web 小写 vs IPS 大写 `已修复`
- **现象**：web 页面/契约用 `qualified / unqualified / pending`（`packages/shared/src/constants.ts:72-73`、`InspectionBoard.tsx:89-127`、`web seed.ts:373`）；IPS 实体与 IPS 页面用 `PASS / FAIL / PENDING`（`packages/shared/src/ips/enums.ts:147-152`、`InspectionRecords/schema.tsx:59`）。
- **影响**：web 保存的判定结果在 IPS 侧无法着色/筛选；若未来启用校验会直接 400；`recordsToInspectionResult` 按小写统计，IPS 数据在 web 侧恒为「未判定」。
- **建议**：在 web BFF 的 `mapInspectionRecord/toInspectionRecord` 做双向映射（一处 6 行即可），数据统一存 `PASS/FAIL/PENDING`。本次 demo 数据为兼容 web 现有代码暂存小写，修复后重跑即可切换。
- **修复（2026-11-22）**：Web 契约与页面**统一改成大写**（`INSPECTION_RESULTS = PASS/FAIL/PENDING`、汇总键 `PASS/FAIL/PENDING`），删除 BFF 双向映射；`saveInspectionResultData` 对非大写值直接返回 400 `INSPECTION_RESULT_INVALID`；存量数据用 `migrate-inspection.ts` 幂等迁移；采集回调同步改大写。

### IPS-013 检测项与工步关联断裂 `已修复`
- **现象**：web `inspectionItemRepo.listByWorkCard` 用 fmms `WorkStep.id` 去查 `InspectionItem.processStepId`（`web/backend/src/eadaf/repositories.ts:196-209` → `:167`）；而 `processStepId` 实际指向 IPS `ProcessStep`。实测 0/43 命中 fmms 工步。
- **影响**：按工步加载检测项永远为空，只能靠 `wbsNodeId` / `partCode` 兜底。
- **建议**：统一到 IPS 模型（工步实例 → ProcessStep → 检测项），或维护 WorkStep↔ProcessStep 映射。本次 demo 让检测项 `partCode` 命中工卡零件、并给每张卡写 fmms 工步供展示。
- **修复（2026-11-22）**：`inspectionItemRepo.listByWorkCard` 改为 `工卡.operationInstanceId → StepInstance(processStepId) → InspectionItem`，去掉「按 WBS 找第一张卡」的间接路径（仅无工序实例时兜底）；检测记录必须写真实 `StepInstance`（`stepInstancesByProcess` 解析），不再用占位 `…00bb`，解析不到返回 409；故检副屏新增「工步」列与按工步筛选；`seed:demo` 跳过跨工序检验记录，`seed:measure-test` 补建工步实例。

### IPS-014 检测项 `partCode` 为空导致处置链整链阻断 `已修复`
- **现象**：`InspectionDisposal.tsx:185-189,306-310` 用 `item.part_code` 索引工卡零件，匹配不上直接 `message.error` 中止；实测 43 条检测项 `partCode` 全为 null，旧 seed 也未写。
- **影响**：委外 / 厂内修理 / 报废 / 缺件申领全部不可用（故检核心闭环断）。
- **建议**：seed/EADAF 数据必须让 `InspectionItem.partCode == WorkCardPart.partCode`（本次已按物料编码对齐）。
- **修复（2026-11-22）**：`listByWorkCard` 只返回 `partCode` 命中本卡零件的检测项（未填 partCode 的通用项保留），从源头避免处置页拿到别的产品的检测项；`seed:demo` 检测项仍按物料编码写 partCode，`seed:measure-test` 去掉「作动筒MK-327」这类展示名 partCode；`migrate-inspection.ts` 对 partCode 缺失/对不上的检测项按「单零件工卡」自动补齐，其余报告人工处理；新增只读自检 `verify-inspection.ts`。

---

### IPS-015 处置关键字段缺实体承载 `已修复`
- **现象**：
  - v0.5 要求物料带「是否默认委外 / 委外方 / 是否只换不修」，`Material` 只有 `materialNo/nodeType/independentRepair`；
  - 报废四分类（必换件/寿命/故检确认/修后复检）在 `ScrapRecord` 无字段（web 传 `scrap_category` 被丢弃，`ipsMap.ts:512-523`）；
  - 委外方在 `WorkCardOutsourcing` 只能用通用 `name` 承载（web 映射 `outsource_company→name`）；
  - `WorkCardPart` 无 `suggestedDisposal`，故检「系统建议处置」无数据来源；
  - `InventoryTransaction` 无 `unit`/`inventoryCategory` 字段（web 传入后需丢弃），出库单位与库存分类不可追溯。
- **影响**：工艺驱动的自动建议、报废追溯、委外单拆分打印缺依据。
- **建议**：补 EADAF 字段（Material 委外属性、ScrapRecord.scrapCategory、Outsourcing.outsourceParty、WorkCardPart.suggestedDisposal、InventoryTransaction.unit），或明确降级为人工录入。

### IPS-016 占位 UUID 破坏引用完整性 `已修复`
- **现象**：`web/backend/src/eadaf/ipsMap.ts:30-31` 定义 `PLACEHOLDER_WORKSHOP_ORDER=…00aa`、`PLACEHOLDER_STEP=…00bb`；创建工卡/委外/WBS/检测项/检测记录时回填假 id；`operationInstanceId` 直接 `randomUUID()`（`:162-173`）。
- **影响**：平台不校验 FK，脏引用长期存在；按真实实例关联的查询永远空；工卡详情/齐套/追溯出现幽灵数据。
- **建议**：写库前必须解析真实 id；解析不到应拒绝创建（本次 seed 全部使用真实 id）。
- **修复（2026-11-22，C12）**：彻底删除 `PLACEHOLDER_WORKSHOP_ORDER` 与 `randomUUID()`；`toWorkCard/toOutsource/toWbs` 创建时必须提供真实 `workshop_order_id`/`operation_instance_id`/`workCardId`，否则直接报错。旧 web seed 已默认停用。故检链路的占位工步此前已清零（§十三）。

### IPS-017 工卡状态机缺失，可绕过流程 `已修复`
- **现象**：`effect/accept/submit/suspend/resume/recall/cancel` 均无源状态校验（`op.routes.ts:405-615`）；web 详情对 `cancelled` 仍显示「提交结果」（`WorkCardDetail.tsx:140-144`、`useOpCardHeaderActions.tsx:69`），BFF `/submit` 不校验（`web/backend/src/routes/op.routes.ts:157-196`）。
- **影响**：已取消卡可被改成 `REPAIR_DONE`；未齐套/未判定可从主屏详情直接结卡（`WorkCardDetail.tsx:288-293` 内嵌看板 header 被抑制）。
- **建议**：后端状态机 + 前端按钮按状态收敛；提交前校验齐套/检测前置条件。

### IPS-018 进度接口只广播不落库 `已修复`
- **现象**：`PATCH /workcards/:id/progress` 只 `opHub.broadcast`，不 `update`（`op.routes.ts:458-472`）。
- **影响**：进度永远 0；列表进度条/工作台进度不真实。
- **建议**：落库 `progress` 并做 0–100 校验。

### IPS-019 挂起/恢复不同步 `occupiesPipeline` `已修复`
- **现象**：`suspend` 置 `occupiesPipeline=false`，`resume` 不恢复 `true`（`op.routes.ts:520-553`）；`recall` 同样置 false，而管道页完全忽略该字段（`Pipeline/index.tsx:188-195`）。
- **影响**：字段语义失效；管道容量计算与挂起逻辑不一致。
- **建议**：要么统一使用该字段计算管道占用，要么删除。

### IPS-020 齐套校验 total=0 视为「不齐套」 `已修复`
- **现象**：`checkKit` 返回 `satisfied = total>0 && satisfiedCount===total`（`repositories.ts:549-564`）；无齐套需求的工卡永远不满足，`resume` 返回 400（`op.routes.ts:538-553`）。
- **影响**：Kit 页「已齐套」分支不可达；无需求工卡无法恢复。
- **建议**：`total===0` 视为 satisfied。

### IPS-021 批量顺延不生效 `已修复`
- **现象**：`POST /wbs/nodes/postpone` 只写 `remark`（`op.routes.ts:222-235`），注释却称「按 DAG 约束重算计划时间」。
- **影响**：WBS 顺延对计划/甘特/负荷无影响。
- **建议**：实际更新 `plannedDate` 与下游任务/时段，或删除该功能。

### IPS-022 工艺结构保存全删重建，实例引用悬空 `已修复`
- **现象**：`craft.routes.ts:543-627` 保存工步时全删重建；已实例化的 `StepInstance.processStepId`、`InspectionItem.processStepId` 会指向已删除工步。
- **影响**：历史工卡的检验项/工步详情丢失；发布后数据不可追溯。
- **建议**：增量 diff 更新；或禁止修改已发布/已实例化版本。

### IPS-023 克隆/升版丢数据 `已修复`
- **现象**：工序克隆/升版不复制 `InspectionItem`（`craft.routes.ts:362-404`）；BOP 克隆不复制节点 `name`（`:719-744`）。
- **影响**：新版本缺检验项/名称，需人工补齐，易漏。
- **建议**：克隆时深拷贝子表。

### IPS-024 投产向导可投产错配方案 `已修复`
- **现象**：BOP 只按 `repairMethod` 过滤（`OrderLaunch/Launch/index.tsx:167-183`），launch 不校验产品与 `BopScheme.productModel` 一致；`frozenSchemeVersion` 硬编码 1（`op.routes.ts:94-99`）。
- **影响**：A320 产品可投产 B737 方案；V2 方案冻结版本错误。
- **建议**：按 `product.model + repairMethod` 双过滤，后端二次校验，冻结版本取 `scheme.version`。

### IPS-025 `crud` 代理把布尔/数字过滤变成字符串 `已修复`
- **现象**：`services/crud.ts:36-45` 统一 `String(v)`；`crud.routes.ts:20-31` 原样透传。`satisfied=false`、`enabled=false` 等严格类型过滤可能 0 行。
- **影响**：齐套缺项追踪、工位启停筛选等可能「有数据但筛不出」。
- **建议**：按实体 schema 转型，或后端提供专用查询端点。

### IPS-026 甘特 DAG 查询全库且被截断 `已修复`
- **现象**：`Gantt/index.tsx:168` 拉全库 `WorkCardEdge`（pageSize=500，实际截 100）后再本地过滤。
- **影响**：多令号时前置关系错乱/丢边。
- **建议**：按令号工卡集合过滤，或后端提供 `/gantt` 边数据。

### IPS-027 WBS 工时切换取全局第一条中位数 `已修复`
- **现象**：`Wbs/index.tsx:318-335` 取 `listWorkHourMedians().items[0]`，与当前工序无关。
- **影响**：选「历史中位数」会写入错误工时，进而影响排产。
- **建议**：后端按 `productModel+repairMethod+processOperationId` 返回。

### IPS-028 现场呼叫无受理闭环（web） `已修复`
- **现象**：web BFF 只有创建/列表（`web/backend/src/routes/op.routes.ts:312-358`），无 accept/complete；前端展示 `accepted_by/accepted_at/completed_at`（`CallStatusButton.tsx:88-91`）。IPS 侧呼叫流水有 4 状态但 web 产生不了。
- **影响**：通知接收客户端与工位端状态不同步；呼叫只能「发出」。
- **建议**：补 `PATCH /calls/:id/accept|complete`，并让通知接收端回调。

### IPS-029 检测记录图片字段类型不一致 `已修复`
- **现象**：IPS 详情传 `imageUrls` 数组（`WorkCards/Detail/index.tsx:251-300`），实体声明为 object；web 只读写单值 `photoObjectId`。
- **影响**：带图片保存可能 400 或多图丢失。
- **建议**：统一为 object/数组中的一种，BFF 做兼容。

### IPS-030 管道容量与产能配置两套口径 `已修复`
- **现象**：管道页容量 = `Workstation.dailyLoadHours × pipelineCapacityFactor`（`Pipeline/index.tsx:197-205`）；规则配置页维护 `WorkstationCapacity`（`EngineConfig/index.tsx:404-455`），二者互不影响。
- **影响**：现场看到的容量与配置的产能不一致。
- **建议**：统一以 `WorkstationCapacity`（按生效日期）为准。

### IPS-031 工作台口径与文案不符 `已修复`
- **现象**：只统计 5 种状态（`Dashboard/index.tsx:94-100`），缺 `PENDING_REPAIR/REPAIR_DONE/CANCELLED`；「超期预警」实为未解决 `DELAY_RISK` 预警数。
- **影响**：统计不全/名不副实。
- **建议**：补状态或改文案。
- **修复（2026-11-22，C11）**：工作台统计补全 8 个状态（待生效/待接受/待修理/修理中/齐套挂起/负荷挂起/已完成/已取消），统计卡按 8 状态查询，不再缺 `PENDING_REPAIR/REPAIR_DONE/CANCELLED`。

### IPS-032 引擎监控监听不存在的事件 `已修复`
- **现象**：`EngineMonitor/index.tsx:119-121` 监听 `WS_EVENTS.ALERT`，后端从不广播（仅 ENGINE_LOG/STATUS 等）。
- **影响**：告警实时刷新是死分支。
- **建议**：写预警时广播或前端轮询。

---

## 三、P2 — 一致性与体验

### IPS-040 `@ips/shared` 与 `@fmms/shared` 双份定义漂移 `已修复`
- **现象**：两个 workspace 各有一套实体/枚举/routePath：`IPS/packages/shared` 与根 `packages/shared`；工卡状态、委外状态、线边库类型、量具状态均不同名不同值；`@fmms/shared` 仍保留 `fmms/production/Bop`、`WorkStep` 路由。
- **影响**：同一业务概念多处维护，BFF 映射表成为唯一真相；新增字段极易漏。
- **建议**：以 IPS 实体为唯一契约自动生成 web 类型；长期收敛为一个共享包。
- **修复（2026-11-22）**：按决策合并为一个包——IPS 共享源码并入 `packages/shared/src/ips`，根包新增 `exports["./ips"]`；IPS backend/frontend 改从 `@fmms/shared/ips` 导入（tsconfig paths + Vite alias 同步），并通过 `link:../../packages/shared` 依赖根包；删除 `IPS/packages/shared`。实测 IPS 前后端 typecheck、Vite build、tsx runtime 导入均通过。`fmms/**` 历史 routePath 仍留在根包，仅未使用。

### IPS-041 两套 EADAF 地址/应用并行 `不做`
- **现象**：IPS 用 `29527` + 应用 `IPS(…0005)`；web 用 `29526` + 应用 `FMMS(…0006)`；两个应用都能访问 `IPS/**`（FMMS 数据范围含 IPS）。两个端口实测均可用。
- **影响**：权限边界、审计主体不清晰；排查时容易看错环境。
- **建议**：文档统一「管理台 29527 / API 29526」；明确 web 只读/写 IPS 的最小权限集。
- **决定（2026-11-22）**：**保持现状**，不统一应用；文档按「管理台 29527 + IPS 应用 / 工位端 29526 + FMMS 应用」说明。

### IPS-042 `fmms` 域实体是旧模型且部分记录无 id `已修复`
- **现象**：`fmms/production/WorkStep` 26 条中多数 `id:null`；`fmms/production/WorkCardPart` 59 条含 `id:null` 与字符串假 id（`wc-h320-sorting-101`）；字段为 snake_case，与 IPS 不兼容。
- **影响**：无法更新/删除；统计与去重失真；web 工步/修理记录仍依赖该域。
- **建议**：迁移到 IPS 实体（WorkStep 建议新增 IPS 工步实例或复用 StepInstance），旧数据归档。

### IPS-043 页面存在无实体承载的字段/分支 `已修复`
- **现象**：web 详情展示 `process_code`、`process_resources`（视频/文档）、零件 `category/scan_barcode`、检测 `is_manual/imageUrls`；IPS 实体均无对应字段。工艺资源（v0.5 §3.4.5 的 `processResources`）在数据模型中没有落点。
- **影响**：相关 UI 恒为空/恒 `-`；v0.5 承诺的「工卡详情看工艺文档/视频」无法实现。
- **建议**：补实体（ProcessResource 子表 + WbsNode/Step 关联）或删除 UI。

### IPS-044 工艺模板/工卡模板/排产版本等实体无页面消费 `不做`
- **现象**：`ProcessTemplate`、`WorkCardTemplate`、`PlanVersion`、`SchedulePlan`、`ActualHoursStats`、`CapacityConfig`、`BomInstance*` 有数据但无任何页面读取（grep 无引用）。
- **影响**：「看似有数据」误导验收；维护成本。
- **建议**：补页面或从演示数据中裁剪。
- **决定（2026-11-22）**：**保留数据，不动**；不补页面、不裁剪。BomInstance 仍被工卡使用、CapacityConfig 已降级，逐项删除有误删风险；验收时不展示即可。

### IPS-045 web 实时刷新覆盖不足 `已修复`
- **现象**：BFF 广播 `workcard.status.changed/progress/part.status.changed/call.received/agv.status`，前端只有 `InspectionBoard` 消费 `collect.frame`；主屏列表、修理/收发看板不刷新；`workcard.pushed` 无广播。
- **影响**：多端协同需手动刷新，演示时状态不同步。
- **建议**：列表与看板订阅 WS，或轮询。

### IPS-046 web 副屏依赖 BroadcastChannel，存在死状态 `不做`
- **现象**：副屏只能靠主屏广播拿卡（`SecondaryScreen.tsx:19,31-38`），直接打开只显示「请先打开一个工卡」；`OPContext` 的 `secondaryTab/selectedPartId/broadcastSelectPart` 与 `navigate` 事件无消费者。
- **影响**：副屏独立使用受限；死代码增加理解成本。
- **建议**：补 URL 参数/路由化，清理死状态。
- **决定（2026-11-22）**：**保持现状**；副屏仍由主屏选卡后广播打开，不做独立 URL 打开，也不做死代码清理（demo 够用）。

### IPS-047 web 工卡列表 CSS 状态类缺失 `已修复`
- **现象**：卡片 class 用 `in_progress/cancelled`（`WorkCardList.tsx:136`），主题只定义 `unaccepted/pending/processing/completed`（`op-theme.css:554-610`）。
- **影响**：执行中/已取消卡片无底色/无状态色。
- **建议**：类名对齐或前端映射。

### IPS-048 web 详情状态显示英文 `已修复`
- **现象**：`WorkCardDetail.tsx:168` 直接渲染 `card.status`（`REPAIRING`），列表却是中文标签。
- **建议**：统一 `WORK_CARD_STATUS_LABELS`。

### IPS-049 web 保存检测结果覆盖已判定项 `已修复`
- **现象**：`InspectionBoard.tsx:110-127` 把所有 items 以 `pending` 提交，BFF 逐项 update（`repositories.ts:262-308`）。
- **影响**：已 PASS 的项被回退为待检。
- **建议**：只提交有测量值/已判定的项。

### IPS-050 web 结卡统计口径错 `已修复`
- **现象**：`web/backend/src/routes/op.routes.ts:170-187` 把检测**项**的合格/不合格数写入工卡 `qualified_parts/unqualified_parts`（字段语义是零件数）。
- **影响**：列表/详情统计失真。
- **建议**：按零件聚合或重命名字段。

### IPS-051 呼叫铃铛 10 分钟窗口 `不做`
- **现象**：`CallStatusButton.tsx:12,26` 只显示 10 分钟内/未超时的呼叫；历史呼叫永远不显示。
- **影响**：演示时需现场发起；历史不可回溯。
- **建议**：改为可展开历史列表。
- **决定（2026-11-22，C10）**：保持现状（只显示 10 分钟内/未超时呼叫），不做历史列表。

### IPS-052 设备注册丢弃连接参数 `已修复`
- **现象**：`DeviceRegister.tsx:30-36` 传 `protocol_type`，`toTool` 不写（`ipsMap.ts:392-405`），实体也无该字段；`connectionParams` 有列但前端不传。
- **影响**：注册后的设备无法按协议采集。
- **建议**：表单补端口/波特率/从站并序列化到 `connectionParams`。

### IPS-053 Tray 槽位状态枚举单一 `已修复`
- **现象**：BFF 只接受 `empty/occupied/reserved`（`web/backend/src/routes/op.routes.ts:627-634`），前端只认 `occupied`。
- **影响**：管理端写入其它值会 400。
- **建议**：与 EADAF 字典对齐并集中定义。
- **修复（2026-11-22，C10）**：按决定去掉 `reserved`，BFF 只接受 `empty/occupied`；现有数据中没有 `reserved`，读取不受影响。

### IPS-054 库存前端乐观更新与后端不一致 `已修复`
- **现象**：`ReceiveBoard.tsx:192-211,500-524` 本地加减库存；后端 `adjust` 在无库存项/出库时可能不扣减（`repositories.ts:334-355`、`op.routes.ts:580-586`）。
- **影响**：刷新后数量回退/错库。
- **建议**：以后端返回为准并重拉。

### IPS-055 页面空态/错误提示误导 `已修复`
- **现象**：工卡详情 404 不提示（`WorkCards/Detail/index.tsx:122-141`）；甘特无条带统一提示「需 plannedDate」，真实原因是工卡为 0（`Gantt/index.tsx:326-329`）；WBS 有工序实例但无工卡时提示「非工卡任务节点」（`Wbs/index.tsx:598-628`）。
- **影响**：排障方向错误。
- **建议**：区分数据缺失/配置缺失/真空态。

### IPS-056 工序发布前置条件与 seed 数据不一致 `已修复`
- **现象**：工序发布要求 `standardHours` + `defaultWorkstationId`（`craft.routes.ts:332-348`）；旧 seed 未写 `defaultWorkstationId`，DRAFT 工序无法发布。
- **影响**：版本与发布流程卡住。
- **建议**：seed/页面创建时补齐必填，或把工位改为发布时选择。

### IPS-057 `WorkCard.status` 8 状态与文档 4 状态未对齐 `已修复`
- **现象**：v0.5 客户端只描述「未接受/待处理/处理中/已完成」；实体有 8 个状态，web BFF 把 5 个映射为 `pending`（`ipsMap.ts:40-49`）。
- **影响**：状态语义丢失（待生效/待修理/齐套挂起/负荷挂起在工位端不可区分）。
- **建议**：文档与 UI 明确 8 状态展示规则，或在 web 增加二级标签。

### IPS-058 文档与实现偏差（v0.5） `不做`
- **现象**：v0.5 §2.2 称「字段定义与 JSON 示例见 3.4.5 节『PCS 下发工卡中的工艺信息内容』」，实际 3.4.5 是「BOP 与 WBS 数据包管理」；文档写 PostgreSQL/Redis/Prisma 技术栈，实现是 EADAF 低代码数据底座 + 无状态 BFF；文档写 PCS 为上游，实际本项目 IPS 即承担 PCS 侧管控职责。
- **影响**：评审/验收口径不一致。
- **建议**：以 v0.6 实现版为准，v0.5 保留为需求基线。
- **决定（2026-11-22）**：**v0.6 为实现版，v0.5 不动**；v0.5 只作为需求基线存档，不再回改。

### IPS-059 演示数据时效性 `记录`
- **现象**：旧 seed 固定写 2026-07 日期；「未来 7 天负荷」「今日呼叫」「检验时间」在演示日全部过期。
- **影响**：页面有数据但图表为 0/全灰。
- **建议**：seed 使用相对今天的日期（本次已实现），演示前一天/当天重跑。
- **执行约定（2026-11-22）**：演示前一天或当天重跑 `seed:demo`，随后跑 `migrate-inspection --fix` 与 `inventory:reconcile --fix`，保证日期、枚举、账实一致。


### IPS-060 工位「区站类型」与「工位类型」混用 `已修复`
- **现象**：EADAF `Workstation.areaType` 只有 8 类区站（无分拣/故检/修理/收发），故检修理线的 5 类工位只能放在自由文本 `stationType`；web 创建工位一律写 `areaType=FAULT_REPAIR`（`ipsMap.ts:204-209`）。
- **影响**：区站分类页统计口径与工位类型不一致；其它区站（分解/清洗/装配/试验）的工位无法参与 5 类工位筛选。
- **建议**：`areaType` 增加产线子类，或新增 `lineType` 字段；文档明确两字段职责。

---

## 四、契约对照速查（实体 ↔ 前端）

| 实体.字段 | EADAF/apis.json | IPS 前端 | web BFF | 结论 |
| --- | --- | --- | --- | --- |
| `WorkCard.status` | 8 值大写 | 8 值大写 | 映射为 4 值展示 | 可用，文档已按 8 状态（IPS-057） |
| `InspectionRecord.result` | `PASS/FAIL/PENDING` | 同上 | 同上（页面/契约直接用大写，无映射） | 已统一（IPS-012，2026-11-22 去掉映射） |
| `MeasurementEquipment.status` | `normal/fault/pending_calibration` | 同上 | 映射 `normal↔online` | 已统一（IPS-011） |
| `WorkCardOutsourcing.status` | `ISSUED/IN_PROGRESS/RETURNED/ACCEPTED/CANCELLED` | 同上 | `created/sent/received/completed/cancelled` | 映射可用（IPS-040） |
| `LineStock.stockType` | string（无枚举） | 无页面 | `outsource_cache/staging/scrap` | 约定值，需文档化；三类库与件级台账已落地（§12） |
| `NotificationLog.status` | string | 4 值 | `sent/accepted/completed/cancelled` | 可用 |
| `TraySlot.slotStatus` | string | `empty/occupied/reserved` | 同 | 可用（IPS-053） |
| `Workstation.areaType` | 8 类区站 | 8 类 | 一律写 `FAULT_REPAIR` | 新增 `lineZone` 表示产线区站（IPS-060） |

---

## 五、SSO 单点登录/登出对齐记录（2026-11-21）

> 本节记录按 EADAF SSO 与参考实现 FPCU2 对齐后的结论、代码位置与实测证据。

### IPS-061 IPS 用户令牌校验可被绕过（安全） `已修复`
- **现象**：`IPS/backend/src/middleware/auth.ts:30-42` 的 `verifyUserToken` 在 `jwt.verify(token, SSO_JWT_SALT)` 失败后回退 `jwt.decode(token)`（不验签）；任意结构合法的 JWT 都会被当作已登录用户。
- **影响**：任何人可伪造用户令牌访问全部 IPS 业务接口（含工卡提交、齐套、配置修改），属于越权高危；同时掩盖了 `SSO_JWT_SALT` 配错的问题（见 IPS-064）。
- **现状**：已删除 `jwt.decode` 回退；验签失败一律 401。实测：用 app_secret 签名的令牌 200，用旧盐值签名的令牌 401。
- **建议**：后续补充 `exp/iss/aud` 校验与密钥轮换。

### IPS-062 应用密钥随仓库提交（安全） `已修复`
- **现象**：`IPS/backend/.env.development` 与 `web/backend/.env.development` 含 `IPS_APP_SECRET`、`FMMS_APP_SECRET`、`SSO_JWT_SALT`，且 `.gitignore` 未排除这两个文件（当前在版本库中）。
- **影响**：拿到仓库即可调用 EADAF 数据 API；密钥泄露后需平台侧轮换。
- **建议**：改用 `.env.local`/环境注入/密钥管理；从仓库移除并轮换；CI 加 secret 扫描。
- **demo 决定（2026-11-22）**：本项目为 demo，不轮换；`.env.local` 按 demo 要求**随仓库保存**（已从 `.gitignore` 移出），实际部署时更新密钥即可。

### IPS-063 IPS 退出未触发 EADAF 单点登出 `已修复`
- **现象**：`AppLayout` 退出只做 `clearAuth()` + 跳本应用登录页，BFF `/auth/logout` 是空实现；EADAF 平台会话与 web 的 BFF 会话都还在，重新打开应用会被自动换票登录（“退不掉”）。
- **影响**：无法实现“一处登出处处登出”，共享终端换人时存在越权风险。
- **现状**：`POST /auth/logout` 返回 `sso_logout_url`；前端整页跳 EADAF `/auth/logout?app=&post_logout_redirect_uri=<BFF>/auth/logged-out`，BFF 新增 `/auth/logged-out` 再转前端登录页（`logged_out=1`）。EADAF 要求回跳与 `redirect_uri` 同源，故中转必须落 BFF。
- **实测**：`sso_logout_url` 含正确 `app` 与 `post_logout_redirect_uri`；`/auth/logged-out` 302 到前端 `/auth/login?logged_out=1`。

### IPS-064 `SSO_JWT_SALT` 与 `app_secret` 不一致 `已修复`
- **现象**：IPS `.env.development` 的 `SSO_JWT_SALT=dev-sso-salt-2026`，而 EADAF 实际用应用统一密钥（`sso_config.client_secret == app_secret`）签发 SSO JWT；本地验签必然失败，之前靠 IPS-061 的 `decode` 回退“看起来正常”。
- **影响**：`/auth/me`、WebSocket 鉴权、任何本地验签逻辑全部失效；且伪造令牌可通行。
- **现状**：`SSO_JWT_SALT` 改为与 `IPS_APP_SECRET` 相同；`config` 在未显式配置时默认复用 app_secret，并在两者不一致时启动告警。
- **注意**：`.env` 只在 BFF 启动时读取，改完必须重启 BFF。

### IPS-065 登录/回调/登出地址写死 localhost `已修复`
- **现象**：IPS 前端 `buildSsoLoginUrl` 默认 `http://localhost:29527`；BFF 回调固定 `config.bff.frontendUrl`（localhost:6082）；web `loginUrl()` 固定 `localhost:5180`、登出回跳固定 `localhost:5181`。
- **影响**：从局域网 IP/其它主机访问时，SSO 回调、登录跳转、登出回跳都会被带回 localhost，表现为“登录后白屏/回到本机登录页”。
- **现状**：两端新增 `publicOrigin` 工具：按请求 Host（含 `X-Forwarded-*`）拼前端/BFF/EADAF 地址，支持 `BFF_PUBLIC_URL` / `FRONTEND_PUBLIC_URL` 覆盖；登录、回调、登出、`sso-config` 全部使用动态地址。
- **实测**：伪造 `Host: 192.168.1.20` 时，sso-config/登录/登出均返回 `192.168.1.20:*` 地址。

### IPS-066 工位端 BFF 会话感知不到 EADAF 单点登出 `已修复`
- **现象**：web BFF `/auth/check` 只判断本地会话是否存在，`/api/op/*` 只验本地会话；EADAF 侧登出后，工位端仍可继续操作直到 access token 过期或 refresh 失败（最长 15 分钟）。EADAF 目前只校验 `backchannel_logout_uri` 格式、未真正发送 `logout_token`，所以 back-channel 端点收不到通知。
- **影响**：“一处登出”在工位端有明显延迟，安全审计不通过。
- **现状**：`/auth/check` 与 `/auth/me` 会带用户 access token 调 EADAF `GET /api/v1/auth/check?app=`；401/403 即删除本机会话并返回 401。按会话 30 秒节流，避免每个请求都打 EADAF；前端 AuthGate 每 60 秒、切回标签页时复查；EADAF 不可达时保持本地会话（网络容错）。
- **后续**：EADAF 实现 back-channel 后，把 `backchannel_logout_uri` 指向 `web/backend` 已有 `/auth/backchannel-logout`，可做到秒级下线。

## 六、验证结论（可复用项）

以下能力实测可用，新数据可直接依赖：

- EADAF `Create/Find/Update/Delete` 四操作、`limit≤100`、顶层字段过滤、`data.item`/`data.items+pagination` 响应形态均正常。
- 文件上传 `POST /api/v1/storage/objects/upload`（`bucketCode=fmms`）正常，返回 `objectId`，`/preview` 可读（本 demo 的形迹盘示意图与缺陷照片均走该通道）。
- `IPS/logistics/TraySlot.hotZone` 以 JSON 字符串存储、前端可解析（0–1 相对坐标）。
- 5 类呼叫类型、形迹盘槽位、工步边 DAG 等旧数据可复用（本次已重建）。
- web 端 `WorkCard.stationType` 精确匹配、副屏看板按类型分发、Tray 模板 `published` 过滤等逻辑与本次种子数据兼容。

---

## 七、建议顺序（Roadmap）

> 更新于 2026-11-22：C1~C12 及 P2~P12 已全部收口，无待决策项；代码侧无待办，demo 数据异常时重跑 `seed:demo`。

1. **已完成/已决定**：P2 EADAF 高级校验、P6 shared 合并、P7 数据保留、P9 v0.6 为准、P11 两套应用保持、P12 副屏保持。
2. **不处理**：P1 密钥轮换、P5 平台清表根因（demo 数据坏了重跑 seed）。
3. **部署/演示**：P3 新环境重放模型与迁移、P4 `fmms` 已清理、P8 演示前重跑、P10 旧 seed 停用。
4. **联调前检查**：`pnpm --filter @ips/backend run demo:verify`、四包 `tsc --noEmit`、`pnpm --filter @fmms/web-bff inventory:verify` / `verify:inspection`、`inventory:reconcile`。

## 八、附录 A：EADAF 数据现状快照（2026-11-21，重建前）

| 实体 | 条数 | 备注 |
| --- | --- | --- |
| Product / Material | 8 / 13 | 含遗留产品与非法 `nodeType` |
| Workstation | **0** | 主链断裂源头 |
| ProcessOperation / Step / Edge / OpMaterial | 40 / 117 / 115 / 26 | 含 10 条小写状态遗留 |
| BopScheme / Node / Edge | 7 / 28 / 26 | 4 个方案无节点 |
| BomScheme / Node | 6 / 9 | 6 个节点父方案不存在（孤儿） |
| FactoryOrder / WorkshopOrder | 8 / 7 | 5 条小写状态 |
| WorkCard | **0** | 执行域全断 |
| WorkCardTask / PlanSlot / Edge / KitReq / Outsourcing | 49 / 49 / 25 / 6 / 1 | 全部 FK 悬空 |
| BopInstance / OperationInstance / StepInstance | 2 / 49 / 19 | 部分可用 |
| WbsNode | 67 | 含 3 条 `order=…00aa` 孤儿 |
| InspectionItem / InspectionRecord | 43 / **0** | 检测项 `partCode` 全空 |
| MeasurementEquipment | **0** | 量具选择为空 |
| TrayTemplate / TraySlot | 1 / 5 | 唯一模板为 `draft` |
| LineStock / Item / Transaction | 0 / 0 / 0 | 线边库全空 |
| NotificationLog / CallType / AgvTask | 9 / 5 / 0 | 呼叫无 workstationId |
| AlertRecord | 13 | 含重复 `ALT-LOAD-F03-001`、非法 `MEDIUM` |
| PlanVersion / SchedulePlan / ActualHoursStats | 3 / 4 / 4 | 无页面消费 |
| fmms 域 | WorkStep 26 / WorkCardPart 59 / WorkStation 5 / InspectionRecord 32 … | 旧架构数据，未迁移 |

## 九、Demo 数据重建说明

- 脚本：`IPS/backend/src/scripts/seed-demo.ts`（命令 `pnpm --filter @ips/backend run seed:demo`）。
- 行为：清空 `IPS/**` 域 → 重建工位/产品/物料/工序/BOM/BOP/令号/实例/工卡/WBS/检验/物流/呼叫/预警/排产基础数据 → 上传示意图与缺陷照片 → 写 fmms 工步（可选）→ 输出汇总计数。
- 只清理 IPS 域与本脚本创建的 `STEP-DEMO-*` 工步，不删除 fmms 域其它系统数据。
- 日期相对运行当天生成，隔天演示前重跑即可刷新时效。
- 检验记录统一写 `PASS/FAIL/PENDING`（IPS-012）；只挂本卡 S03 工步的检测项，跨工序记录跳过并计数（IPS-013）。
- `seed:measure-test` 会为测量演示卡补建工步实例；重跑后建议执行 `migrate-inspection --fix` 与 `inventory:reconcile --fix`（部署手册 §10.5/10.6）。

---

## 十、本轮修复记录（2026-11-21）

> 代码改动均未提交 Git；类型检查 `tsc --noEmit` 四包通过。接口项用临时 BFF（IPS 6091 / web 5190）实测。

| 编号 | 修复内容 | 验证 |
| --- | --- | --- |
| IPS-003 | `/orders/launch` 校验厂级指令/产品/方案状态与型号匹配；生成 BOM 实例、单台计划、WBS 根与 L5、工卡/任务/时段/工步实例/工卡 DAG，补齐 `occupiesPipeline` 等必填；空值剔除 | 实测 4 节点方案投产：4 卡/4 任务/4 时段/12 工步实例/5 WBS/3 边 |
| IPS-005 | `EADAFClient.findAll` 分页拉全；`findItemById` 不再只扫前 100；计划时段按 workstationId 直接过滤，去掉 N+1 | 列表/详情/甘特在 >100 数据量下不截断 |
| IPS-006 | `/engine/run` 读取排产配置、工位产能、历史中位数，按优先级+管道序分配半日时段并写 `WorkCardPlanSlot`，推进令号状态；支持按令号局部重算 | 实测 4 张待生效卡全部派工、写入 dates/slots |
| IPS-007 | 负荷/利用率按 `[今天, 今天+days)` 过滤，容量按 `dailyLoadHours×days`；返回 `horizonDays/capacityHours` | 实测 days=7 只统计窗口内时段，利用率≤1 |
| IPS-011 | 量具状态统一为实体枚举 `normal/fault/pending_calibration`，同步 shared/页面/筛选/旧 seed | 类型检查 + 页面筛选 |
| IPS-017 | 工卡状态守卫：effect/accept/suspend/resume/submit/cancel/recall 校验当前状态，终态拒绝；提交前校验齐套 | 实测已完成卡 accept→409、待生效卡 recall/suspend→409 |
| IPS-018 | `PATCH /workcards/:id/progress` 真正落库并广播 | 实测写入 37 后详情读回 37 |
| IPS-019 | 恢复工卡同时恢复 `occupiesPipeline=true`；取消/召回释放管道 | 代码 + 状态守卫实测 |
| IPS-020 | 齐套 total=0 视为满足 | 实测无需求工卡 `satisfied:true` |
| IPS-021 | 批量顺延同步移动工卡任务/工卡/计划时段，返回 `shiftedTasks/shiftedSlots` | 代码审查 + 接口结构 |
| IPS-022 | 工序结构保存保留工步 ID（已存在逻辑）+ 清理删除项；BOP 结构保存改为保留节点 ID、仅删未保留节点 | 代码审查 |
| IPS-023 | 升版/克隆复制 `name/remark` 与检测项（InspectionItem），新版本不再丢质检配置 | 代码审查 |
| IPS-024 | 投产校验方案必须 PUBLISHED、修理方式/产品型号一致 | 实测错配→400 |
| IPS-025 | CRUD 查询把 `true/false` 转布尔后再下传 EADAF | 实测 `kitRequired=true` 过滤生效 |
| IPS-026 | 甘特接口返回按令号过滤后的 `edges`，不再前端查全库 | 接口含 edges 且无跨令号边 |
| IPS-027 | 新增 `/analytics/work-hour-median?workCardId=`，按 产品型号+修理方式+工序 匹配中位数；WBS 页用它 | 实测返回 2.5h/29 样本（此前取全局第一条） |
| IPS-028 | web BFF 新增 `PATCH /calls/:id/accept`、`/complete`、`/cancel`，写受理人/时间并广播 | 类型检查 + 路由 |
| IPS-029 | `imageUrls` 统一存 `{ urls: string[] }`，读取兼容数组/对象/字符串 | 代码审查 |
| IPS-032 | 新增 AlertRecord 时广播 `alert` 事件，引擎监控可实时收到 | 代码审查 |
| IPS-045 | 工卡列表/详情接入 WebSocket（状态/进度/齐套/零件处置变化自动刷新） | 类型检查 |
| IPS-047 | 工卡卡片补齐 `processing/cancelled` CSS 状态类 | 样式检查 |
| IPS-048 | 工卡详情状态改用中文标签 | 代码审查 |
| IPS-049 | 检测结果保存只提交已判定/有实测值的项，不再把已判定项回退为 pending | 代码审查 |
| IPS-050 | 结卡统计按零件 `disposal_result` 计合格/不合格，不再用检测项数；保存检测结果不再覆盖计数字段 | 代码审查 |
| IPS-052 | 设备注册表单增加协议/串口/IP/端口/波特率，序列化到 `connectionParams` | 代码审查 |
| IPS-054 | 出入库后重新拉取库存，取消本地乐观累加 | 代码审查 |
| IPS-055 | 工卡详情加载失败显示 Alert；甘特/WBS 空态区分“未排产/汇总节点/未关联工卡” | 代码审查 |
| IPS-056 | 工序发布时未指定工位自动补一个启用工位，避免 DRAFT 工序卡死 | 代码审查 |
| IPS-062 | 密钥移到 `.env.local`（demo 项目随仓库保存，不忽略），`.env.development` 只留非敏感配置；两份 env.ts 支持 `.env.local` 覆盖 | 临时 BFF 启动日志显示从 `.env.local` 注入密钥 |

### 遗留

- **IPS-042 已按 §11.2 落地**（web 去 fmms 化、工步/修理记录走 IPS）；`fmms` 旧演示数据已于 2026-11-22 清理（P4），旧服务是否停止发布由平台决定。
- **IPS-062 demo 决定**：不轮换；`.env.local` 按 demo 约定随仓库保存，实际部署时更新密钥。原 P1 已移出待办。
- **IPS-010 平台侧**：BFF 侧校验已上线；EADAF 平台自身仍无校验开关（P2）。

---

## 十一、设计决策落地记录（2026-11-21 第二轮）

> 用户确认了 7 条设计待确认项的处理方向；本轮完成 EADAF 模型扩展、数据清洗、web 端去 fmms 化、容量口径统一。

### 11.1 EADAF 模型扩展（已执行并物化）

| 实体 | 新增字段 | 说明 |
| --- | --- | --- |
| `IPS:master:Material` | `outsourceType`、`outsourceParty` | 委外属性 / 默认委外方 |
| `IPS:production:ScrapRecord` | `scrapCategory` | 报废类别（与 scrapReason 分离） |
| `IPS:production:WorkCardOutsourcing` | `outsourceParty` | 委外方（web BFF 已写入） |
| `IPS:production:WorkCardPart` | `suggestedDisposal`、`category`、`scanBarcode` | 建议处置 / 零件类别 / 扫码条码 |
| `IPS:logistics:InventoryTransaction` | `unit` | 计量单位 |
| `IPS:inspection:InspectionRecord` | `isManual` | 人工采集标记（web BFF 读写映射） |
| `IPS:production:WorkCard` | `processCode`、`processResources` | 工艺编码 / 工艺资源 JSON |
| `IPS:wbs:WbsNode` | `processCode`、`processResources` | 工艺编码 / 工艺资源 JSON（页面实际用 WBS 展示） |
| `IPS:master:Workstation` | `lineZone` | 产线区站；同时把 `stationType/location/ipAddress` 补进写 schema |
| **新增实体** | `IPS:production:RepairRecord` | 替代 `fmms Bop` 的修理记录；含工卡/零件/方法/设备/过程/结论/责任人/状态 |

- 物化目标：`bizdata_mat`（连接 `本地 PostgreSQL（应用库）`），全部 materialize 成功。
- **注意**：EADAF 的 Find/Create/Update 服务是按旧字段生成的显式 SQL；新增字段后已同步把相关服务的 `definition_script` 改为动态 `SELECT *` / Gateway 自动 INSERT/UPDATE，并补 `parameters_schema`。改完需重启 EADAF 后端（nodemon）才刷新缓存。
- 新实体 API 服务：克隆 `ScrapRecord` 的 Find/Create/Update/Delete 服务生成 `IPS/production/RepairRecord*`，已实测可创建/查询/删除。

### 11.2 其余决策落地

| 编号 | 决策 | 落地 |
| --- | --- | --- |
| IPS-010 | 平台层启用 schema 校验 + 历史数据清洗 | BFF 侧新增 `schemaMeta.ts`（由 apis.json 生成），CRUD 创建/更新前校验必填与枚举，非法值返回 400；新增 `scripts/cleanup-invalid-data.ts`（默认 dry-run，`--fix` 写回），本轮已清洗 13 条检验结果枚举（qualified→PASS 等）。EADAF 平台自身尚未提供开关，需平台侧后续实现 |
| IPS-015 | 补 EADAF 字段 | 见 11.1，已补 Material/ScrapRecord/Outsourcing/WorkCardPart/InventoryTransaction 字段 |
| IPS-030 | 统一以 WorkstationCapacity（按生效日期）为准 | 抽出 `effectiveCapacityOf()`，排产引擎、工位负荷、利用率统一使用；接口返回 `capacitySource/effectiveFrom/pipelineCapacityFactor`；`CapacityConfig` 降级为遗留表，不再参与计算 |
| IPS-042 | FMMS 域不再使用（EADAF 中不删除），IPS 缺的补上 | web BFF 的 WorkStep 改读 `IPS/production/StepInstance`；修理记录改读 `IPS/production/RepairRecord`；工步/检测项/零件均走 IPS；web seed 不再写 fmms WorkStep；`fmms` 历史数据保留未删 |
| IPS-043 | 在 IPS 里补字段 | `processCode/processResources` 落 WbsNode/WorkCard；`WorkCardPart.category/scanBarcode`；`InspectionRecord.isManual`；web 映射已就绪 |
| IPS-057 | 文档按 8 状态修改 | 文档 §3.3 已改为 8 状态并标注状态机守卫；EADAF 遗留 10 项枚举 `IPS:WorkCardStatus` 已对齐为同一套 8 项；实体实际使用 `IPS:production:WorkCardStatus`（8 项） |
| IPS-060 | 区站加属性 | `Workstation.lineZone` 表示产线区域（SORTING/INSPECTION/REPAIR/RECEIVE_SEND/…），与平台 `areaType`、执行类型 `stationType` 三者分离；11 个工位已回填，seed-demo 同步；工位配置页新增“产线区站”列/表单项 |

### 11.3 本轮验证

- 四包 `tsc --noEmit` 通过。
- EADAF 新字段实测：Workstation.lineZone、Material.outsourceType/outsourceParty、WorkCardPart.suggestedDisposal/category/scanBarcode、WbsNode.processCode 写入后可读回。
- 新实体 RepairRecord 创建/查询/删除通过；web BFF 通过 repositories 实测工步（StepInstance→WorkStep 映射）、按工卡汇总检测项、修理记录创建删除。
- CRUD 校验实测：非法 WorkCard.status/priority 返回 400 并列出允许枚举。
- 容量口径实测：`/analytics/utilization`、`/load/workstations` 返回 `capacitySource=WorkstationCapacity`，利用率按窗口产能计算。
- 数据清洗后 `cleanup-invalid-data` dry-run 为 0；`demo:verify` PASS。

---

## 十二、线边库整改（2026-11-22）

> 针对收发副屏线边库的专项评审与整改。评审文档：`docs/收发站-线边库设计评审.md`。

### 12.1 EADAF 模型扩展（已执行并物化）

| 实体 | 新增字段 | 说明 |
| --- | --- | --- |
| `IPS:logistics:LineStockItem` | `barcode`、`sourceCardId`、`sourcePartId`、`status`、`unit`、`binCode` | 件级/批次台账（来源工卡零件 + 条码）、在库状态、单位、货位 |
| `IPS:logistics:InventoryTransaction` | `workCardId`、`workCardPartId`、`stockItemId`、`sourceDocType`、`sourceDocNo`、`targetStockId`、`reason`、`operatorId`、`relatedBarcode` | 单据闭环（工卡/委外/报废/交接/盘点）与移库目标 |
| `IPS:production:WorkCardPart` | `logisticsStatus`、`stockItemId` | 收发状态独立承载，不再借用检测状态 |

- 迁移脚本：`web/backend/src/scripts/extend-inventory-model.ts`（默认 dry-run，`--apply` 写模型并物化；幂等，换环境可重跑）。
- 实测：新增字段可通过应用令牌 Create/Find/Update 读写；无需改服务 `definition_script`（现有 Find/Create 已是动态 `SELECT *` / Gateway INSERT）。

### 12.2 已修复

| 编号 | 问题 | 落地 |
| --- | --- | --- |
| IPS-067 | 收发状态复用 `WorkCardPart.status`，`done` 零件被禁用 | 新增 `logisticsStatus`，收发状态由流水推导，页面不再看 `status` |
| IPS-068 | 多选合并流水 + 逗号拼接 `partCode`，产生假库存物料 | 一笔请求只对应一个零件；后端禁止合并；实测不再产生拼接物料 |
| IPS-069 | 刷新后又本地加减造成双重记账（IPS-054 回归） | 页面取消全部本地数量修改，一律以服务端返回为准 |
| IPS-070 | 收发登记不落库，可重复登记 | `logisticsStatus/stockItemId` 落库 + 流水 `workCardPartId` 反查；重复动作返回 409 |
| IPS-071 | 流水仅存前端内存、无查询接口 | 新增 `GET /inventory/transactions`，副屏读服务端流水 |
| IPS-072 | 动作/去向未入库，仅 remark 文本 | 流水写 `reason/sourceDocType/sourceDocNo/targetStockId`；实测可按工卡/单据反查 |
| IPS-073 | 委外收发不驱动委外单 | **C2 已修**：发运→`IN_PROGRESS`、返回→`RETURNED`、复检接受→`ACCEPTED`；缺单时发运自动建单；新增「复检合格接收」动作 |
| IPS-074 | 报废单与报废库存无关联、无出库凭证 | **C1/C5 已修**：`SCRAP_IN` 回填 `ScrapRecord.scrapNo`；出库流水记经办人/时间/物料/数量，按决定不做凭证附件 |
| IPS-075 | 立库交接记无库流水、无交接单/AGV | 新增 `POST /inventory/handover`：生成 `AgvTask`（含 `workCardId`）+ 交接单号写入流水；中间步骤不再记账 |
| IPS-078 | 流水与结存非原子写入 | 写序改为「结存 → 流水 → 零件状态」，失败按逆序补偿；仍有极小补偿失败窗口（无平台事务） |
| IPS-079 | 库存仅物料级、无条码，无法扫码追溯 | `LineStockItem` 增加条码/来源工卡/来源零件/货位；出库按批次；页面支持扫码/关键字定位 |

### 12.3 已决策不做

| 编号 | 问题 | 决定（2026-11-22） |
| --- | --- | --- |
| IPS-076 | 盘点单/差异审批未建实体 | **不做**（C7）；保留 `ADJUST_IN/ADJUST_OUT` + `reconcile-inventory.ts --fix` 做账实调整 |
| IPS-077 | 角色权限未落地（器材保管工） | **不做**账权分离/双人复核（C8）；串件另设两个权限（见 §14.3） |
| — | 立库 WES 回执 | **不做**（C4）；`AgvTask` 只到「任务创建」 |

### 12.4 验证

- `pnpm --filter @fmms/web-bff inventory:verify`：件级入库、重复拦截、移库、报废出库、业务类型校验、强制原因、立库交接、总览，真机通过并清理。
- `pnpm --filter @fmms/web-bff inventory:verify:http`：进程内启动 BFF + 真会话，走 overview/transaction/transactions/handover，通过并清理。
- `pnpm --filter @fmms/web-bff inventory:reconcile`：8 个（库区×零件）全部一致（整改前 5 个差异，已按结存补记期初调整流水）。
- 前端 `tsc --noEmit`、`vite build` 通过；两包 typecheck 通过。

---

## 十三、故检数据模型整改（2026-11-22 第二轮）

> 对应 IPS-012/013/014（原「数据侧规避」）。本轮**未改 EADAF 模型**，只统一枚举/关联语义并迁移数据。

### 13.1 代码

| 位置 | 变化 |
| --- | --- |
| `packages/shared` | `INSPECTION_RESULTS = PASS/FAIL/PENDING`；`InspectionResultData.summary` 键改 `PASS/FAIL/PENDING`；`InspectionItem.process_step_id`、`InspectionRecord.step_instance_id`、`WorkCard.operation_instance_id`、`WorkStep.process_step_id` |
| `web/backend/src/eadaf/ipsMap.ts` | 删除 `TO/FROM_INSPECTION_RESULT` 映射；`toInspectionRecord` 不再写占位工步/检测项；补 `process_step_id/operation_instance_id` |
| `web/backend/src/eadaf/repositories.ts` | 新增 `stepInstanceRepo`、`inspectionItemRepo.listByProcessStep/getById/update`、`stepInstancesByProcess`；重写 `listByWorkCard`（工步实例 + 本卡零件过滤）；`saveInspectionResultData` 校验枚举、解析真实工步、禁止脏引用；`recordsToInspectionResult` 汇总键改大写 |
| `web/frontend` | 故检副屏判定/汇总/采集回填全部大写；新增「工步」列与工步筛选；处置页结果类型改 `PASS/FAIL`；CSS `is-pass/is-fail` |
| `web/backend/src/scripts/seed.ts` | 检验项补 `part_code = P-INS-00x`，样例记录改 PASS |
| `IPS/backend/src/scripts/seed-demo.ts` | 检验记录只挂本卡 S03 工步；跨工序记录跳过并计数 |
| `IPS/backend/src/scripts/seed-measurement-card.ts` | 为测量演示卡创建 S01 工步实例，记录写真实 stepInstanceId（不再占位）；`snapshot` 检测项 partCode 改 `MAT-MEAS-DEMO` |

### 13.2 数据迁移（已在本机执行）

```powershell
cd web/backend
pnpm exec tsx src/scripts/migrate-inspection.ts --fix --drop-invalid-records
```

- 结果大小写：现网 26 条检验记录全部为 `PASS/FAIL/PENDING`（原已大写，脚本幂等）。
- 工步回填：占位 `stepInstanceId` 由 14 条降为 0（测量演示卡重建后自带工步实例）。
- partCode：`snapshot` 由 `作动筒MK-327` 改为 `MAT-MEAS-DEMO`。
- 错链记录：删除 1 条（`07b51a88…`，检测项属 OP-INS-002、记录工步属 OP-INS-001，无法通过改工步修复）。

### 13.3 验证

- `verify-inspection`：34 检测项 / 26 记录 / 139 工步实例 / 16 张故检卡 → **全部通过**（枚举、工步关联、partCode、按卡过滤均满足）。
- `verify-inspection-http`：进程内 BFF + 真会话 → 检测项带 process_step_id、小写结果 400、写入记录带真实 StepInstance、详情汇总口径一致 → **通过**（临时记录已清理）。
- 四包 typecheck 通过；web 前后端 build 通过。

---

## 十四、C1~C12 决策落地记录（2026-11-22）

> 用户逐条确认了 C1~C12；代码、模型、权限与旧数据均已按决策处理。验证脚本：`verify-inventory-http.ts`（覆盖 C1/C2/C5/C6/C9）。

### 14.1 报废入账（C1/C5）

- `SCRAP_IN` 仍只由收发执行（物理确认后入账）；写流水前按「工卡 + 物料编码」找最新 `ScrapRecord`，把 `scrapNo` 写入 `source_doc_no`；找不到单不阻断（演示件可能没走报废单）。
- 流水本身即凭证：`operator_id/operator_name`、`transaction_time`、`part_code/part_name`、`quantity`、`reason` 全部落库；按 C5 不做附件/审批字段。
- 实现：`services/inventory.ts` 中 `sourceDocNo` 解析；`scrapRepo.list({workCardId})` 在加载上下文时一次取回。

### 14.2 委外状态回写（C2）

- 新增动作 `OUTSOURCE_ACCEPT`（复检合格接收，`direction=event`，不改库存，只把零件置回 `IN_STOCK`）。
- `syncOutsource()` 按阶段回写 `WorkCardOutsourcing`：发运→`IN_PROGRESS`+`issuedAt`、返回→`RETURNED`+`returnedAt`、复检→`ACCEPTED`+`acceptedAt`；该零件没有委外单时，发运自动建一张（`WW-<时间戳>`）。
- `mapOutsource` 改为返回 IPS 原始状态，页面按 `ISSUED/IN_PROGRESS/RETURNED/ACCEPTED/CANCELLED` 展示；委外单表增加「接受」时间列。
- 委外 Tab 增加「复检合格接收」动作；返回验收后零件进入暂存待复检，复检合格后仍可做立库交接。

### 14.3 串件审批（C6）

- 新增三个事件动作：`LINE_ISSUE_REQUEST`（申请）、`LINE_ISSUE_APPROVE`（通过）、`LINE_ISSUE_REJECT`（驳回）。事件只写流水、不动库存；`currentStockType` 会跳过事件，因此待审批期间零件仍在库。
- 状态机：申请前必须在库；已有待审批/已通过不能重复申请；通过/驳回必须存在待审批申请；`LINE_ISSUE` 出库前必须有 `LINE_ISSUE_APPROVE`，否则 `409 INVENTORY_NOT_APPROVED`（**不允许先出后补账**）。
- 权限：`line_issue:request`（BUTTON / create）、`line_issue:approve`（BUTTON / update），已在 EADAF 创建（脚本 `setup-line-issue-permissions.ts`）；BFF 用会话里的**用户令牌**查 `/auth/check` + `/permissions/users/:id`，`SUPER_ADMIN` 直通；两者都不能用应用令牌。角色分配需管理员在 EADAF 控制台完成。
- 页面：线边库新增「串件审批（本卡零件）」表，按权限显示「发起申请 / 审批通过 / 驳回 / 串件出库」；未审批时出库选项不显示。

### 14.4 大件与货位（C9）

- 大件判定改读 IPS 物料：`Material.nodeType === 'PART_LARGE'`（`category` 仅旧数据兜底），不再依赖工卡零件上的演示标记。
- `Material` 新增 `binCode`（默认货位），已通过 `extend-inventory-model.ts --apply` 建模并物化；`backfill-material-bin.ts --fix` 按物料类型回填 19 条（D-01~D-06）。
- 入库创建批次时写入 `bin_code`；页面货位列显示物料默认货位。货位维护入口是 IPS 物料主数据（当前可用 EADAF 控制台，IPS 页面未单做）。

### 14.5 槽位与呼叫（C10）

- 形迹槽位 `slotStatus` 只允许 `empty/occupied`，BFF 删除 `reserved` 分支；现有数据无 `reserved`。
- 呼叫铃铛保持 10 分钟窗口，不做历史列表。

### 14.6 工作台口径（C11）

- IPS 工作台统计卡补全 8 状态：待生效、待接受、待修理、修理中、齐套挂起、负荷挂起、已完成、已取消；每张卡按对应状态查询，布局改为每行 8 列（`lg=3`）。

### 14.7 占位 UUID（C12）

- 删除 `PLACEHOLDER_WORKSHOP_ORDER` 与 `randomUUID()`；`toWorkCard` 创建必须带 `workshop_order_id` + `operation_instance_id`，`toOutsource` 必须带 `workCardId`，`toWbs` 必须带 `workshop_order_id`，缺失直接报错。
- 旧 `web/backend/src/scripts/seed.ts` 默认停用（打印提示后退出），确需运行加 `--legacy`；演示统一走 `seed:demo`。
- 现网检查：0 张工卡使用占位令号、0 张委外单无工卡。

### 14.8 旧演示数据清理（P4）

- 新增 `cleanup-legacy-demo.ts`（默认 dry-run，`--apply` 前整表备份到 `web/backend/data/legacy-demo-backup-*.json`）。
- 已删除 `fmms/**` 旧架构数据 296 条：流水 25、线边库明细 5、线边库 7、检验记录 22、AGV 任务 8、委外单 2、修理记录 6、工步 158、工卡零件 58、工位 5。
- 剩 7 条 `id=null` 的旧记录无法按 id 删除（应用已不读取）；IPS 侧外键检查 0 孤儿。

### 14.9 验证汇总

```powershell
cd web/backend
pnpm exec tsx src/scripts/verify-inventory-http.ts     # 入库/重复/串件/C2/C9/C1/交接 全部通过
pnpm exec tsx src/scripts/setup-line-issue-permissions.ts   # 两条权限已存在
pnpm exec tsx src/scripts/cleanup-legacy-demo.ts        # 仅剩 7 条 id=null
```

- `verify-inventory-http`：overview 权限 true → 入库 200 / 重复 409 → 串件申请→未审批出库 409→审批→出库 → 委外三段状态 → 大件 → 货位 → 报废单号/经办人 → 立库交接（AGV + 交接单号）→ 清理无残留。
- `web/backend`、`web/frontend`、`IPS/frontend` typecheck 通过；前端 build 通过。
- BFF 已重启并加载新代码（见部署手册 §2 的启动方式）。
- shared 合并后 IPS backend/frontend 已重启（6081/6082），`demo:verify` 全部通过；web BFF（5180）未受影响。

---

## 十五、安灯颜色与轮询（2026-11-22）

- **呼叫类型**：`IPS:service:CallType` 新增 `lightColor`（`red` / `yellow`），呼叫类型页（2026-12-15 起路径 `/master/call-types`，原 `/line/call-types` 重定向）去掉发声/声音，改为红灯/黄灯选择；已有 5 个类型已迁移（工具/设备故障红，技术/人员/物料黄）。
- **发起呼叫**：`POST /api/op/call` 现在必须带 `station_code`，缺工位或工位不存在返回 400；`NotificationLog` 按工位落库。
- **轮询 API**：`GET /api/andon/status?workstation_code=OP02-1`（web BFF 5180，无会话，供 measurement-exe）。只统计该工位 `sent/accepted` 的呼叫，红灯优先，无活动呼叫返回绿灯；响应含 `status/light/message/taskId/updatedAt/workstationCode`。（2026-11-22 晚状态机改为「已接受绿灯、完成熄灭」，见 §十六）
- **measurement-exe**：通用设置新增工位编号（`config.json` 顶层 `workstationCode`）；安灯轮询自动追加 `workstation_code`；启用安灯时地址为空也允许保存（只不轮询），修复“启用后重开又变未启用”的问题。
- **限制**：轮询接口未做会话鉴权，按本机/内网使用设计；正式环境建议加 IP 白名单或反向代理鉴权。
- **验证**：`OP02-2` 返回 red（工具故障），`OP02-1` 返回 yellow（技术求助），`OP04` 返回 green；measurement-exe 重启后 `enabled=true` 与 `workstationCode=OP02-1` 仍保留，实际轮询到 `yellow`；C++ Release 构建通过。

---

## 十六、安灯状态机与通知接收端续期（2026-11-22 晚）

- **安灯状态机**：`GET /api/andon/status` 改为按呼叫状态取灯色：还有 `sent` 的呼叫 → 按类型 `lightColor` 亮红/黄（红灯优先）；只剩 `accepted` → `green`；全部 `completed` / `cancelled` → `off`（三色全灭）。响应新增 `callStatus`；已接受时 `message` 追加「（某某 已接受）」。measurement-exe 不用改，`off` 本来就映射到三通道全断。
- **验证**（OP03）：空闲 `off` → 发 `equipment_fault` 变 `red` → 接受后 `green`（message `修理设备故障：红灯联调（刘技术员 已接受）`）→ 完成回 `off`；`material` 发出 `yellow` → 取消回 `off`。测试流水已删除。
- **通知接收端续期**：`POST /api/ips/session/refresh` 原来放在 `callConfigRouter` 里，但先挂载的 `sortingGuideRouter` 顶层 `use(authenticate)` 会把它拦成 401「未认证：缺少 token」，access token 15 分钟到期后通知程序只能提示重新登录。改为独立的 `sessionRouter`，在 `app.ts` 中挂到其它 `/api/ips` 路由之前。
- **验证**：IPS BFF（6081）重启后，通知程序下一次轮询自动换到新 token（`config.json` 的 `iat` 更新、refreshToken 轮换），`/api/ips/my-roles` 返回 200。
- **重启**：IPS BFF 6081、web BFF 5180 已重启并加载新代码；通知程序未重启，靠自身轮询恢复。

---

## 十七、全流程模拟（PCS 工厂令号 → 完成工卡）发现（2026-12-14）

> 完整过程、数据核对与复现步骤见 [IPS-PCS到完工全流程模拟测试报告.md](IPS-PCS到完工全流程模拟测试报告.md)。本轮脚本：`IPS/backend/scripts/simulate-pcs-flow.mjs`（`sim:pcs-flow`）。
> **修复与复测结果见 §十九（同日修复；下列为修复前快照，保留追溯）。**

**已修复并复测**
- **IPS-067** 投产未按 BOP `sortOrder` 排序 → 工卡顺序/编号、工卡依赖 DAG、WBS L5、管道顺序错乱 `已修复`：`bopOperationNodeRepo.listByScheme`、`processStepRepo.listByOperation` 排序。
- **IPS-068** 排产重算不替换投产预置计划时段 → 甘特/计划时段与派工日期不一致、工时错 `已修复`：引擎重算前清空待生效工卡旧时段并重建，同时剔除其产能占用。
- **IPS-069** 排产只更新工卡计划、不更新单台计划任务 → 甘特仍显示投产日期 `已修复`：引擎同步 `WorkCardTask.plannedDate/plannedHalfDay`。
- **IPS-070** 工步/工卡列表顺序随机（EADAF Find 无排序） `已修复`：`stepInstanceRepo.listByOperation` 按 `stepNo`、`getOrderOverview` 按 `pipelineOrder/workCardNo` 排序。

**待决策 / 未修复**
- **IPS-071** 令号/WBS 完工闭环缺失（工卡全 `REPAIR_DONE` 后令号仍 `IN_PROGRESS`、WBS 仍 `PENDING_EFFECTIVE`、甘特仍「生产中」，无完工动作） `待决策`。
- **IPS-072** 工步实例无执行闭环（全部 `PENDING`；OPWeb 不回写工步，工卡详情仍「检验结果 -/待检」；提交不校验必检项） `待决策`。
- **IPS-073** 【**P0 确认阻塞**】工卡编号规则冲突：`WO-CH-202612-01` → `WC-2-01-001`；工卡号后 4 位只有「月尾位+序号」，同月同序号不同修理方式（`WO-CH`/`WO-DE`/`WO-UL`）+ 自动取号会生成相同工卡号 → 工艺链路复测中默认取号投产直接报 EADAF 唯一约束错误（`ips_work_card_workCardNo_key`）；同时 `getByNo` 存在命中错误卡风险。证据与复现见 [工艺链路报告 §4.1](IPS-工艺BOM维修方案全流程模拟测试报告.md) `待决策`。
- **IPS-074** 投产后未生成 `WorkCardPart` / `WorkCardKitRequirement`（齐套恒通过、结卡合格件数为空、件级链路脱节） `待决策`。
- **IPS-075** 流程约束弱：排产不按工卡依赖拓扑（N06 早于 N05）、OPWeb 接受/提交不校验前序与是否已接受、不校验必检项 `待决策`。
- **IPS-076** 排产忽略令号计划窗口（计划 12-15 起，引擎从 12-14 起排） `待决策`。
- **IPS-077** PCS 回传未实现（仅入站；`PCS上报触发说明` 仍待联调） `待联调`。
- **IPS-078** OVERHAUL 方案 6 道工序挂 `stationType` 为空的专机工位（WS-DIS/WASH/ASM/TEST），OPWeb 五类工位选不到（静态发现） `待处理`。
- **IPS-079** 展示类：令号详情状态原始枚举 `IN_PROGRESS`；OPWeb 工卡详情产品/令号为空；OPWeb 默认停在无检验项的 S01 `待处理`。

---

## 十八、工艺链路复测（物料 → BOM → 工序/检验项 → 维修方案 → 完工）发现（2026-12-14）

> 完整过程、负向校验与截图见 [IPS-工艺BOM维修方案全流程模拟测试报告.md](IPS-工艺BOM维修方案全流程模拟测试报告.md)。脚本：`IPS/backend/scripts/simulate-craft-flow.mjs`（`sim:craft-flow`）。
> **修复与复测结果见 §十九（同日修复；下列为修复前快照，保留追溯）。**

**本轮确认 / 新增**
- **IPS-073 升级 P0**：默认取号投产 `WO-DE-202612-01` 与既有 `WO-CH-202612-01` 工卡号重复（`WC-2-01-001/002`），EADAF 唯一约束报错导致投产失败；显式 `WO-DE-202612-02` 绕过（详见 §4.1）。
- **IPS-080** 投产失败非原子：失败后残留 `WO-DE-202612-01`（0 卡）+ BOM 实例 + BOP 实例 + 单台计划 + WBS 根，需手工清理 `待决策`（P1）。
- **IPS-081** 标准工序无名称：新建弹窗/`POST /process-operations`/列表/详情均无 `name` 入口；BOP 节点与投产后工卡名称退化为编码 `OP-SIM-001`（P2）。
- **IPS-082** BOP 关联 BOM 下拉只显示 `A320 v1`（多 BOM 不可区分）；工序列只显示 `OP-SIM-001 v1`；BOP 列表「更新时间」为空 `-`（P2）。
- **IPS-083** 工序详情文案「工序完工条件：末端工步完成且强制检验点均合格后方可报完工」与实际不符：提交工卡不校验工步/检验项（本轮全部 PASS 未触发差异，但规则未落地）（P1，与 IPS-072 同源）。
- **IPS-074 再次确认**：`OP-SIM-002` 工序 `kitRequired=true`、材料 `kitCheck=true`，投产后该卡仍 `kitRequirements=0`、`parts=0`、`qualifiedCount=null`。

**本轮通过项**
- 物料新建、BOM 新建/结构/校验/发布/展开/只读；负向：空 BOM 发布、重复发布、已发布改结构均被拒。
- 工序/工步/检验点/检验项（StepForm）/材料挂载；负向：引用草稿工序被拒、BOP 未关联 BOM 发布被拒；工序发布校验（工时/工位）生效。
- BOP 结构（N01→N02 + 拓扑预览）/发布/关联新 BOM；工序材料发布后自动匹配 BOM 位置（项号 1.1.1、路径 `/1/1.1/1.1.1`）。
- 新 BOM/BOP 投产：BOM 实例 4 节点（项号/路径/用量/单位）正确、BOP 实例冻结 v1；2 卡派工、OPWeb 接受/检验/保存 3 条记录/提交完工均成功。

---

## 十九、修复与补测（2026-12-14 晚）

> 针对 §十七/§十八 的修复与复测，以及版本/引用/标签/族/替代等原先未覆盖路径的补测。
> 脚本：`simulate-pcs-flow.mjs`（新增断言）、`simulate-craft-flow.mjs`（新增断言）、`qa-regression.mjs`（`qa:regression`，23 项）、`qa-craft-regression.mjs`（`qa:craft-regression`，29 项）。
> 结果快照（`IPS/backend/.tmp/`，gitignored）：`pcs-flow-final.json`、`craft-flow-final.json`、`qa-regression-final.json`、`qa-craft-final.json`。
> 复测批次：PCS 流程 8/8 断言通过（令号 `WO-CH-202612-02`，8 卡 `WC-CH-202612-02-001..008`）；工艺流程 9/9 断言通过（令号 `WO-DE-202612-01`，2 卡 `WC-DE-202612-01-001/002`，`--tag=SIM2`）；QA 回归 23/23；工艺补测 29/29。

### 19.1 已修复并复测

| 编号 | 修复内容 | 复测证据 |
| --- | --- | --- |
| IPS-071 | 令号/WBS 完工闭环：IPS `repositories.ts` 新增 `syncOrderStatusAfterCardChange`（OPWeb 侧同口径）：接受→该卡 WBS 任务节点 `REPAIRING`；提交→`REPAIR_DONE`；令号下全部工卡终态（`REPAIR_DONE`/`CANCELLED`）→令号 `COMPLETED`（全取消则 `CANCELLED`）、WBS 根与任务节点收口 | PCS：`WO-CH-202612-02` 8 卡全 `REPAIR_DONE` → 令号 `COMPLETED`、WBS 根/L5 `REPAIR_DONE`；工艺：`WO-DE-202612-01` 同；QA D5/D11/D12 |
| IPS-072 / IPS-083 | 工步/检验闭环：OPWeb 保存检验结果即回写 `StepInstance.inspectionResult/status`（PASS/FAIL→DONE，PENDING 保持）；IPS 工卡详情保存检验同步置 DONE；IPS/OPWeb 提交校验「强制检验点（有检验项且 `isMandatoryInspection`）必须 PASS」，不通过 400；**先校验、后落库**（失败不留检验记录、不改工步 DONE）；提交成功后全部工步收口 `DONE` | QA D6（FAIL 被拒且记录 0、卡仍 `REPAIRING`）、D7（PASS→S03:DONE:PASS）、D9/D10（齐套/必检分别拦截）；PCS 8 卡工步 `S01..S03 DONE`、检验记录 11 条、S03 PASS；craft 卡 001/002 S03 PASS |
| IPS-073 | 工卡编号改为 `WC-{车间令号去前缀}-{3 位流水}`（`WO-CH-202612-01` → `WC-CH-202612-01-001`；旧/自定义令号 `1101` → `WC-1101-001`）；同月不同修理方式不再重号；投产前预检「车间令号已存在」「预测工卡号已存在」；`genWorkCardNo` 调用处传 `workshopOrderNoPrefix`；通用设置页/技术方案同步规则 | QA A1（80 卡无重号）、A2（新规则 10 卡）、A3（`WO-CH-202612-02` 与 `WO-DE-202612-01` 同月并存）；C1/C2/C3；PCS/craft 新卡号 |
| IPS-080 | 投产原子性：新增 `LaunchCreated` 跟踪令号/BOM 实例/BOM 节点/BOP 实例/单台计划/WBS/工序实例/工卡/任务/时段/工步/依赖边/零件/齐套需求，异常按逆序补偿删除；预检全部前移到创建之前（BOP 工序引用、令号唯一、预测工卡号唯一） | QA C2（重复令号 400，令号/工卡计数不变）、C3（占位卡导致预测工卡号冲突 400，未创建令号、无残留）；PCS 流程首轮失败后 `--cleanup` 可清干净（含新增 parts/kits） |
| IPS-074 | 零件/齐套实例化：投产按「工序材料 ∪ BOM 中命中本卡检验项 `partCode` 的物料；无工序材料时取 BOM 非根节点」生成 `WorkCardPart`（`partCode=Material.materialNo`、条码、数量）；按 `kitRequired` 且工序材料 `kitCheck=true` 生成 `WorkCardKitRequirement`（`satisfied=false`）；新增 `POST /api/ips/workcards/:id/kit/confirm`（Kit 页「齐套确认满足」/逐项「标记满足」）；OPWeb 提交增加齐套校验（与 IPS 同口径）；提交按零件统计 `qualifiedCount/unqualifiedCount`；`WorkCardPart.status` 写入用 EADAF 大写枚举，web 映射大小写归一；`listByWorkCard` 不再对有工步的卡按 `partCode` 全库兜底 | QA D1（parts=3、kitReq=1）、D9（齐套未满足 400）、D11/D12（确认后提交，qualified=parts）；PCS 8 卡 parts 2~5、qualified 等于 parts、kit 2/3 项确认；craft 001 parts=3、002 parts=1/kit=1/qualified=1 |
| IPS-075 | 流程约束：排产按强制 NORMAL 边拓扑（前序完成后下一半日才可排）；IPS/OPWeb 接受与提交均校验前序（强制 NORMAL 边的前序须 `REPAIR_DONE`/`CANCELLED`）；OPWeb accept 区分原始状态（`PENDING_EFFECTIVE`/`KIT_SUSPENDED`/`LOAD_SUSPENDED` 不可直接接受，须 `PENDING_ACCEPT`/`PENDING_REPAIR`）；submit 要求 `REPAIRING`；演示兼容开关 `IPS_FLOW_GUARDS=off`（关闭前序/必检，状态机与齐套仍生效） | QA D2（未接受提交 409）、D3（前序未完成接受 409，OPWeb+IPS）、D4/D8/D13（重复接受/完成卡再次操作 409）；C6 DAG；PCS/craft 顺序执行通过 |
| IPS-076 | 排产计划窗口：最早开始 = `max(今天, 令号 planStartDate)` 并与前序结束后的下一半日取晚；排产窗口覆盖令号最晚 `planEndDate` + 7 天（上限 60 天）；超出 `planEndDate` 输出日志提示 | QA C5（计划 12-20 起，两卡排 12-21AM/PM）、C6（后序开始晚于前序结束）；PCS 新令号计划 12-15 起，无早于 12-15 的时段 |
| IPS-078 | 专机工位可见性（数据归类方案）：`WS-DIS/WASH/ASM` → `repair`、`WS-TEST` → `inspection_large`、`WS-STORE` → `receive_send`、`WS-EXC` → `repair`；`seed-demo.ts` 同步；已将存量 10 张 `stationType` 为空工卡按所在工位回填 | QA E1：大修令号 22 卡中 4 张专机卡（WS-DIS/WASH/ASM/TEST）在 OPWeb `repair`/`inspection_large` 工位与工卡列表均可见；`repair` 5 个工位、`inspection_large` 2 个工位 |
| IPS-079 | 展示修复：令号详情状态用中文 Tag（`RELEASED/IN_PROGRESS/COMPLETED/CANCELLED`）；OPWeb 卡列表/详情 JOIN 令号、产品、架次工厂令号，回填 `product_name/order_no/batch_no/serial_no/product_model`；`mapStepInstance` 增加 `is_inspection_point`、卡详情返回 `inspection_items`，OPWeb 首开自动定位「含检验项的检验点工步」，后续刷新不重置；IPS 检验结果随保存回写 | QA D6/D7 工步 `S03:PASS`；craft 工步 PASS；`mapPart` 等 typecheck 通过；接口字段见 `web/backend` `repositories.ts`/`op.routes.ts`（产品/令号/序列号字段已返回） |
| IPS-081 | 工序名称：`POST /process-operations` 与结构保存支持 `name`；新建弹窗/列表/详情展示名称；BOP 节点、投产后工卡名取工序名；工序克隆保留 `name` | craft verify：工序名非空、工卡名=工序名（`OP-SIM2-001`/`OP-SIM2-002` → 卡名）；QA H2 `name=大件故检与缺陷评估` |
| IPS-082 | BOM/BOP 可读性：BOP 关联 BOM 下拉与列表显示「编号 · 名称 · v版本」；工序列显示「编码 · 名称 v版本」；BOP 列表新增「方案名称」列、更新时间改 `updated_at` | 前端 typecheck 通过；BOP 列表/编辑页字段与接口字段核对（`BOP` 列表返回 `name/updated_at`）；详见 craft 报告 §8 |
| 其他修复 | ① 环路校验只看 `NORMAL` 边（FAIL/REWORK/PASS 返工回环不再误报）：`craft.routes.ts` 工步结构/BOP 结构/BOP 发布三处；排产/前序同样只看强制 NORMAL 边；② 工序克隆/升版复制检验项补 `InspectionItem.name`（EADAF 必填），修复前含检验项的克隆/升版必 400 且残留孤儿草稿；③ `inspectionItemRepo.listByWorkCard` 有工步实例时不再按 `partCode` 全库兜底（避免跨工序检验项混入导致 409）；④ OPWeb `submit` 补齐套校验；⑤ 校验前移（先校验后保存） | QA G1（排故路线含 FAIL 回边：克隆/发布/升版/发布/作废通过）、H1/H2（含 2 检验项的工序升版/克隆成功）；D6（失败不落记录）；typecheck 全绿 |

### 19.2 补测覆盖与结果

**`qa:regression`（23/23 通过）**：`A1~A3` 编号唯一/新规则/同月多方式并存；`C1~C6` 自动取号、重复令号预检、预测工卡号预检、排产 DAG、计划窗口；`D1~D13` 零件/齐套生成、未接受提交、前序拦截（双端）、接受/提交状态机、WBS 随接受更新、FAIL 必检拦截且不落库、PASS 回写与工步 DONE、齐套拦截/确认、完工自动收口、已完成卡再次操作；`E1` 专机工位与大修卡 OPWeb 可见。

**`qa:craft-regression`（29/29 通过）**：`A1~A2` REF 展开（flat：expand0=0、expand1=13、all=13）与 impact；`B1~B5` BOM 克隆/升版（v2 DRAFT/9 节点含 REF）/负向（DRAFT 升版、DRAFT 作废、被引用作废）；`C1~C5` REF 保存允许未发布目标、发布被拒 `REF_TARGET_NOT_PUBLISHED`、REF 非叶/自引用/不存在校验；`D1~D2` 升版后 impact 最新版本、`refs/refresh` 错绑复现；`E1~E2` promote-node 正常/负向；`F1~F3` 排故免 BOM、非排故无 BOM 发布拒绝、结构引用 DRAFT 工序拒绝；`G1~G2` BOP 克隆/发布/升版/发布/作废全链路、DRAFT 负向；`H1~H4` 工序升版/克隆（名称与子表复制）/负向/作废引用旁路复现；`I1~I2` 标签维护与内置保护/互斥/必选 ROLE/自定义标签缺陷复现；`J1~J2` 物料族创建/修改/重码/无删除接口、替代新建/查询/修改/删除/同物料/临时无日期/重复/成环。

**未覆盖/仍待联调**：PCS 回传（IPS-077 仍待联调）；生产测量设备联动；BOM 结构拖拽编辑等 UI 手势；promote-node 深层孤儿（见 19.3）。

### 19.3 补测新发现（当时未修复，转待办；**均已在 §二十 修复**）

- **NEW-001（P1）`refs/refresh` 按项号匹配导致错绑**：B1 升版 v2 发布后，刷新 B2 克隆的 REF（引用节点项号 1.1），应指向 v2 根节点（项号 1），实际指向 v2 项号 1.1（外筒），导致引用后子树结构缺失；且 refresh 未校验目标发布状态/草稿/环/深度，PUBLISHED 方案可被直接改写。建议按 `materialId`/根节点匹配并补校验。QA D2 复现。
- **NEW-002（P2）`promote-node` 深层孤儿**：只删除直接子件，深层孙节点成为孤儿导致 `PARENT_MISSING`（研究静态发现；本轮仅验证正常浅层与负向，未修复）。
- **NEW-003（P2）自定义标签可建不可用**：`validateTagCodes` 仅认内置标签，`QA_TMP` 赋给物料报「未知标签编码」；内置停用标签仍可选；物料族无删除接口、`seriesId` 不能清空。QA I2/J1 复现。
- **NEW-004（P1）作废/发布引用校验缺失**：工序作废不校验 BOP 引用（作废仍成功，已发布 BOP 保持 `PUBLISHED` 指向已作废工序；新 BOP 再引用会被拒）；BOP 发布不校验所引用工序是否仍为已发布；BOP 作废无引用检查；BOM 作废只查 REF 引用、不查 BOP/令号。QA H4 复现。
- **NEW-005（P2）专机工位归类为临时方案**：`WS-DIS/WASH/ASM` 归入 `repair`、`WS-TEST` 归入 `inspection_large`，会与 OP03/故检2 混列；如需独立「专机工位」入口，按调研方案扩展 `WorkstationType` 并在 OPWeb 增加按工位过滤/看板；同时注意大修 BOP 旧版 22 节点 vs 当前发布版 4 节点（N03/N04/N18/N19）的差异。QA E1 验证当前发布版 4 张专机卡可见。
- **NEW-006（P3）存量演示数据遗留**：`demo:verify` 仍有 4 项失败（`GAN-WC-01..14` 无 `wbsNodeId`、GAN 任务悬空、`PENDING_EFFECTIVE=0` 导致游离池不足），为既有 GAN 演示数据问题，**非本轮引入**；修复前令号 `WO-CH-202612-01`、`WO-DE-202612-02` 保留作对照（旧编号、无 parts/kit、`IN_PROGRESS`），可分别用 `sim:pcs-flow --cleanup`（仅当前 state）或手工清理。`seed:gantt` 生成的 GAN 卡未建工步实例，必检校验对其早退放行。
- **NEW-007（P3）保留策略**：`promote-node` 不重编号（保留原 bizNo）；`IPS_FLOW_GUARDS=off` 会放行存量演示卡的前序/必检（状态机、齐套、草稿/发布校验仍生效），仅用于存量演示对照，正常验收保持默认开启。

### 19.4 环境与运维备注

- 新增可选环境变量：`IPS_FLOW_GUARDS=off`（IPS BFF 与 OPWeb BFF 分别配置才生效）；默认开启，验收/回归保持开启。
- 已做一次性数据迁移（未做迁移脚本，`seed-demo.ts` 已同步后续种子）：专机工位 `stationType` 归类（WS-DIS/WASH/ASM→repair、WS-TEST→inspection_large、WS-STORE→receive_send、WS-EXC→repair）；存量 10 张 `stationType` 空工卡按工位回填。
- 工艺补测中因清理测试对象重建了 SIM2 BOM（`BOM-A320-NLG-SIM2-001`，现 id `de13b6e8-dd20-4412-ad2d-b37123cb7746`，名称 `A320 前起落架总成 BOM（工艺模拟）`），并将 `A320 检测维修方案`（SIM2，BOP id `4c5f2a11-19cf-4380-93d2-8fcc04971aeb`）与 `WO-DE-202612-01` 的 BOM 实例指向新 BOM，数据自洽。
- 服务：IPS BFF(6081)、OPWeb BFF(5180) 已重启加载新代码；EADAF/前端保持在线。
- 提交前自检：`@fmms/shared`、`@ips/backend`、`@ips/frontend`、`@fmms/web-bff`、`@fmms/web` typecheck 全通过；4 个模拟/回归脚本 `node --check` 通过。

---

## 二十、二次修复（2026-12-14 深夜）：19.3 全部处理 + 本地数据修复

> 按“本轮未修的立即修、本地数据不对的可删改”要求，对 §19.3 的 NEW-001~007、IPS-077（PCS 回传）及演示数据 `demo:verify` 失败逐项处理。
> 回归结果：`qa:regression` **25/25**、`qa:craft-regression` **37/37**、PCS 流程 **8/8** 断言、工艺链路 **9/9** 断言、`demo:verify` **PASS（全部通过）**。

### 20.1 已修复项与证据

| 编号 | 修复内容 | 复测证据 |
| --- | --- | --- |
| NEW-001 `refs/refresh` | ① 目标节点改为按「物料一致的非叶节点」匹配（无物料时取目标根），不再按 bizNo 匹配；② 仅 DRAFT 方案可刷新（PUBLISHED 须先升版）；③ 刷新目标必须是 PUBLISHED；④ 刷新后校验引用环与链深（`MAX_REF_DEPTH`）；⑤ 响应 `to` 带 `nodeId/itemNo` | QA D2（新版本根节点、目标项号=1）、D3（已发布方案刷新 400）、D4（目标 DRAFT 400） |
| NEW-002 `promote-node` 深层孤儿 | ① 删除整棵子树（含孙节点）而非只删直接子件；② 复制节点不继承原 `bizNo`，原/新方案均按结构重算项号；③ 深层子树提升后无 `PARENT_MISSING` | QA E3：B2 克隆（9 节点）提升根 → 复制 9 节点、原方案剩 1 个 REF、无 `PARENT_MISSING`、新方案根项号=1、两方案发布 200；E1/E2 浅层正常/负向仍通过 |
| NEW-003 标签/物料族 | ① 标签校验改用实时 DB 字典：自定义标签可赋给物料并持久化；停用标签（如 `HG_LIMITED`、`OUTSOURCE_REPAIR`）拦截；互斥/必选 ROLE 按 DB 定义；② `MaterialUpdate` 接口移除 `seriesId` 字段（passthrough），允许 `seriesId=null` 解除物料族（`sync-service-interfaces.ts` 增 `OMIT_FROM_UPDATE`，`apis.json`/`schemaMeta` 同步刷新）；③ 新增 `DELETE /material-series/:id`：被物料引用返回 400，空族可删；④ 新增物料族管理页 `/master/material-series`（新建/编辑/删除/成员展示），菜单「基础配置 → 物料族」；物料编辑抽屉清空所属物料族后按 null 提交生效 | QA I1（内置保护/互斥/ROLE/被引用删除/解除后删除）、I2（自定义标签持久化 `ROLE_PART,QA_TMP`；停用 `HG_LIMITED` 400）、J1（空族删除 200）、J3（成员引用 400 → `seriesId=null` 清空 → 解除后删除 200） |
| NEW-004 作废/发布引用校验 | ① 工序作废：被非作废 BOP 节点引用 → 400；② BOP 发布：逐节点复核工序仍为 PUBLISHED，关联 BOM 须存在且 PUBLISHED；③ BOP 作废：被未完工令号的 BOP 实例使用 → 400；④ BOM 作废：除 REF 引用外，被非作废 BOP 关联 → 400 | QA H4（被 BOP 引用作废工序 400 → 作废 BOP 后工序可作废 200 → 新 BOP 引用已作废工序 400）、H5（绕过 BFF 将工序置 OBSOLETE 后 BOP 发布 400）、F4（关联 DRAFT BOM 发布 BOP 400）、B6（被 BOP 关联的 BOM 作废 400）、C7（未完工令号使用中的 BOP 作废 400） |
| NEW-005 专机工位 | 改为独立工位类型：`WORKSTATION_TYPES` 增加 `special`（专机工位）；`WS-DIS/WASH/ASM/TEST/STORE/EXC` 的 `stationType` 迁为 `special`（`seed-demo.ts` 同步 + 存量卡回填）；OPWeb 工位选择/工卡列表新增「专机工位」入口（不再混入修理/故检2）；`renderOpBoard` 对 special 展示专用提示；`WorkCardDetail` 对 special 始终保留主屏接受/提交（不依赖副屏）；`mapWorkstation` 对空/未知类型归 `special` | QA E1：special 工位 6 个（WS-*）、专机卡 4 张均 `stationType=special` 且在 OPWeb `station_type=special` 可见、`repair` 仅剩 OP03 不混入；`qa:regression` 25/25 |
| NEW-006 本地演示数据 / `demo:verify` | ① `seed-gantt.ts`：补建 WBS 五层（ROOT/PHASE/PACKAGE/GROUP/TASK）并回填 `WorkCard.wbsNodeId`、任务节点带 `workCardTaskId`；清理旧任务/WBS，并清理历史悬空 `WorkCardTask`；`GAN-WC-04/08` 调为 `PENDING_EFFECTIVE`（与 09 共 3 张）；② 重跑 `seed:gantt --apply` 重建 `GAN-DEMO-001`（14 卡） | `demo:verify` **PASS**：`工卡.wbsNodeId` 0 无效、`工卡任务.workCardId` 有效、8 状态齐全（`PENDING_EFFECTIVE=3`）、游离池≥3、每类工位有工卡；WBS 五层齐全 |
| IPS-077 PCS 上报 | BFF 侧主动推送落地（不再依赖 EADAF Hook）：IPS BFF 与 OPWeb BFF 各新增 `lib/pcsReporter.ts`；事件：`workcard.accepted`（接受）、`workcard.completed`（完工，含 `qualifiedCount/unqualifiedCount`）、`part.disposed`（零件处置）、`outsourcing.created`、`scrap.created`、`inventory.transaction.created`；配置 `PCS_CALLBACK_URL`/`PCS_CALLBACK_TOKEN`（优先）或 `data/pcs-callback.json`（联调方便，无需重启）；未配置静默跳过；POST `{event,occurredAt,data}`；失败 3 次重试（200/600ms 退避），不阻塞业务 | QA D14：Mock 回调服务收到 8 条（`workcard.accepted`×2、`workcard.completed`×2、`part.disposed`×4），`x-pcs-token` 校验通过；配置在测试后自动恢复/清理。协议字段仍待与 PCS 侧最终对齐（如需改映射仅改 `pcsReporter.ts` 调用处） |

**说明**：`demo:verify` 原 4 项失败（GAN 卡无 `wbsNodeId`、任务悬空、`PENDING_EFFECTIVE=0`、游离池不足）均由 GAN 演示数据造成；本轮按“本地数据可删改”要求修复 `seed-gantt.ts` 并重建 GAN 数据，未删除既有模拟令号/工艺数据。

### 20.2 回归结果（最终）

- `qa:regression` **25/25**（新增 C7 BOP 作废保护、D14 PCS Mock；E1 改 special 独立入口；原 23 项保留）。
- `qa:craft-regression` **37/37**（原 29 项 + B6/F4/E3/D3/D4/H5/I2/J3/B7 等新增/升级校验；D2 改为验证修复后正确绑定）。
- `simulate-pcs-flow --verify`：**8/8 断言通过**（`WO-CH-202612-02`）；`simulate-craft-flow --verify`：**9/9 断言通过**（`WO-DE-202612-01`）。
- `demo:verify`：**PASS**；`@fmms/shared`、`@ips/backend`、`@ips/frontend`、`@fmms/web-bff`、`@fmms/web` typecheck 全通过；4 个脚本 `node --check` 通过。
- 快照：`.tmp/{pcs-flow-final,craft-flow-final,qa-regression-final,qa-craft-final}.json`（gitignore）。

### 20.3 环境/数据变更

- EADAF 模型/接口：`IPS:master:MaterialUpdate` 服务接口移除 `seriesId`（经 `sync-service-interfaces.ts` 的 `OMIT_FROM_UPDATE` 固化，重跑脚本保持该形态）；`docs/apis.json` 已从 `applications-public/IPS/apis.json` 刷新，`schemaMeta.ts`/`demo-fields.ts` 已重生成。
- 数据迁移（一次性）：6 个 WS-* 工位 `stationType=special` + 11 张存量卡回填；GAN 演示数据重建（14 卡，含 WBS/任务/边/时段）。
- 新增页面：`/master/material-series`（基础配置 → 物料族）；标签选择器按实时字典展示自定义/启停标签。
- PCS 联调：无需 EADAF Hook；在 IPS BFF/OPWeb BFF 设置 `PCS_CALLBACK_URL`（可选 `PCS_CALLBACK_TOKEN`）或放置 `data/pcs-callback.json` 即启用；测试时可用本地 Mock 验证。
- 服务：IPS BFF(6081)、OPWeb BFF(5180) 已重启加载新代码；全部在线。

### 20.4 仍待外部联调/后续

- PCS 侧最终协议与字段映射（当前为通用 `{event,occurredAt,data}`；`outsourcing/scrap/inventory` 事件已接线，本轮 Mock 未触发这三类业务动作，联调时一并验证）。
- 大修 22 节点历史 BOP 与现行 4 节点发布版差异仍保留为历史数据；BOM 结构拖拽编辑等 UI 手势未做本轮回归。

### 20.5 BOM 编辑页校验/同步修复（用户反馈 2026-12-14 23:35）

页面：`/craft/bom/:id/edit`（`IPS/frontend/src/pages/Craft/Bom/Edit/index.tsx` + `treeModel.ts`；后端 `IPS/backend/src/lib/bomTree.ts`、`craft.routes.ts`）。

| 现象 | 根因 | 修复 |
| --- | --- | --- |
| 把节点 1.2 种类由「零件」改为「部件」后，校验仍显示 1 条警告；打开校验/节点看又是空的 | ① `serverIssues` 是页面加载时的快照，本地改种类后未失效，仍与本地校验合并计数；② 服务端 issue 只有 `nodeId`，前端树图标/节点提示按 `clientKey` 匹配 → 计数有、节点上无；③ 抽屉用独立的 `issues` 状态，与实时 `mergedIssues` 不一致；④ 本地 `localValidate` 未实现 `PART_UNDER_ROOT` 等提示项 | ① 脏态（有未保存修改）只按本地校验，非脏态合并服务端+本地；保存/发布被拒的服务端结果单独叠加并在再次编辑时清空；`handleValidate` 脏态改为立即本地校验并提示“保存时服务端复核”；② `normalizeServerIssues` 把 `nodeId` 映射到 `clientKey`，节点提示/树图标/抽屉“定位”一致；③ 抽屉标题与列表直接读实时 `mergedIssues`；④ 本地校验补齐 `PART_UNDER_ROOT`、`DUP_MATERIAL`、`TAG_ROLE_MISSING`、`MATERIAL_DISABLED`（消息与服务端一致，去重合并） |
| 变更后刷新，节点种类/属性不一致 | 有子件的节点选「零件」时，前端保存自动改「部件」、后端落库原为 PART，读取/校验口径不统一（历史脏数据 `PART+子件` 也会出现误导性 `PART_UNDER_ROOT` 并刷新跳变） | ① UI：有子件的节点禁用「零件」选项，`updateNode` 拦截切换并提示；② 服务端 PUT tree 对有子件节点统一按 `ASSEMBLY` 落库；③ GET tree/校验/可编辑节点对 `PART+子件` 一律按 `ASSEMBLY` 返回与校验（历史数据自动归一） |
| 产品结构树 body 高度 | 原 `maxHeight: 46vh` | 改为 `maxHeight: 300, overflow: 'auto'`（body 滚动，最大 300px） |

- 验证：`@ips/frontend` typecheck + `pnpm build` 通过；`qa:craft-regression` 新增 **B7**（有子件节点改库为 PART → 读取=ASSEMBLY、无 `PART_UNDER_ROOT`、PUT 保存后=ASSEMBLY）**37/37**；`localValidate` 单测：零件挂根 → 1 条 `PART_UNDER_ROOT`，改部件 → 0 条；保存/刷新保真测试（改 remark/来源/用量/单位 + 移动节点 + 重排项号）重新加载与提交一致；目标 BOM `27cc3fde…` 当前 `validate` 与本地校验均为 0 问题。
- 附带：`verify-demo` 的 BOM 编码唯一性口径修正为「同编码同状态唯一，DRAFT 与 PUBLISHED 可并存（版本族）」——升版/修订出的 DRAFT（如本次 `27cc3fde` 的 SIM2 DRAFT 与 `de13b6e8` 的 PUBLISHED 同 `BOM-A320-NLG-SIM2-001`）不再被误报；`demo:verify` 复跑 **PASS**（8 个方案同编码同状态 8/8 唯一）。

### 20.6 顶栏用户显示「用户」兜底（不是登录态丢失）— 2026-12-15

**现象**：登录后（或新标签页打开）IPS 管理端右上角显示「用户」而非当前账号姓名；页面功能正常，也没有跳登录。

**结论**：不是登录态丢失，也没有 401；是**用户资料 store 初始化时机问题**。`useUserStore` 在模块首次加载（`routes.tsx` 静态引入 `AppLayout`）时只读一次 `sessionStorage`，此时 SSO 回调/`/auth/check` 尚未写入用户资料 → `user=null`；随后 `checkAuth()` 成功并把 `{user_id, username, name: 章小林…}` 写回 sessionStorage，但 store 没有刷新，`AppLayout` 的 `user?.name || user?.username || '用户'` 一直显示兜底「用户」，直到手动 F5 重新初始化 store 才恢复。

**修复**（`IPS/frontend/src/auth/`）：
- `AuthGate`：每次 `/auth/check` 完成后调用 `useUserStore.getState().refresh()`（成功即显示姓名；401 清空后 store 同步置空并跳登录）。
- `AuthCallback`：`saveAuth` 后立即刷新 store，避免回调后首屏仍为空。
- `auth.ts getUserInfo`：sessionStorage 为空但 localStorage 有令牌时，从 JWT payload 回退解析 `user_id/username`，保证任何时机都不会落到兜底「用户」。
- 401 处理保持原逻辑：`request.ts` 拦截器 + `AuthGate` 均会清本地令牌并跳转 `/auth/login`（联调时若真被登出，仍会自动回登录页）。

**验证**：用真实 EADAF 令牌 + BFF `/auth/check` 做逻辑测试（TSX 模拟 localStorage/sessionStorage）：启动时 store=null → `getUserInfo` 从 JWT 得 `{user_id, username:'admin'}` → `checkAuth()` 200 → `refresh()` 后 store 为 `{user_id, username:'admin', name:'章小林', email, department_id}`；清空 sessionStorage 后仍能从 JWT 回退。`@ips/frontend` typecheck/build 通过；Vite 热更新后刷新页面即可看到姓名（无需重新登录）。

### 20.7 工厂令号表单说明 + 质量履历本改为文件上传（2026-12-15）

**用户反馈**：新建/编辑工厂令号各 item 需要必要说明；「质量履历本」不是编号文本，而是**文件上传**（此前误按 `historyBookNo` 文本建模）。

**改动**：
- **表单说明**（两处：`/plan/factory-orders` 新建/编辑弹窗、投产页「新建工厂令号」弹窗）：顶部提示「型号=机型；架次/飞机参考=具体飞机/架次；质量履历本请上传文件」；每个 item 增加 `extra` 说明：
  - 工厂令号编号：唯一、编号规则、MES/PCS 按编号 upsert；
  - 名称：任务/批次名称用途；
  - 型号：机型/装备型号（如 A320、B737NG），建议与产品装备型号一致，**投产匹配以产品型号+方案适用型号为准**；
  - 架次/飞机参考：本批对应的具体飞机/架次（如 A320-B-6055 或 B-6088），一型号多架次，不参与 BOP 匹配/排产；
  - 质量履历本：上传文件说明 + 旧版履历本编号保留提示；
  - 扩展信息：外部系统（MES/PCS 等）JSON 字段示例；
  - 投产页「新建产品」也补充说明：装备型号用于匹配 BOP；批架次与工厂令号架次不是同一字段；产品履历本号 vs 工厂令号质量履历本文件。
- **质量履历本 = 文件上传**：
  - EADAF `IPS:production:FactoryOrder` 新增 `historyBookObjectId`（对象存储 id）与 `historyBookFileName`（文件名）；`historyBookNo` 保留为旧数据/同步兼容的「履历本编号」，页面不再录入（编辑时保留原值）。
  - 新接口：`POST /api/ips/factory-orders/history-book/upload`（multipart `file`，PDF/图片/Word/Excel，≤20MB）；`GET /api/ips/factory-orders/history-book/:objectId?mode=preview|download&filename=`（BFF 代理 EADAF 对象存储）。`historyBookObjectId` 在 Update 接口中按 `OMIT_FROM_UPDATE` 省略（passthrough），空值传 `null` 清空（UUID 列不接受 `''`）；清空文件时若无文件名入参顺带清空 `historyBookFileName`；MES/PCS 同步同样支持传 `historyBookObjectId/historyBookFileName`（空值清空）。
  - 前端：新增 `components/FactoryOrderHistoryBook.tsx`（上传/替换/预览/下载/移除 + 列表单元）；工厂令号列表新增「架次 / 飞机参考」列，质量履历本列显示文件（无文件回退旧编号），型号/架次/履历本列带 Tooltip；投产页工厂令号下拉标签追加架次；接口说明弹窗同步字段说明。
  - 脚本/契约：`provision-factory-order-model.ts` 纳入新字段；已 `--apply` 物化、`sync-service-interfaces --entity IPS:production:FactoryOrder --apply`、重启 EADAF、刷新 `docs/apis.json`、重生成 `schemaMeta.ts`/`demo-fields.ts`；`IPS/docs/entities.ts`、`packages/shared` 类型同步。
- **验证**：
  - 上传中文文件名 `质量履历本-测试.pdf` → 200 `{object_id, file_name:'质量履历本-测试.pdf'}`；不支持扩展名（`.exe`）→ 400；
  - 预览返回 `application/pdf` + `inline`，下载 `attachment`，字节与上传一致（PDF 头正确）；
  - 临时工厂令号：创建带文件 → 列表/关键字（含文件名）可查 → `PATCH` 空文件清空 200 → 再设 200 → `null` 清空 200 → PCS 同步更新字段/清空 200 → 删除清理；`historyBookObjectId` EADAF 列推断 UUID，Update 已省略避免 `Invalid UUID`；
  - `@ips/backend`/`@ips/frontend`/`@fmms/shared` typecheck、`@ips/frontend` build 通过；EADAF 重启后 6 条既有工厂令号数据完好。

---

## 二十一、单台计划 WBS 详细 review 与修复（2026-12-15）

> 起因：用户打开 `/plan/wbs?orderId=bd5f8b51…`（`LG-LH-20261101`，旧演示令号）查看「修理结束（REPAIR_DONE）」节点，抽屉仍显示「调整时段 / 工时切换」；并判断「之前 AI 设计的单台计划 WBS 可能还有其他问题」。按此对 WBS 页面、后端接口、数据与跨页口径做了完整 review；下面区分「已修并验证」与「仍待后续」。

### 21.1 本轮已修并验证

| 问题 | 修复与验证 |
| --- | --- |
| **终态/已开工节点仍可操作**（用户报告） | 规则：仅未开工工卡可操作（`PENDING_EFFECTIVE/PENDING_ACCEPT/PENDING_REPAIR/KIT_SUSPENDED/LOAD_SUSPENDED`）；`REPAIRING`、`REPAIR_DONE`、`CANCELLED` 或令号 `COMPLETED/CANCELLED` 只读。前端按此隐藏/禁用按钮并显示只读 Alert；后端 `/wbs/nodes/:id/plan`、`/hours`、`/postpone` 均按同一规则拒绝（`lib/wbsRules.ts`）。验证：QA D5a/D13b、demo 数据只读探测（REPAIR_DONE/REPAIRING → 400） |
| **「调整时段」不同步**：原实现走通用 CRUD 只改 `WorkCard.plannedDate`，导致与甘特/负荷/任务/时段漂移 | 新接口 `PATCH /wbs/nodes/:id/plan`：校验只读、日期下限（不早于今天/令号计划开始）、前序/后续 DAG；整段平移 `WorkCardPlanSlot`，同步 `WorkCard`、`WorkCardTask`、slot 名称；超 `planEndDate` 返回 warning。验证：QA D5b（调整+还原，card/task/首时段一致）；历史 7 张漂移卡已对齐 |
| **工时切换不重排时段**（原仅写 `selectedHours`） | `PATCH /wbs/nodes/:id/hours` 重写：仅未开工可切换；按工位半日产能（`WorkstationCapacity.dailyLoadHours/2`）在既有开始时段上重排本卡 PlanSlot（缩短裁尾/增加追加），同步 `WorkCard.selectedHours`、`WorkCardTask`/`WorkCard` 起始、`WbsNode.estimatedMinutes`，并做后续 DAG 冲突校验；`PENDING_EFFECTIVE` 可切工时但不可调时段/顺延。验证：QA D5c（3h→2.5h→3h，selected/slots/estimated 同步） |
| **批量顺延无状态/DAG 守卫、父节点级联误选、多时段写回错位** | 后端：仅未开工 TASK、跳过 `PENDING_EFFECTIVE`/非 TASK/不可编辑并返回 skipped；**先整体校验 DAG**（前序/后续冲突整体 400，不落库）；按自然日同步 WBS remark、WorkCard、WorkCardTask、PlanSlot（**原始 slot 先按时间排序再一一对应写回**，修复 15 张多时段卡错位风险）；超计划结束给 warning。前端：`checkStrictly:true`，仅可编辑 TASK 可勾选（父节点/已开工/终态禁用），弹窗文案改为真实行为。验证：QA C9（仅顺延前序被拒且不落库）、D5d（顺延+还原同步 task/slot/remark） |
| **WBS 五层未落地**：新投产只有 ROOT+TASK 平铺，与设计文档（ROOT→PHASE→PACKAGE→GROUP→TASK）、demo/旧令号不一致 | `orders/launch` 改为按工位归类懒创建 PHASE/PACKAGE/GROUP（`lib/wbsHierarchy.ts`），TASK 挂 GROUP；`isRoutine`/`isMaterialBundle` 改为继承工序/工卡（原恒为 true/false）。`backfill-wbs-hierarchy.ts`（`pnpm run wbs:backfill`）为历史平铺令号补齐：补建 32 个父节点、挂接 20 个 TASK，8 个令号全部五层；并修正 24 个 TASK 的例行/齐套标记、4 个 ROOT 的 mpath/sortOrder。验证：QA C8（五层+层级链）、demo:verify 新增「每令号单根/五层齐全/TASK 层级链」 |
| **派工后 WBS 状态不刷新**（引擎只改卡/时段） | `engine/run` 派工后对 `affectedOrders` 调 `recomputeWbsStatuses`。验证：QA C8b（引擎后全部节点 PENDING_ACCEPT） |
| **汇总节点状态不归并 / 空分支污染 / 令号不收口** | `recomputeWbsStatuses`：TASK 跟随工卡（覆盖挂起/生效/召回等全部状态）；PHASE/PACKAGE/GROUP/ROOT 按「全部 TASK 后代」rollup（空分支不参与，前端对无 TASK 后代显示 `—`）；OPWeb BFF 的 `syncOrderStatusAfterCardChange` 同步同口径。新增 `recomputeOrderStatus` 并在卡事件 + 回填调用；历史 `WO-CH-202612-01`、`WO-DE-202612-02`（全部卡 REPAIR_DONE 但令号 IN_PROGRESS）已收口 COMPLETED。验证：QA D5（祖先 GROUP>PACKAGE>PHASE>ROOT 均 REPAIRING）、D12（全部节点含汇总 REPAIR_DONE）、demo:verify「全部工卡终态令号已收口」 |
| **数据截断**：`listByOrder`/`listByPlan` limit 100、WBS 页面 `listWorkCards(pageSize:200)` 被压到 100、令号列表 CRUD 默认 20 | `workCardRepo.listByOrder`、`wbsNodeRepo.listByOrder`、`workCardTaskRepo.listByPlan` 改 `findAll` 分页拉全；`GET /wbs/trees/:id` 一次返回 `order + cards(含 planSlots)`；令号列表分页拉全并排序/展示状态。验证：QA C8 cards=2 与 order 状态；旧 34 卡令号完整 34 卡/53 节点 |
| **WBS API 可绕过/破坏结构** | `PATCH /wbs/nodes/:id` 增：终态令号只读、编码唯一、父节点同令号/不成环、父层级必须 = 当前层级-1、TASK 不可挂子/已关联工卡的 TASK 不可改汇总、禁止手工改 WBS 状态（由卡/rollup 自动维护）、成功后重算 mpath+状态。**通用 CRUD 写保护**：`production/WorkCard`、`production/WorkCardTask`、`schedule/WorkCardPlanSlot`、`wbs/WbsNode` 的 POST/PATCH/DELETE 返回 403（禁止绕过状态机/DAG/齐套/必检/WBS 同步），GET 不受影响。验证：QA C10（CRUD 绕过 403） |
| **负荷/利用率/引擎产能统计把终态与占位时段算占用** | `engine` 的 usage、`/load/workstations`、`/analytics/utilization` 排除 `REPAIR_DONE/CANCELLED/PENDING_EFFECTIVE` 卡的 slot（WBS 显示与产能口径一致）；历史 slot 保留用于追溯，不参与占用。验证：`qa:regression`/flows 通过；`LG-LH-20261004` 空分支不再污染根（ROOT=REPAIR_DONE） |
| **前端切令号/加载/竞态** | 切令号立即清空树/工卡/选择/抽屉/弹窗并递增请求序号；`loadTree` 增加 catch 与过期响应丢弃；失败/令号状态清理一致；`cardForNode` 改为 `wbsNodeId` 优先（与后端一致）；抽屉在树/卡刷新后自动同步；计划弹窗初始值夹到 `planMinDate`；工时 ≤0 校验；标题/空态文案修正。验证：typecheck/build；WBS 页面 6082 已加载新代码 |

**数据/脚本**：`pnpm --filter @ips/backend run wbs:backfill`（默认 dry-run，`--apply` 写入；幂等）。本次已执行：五层补齐 32 父节点/20 TASK、漂移修复 7 工卡、预计工时 2、TASK 标记 24、ROOT 元数据 4、令号收口 2；二次 dry-run 为 0 变更。

**最终回归（2026-12-15）**：
- `qa:regression` **34/34**（新增 C8/C8b/C9/C10、D5a~D5d、D13b；D5/D12 改五层与全节点断言）
- `qa:craft-regression` **37/37**
- `simulate-pcs-flow --verify`：**8/8 断言**；`simulate-craft-flow --verify`：**10/10 断言**（新增每令号五层/全部节点 REPAIR_DONE）
- `demo:verify` **PASS**（新增 WBS 单根/五层/层级链/TASK=卡状态/非例行标记/终态令号收口/工卡与任务=首时段 8 项检查）
- `@ips/backend`、`@fmms/web-bff`、`@ips/frontend`、`@fmms/shared` typecheck + `@ips/frontend` build 通过。

### 21.2 仍待后续（已 review、本轮未改，按优先级）

> **2026-12-15 后续更新**：用户随后要求「设计组织架构与角色 + 继续修改本轮未改 items」。§21.2 中第 1/2/3/4（WBS 写权限与操作留痕部分）/5（单实例串行化部分）/7/8 已在本轮修复，另完成 EADAF 组织/角色/权限/演示账号搭建；剩余项见 **§二十二**。

1. **非例行插单未纳入 WBS**（P1）：`POST /workcards/non-routine` 只建 WorkCard，不建 WorkCardTask/PlanSlot/WBS TASK（无 `wbsNodeId`），也不校验令号终态；设计文档要求独立「异常返工 1.09」分支。已有 2 张非例行卡（`WC-2611-023/024`）的 WBS TASK 标记已随回填补齐为 `isRoutine=false`，但分支仍挂在普通 GROUP；后续需统一编排与分支生成，且 `recomputeWbsStatuses` 已能兼容（无 wbsNodeId 的卡不参与投影）。
2. **手工调整/切换的产能占用校验与工作历**（P1）：`/plan`、`/hours`、`/postpone` 已做只读/日期下限/DAG/planEnd warning，但未做同工位其它卡的半天容量超订校验；也未避免周末/节假日（引擎只跳周末、不读 `AppSettings.holidayDates`；甘特按节假日置灰但按 hours 反推格数、不读 PlanSlot）。建议统一工作历与容量预留服务。
3. **写路径上下文 fail-open**（P1）：`loadWbsContext` 对 EADAF 读取失败仍 `catch` 降级（edges/order/tasks/slots 读失败可能使 DAG/只读校验失效或漏移时段）；建议写路径改为读失败即 5xx。
4. **权限/审计**（P1）：WBS 写接口仅登录校验（无角色/令号级数据范围），`/plan`/`/hours` 未记录操作人（`postpone` 仅在 remark 追加时间戳）；通用 CRUD 写保护已加，但其它实体/直接 EADAF 写入仍不在审计内。建议接入 EADAF 角色与统一审计。
5. **事务/并发/幂等**（P2）：`plan`/`hours`/`postpone` 为多表顺序写，无事务/补偿/版本号；并发编辑 last-write-wins，失败可能半更新；`recompute` 与批量取消逐卡全量计算有性能余量；`loadWbsContext` 为 N+1 + 全表读，超大令号需优化。
6. **PlanSlot 生命周期**（P2）：终态/占位时段只在负荷/引擎统计中过滤，数据仍保留（WBS 对终态节点展示历史时段）；后续可迁移为「占位/预排/正式/释放」状态字段并在 cancel/recall/submit 时自动释放，同时清理 GAN 等数据中的 PENDING_EFFECTIVE 占位。
7. **多源生成逻辑收口**（P2）：`seed-demo` 仍自带一套 phase/package 映射与两段 `mpath`、L5 编码不连续、`isRoutine` 固定 true；`seed-gantt` 另有五层实现；后续统一复用 `wbsHierarchy`/`wbsRules`（回填已覆盖现有数据）。
8. **甘特/管道/WBS 跨页实时**（P2）：甘特/管道/工卡详情未订阅 `PIPELINE_CHANGED`（WBS 调整后已广播）；WBS 调整不更新 `pipelineOrder`；甘特仍按 hours 反推格数而非 PlanSlot，前置统计未区分 `NORMAL` 边；`workCardEdgeRepo.listAll` 5000 上限、`listByCard` 100 上限。
9. **WBS PATCH 进一步收紧**（可选）：UI 未使用该接口；本轮已加结构/状态/终态校验，但改 `nodeType` 时子节点兼容性（如 GROUP→PACKAGE 子节点类型）与工卡关联的完整校验仍建议后续补齐，或直接停用该接口。

---

## 二十二、组织架构/角色权限落地与 §21.2 后续项修复（2026-12-15）

### 22.1 组织架构（EADAF，参考「奈丽生产部」）

| 项 | 落地结果 |
| --- | --- |
| Top 部门 | **故检修理线**（独立顶级组织，`parent_id=null`，id `88872799-396d-4f6d-995f-6b2902d4821a`），描述含组织定位与角色说明 |
| 平台应用绑定 | 根组织绑定 **IPS**（`10000000-0001-4000-8000-000000000005`）；下级组织不单独绑定，继承根组织绑定。说明：OPWeb/FMMS 暂未绑定，如后续要求 OPWeb 仅限本组织访问，可在根组织追加 FMMS 应用绑定（当前未加，避免影响既有 OPWeb 账号） |
| 下级组织单位（7 个） | 产线管理组、技术专家组、分拣班组、故检1班组、故检2班组、修理班组、收发班组；描述写入「职责 + 岗位 + 对应角色编码」（对照奈丽生产部写法） |
| 组织-角色策略 | 与奈丽生产部一致：**角色直接授予成员**，组织不绑定角色；避免「技术专家组（产品技术员/试验员/检验员）」「收发班组（器材保管工/操作员）」因组织角色继承导致一人多岗全量权限。各组织描述已标明常见岗位角色 |

### 22.2 角色与权限（v0.5 §五 / §5.1）

- **8 个业务角色**（code → 名称）：`ips:product-tech` 产品技术员、`ips:prep-tech` 生产准备技术员、`ips:inspector` 故检员、`ips:operator` 操作员、`ips:tester` 试验员、`ips:quality` 检验员、`ips:keeper` 器材保管工、`ips:prep-worker` 生产准备工；角色描述标注对应 UC-001~UC-010。
- **权限矩阵**：按 v0.5 §5.1 落地 19 个 `ips:*` 权限（`ips:access`、`screen:view`、`workcard:view/execute`、`tools:config/use/maintain`、`tray:config`、`agv:request`、`inventory:view/manage`、`disposal:view/execute`、`call:request/receive`、`config:manage`、`user:manage`、`bop:view`、`wbs:write`），并绑定到角色；`ips:wbs:write` 仅授予产品技术员/生产准备技术员。
- **操作员(组长)**：按 v0.5 说明不单设角色，统一 `ips:operator`；组长职责由 `ips:call:receive` 承载（产品技术员同有接收权限）。
- **演示账号（12 个，参考奈丽 test_* 岗位账号）**：`ips_product_tech`、`ips_prep_tech`、`ips_prep_worker`、`ips_inspector1/2`、`ips_sort_op`、`ips_repair_op`、`ips_team_lead`、`ips_tester`、`ips_quality`、`ips_keeper`、`ips_io_op`；直接授予对应角色（不依赖组织继承），初始密码 `123456`（`IPS_DEMO_PASSWORD` 可覆盖）；已清除 EADAF 新建用户的 `must_change_password` 限制，便于本地演示，正式人员请在 EADAF 控制台改密/停用或替换。
- **初始化/校验脚本**：`IPS/backend/src/lib/ipsOrgModel.ts`（组织/角色/权限/账号唯一定义）、`src/scripts/setup-org-roles.ts`（`pnpm run org:setup -- --apply`，幂等；`--no-users` 只建组织/角色/权限）、`src/scripts/verify-org-roles.ts`（`pnpm run org:verify`）。

### 22.3 权限与审计落地（本轮）

- **WBS 写权限**：`PATCH /wbs/nodes/:id`、`/plan`、`/hours`、`POST /wbs/nodes/postpone` 增加 `requireWbsWrite`（`ips:wbs:write`，update）；`SUPER_ADMIN` 直通；无权限返回 403。`GET /wbs/trees/:id` 返回 `canWrite/writeDeniedReason`，前端据此隐藏/禁用操作按钮并显示「当前账号无单台计划调整权限」提示。
- **权限判定实现**（`IPS/backend/src/auth/ipsPermissions.ts`）：以 `auth/check` 的 `role_codes`（含组织继承角色）+ 应用令牌读取 `/roles/:id` 的 `Permissions` 为准，并用 `ipsOrgModel.ROLE_PERMISSIONS` 兜底；**不使用** `/permissions/users/:id`（实测返回范围偏大）。
- **OPWeb 权限修复**：`web/backend/src/auth/eadafPermissions.ts` 同样改为 role_codes + 角色详情，修复原「`/permissions/users/:id` 越权返回」导致任何登录用户都可能通过 `line_issue:*` 校验的安全问题（C6 串件申请/审批）。其余 OPWeb/IPS 业务路由尚未按角色全量门禁，见 22.5。
- **操作留痕**：WBS `调整时段`/`工时切换`/`批量顺延` 追加 WBS 节点 `remark`（时间 + 操作人 + 前后值/工作日数），抽屉新增「操作记录」；`/plan`、`/hours` 响应返回 remark；`/postpone` 原时间戳升级为「N 个工作日 @ 时间（操作人：xxx）」。
- **并发（单实例）**：WBS 四个写路由经 `serializeWbsWrites` 串行执行，避免同一 BFF 进程内并发交错写；跨实例/数据库级事务与版本号仍待后续。

### 22.4 §21.2 后续项完成情况

| §21.2 项 | 状态 | 说明与验证 |
| --- | --- | --- |
| 1 非例行插单纳入 WBS（1.09） | **已修** | `POST /workcards/non-routine` 重写：新建独立 `OperationInstance`（复制参照工序的标准工序，不复用原实例）、新建 `WorkCardTask`（`wbsOrder` 顺序）、建立 `PHASE L2-04 异常返工/追加排故阶段（1.09）→ PACKAGE L3-08 → GROUP {工位}异常返工组 → TASK`；`isRoutine=false`、`card.wbsNodeId` 回填、`operationInstanceId` 关联、直接 `PENDING_ACCEPT` 进管道（不预占 PlanSlot，属直接插单）；校验参照工序归属令号、令号非终态；失败逆序补偿清理；支持可选的工序名称/预计工时（默认 4h）。前端创建页改为「参照工序实例」+ 新增名称/工时字段。QA **F1/F2/F3**（分支/状态/关联/负向/调整时段+工时切换） |
| 2 工作历/节假日 + 产能预留 | **已修** | 新增 `lib/wbsRules.ts` 工作历（周末按 `ScheduleConfig` + 节假日按 `AppSettings.holidayDates`）：`/plan` 拒绝非工作日目标/平移后落在非工作日；`/hours` 新增时段跳过周末/节假日；`/postpone` 改为**按工作日**顺延（跨周末压缩保持顺序）；引擎排产槽位跳过节假日；WBS 手工调整增加**跨令号半日产能校验**（`WorkStationCapacity.dailyLoadHours/2`，排除本卡/本批旧时段，历史已超订不阻断裁剪，仅当新占用超产能且比变更前更差时报错）；`/plan`/`/hours`/`/postpone` 产能不足返回 400。QA **F4**（周末计划拒绝/120h 跳过周末/满产能 400） |
| 3 写路径 fail-open | **已修** | `loadWbsContext(orderId,{strict:true})` 用于 `/plan`、`/hours`、`/postpone`：order/cards/nodes/tasks/edges/slots 任一读取失败即抛出（500），不再降级放行；计划时段改一次全量拉取内存分组（消除逐卡 N+1 与 100 条截断），`listByCard`/`listAll` 分页拉全，`workCardEdgeRepo.listAll` 去掉 5000 硬上限 |
| 4 权限/审计 | **部分完成** | WBS 写权限 + 操作人留痕 + OPWeb `line_issue` 权限判定修复已落地（见 22.3）；**剩余**：其他 OPWeb 作业路由（accept/submit/effect/cancel/kit 等）与 IPS 页面级/菜单级权限尚未按角色全量门禁；审计仍写入节点 remark，未建独立审计日志表 |
| 5 事务/并发/性能 | **部分完成** | 单实例 WBS 写串行化；非例行创建带补偿清理；`loadWbsContext` 批量拉取优化；**剩余**：`/plan`、`/hours`、`/postpone` 仍为多表顺序写、无跨表事务/补偿/版本号，跨实例并发 last-write-wins；批量取消逐卡全量重算性能未优化 |
| 6 PlanSlot 生命周期 | **部分完成** | 产能/负荷/引擎 usage 已排除终态与待生效占位；WBS 对 PENDING_EFFECTIVE 隐藏时段；**剩余**：占位/终态时段仍保留在库（无清理/状态字段），`GAN-DEMO-001` 等 PENDING_EFFECTIVE 占位仍在；非例行不预占时段为设计选择；未做 cancel/recall/submit 自动释放 |
| 7 生成逻辑统一 | **已修（seed-demo）** | `seed-demo.ts` 改用 `resolveWbsBucket` 归类、完整 `mpath`、按令号连续 L5 编码、`isRoutine` 跟随工卡、生成后调用 `recomputeWbsStatuses`；未重跑 `seed:demo`（保留既有演示数据，已有数据由回填修正）；`seed-gantt` 仍为独立五层实现，后续可共用 |
| 8 甘特/PlanSlot + 跨页实时 | **已修（主要）** | `/gantt/overview` 返回每卡真实 `slots`、`placeholder`、边 `edgeType`；甘特优先按 PlanSlot 渲染（待生效占位不画成已排；无时段卡如非例行按工时兜底），`predCount` 仅统计 `NORMAL` 且必选的边；甘特、管道、工卡详情订阅 WS 并在 `PIPELINE_CHANGED`/`WORKCARD_STATUS_CHANGED`/`ENGINE_STATUS` 等事件后防抖刷新；**剩余**：WBS 调整不重算 `pipelineOrder`；`/gantt/workshop-order/:id` 未同步 slots 字段（现前端未用） |
| 9 WBS PATCH 收紧 | **部分完成** | 已加终态令号只读、父层级相邻、TASK/卡关联保护、禁止手改状态、成功后重算；**剩余**：改 `nodeType` 时子节点类型兼容（如 GROUP→PACKAGE 非 TASK 子节点）未穷举校验 |

### 22.5 仍待后续（下一优先级）

1. **OPWeb/IPS 业务路由全量角色门禁**：目前仅 WBS 写接口 + 串件权限校验落地；工卡 accept/submit/effect/cancel/kit/recall 等仍为登录即可操作（v0.5 权限矩阵已建好权限，可按 `ips:workcard:execute` 等逐步接入，并保留超管直通与演示账号）。建议配合 EADAF 角色与操作人留痕统一做。
2. **独立审计日志**：当前操作留痕在 WBS `remark`（可见、简单），建议增加审计实体/日志（操作人、时间、实体/前后值、原因），覆盖计划/工时/顺延/工卡状态/权限变更。
3. **事务/跨实例并发**：WBS 多表写需统一 service + 补偿/版本号/幂等键；批量取消/重算合并批量更新；跨实例锁或乐观锁。
4. **PlanSlot 生命周期与历史清理**：引入占位/预排/正式/释放语义（或状态字段），在 cancel/recall/submit 自动释放；清理历史终态/占位时段；非例行直接插单是否预留产能需业务确认。
5. **组织/角色后续**：真实人员账号与岗位调整（演示账号仅用于本地）；如需 OPWeb 也限制在故检修理线，给根组织追加 FMMS 应用绑定；如需按班组数据范围（如故检1/2只看本班组工位），结合 EADAF 组织与 IPS 页面做数据范围。
6. **其他**：`seed-gantt` 与 `seed-demo` 共用层级逻辑；`/gantt/workshop-order/:id` 返回 slots；WBS 调整联动 `pipelineOrder`；`/plan`/`/hours`/`/postpone` 无跨表事务；`PENDING_EFFECTIVE` 占位数据清理；`WBS PATCH` 子节点类型兼容校验。

### 22.6 本轮验证（2026-12-15）

- `pnpm run org:verify`：**PASS**（Top 部门/IPS 绑定/7 组织单位/8 角色/19 权限矩阵/12 演示账号/SSO 角色隔离/WBS 写权限 403 与放行）
- `pnpm run org:setup -- --apply`：幂等（重复执行无重复组织/角色/权限/账号）
- `qa:regression`：**38/38**（新增 F1 非例行 1.09 分支、F2 非例行负向、F3 非例行 WBS 操作、F4 工作历与产能；D5d 备注校验升级）
- `qa:craft-regression` **37/37**；`simulate-pcs-flow --verify` **8/8**；`simulate-craft-flow --verify` **10/10**；`demo:verify` **PASS**
- 类型检查/构建：`@fmms/shared`、`@ips/backend`、`@fmms/web-bff`、`@ips/frontend` typecheck；`@ips/frontend` build 通过
- 数据：8 个令号全部五层；80 张工卡与 80 个 TASK 状态/标记一致；工卡/任务起始=首时段；无 QA 残留令号

---

## 二十三、IPS 管理端新增「基础配置 → 组织与用户」（复制 naili PCS `/system/org`，2026-12-15）

> 需求：把 `D:\DEV\naili\PCS` 的 `/system/org` 页面功能复制到当前 SDWX 的 IPS 管理端（IPS 侧路径 `/master/org`），**不要顶部 Alert、不要显示「权限映射」**；按 IPS/故检修理线适配。
>
> 菜单调整（2026-12-15 后续）：取消独立的「系统管理」顶级菜单，**组织与用户移入「基础配置」**；同时将「呼叫类型」从「高级产线业务」移入「基础配置」（`/master/call-types`）。旧路径 `/system/org`、`/system`、`/line/call-types` 均自动重定向到新地址，避免既有书签/链接失效。

### 23.1 实现内容

- **页面**：`IPS/frontend/src/pages/System/Org/index.tsx`（route `/master/org`，菜单「基础配置 → 组织与用户」；旧 `/system/org` 重定向）+ `services/system.ts`。
  - 复制能力：组织树（仅绑定到 IPS 的「故检修理线」及其 7 个下级组织 + 观察者只读逻辑）、新增下级组织、编辑组织（名称/状态/描述/上级组织，顶级组织不可改上级、不能移动到自己的下级）、按组织筛选用户、添加人员（自动生成 6 位临时密码并弹窗展示/复制）、编辑用户（姓名/邮箱/手机/状态/组织/角色，超级管理员与范围外用户不可编辑）、角色列表页签。
  - **移除**：顶部「账号与角色来自 EADAF IAM」信息 Alert；「PCS 权限映射」页签及 `getPermissionMatrix` 请求/矩阵状态。保留加载失败时的错误提示（条件显示）。
  - 文案适配：`PCS` → `IPS`（如「非本应用组织，IPS 不可编辑」「至少选择一个 IPS 角色」）；角色下拉仅显示 IPS 应用绑定的 8 个 `ips:*` 角色。
- **BFF**：`IPS/backend/src/routes/system.routes.ts`，挂载 `/api/ips/system`（`authenticate` + `requireIpsPermission('ips:user:manage','update')`）：
  - `GET /departments/tree`（只返回绑定到 IPS 组织及其下级，含 `app_id/app_code`）；
  - `POST /departments`、`PUT /departments/:id`（校验父组织在可见范围、非观察者、不能成环、顶级不可改上级）；
  - `GET /roles`（仅 IPS 应用 `role_ids` 绑定的角色）；
  - `GET /users`（仅本应用组织用户 + 超级管理员；排除观察者组织/范围外用户）；
  - `POST /users`（用户名/姓名/组织/角色校验；生成 6 位临时密码；角色须属于应用可绑定角色）；
  - `PUT /users/:id`（不可编辑超管/范围外用户；支持姓名/邮箱/手机/状态/组织/角色；邮箱/手机传 `null` 可清空）。
  - 数据源：EADAF 平台内置 IAM API；经 `EADAFClient.builtin()` 用 **IPS 应用令牌**调用；EADAF 业务错误（含 HTTP 200 + body.code=400）正确透传状态码与消息。
- **EADAF 应用配置**（`org:setup --apply` 幂等写入）：IPS 应用 `builtin_api_scope.permissionCodes` 追加 `authorization:role:list`、`organization:department:create/tree/update`、`user:account:assign_roles/create/get/list/update`；应用 `role_ids` 绑定 8 个 IPS 业务角色（可分配角色范围）。
- **权限/菜单**：后端接口需 `ips:user:manage`（生产准备技术员/超级管理员直通）；AppLayout 启动时以 `GET /api/ips/system/roles` 探测权限，无权限则仅隐藏「基础配置 → 组织与用户」菜单项（基础配置其它菜单照常显示）；直接访问 `/master/org` 时 BFF 返回 403 并在页面显示加载失败信息。

### 23.2 验证

- `org:setup -- --apply`：幂等更新 IPS 应用权限码/角色绑定；应用令牌调用 `/api/v1/departments/tree`、`/api/v1/users`、`/api/v1/roles` 均由 403 变为 200。
- `org:verify`：**PASS**（新增：IPS 应用内置 API 权限/8 角色绑定、组织树仅故检修理线+7 下级、用户 17 个=12 演示+5 超管、角色 8 个、操作员访问 `/system/*` 403、生产准备技术员 200）。
- 接口实测（生产准备技术员令牌）：新建下级组织 → 新建用户（返回 6 位临时密码）→ 编辑用户（改名/手机号/角色/清空邮箱/停用）→ 查询确认 → 清理临时用户与组织；重复用户名返回 400「用户名已存在」；操作员访问返回 403；临时数据已清理。
- 前端：`@ips/frontend` typecheck + build 通过；6082 `/master/org` 路由 200（`/system/org`、`/system` 重定向至 `/master/org`；`/line/call-types` 重定向至 `/master/call-types`）；页面源码/转换产物不含顶部 EADAF IAM Alert 与「权限映射」；`AppLayout` 按权限隐藏组织与用户菜单项；页面 HMR 已生效。
- 既有回归不受影响：`qa:regression` 38/38、`qa:craft-regression` 37/37、`demo:verify` PASS（本轮页面改动后再复核）。

### 23.3 说明/边界

- 页面复刻了 naili 的「组织与用户 + 角色列表」；按用户要求未显示权限矩阵；角色权限仍在 EADAF 控制台/`ipsOrgModel.ts` + `org:setup` 维护。
- 新建用户沿用 EADAF 规则 `must_change_password=true`（首次登录需改密）；与演示账号（已清该标记）不同，属预期。
- 未实现组织/用户删除（与 naili `/system/org` 一致：删除仍在 EADAF 控制台执行）；未实现密码重置按钮（EADAF 控制台/后续可加）。
- 新建用户需至少选择一个 IPS 角色；角色可选范围 = IPS 应用「可绑定角色」（当前 8 个 `ips:*`）。修改应用可绑定角色请在 EADAF 控制台或扩展 `org:setup`。

---

## 二十四、通用设置支持「系统名称」与「Logo」（2026-12-15）

### 24.1 实现

- **配置项**（`IPS/backend/src/lib/appSettings.ts`，持久化 `IPS/backend/data/app-settings.json`）：
  - `systemName`：系统名称，默认 `IPS 智能排产系统`，最长 60 字符；
  - `logoObjectId` / `logoFileName`：自定义 Logo 的 EADAF 对象存储 id 与文件名；为空时使用默认 `/images/sdlogo.svg`；
  - 接口返回附带计算字段 `logoUrl`（自定义 → `/api/ips/branding/logo?v=<objectId>`；默认 → `/images/sdlogo.svg`），不落盘。
- **页面**：`基础配置 → 通用设置`（`/master/general-settings`）新增顶部「品牌与系统名称」卡片：系统名称输入（保存生效）；Logo 预览、上传（PNG/JPG/JPEG/WebP/SVG，≤2MB）、恢复默认 Logo（上传/移除立即生效）；显示当前文件名；「恢复默认」同时恢复系统名称与 Logo。
- **全局生效**：
  - 顶部导航：`AppLayout` 的 `ProLayout` `logo`/`title` 改用品牌 store（`useBrandingStore`），不再固定 `defaultSettings`；
  - 登录页：`LoginPage` Logo/标题使用品牌 store，图片加载失败自动回退默认 Logo；
  - 浏览器标题：`document.title = systemName`（AppLayout/LoginPage）；
  - 修改保存/上传/移除后同步品牌 store，顶部导航无需刷新即时更新。
- **接口**：
  - 公开：`GET /api/ips/branding`（`{systemName, logoUrl, logoFileName}`）；`GET /api/ips/branding/logo`（代理 EADAF 对象存储返回图片；未配置 404；SVG 加 CSP sandbox 头）；
  - 登录：`PUT /config/app-settings` 支持 `systemName`（空值/超长 400）；`POST /config/app-settings/logo`（multipart `file`，≤2MB，非图片 400）；`DELETE /config/app-settings/logo`（恢复默认）；`GET`/`PUT`/`reset` 均返回 `logoUrl`。
  - 公开品牌路由挂在带 `authenticate` 的 `/api/ips` 路由之前，登录页未登录也可读取系统名称/Logo。

### 24.2 验证

- 接口实测（admin 令牌）：`GET /branding` 默认返回 `IPS 智能排产系统` + `/images/sdlogo.svg`；`PUT` 空名称 → 400「系统名称不能为空」；改名为「QA 测试系统名称」→ `/branding` 同步；上传 1×1 PNG → 返回 `logoObjectId/logoFileName` 与 `/api/ips/branding/logo?v=…`，公开 `GET /branding/logo` 200 图片（EADAF 预览转码为 WebP，浏览器可显示）；上传 `.txt` → 400；`DELETE logo` → 恢复默认 `logoUrl`、`/branding/logo` 404；最后恢复原系统名称并确认 `/branding` 为默认值（未留测试配置）。
- 前端：`@ips/frontend` typecheck + build 通过；6082 经 Vite 代理访问 `/api/ips/branding` 200；`GeneralSettings`/`LoginPage`/`AppLayout`/`appSettings` 转换产物包含品牌逻辑；`AppLayout` 已接 `logo={logoUrl}`/`title={systemName}`。
- 说明：EADAF 对象预览会转码图片（PNG 上传后返回 `image/webp`），属平台行为；替换 Logo 后旧对象保留在 EADAF 存储（未做删除）。

---

## 二十五、甘特图「未排产令号」改为就地抽屉触发排产（2026-12-15）

### 25.1 问题与调整

- **原行为**：`/viz/gantt` 顶部「未排产令号 N」与空态「去排产引擎」均跳转 `/engine/monitor`；用户反馈「跳转过去啥都做不了」——引擎监控页只展示状态/日志，未排产令号清单与操作入口不在那里，来回跳转不便。
- **新行为**：点击「未排产令号 N」（及空态「处理未排产令号」）在甘特页打开**抽屉**：
  - 列出 `overview.unscheduled.orders`（令号、状态、工卡数、待生效数）；
  - **立即排产**：调用 `POST /api/ips/engine/run { workshopOrderId }`，只重算该令号的 `PENDING_EFFECTIVE` 工卡；提示「生效 x/y 张」，刷新甘特；若生效 0 张提示没有待生效工卡可排，并引导去单台计划/游离工卡池；
  - **全部重算**：`POST /api/ips/engine/run`（等价引擎监控页「手动触发全量重算」）；
  - **单台计划** → `/plan/wbs?orderId=…`；**令号详情** → `/plan/orders/:id`；
  - 底部快捷入口：游离工卡池、令号投产列表；右侧保留「去引擎监控查看日志」（仅看日志时再跳转）；
  - 排产后自动刷新甘特；WS 事件（`pipeline.changed`/`engine.status` 等）仍会触发防抖刷新。
- **接口/服务**：`IPS/frontend/src/services/engine.ts` `runEngine(workshopOrderId?)` 支持局部重算；后端 `/engine/run` 原已支持可选 `workshopOrderId`，本轮仅接入前端。

### 25.2 验证

- 接口：`GET /gantt/overview?pastDays=10` 返回 `unscheduled = {count:1, orders:[{no:'GAN-DEMO-001',status:'IN_PROGRESS',cardCount:14,pendingCount:3}]}`；`POST /engine/run {workshopOrderId:<已完工令号>}` 返回 200 `{effected:0,total:0,skipped:0}`（局部重算作用域正确且不改数据）。
- 前端：`@ips/frontend` typecheck + build 通过；6082 Gantt 转换产物含 `Drawer`/`立即排产`/`runEngine`，不再有按钮 `navigate('/engine/monitor')`（仅抽屉底部保留「查看日志」入口）。
- 说明：本轮未实际对 GAN 的 3 张待生效卡执行排产（避免改动演示数据/游离池断言）；用户点击「立即排产」时按上述链路执行。

---

## 二十六、创建非例行工卡页按令号投产向导版式优化（2026-12-15）

### 26.1 调整内容

- **参照**：`/plan/orders/launch`（令号投产向导：顶部渐变说明条、左侧编号卡片表单、右侧粘性预览 + 确认按钮 + 「将执行」步骤）。
- **新布局**（`/dispatch/non-routine/create`）：
  - 顶部 hero 说明条替代原单独 Alert（说明「待接受」插入、独立工序实例、WBS 1.09 分支、不预占计划时段、顺延由引擎处理）；
  - 左侧三张编号卡片：① 选择令号与参照工序 ② 插单位置与排程参数 ③ 影响评估；两列栅格，窄屏自适应单列；
  - 右侧粘性「插单预览」：车间令号、参照工序、工序名称（含自动后缀预览）、目标工位、插入位置（当前管道 N 张）、优先级、预计工时、影响评估（红字提示挤占数）、完整度标签（信息完整/待完善）、确认插单按钮（未完整禁用）；下方「将执行」步骤；
  - 新增跳转链接：车间令号「去令号投产」、参照工序「查看单台计划」（选令号后出现）、目标工位「工位配置」（均新窗口打开，不丢表单）。
- **交互改进**：
  - 车间令号下拉仅列**未完工/未取消**令号（后端会拒绝终态令号），带状态中文；无可用时提示去令号投产；
  - 参照工序选项改为选令号后加载为受控 options（该令号工卡关联工序实例；无则兜底全量工序实例），带 loading；
  - 插入位置提示按「当前管道最大序号 + 1」给出末尾位置（管道序号可能不连续，避免误用「张数+1」）；
  - 影响评估：标红预计被挤占行（自定义浅红背景）、优先级中文标签、空态/加载态、刷新预览；操作失败不抛未处理异常；
  - 提交：先重新拉取影响评估再弹确认（避免旧数据）；确认弹窗展示工序名/工位/插入位/挤占数及前 5 张被挤占工卡；创建失败 `message.error` 提示（原 `onOk` 未 catch）；
  - 预览值随表单实时更新（`onValuesChange`），非例行工序名称留空时预览「参照工序名称（非例行）」。
- **顺带清理**：本次涉及的 `System/Org`、甘特未排产抽屉、非例行页的 `Alert` 改用 antd 6 的 `title`（消除 `message is deprecated` 警告）；甘特 `Drawer` 由 `width` 改为 `size`；移除与 `initialValues` 冲突的 `ProFormDigit initialValue`。

### 26.2 验证

- 浏览器实测（Edge headless + CDP，admin 登录真实页面）：
  - 初始渲染正常，无页面异常；截图见 `docs/assets/非例行工卡-创建-IPS.png`；
  - 选令号 `LG-LH-20261101` → 参照工序自动加载并选 `扭力臂/轮轴装配` → 目标工位 `OP03（修理工位）`：右侧预览全部更新，插入位置显示「第 1 位（当前管道 9 张）」，影响评估「管道当前 9 张，预计挤占 9 张」，标红 9 行，末尾提示「填 38 即排在末尾」；
  - 点击「确认插单」弹出确认框（工序/工位/位置/挤占数/被挤占前 5 张）；点取消关闭，未实际插单（未改动演示数据）；全程无 console error/warning（除 ProLayout 内部既有的 Drawer 提示外，本轮已消除本页新增告警）；
  - 令号下拉仅 3 个未完工令号（LG-NLG-20261102 / LG-LH-20261101 / GAN-DEMO-001），已完成/取消令号已过滤。
- 静态检查：`@ips/frontend` typecheck + build 通过；`qa:regression`（含 F1 非例行分支、F2 负向、F3 非例行 WBS）与 `demo:verify` 通过（接口/数据行为未改）。
- 说明：本轮未在浏览器真正提交插单（避免新增演示数据）；提交体字段与旧页面完全一致（workshopOrderId/operationInstanceId/workstationId/priority/pipelineOrder/operationName/standardHours/remark）。

---

## 二十七、假期设置独立入口 + 新增「后续加班时段」（周六/周日分开，2026-12-15）

### 27.1 用户问题与调整

- **用户反馈**：「假期设置在哪里设置的？我没有找到」——原界面把「节假日」放在 `基础配置 → 通用设置 → 甘特图` 卡片里（在「回看天数」下方），且提示写的是「仅甘特图展示用」，确实不易发现。
- **调整**：
  - 在 `通用设置` 新增独立卡片 **「假期与加班设置」**（位于「品牌与系统名称」之后、「甘特图」之前），把「节假日（不排产日期）」从甘特图卡片移入该卡片并改名明确标注；
  - 节假日输入由「输入 YYYY-MM-DD 回车」的 tags 框改为 **DatePicker 多选**（直接点日历选日期，可清除），显示已选天数；修正原提示为准确口径：**节假日影响甘特图置灰、单台计划 WBS 排期/顺延、排产引擎跳日**；
  - 修正甘特图卡片说明与帮助文案（不再声称节假日只在甘特图展示）。
- **新增「后续加班时段（周六、周日按工作日）」**：
  - 存储在 `AppSettings.weekendWorkPeriods`（`IPS/backend/data/app-settings.json`，默认 `[]`）：每段 `{ startDate, endDate|null, saturday, sunday }`；
  - 每段可设 `开始日期 ~ 结束日期` 与 **两个独立复选框「周六按工作日」「周日按工作日」**，**默认都不勾选**；`结束日期` 可留空 = 从开始日期起长期有效；支持添加多段（最多 20 段）；
  - 校验：开始日期合法；结束日期若填须合法且 ≥ 开始日期；每段至少勾选周六或周日（UI 与 BFF 双重校验，BFF 返回 400 明确提示）；
  - **生效规则**：节假日一律休息（优先于加班时段）；周六/周日若命中全局排产规则开关（排产规则配置「包含周六/包含周日」）或命中加班时段且对应星期被勾选，则按工作日；其余周末仍休息；加班时段之外不受影响；
  - **联动范围**：`lib/wbsRules.ts`（`WorkCalendar` + 新增 `isWeekendWorkday`；`isWorkingDate` 统一口径）→ 单台计划 WBS 的 `/plan`、`/hours`、`/postpone`、非例行起始槽位；`op.routes.ts` 排产引擎 `slotDays`；`/gantt/overview` 的 `workCalendar` 返回 `holidayDates` 与 `weekendWorkPeriods`，甘特图按同一规则置灰（前端 `isRestDay` 同步）；
  - 「排产规则配置」的「包含周六/包含周日」保留为**全局长期开关**，帮助文案注明临时加班请用通用设置的加班时段；保存设置后甘特重新加载即生效，WBS/引擎下次运算生效。

### 27.2 验证

- **纯函数单测**（`wbsRules.isWorkingDate`）：时段 `2026-12-19~2026-12-20` 仅勾周六 → 12-19（六）工作日=true、12-20（日）=false、12-26（六）=false；仅勾周日 → 12-20=true、12-19=false；12-19 加入节假日 → false（节假日优先）；`endDate=null` → 12-26=true；全局 `includeSaturday=true` 时 12-19=true、12-20=false；全部通过。
- **接口**：`PUT /config/app-settings` 非法输入均 400（结束早于开始「第 1 个加班时段结束日期不能早于开始日期」、未勾选「至少勾选周六或周日」、日期格式错误）；合法设置后 `GET` 与 `/gantt/overview.workCalendar` 均返回 `holidayDates` 与 `weekendWorkPeriods`；测试后已恢复默认（`[]`/`[]`）。
- **浏览器实测**（Edge headless + CDP）：通用设置页显示「假期与加班设置」卡片，节假日多选 `2026-12-18`，加班时段 `2026-12-19~2026-12-20` 仅勾「周六按工作日」、「周日按工作日」未勾；甘特图 12-18（周五，节假日）置灰、**12-19（周六）正常显示为工作日**、12-20（周日）置灰。截图见 `docs/assets/通用设置-假期与加班-IPS.png`、`docs/assets/甘特图-加班时段-IPS.png`；测试配置已恢复默认，页面无异常。
- 静态检查：`@ips/backend`、`@ips/frontend` typecheck + frontend build 通过；`qa:regression` 38/38、`demo:verify` PASS（见回归备注）。

### 27.3 说明

- 假期与加班时段是 **IPS BFF 本地全局配置**（`app-settings.json`，不随仓库提交；`IPS_SETTINGS_DIR` 可改目录），不写入 EADAF 实体模型，无需改模型/服务接口；多实例部署需共享该配置文件或后续迁移到平台配置（沿用现有通用设置约束）。
- 历史 `holidayDates` 原已用于 WBS 工作历与排产引擎（非仅甘特），本次仅修正文案并把入口显性化，不改历史数据。

### 27.4 回归脚本适配可配置工作日历（2026-12-15 晚）

- 用户随后在页面配置了真实日历（`holidayDates: 2026-12-24~26`、`weekendWorkPeriods: 2026-12-15 起长期周六按工作日`），QA F4 原先把 `2027-01-16` 写死为休息日，导致「周末计划被拒」与连带产能断言失败——**这是新功能生效的正常结果，不是产品缺陷**。
- 已调整 `scripts/qa-regression.mjs` F4：读取当前 `ScheduleConfig` + `app-settings.holidayDates/weekendWorkPeriods`，按同一规则动态计算第一个非工作日作为拒绝用例；120h 工时重排断言改为「所有时段均为工作日 + 区间内非工作日全部跳过」；不再写死周末。用户配置全程只读、未被 QA 修改（已验证前后一致）。
- 验证：在保留用户当前日历配置的前提下 `qa:regression` **38/38 通过**；随后 `seed:gantt --apply`（仅恢复 GAN 演示数据）→ `demo:verify` PASS；用户配置保持 `holidayDates:[2026-12-24,2026-12-25,2026-12-26]`、`weekendWorkPeriods:[{startDate:2026-12-15,endDate:null,saturday:true,sunday:false}]`。

---

## 二十八、术语澄清：「游离工卡池（待生效）」是什么意思（2026-12-15）

### 28.1 术语与业务流

- **用户疑问**：`/plan/floating` 页面标题「游离工卡池（待生效）」看不懂、含义不明。
- **准确含义**：
  - **游离** = 工卡**还没进工位队列**（未推送到具体工位、未绑定工人），不是已派工；**待生效** = 工卡当前状态名 `PENDING_EFFECTIVE`。
  - 来源：令号投产（`POST /orders/launch`）或生产准备等生成的例行工卡，初始即待生效；工卡已有系统按工时规则预排的**计划日期（上午/下午）与目标工位**，但还没推到工位，工位端（OPWeb）看不到它。
  - 流转：当目标工位管道未满、计划临近、工艺前置完成、齐套满足（若需）时，**排产引擎自动**把它生效为「待接受」并推入对应工位管道；也可在页面**手动生效**（立即变「待接受」并推工位，绕过自动调度）或**取消**（终态，不再执行）。生效后进入「待接受 / 待修理 / 修理中」等状态，在「工卡作业」「工位管道」中处理。
  - 与甘特「未排产令号」关系：未排产令号=未完工/未取消且仍有待生效或未排期工卡的令号；待生效卡可在甘特「未排产令号 → 立即排产」按令号触发引擎，或在本页手动生效。非例行插单直接以「待接受」插管道，不经过本池（`isRoutine=false`）。

### 28.2 界面改进

- 在 `/plan/floating` 顶部新增说明条 **「游离工卡池（待生效）是什么？」**：用一句话给出「游离 = 还没进工位队列；待生效 = 状态名」，再说明来源、自动/手动生效、取消与下游状态，并提供快捷入口：单台计划(WBS)、甘特图触发排产、自动生效规则（排产规则配置）、工位管道。
- 「手动生效」操作提示改为「手动生效（推工位）」，确认弹窗明确：变「待接受」并推目标工位管道、绕过自动调度、工位端才可见、需确认工位允许接收与前置完成。
- 帮助中心「游离工卡池」补充同样的一句话定义；技术方案页面表与本手册同步。
- 菜单/页面名称保持「游离工卡池（待生效）」不变（沿用既有叫法，避免与文档/筛选/WS 事件口径脱节），通过页面内说明消除歧义。

### 28.3 验证

- `@ips/frontend` typecheck + build 通过。
- Edge headless + CDP 实测 `/plan/floating`：说明条、四个快捷链接、ProTable（当前 3 张待生效：GAN-WC-04/08/09）、批量生效/取消与行内操作正常渲染；无 console error/warning；截图见 `docs/assets/游离工卡池-说明-IPS.png`。

---

## 二十九、齐套明细物料可读化与抽屉完善（2026-12-15）

### 29.1 问题与调整

- **用户反馈**：`/dispatch/kit` 点「缺项明细」→「齐套明细 · WC-2611-003」中「物料」列直接显示 `materialId`（UUID），人类看不懂；明细页也偏简陋。
- **后端**（`IPS/backend/src/routes/op.routes.ts` `GET /kit/requirements/:workCardId`）：
  - 原样返回需求列表；现按 `materialId` 批量查物料主数据，给每条需求补 `materialLabel`（`MAT-LG-PIN · 连接销轴`）、`material`（materialNo/name/spec/modelNo/unit/tagCodes/binCode/outsourceType）、`outsourcing`（按 outsourcingId 关联的委外单号/件名/状态）；
  - 同时返回 `workCard` 摘要（工卡号/名称/状态/优先级/计划时段/标准工时/令号编号/工位名称/工序名）与 `outsourcing` 列表，供抽屉一次取全（不再露令号/工位 UUID）。
- **前端抽屉**（`pages/Kit/index.tsx`）：
  - 宽度 520 → 760；顶部 `Descriptions` 工卡摘要 + 齐套进度条（总数/已满足/缺 N 项/「当前：齐套挂起」）；
  - 需求表：维度标签（物料/人员/设备工装）、**物料名称 + 编码 + 规格/型号/单位/库位 + 标签徽标**（复用 `useMaterialTags` + `TagBadges`）、委外单号/状态、满足状态、操作（标记满足）；
  - 新增「只看未满足（N）」过滤、刷新、打开工卡按钮；空态区分「该工卡暂无齐套需求」/「没有未满足项」；未满足优先排序；
  - 列表同步可读化：齐套工卡列表「令号」映射为令号编号（原显示 UUID）；缺项追踪的工卡/物料列、委外看板的工卡/物料列改显示可读名称/链接（委外物料 `partCode · partName`）。
- **注意**：`Descriptions` 的 `labelStyle/contentStyle` 在 antd 6 已废弃，改用 `styles.label/styles.content`，避免新增控制台告警。

### 29.2 验证

- 接口：`GET /kit/requirements/:id`（WC-2611-003）返回 `materialLabel=MAT-LG-PIN · 连接销轴`、`material={materialNo,name,unit,tagCodes...}`、`workCard={workshopOrderNo:'LG-LH-20261101', workstationName:'OP01（分拣工位）', operationName:'缺件补料与齐套复核'}`；人员/设备维度无 material 时展示需求名。
- Edge headless + CDP 实测 `/dispatch/kit`：列表 WC-2611-003 行令号显示 `LG-LH-20261101`；打开抽屉显示物料名称/编码/型号/单位/库位/标签、令号/工位/工序/计划时段/优先级/工时、缺 2 项、当前齐套挂起；勾选「只看未满足（2）」后 4 行 → 2 行；无 console error/warning；截图见 `docs/assets/齐套明细-优化-IPS.png`。
- `@ips/frontend` / `@ips/backend` typecheck、frontend build 通过；`qa:regression` 38/38（回归后 `seed:gantt --apply` + `demo:verify` PASS）。

---

## 三十、登录态自动续期（refresh token）与回跳修复（2026-12-15）

### 30.1 问题与根因

- **用户反馈**：写着文字时 IPS 突然跳到 EADAF 登录页，又自动跳回 `/dashboard`；认为即便 token 失效也应走 refresh token，而不是重新登录。
- **根因**：
  1. EADAF 用户访问令牌 `expires_in=900`（15 分钟）；IPS 前端虽在 SSO 回调保存了 `ips_refresh_token`，但 `request.ts` 401 直接 `clearAuth()` 并整页跳 `/auth/login`，`AuthGate.checkAuth()` 401/403 也直接清登录态——**从未使用 refresh token**；
  2. `AuthCallback` 的 `useEffect` 在 React 18 `StrictMode` 下执行两次：第一次 `consumeAuthReturnPath()` 取走回跳地址并导航原页面；第二次再取已为空 → 兜底 `/` → `/dashboard`，覆盖成工作台。这也使原本的「回跳原页面」形同虚设；
  3. 回跳地址原仅存 sessionStorage，跨整页 SSO 跳转/新标签等场景可靠性不足。
- **修复**：
  - `auth.ts` 新增 `refreshAccessToken()`（单飞并发 401 只发一次刷新）→ `POST /api/ips/session/refresh` → EADAF `/api/v1/auth/refresh`；成功写回新 token/refreshToken（保留 userInfo），失败返回 null；
  - `checkAuth()`：`/auth/check` 401/403 先刷新再重校验；仅刷新失败才 `clearAuth()` 返回 false；网络错误仍离线容忍；
  - `request.ts` 响应拦截器：401 且非 `/auth/*`、非 `/session/refresh` → 刷新并重试原请求（`_retry` 防循环）；刷新失败才清登录态并跳 `/auth/login?from=当前路径`（仅跳一次，保留 query/hash）；
  - 回跳地址 `saveAuthReturnPath/consumeAuthReturnPath` 同时写 sessionStorage + localStorage，`clearAuth` 时清理；`AuthCallback` 只接受站内路径（拒绝 `/auth/*`、`//host`），并用 `handledRef` 保证 StrictMode 下只处理一次；`AuthGate` 回跳含 hash。
  - 复用现有公开刷新路由（`sessionRouter` 已挂在鉴权路由之前），无需改 EADAF 模型/服务。

### 30.2 验证

- 接口：`POST /api/ips/session/refresh`（admin 登录返回的 refresh_token）→ 200 新 token，`/auth/check` 200；坏 refresh_token → 401「刷新令牌无效或已过期」。
- Edge headless + CDP 端到端（模拟 access token 失效）：
  - T1 无效 access + 有效 refresh，整页加载 `/dispatch/kit` → `checkAuth` 自动刷新 1 次，留在 `/dispatch/kit`，页面正常加载，token 已替换；
  - T2 页面内把 access 置为无效后 SPA 跳 `/dispatch/pipeline` → axios 拦截器自动刷新 1 次并重试，页面正常加载、token 替换、未跳登录页；
  - T3 无效 access + 无 refresh → 跳 EADAF 登录（`29527/auth/login?app=…`），`ips_auth_return` 已写入（session/local 均为 `/dispatch/kit`）；带有效 token 访问回调 → 回 `/dispatch/kit`（修复前为 `/dashboard`），token/refresh 写入正常。
- 静态检查：`@ips/frontend` typecheck + build 通过；无 console error/warning。
- 说明：EADAF 访问令牌 15 分钟、刷新令牌有效期由平台控制；平台会话被撤销或刷新令牌过期时仍会回登录页（预期）。多标签页各自持有同一 localStorage token；刷新单飞只在单页内去重。

---

## 三十一、各页面表格「操作」列统一为 icon + 文字（2026-12-15）

### 31.1 调整

- **基准**：`/plan/factory-orders` 的操作列（`Button type="link" size="small" icon={...}` + 文字，`Space size={4}`，固定右侧）。
- **公共组件**（`components/TableActions/index.tsx`）：
  - `TableActionButton` 由「纯 icon + Tooltip」改为 **icon + 文字**：默认显示 `title` 文案；新增可选 `label`（如游离池「手动生效（推工位）」显示为「生效」，Tooltip 仍保留完整说明）；`title === 文字` 时不再包 Tooltip，减少视觉噪音；
  - `TableActions` 间距 `0 → 4`，与工厂令号一致；`TABLE_ACTION_COLUMN_BASE` 仍固定右侧、居中。
- **共通按钮覆盖页面**（仅改公共组件即自动生效）：统计分析、BOM/BOP/标准工序列表、排产规则配置、游离工卡池、检验记录、齐套管理（齐套工卡/缺项追踪/委外看板）、物料主数据、物料标签、测量设备、非例行工卡、令号投产、工位管道、工卡作业、工位配置；并同步加宽各操作列（如 BOM 430、工卡作业 380、齐套工卡 370、物料 290、游离池 220 等），避免换行/溢出。
- **版本动作**（`components/craft/VersionActions.tsx`）：发布/升版/作废补 icon（`SendOutlined`/`BranchesOutlined`/`StopOutlined`），列表紧凑模式间距改 4。
- **自定义操作列补齐 icon + 文字**：
  - 呼叫流水「完成」加 `CheckCircleOutlined`；呼叫类型「编辑/删除」加 `EditOutlined/DeleteOutlined` 并用 `Space size={4}`；
  - 版本与发布总览三个页签：「打开」改 `EditOutlined` 按钮（原文字 Link），「摘要」加 `FileTextOutlined`；
  - BOP 结构编辑（节点/边删除）、标准工序详情（工步查看/编辑/删除、边删除、物料删除）、工步表单（检验项编辑/删除）、工卡详情（检验/查看检验）补对应 icon 并加大操作列；
  - 游离池/非例行等长标题：非例行「Recall」统一为中文「召回」；组织与用户操作列宽 70→88。
- **未改**：工厂令号页（基准）、原本已是 icon + 文字的自定义列（分拣引导、区站分类、物料族/详情、组织用户等）。

### 31.2 验证

- `@ips/frontend` typecheck + build 通过。
- Edge headless + CDP 批量走查 24 个页面：检查每页 `操作` 列单元格文案与溢出（`scrollWidth > clientWidth`）——全部为 icon + 文字，除首轮发现的统计分析（已 100→124 加宽）外无溢出；覆盖 工厂令号/游离池/工卡作业/齐套/物料/物料标签/物料族/工位/测量设备/检验记录/令号投产/工位管道/非例行/排产规则/统计分析/BOM/BOP/标准工序/版本发布/组织与用户/区站分类/呼叫类型/呼叫流水/分拣引导；无新增 console error。
- 截图（BOM 方案列表，含编辑结构/引用关系/克隆/发布/升版/作废）：`docs/assets/表格操作列统一-IPS.png`。

---

## 三十二、OPWeb 工卡详情与 IPS 数据一致性修复（2026-12-16）

### 32.1 发现

以工卡 `WC-2611-006`（`e03cf1da-aa8e-4820-9645-ed496031c8da`）对比 OPWeb BFF 响应与 EADAF/IPS 原始记录：

1. **工步展示字段映射错误**：`web/backend/src/eadaf/ipsMap.ts` 的 `mapStepInstance` 把 `StepInstance.inspectionResult` 映射成 `quality_standard`（库内 17 个非 `PENDING` 工步会把「质量标准」显示成 `PASS/FAIL`）；`operation_content` 直接复制 `row.name`（与标题重复）；`tool_code` 未映射（IPS 无工步级工具）；标准工步 `ProcessStep.name`（如 S01 `—准备`、S03 `—检验确认`）、`inspectionSpec`、`standardHours` 未接入。
2. **S03 检验项范围不一致**：IPS 详情抽屉按 `processStepId` 拉取 S03 共 **6 项**，含非本卡的 `INS-INS-002-NLG-T1`（前起支柱外径，`partCode=MAT-NLG-STRUT`）；OPWeb 按本卡零件过滤为 **5 项**（3 个零件只匹配 5 项）。共用标准工步时，IPS 未按工卡零件过滤，存在错录其他产品检验项的风险。
3. **IPS 保存检验记录缺 `workCardId`**：`IPS/frontend/src/pages/WorkCards/Detail/index.tsx` 创建 `InspectionRecord` 的 body 只有 `stepInstanceId / inspectionItemId / ...`；EADAF 探针确认存储为 `workCardId=null`。OPWeb 按 `workCardId` 汇总检验记录，IPS 录入结果在 OPWeb 不可见，OPWeb 再保存时还可能产生重复记录。
4. **「工序编码」永远为空**：OPWeb 取 `WbsNode.processCode`，库内 168 个 WBS 节点全为空；IPS 有 `ProcessOperation.operationNo=OP-INS-002` 与 `OperationInstance.sourceNodeNo=M06-OP-INS-002`。
5. **默认首步后看板为 0 项**：S01/S02 非检验点，S03（`isMandatoryInspection=true`）才有 5 个本卡检验项；内嵌 `InspectionBoard` 按当前工步过滤，默认 S01 时显示「该工步下没有检测项」。（原 IPS-079 用「首开自动定位 S03」规避；2026-12-15 按用户要求改为默认第一步，本轮补提示。）

### 32.2 修复

- **WEB 共享类型** `packages/shared/src/types.ts`：`WorkStep` 新增 `step_status / inspection_result / process_step_name / inspection_spec / is_mandatory_inspection / standard_hours`；旧 `operation_content / quality_standard / tool_code` 标记废弃、不再映射。
- **web BFF 映射** `web/backend/src/eadaf/ipsMap.ts`：`mapStepInstance` 接收可选标准工步模板，补模板名称、检验规范、标准工时、强制检验、排序；检验结果只放在 `inspection_result`，不再冒充质量标准。
- **web BFF 取数** `web/backend/src/eadaf/repositories.ts`：新增 `cardOperationInfo`（`OperationInstance → ProcessOperation → ProcessStep`，工序编码取 `operationNo`，缺省回退 `sourceNodeNo`）；`listByOperation` 支持传入标准工步映射。`GET /api/op/workcards/:id` 返回 `operation_code / operation_name`，工步带模板字段。`migrate-inspection.ts` 改读 `step.inspection_result`。
- **OPWeb 详情** `web/frontend/src/pages/op/WorkCardDetail.tsx`：工序/工序编码改取 IPS 工序实例与标准工序；工步标题用 `process_step_name`；展示工步编码、检验点（强制标注）、标准工时、检验规范、执行状态、检验结果（Tag），移除无数据来源的「使用工具」「操作内容」和错误的「质量标准」。
- **OPWeb 看板提示** `web/frontend/src/pages/op/secondary/InspectionBoard.tsx`：保持默认第一步；当前工步无检测项时提示 `当前工步 S01 没有检测项；本卡检验项在 S03`（按实际含检验项的工步动态生成）。
- **IPS 管理端** `IPS/backend/src/routes/op.routes.ts` + `IPS/frontend/src/pages/WorkCards/Detail/index.tsx`：工卡详情聚合多返回 `parts`；检验抽屉按本卡零件过滤检验项（未填 `partCode` 的通用项保留；本卡无零件数据时不过滤，与 OPWeb 同口径）；保存检验记录补 `workCardId`。

### 32.3 验证

- 各包 `tsc --noEmit`：`@fmms/shared`、`@fmms/web-bff`、`@fmms/web`、`@ips/backend`、`@ips/frontend` 全部通过。
- 真实数据接口：`WC-2611-006` 返回 `operation_code=OP-INS-002`；S01/S02/S03 标题模板名分别为 `—准备 / —作业 / —检验确认`，标准工时 `1.7`，S03 `inspection_spec` 非空、`is_mandatory_inspection=true`，`quality_standard / operation_content / tool_code` 均不再返回；`WC-2611-H41` 的 S03 `inspection_result=PASS`、`step_status=DONE`，不会再显示成质量标准。
- OPWeb 页面（无头 Chrome + 真实 BFF 响应）：默认 S01 标题「…—准备」、工序编码 `OP-INS-002`、看板提示正确；切到 S03 显示「是（强制）」、检验规范与 5 项本卡检验项，无页面报错。
- IPS 侧：S03 原始 6 项经本卡 3 个零件过滤后 5 项（丢弃 `MAT-NLG-STRUT`）；EADAF 探针创建带 `workCardId` 的检验记录可持久化并回读一致，随后已删除（最终 40 条记录全部有 `workCardId`）。

---

## 三十三、OPWeb 工位选择移除「专机工位」入口与切换工位长编码显示修复（2026-12-16）

### 33.1 用户反馈与核实

- 用户反馈「更多 → 切换工位」列表出现「专机工位」，怀疑是测试数据；同时该行长工位编码把卡片撑坏（工位类型标签被挤成竖排、编码溢出卡片）。
- 核实：专机工位不是本轮测试数据，而是 2026-12-14 NEW-005 引入的既有第六类工位 `special`；当前 EADAF 有 6 个专机站（`WS-ASM-01 / WS-DIS-01 / WS-EXC-01 / WS-STORE-01 / WS-TEST-01 / WS-WASH-01`）和 11 张 `stationType=special` 工卡。本轮按用户要求从 OPWeb 入口移除，数据、类型定义和看板兼容层暂保留，避免误删真实数据。

### 33.2 修复

- `packages/shared/src/constants.ts` 新增 `OP_WORKSTATION_TYPES`（仅分拣/故检1/故检2/修理/收发五类）；`OPMoreModal`「切换工位」、`StationSelect` 工位选择页、`MainScreen` `?type=` 校验统一只用五类；历史本地配置若停留在 `special`，按未选择处理并回工位选择页。
- `special` 仍保留在 `WORKSTATION_TYPES`、BFF `mapWorkstation` 兜底和数据中，避免影响既有工卡/看板；如后续决定把 6 个专机站归并到五类或删除 11 张卡，需要另做数据迁移。
- `op-theme.css` + `OPMoreModal.tsx`：工位类型标签 `flex:none / white-space:nowrap` 不再被压缩；右侧工位编码区域 `flex:1 / min-width:0 / white-space:normal / overflow-wrap:anywhere / text-align:right`，长列表自动折行；菜单项补 `box-sizing:border-box` 与上下内边距。

### 33.3 验证

- `@fmms/shared`、`@fmms/web` typecheck 通过。
- 无头 Chrome（mock 6 个 repair 工位编码）：切换工位列表无「专机工位」；五类标签均为单行；修理行的 6 个编码在按钮内折成两行，按钮/编码的 `scrollWidth - clientWidth` 均为 0，编码右边界不超出按钮；「重新选择工位」页只显示五类，无「专机工位」；无控制台报错。

---

## 三十四、修理执行：修理方法/设备工装选项配置与 OPWeb 多选（2026-12-16）

### 34.1 现状与定位

- 用户问「修理方法、修理设备/工装在 IPS 哪里配置选择项」，并要求 OPWeb 支持多选和手输添加。
- 核查：OPWeb 修理执行弹窗原来把 4 个方法（磨削/焊接/换件/调整）写死在 `RepairBoard.tsx`，设备/工装是手输 Input；IPS 里虽已有 `IPS/master/RepairResource`（维修资源，含设备/工装/量具/辅料）但没有页面，没有任何地方可配置这些选项；EADAF 中 `RepairMethod` 枚举（大修/检修/检测/油封/排故）是工令/BOP 的修理方式，不是这里的修理执行方法。
- 现按用户要求补全配置入口：`IPS:master:ResourceType` 增 `REPAIR_METHOD`（修理方法）；修理方法/设备/工装统一在「基础配置 → 维修资源」维护。

### 34.2 修复

- **EADAF 字典**：枚举 `IPS:master:ResourceType` 增加 `REPAIR_METHOD`（修理方法）；初始数据补 4 条 `REPAIR_METHOD` 维修资源（`RES-METHOD-01..04`：磨削/焊接/换件/调整），并写入 `seed-demo.ts`。`docs/apis.json` 刷新、`schemaMeta.ts` 重新生成；枚举是数据层字典且服务接口通过 `getADBEnumByCode` 引用枚举，实测创建 REPAIR_METHOD 资源成功、无需重启 EADAF。
- **初始化脚本**：`IPS/backend/src/scripts/setup-repair-options.ts`（幂等，默认 dry-run；`--apply` 写入；package 脚本 `repair:options:setup`）。
- **IPS 页面**：新增 `/master/repair-resources`「维修资源」页与菜单（基础配置 → 维修资源），通过通用 CRUD 管理 `RepairResource`（资源编号/名称/类型/默认工位/备注）；页面说明 OPWeb 的映射口径。前端 `constants/enums.ts` 增加 `RESOURCE_TYPE_OPTIONS/LABELS`，`services/master.ts` 增加 RepairResource CRUD。
- **OPWeb BFF**：新增认证接口 `GET /api/op/repair-options`，读取 `IPS/master/RepairResource` 并返回 `methods`（`REPAIR_METHOD` 名称，按 resourceNo 排序去重）与 `equipment_toolings`（`EQUIPMENT`/`TOOLING` 名称）。
- **OPWeb 弹窗**：`RepairBoard.tsx` 打开时加载上述选项；「修理方法」「修理设备/工装」均改为 `Select mode="tags"`（多选 + 输入回车添加；支持逗号/顿号分隔）；保存时把数组以「、」连接写入 `RepairRecord.repairMethod/equipmentTooling`，按字段长度 64/256 校验。

### 34.3 验证

- 全部相关包 typecheck 通过：`@fmms/shared`、`@fmms/web-bff`、`@fmms/web`、`@ips/backend`、`@ips/frontend`。
- 真实数据：EADAF `RepairResource` 共 10 条（原 6 + 方法 4）；Web BFF `GET /api/op/repair-options` 返回 methods=`磨削, 焊接, 换件, 调整`，equipment_toolings=`气动量仪检测台, 桥式三坐标测量机, 荧光渗透检测台, 修理专用工装套件`。
- 无头 Chrome：修理弹窗两个字段均渲染为多选（`ant-select-multiple`）；选择 磨削+焊接 并手输 `激光熔覆`，设备/工装选择 修理专用工装套件 并手输 `自制夹具`，提交请求为 `method="磨削、焊接、激光熔覆"`、`equipment="修理专用工装套件、自制夹具"`、`part_id` 正确；无页面异常。
- 无头 Chrome（IPS 页面，mock BFF）：`/master/repair-resources` 渲染 6 条维修资源（4 条修理方法 + 工装 + 设备），类型标签、默认工位中文名正确；菜单「基础配置 → 维修资源」可展开找到；新建弹窗含 5 个字段，类型下拉含「修理方法」等 5 项，提交 body 为 `{resourceNo:'RES-METHOD-05',name:'喷涂',resourceType:'REPAIR_METHOD'}`；IPS 前端 `pnpm run build` 通过。
- 注意：OPWeb 手输值不落维修资源字典（只存该修理记录）；字段 64/256 字符上限来自现有 RepairRecord 模型，超长会提示。

---

## 三十五、线边库全功能复测与整改（2026-12-17）

> 针对「线边库出入库登记」全功能做真实测试（进程内 BFF + 真实 EADAF + 运行中 5180/5181 的 UI 无头 Chrome）。测试使用 `UITEST-`/`FINALCK-` 临时零件，已全部清理；用户工卡 `WC-2611-020` 未改动。复测结果为：主流程可正常操作，账实对账已归零。

### 35.1 修复

| 类别 | 问题 | 修复 |
| --- | --- | --- |
| 枚举阻断 | `AgvTask.status` 写小写导致立库交接/AGV 接口 400；`LineStockItem.status=PENDING_INSPECT` 不在 EADAF 枚举导致委外返回验收 400 | 统一 `PENDING`/`CANCELLED`；库存明细改用 `IN_STOCK`（待复检由 `WorkCardPart.logisticsStatus=RETURNED` 表达） |
| 状态机 | 事件流水会阻断复检后的立库交接；已出库零件可被重新入库；串件可作用在报废/委外缓存且可被 force 绕过审批（C6）；`force` 可绕开库存/顺序校验；部分数量出库/移库造成跨库孤儿库存 | 立库交接按真实库存 + `OUTSOURCE_ACCEPT` 记录校验；入库动作禁止在已出库后直接重新入库；串件仅允许处置=零件暂存且当前在暂存库；`force` 仅允许三个入库动作覆盖处置类型且必须填写原因；零件动作强制整件数量（UI 显示“按整件登记”） |
| 委外/单据 | 委外单复用取消/终止单、同卡同物料共享一单；委外发运/返回/复检及报废出库流水无单据号；事件流水被写成 `transfer` 且带数量 | 仅复用 `ISSUED/IN_PROGRESS/RETURNED` 活动单；新单 `bizNo=工卡零件 id` 精确区分同物料多件；委外单号/报废单号回填 `sourceDocNo`；事件流水 `transactionType=event`、`quantity=0`；复检合格接收必须填写复检结论（写入 remark） |
| 修正匹配 | `ADJUST_OUT` 不按所选批次扣减，同物料多条旧库存可能扣错行 | 接口/页面传递 `stock_item_id`，`matchLot` 指定批次时精确命中，不再回退其它批次 |
| 交接原子性/并发 | 立库交接先建 AGV 任务后逐件记账，中途失败会留半截账；并发入库可能丢更新 | 交接前校验业务/状态/批次数量并校验重复零件；失败按逆序回滚已记流水、结存和零件状态并删除 AGV 任务；BFF 进程内按工卡串行化库存写操作 |
| 前端体验 | 未审批串件仍出现在出库弹窗；默认动作落到不可执行的立库交接；复检合格接收复选框被禁用；接收后阶段错乱；普通出库可绕过 AGV/立库交接；“全部最近流水”操作后不刷新 | 出库选项按阶段过滤，立库交接只走「立库交接」页签；移除通用 `/inventory/transaction` 的 `WAREHOUSE_IN`；返回阶段允许选择；复检接收后零件进入交接候选；委外弹窗只提交匹配阶段；`allTx` 随概览刷新；强制开关仅保留在工卡作业入库弹窗并改为“仅忽略处置类型” |
| 对账 | 对账脚本仅取最近 500 条流水；演示库存在 5 条历史差异 | 新增全量流水查询 `listAll` 供对账使用；已执行 `reconcile-inventory.ts --fix` 补记 5 条期初调整，当前 8 个（库区×零件）全部一致 |

### 35.2 行为口径

- 涉零件动作按整件登记，不支持部分数量；如业务需要部分出库需另做拆件/剩余量模型。
- 仅 `OUTSOURCE_CACHE_IN`/`STAGING_IN`/`SCRAP_IN` 允许 `force`，且只放宽处置类型（仍校验库存状态、重复、数量与审批）。
- 出库/发运/报废出库/入立库后不能直接重新入库；委外返回验收是唯一的出库后入库路径，返回后必须“复检合格接收”才能做立库交接，复检接收必须填写复检结论/依据。
- 立库交接统一走 `POST /api/op/inventory/handover`（生成 AGV 任务并写入每条流水 `sourceDocNo`）；`/inventory/transaction` 传 `WAREHOUSE_IN` 返回 400 `INVENTORY_USE_HANDOVER`。
- 事件流水（串件申请/审批/驳回、复检合格接收）`transactionType=event`、`quantity=0`，不参与流水净额；旧数据中无 target 的 transfer 事件流水仍被对账忽略。

### 35.3 验证

- `pnpm --filter @fmms/shared typecheck`、`@fmms/web-bff typecheck`、`@fmms/web typecheck` 通过。
- `inventory:verify`（A1–A5、B1、C1、D1）全部通过；`inventory:verify:http`（overview/C6/C2/C9/C1/立库交接）全部通过。
- 临时 API 复测覆盖：force 不能绕过状态机、出库后再入库拒绝、串件库区限制、事件流水类型/数量、委外/报废单号、复检备注、未复检不可交接、复检后交接、取消单不复用、同物料多零件各自建单、账面修正按批次、并发入库串行化、`WAREHOUSE_IN` 入口限制、`/agv` PENDING；全部通过（脚本不随仓库）。
- 无头 Chrome 实测运行中的 OPWeb（真实 BFF + EADAF）全流程通过：工卡作业批量入暂存/报废入库 → 线边库整件移库/连续移库 → 串件申请→审批→出库 → 报废出库 → 委外入缓存→发运→返回→复检合格接收（填写复检结论）→ 立库交接（AGV + 交接单号）；未审批零件的出库按钮禁用、出库弹窗仅剩可执行动作、移库弹窗固定显示整件数量。
- `reconcile-inventory.ts`：2026-12-17 复测后共 8 个（库区×零件），差异 0，账实一致。

### 35.4 当时仍受模型/业务限制（AGV/复检两项已在第三十六节补齐）

> 2026-12-17 进一步获得直接修改 EADAF 的授权，以下第 1、2 项已通过新增字段/实体解决；并发与旧数据兼容项仍保留。

- **AGV 通用弹窗方向/载具**：`IPS/service/AgvTask` 当前仅有 `taskNo/status/fromStation/toStation/workCardId` 五个字段，`/api/op/agv` 无法持久化 `action` 与 `carrier_info`（前端当前也未采集 carrier_info）；需扩展 EADAF 模型并同步服务接口后再做，不能用现有字段可靠表达。
- **委外复检质量记录**：系统没有“复检记录/复检工卡”实体可关联；本次将复检合格接收加强为必须填写复检结论/依据并落流水备注作为人工留痕，严格的检验记录通过校验需另行建模复检工卡/记录。
- **并发**：按工卡串行锁仅在单个 BFF 进程内有效，多实例部署或直接写 EADAF 仍依赖平台事务/乐观锁。
- **旧数据兼容**：没有 `bizNo` 的历史委外单仍按 `partCode` 回退匹配；没有 `sourceDocType/sourceDocNo` 的历史流水保留原样，不做回填。

---

## 三十六、线边库平台模型补齐（2026-12-17 晚，直接修改 EADAF）

> 用户明确授权直接修改 EADAF。已用 IPS 应用令牌调用建模接口完成并物化；未重启 EADAF，实时数据 API 已验证新字段与新实体可读写。

### 36.1 EADAF 模型

- 建模脚本：`IPS/backend/src/scripts/provision-agv-reinspection-model.ts`（默认 dry-run，`--apply` 幂等执行；含建实体/扩字段/物化/建服务/发布）。
- `IPS:service:AgvTask` 新增并物化：`action`（varchar(16)，in=进站 / out=出站）、`carrierInfo`（varchar(255)，载具/转运信息）；原 `taskNo/status/fromStation/toStation/workCardId` 不变。
- 新实体 `IPS:inspection:ReinspectionRecord`（复检记录，表 `ips_inspection_reinspection_record`）字段：`bizNo`、`name`、`remark`、`workCardId`、`workCardPartId`、`outsourceOrderId`、`orderNo`、`partCode`、`partName`、`quantity`、`result`（复用枚举 `IPS:production:InspectionResult`，业务只写 PASS/FAIL）、`inspector`、`inspectedAt`。
- 新实体 4 个数据 API 服务已创建并发布：`IPS:inspection:ReinspectionRecordFind/Create/Update/Delete`，routePath 为 `IPS/inspection/ReinspectionRecord*`。
- 契约同步：`docs/apis.json` 已从 EADAF 刷新（302 paths / 224 data endpoints）；`schemaMeta.ts`、`demo-fields.ts` 重生成（56 实体）；`packages/shared` 类型与 `EADAF_ROUTES` 已补。`sync-service-interfaces` 对两实体检查结果为 0 更新（这些服务没有生成的 requestParameterInterface，网关按实体字段校验，已实测新字段写入成功）。

### 36.2 BFF / OPWeb 接入

- AGV：`POST /api/op/agv` 现在必须传 `action`（in/out），把 `action` 与 `carrier_info` 写入 `AgvTask`；AGV 弹窗增加“载具/转运备注”输入；立库交接生成的 AGV 任务记 `action=out`；返回体直接是持久化后的任务。
- 复检：新增 `POST /api/op/inventory/reinspection`（`card_id`、`part_id`、`result`=PASS|FAIL、`remark`；`inspector` 默认取当前登录用户），仅允许“已返回待复检”的委外零件登记，FAIL 必须填写不合格描述；`GET /inventory/overview` 返回 `reinspection_records`。
- 门禁：`OUTSOURCE_ACCEPT` 要求当前活动委外单最新一条复检记录为 PASS，否则分别返回 409 `INVENTORY_REINSPECTION_REQUIRED` / `INVENTORY_REINSPECTION_FAILED`；原先“复检结论/依据”纯备注必填的口径被正式记录模型取代。
- 页面：委外收发“已返回待复检”表格增加「复检结果」列和「登记复检」按钮/弹窗；复检合格接收前校验所选行已有 PASS 记录，弹窗文案同步更新。

### 36.3 验证

- 模型层：用 FMMS 应用令牌直接调用 EADAF API 创建/查询/删除带 `action`/`carrierInfo` 的 AgvTask，以及创建/查询/删除 ReinspectionRecord，均 200（测试数据已清理）。
- 类型检查：`@fmms/shared`、`@fmms/web-bff`、`@fmms/web`、`@ips/backend` 全部通过。
- `inventory:verify` 通过；`inventory:verify:http` 扩展覆盖“无复检记录 409 → 登记 FAIL 后接收 409 → 登记 PASS 后接收 200”。
- 临时 API 复测覆盖委外链复检门禁、AGV 持久化 action/carrierInfo、缺 action 400；全部通过并清理。
- 无头 Chrome 走通运行中 OPWeb：委外返回 → 行内「登记复检」选合格/填说明 → 复检记录出现在概览 → 复检合格接收 → 立库交接；页面正常。
- 演示库 `reconcile-inventory.ts` 差异 0；测试零件/流水/结存/委外单/复检记录/AGV 任务均清理。

### 36.4 仍保留限制

- `AgvTask` 仍未补共享类型中的 `inboundRequestTime`/`outboundRequestTime`/`completedTime`/`remark` 等字段；PCS-AGV 状态回传仍未联调。
- 复检记录目前是收发站人工登记的 PASS/FAIL 记录；尚未自动生成 PCS“复检工卡”或关联检验项记录，后者需另接 PCS 复检工卡闭环。
- 并发串行锁仍只在单个 BFF 进程内有效；多实例部署需要平台事务/乐观锁。
