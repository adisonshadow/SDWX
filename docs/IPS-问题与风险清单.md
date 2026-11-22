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

- **呼叫类型**：`IPS:service:CallType` 新增 `lightColor`（`red` / `yellow`），`/line/call-types` 页面去掉发声/声音，改为红灯/黄灯选择；已有 5 个类型已迁移（工具/设备故障红，技术/人员/物料黄）。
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
