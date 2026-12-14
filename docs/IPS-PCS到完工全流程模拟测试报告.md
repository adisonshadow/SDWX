# IPS 全流程模拟测试报告：PCS 工厂令号 → 完成工卡

> 日期：2026-12-14（本地开发环境）
> 范围：PCS 同步工厂令号 → IPS 投产 → 排产引擎派工 → 工位端 OPWeb 接受/检验/提交 → 完工态回看
> 脚本：`IPS/backend/scripts/simulate-pcs-flow.mjs`（`pnpm --filter @ips/backend run sim:pcs-flow -- --all`）
> 数据快照：`IPS/backend/.tmp/pcs-flow-final.json`（本地，已 gitignore）；截图：[docs/assets/全流程-*.png](assets/全流程-01-工厂令号PCS.png)
> **续测**：本轮使用已有演示 BOM/BOP；工艺准备链路（新建物料/BOM/工序/检验项/维修方案）与工卡编号冲突的 P0 复现已补测，见 [IPS-工艺BOM维修方案全流程模拟测试报告.md](IPS-工艺BOM维修方案全流程模拟测试报告.md)。其中 P1-3「工卡编号冲突」在工艺链路复测中**直接导致投产失败**（同月不同修理方式重号），优先级已升级为 **P0**（IPS-073）。

## 0. 结论摘要

**主流程可以走通**：PCS 推送的新工厂令号成功落库并在列表可见（来源=PCS），IPS 投产生成 1 个车间令号 + 8 张工卡 + BOM 实例 + 单台计划 + WBS，排产引擎 8/8 派工（0 跳过），OPWeb 工位端 SSO 登录后可见新卡、接受、保存 11 条检验记录、提交完工，最终 8/8 卡为 `REPAIR_DONE`（进度 100）。整轮自动化耗时约 15 秒。

同时发现 **4 个实现缺陷（已修复并复测）** 与 **9 类待决策/待办问题**。其中最需要拍板的是：

1. **令号/WBS 完工闭环缺失**：工卡全部 `REPAIR_DONE` 后，车间令号仍是 `IN_PROGRESS`、WBS 根/L5 仍是 `PENDING_EFFECTIVE`，甘特仍显示「生产中」，页面没有「令号完工」动作。
2. **工步实例全程 `PENDING`**：OPWeb 与 IPS 都没有推进工步状态的入口，工卡详情仍显示「检验结果 -/待检」，与已保存的 11 条 PASS 检验记录不一致；提交也不校验必检项。
3. **工卡编号规则与新车间令号格式冲突**：`WO-CH-202612-01` → `WC-2-01-001`（后 4 位含连字符）；且同月不同修理方式后 4 位相同，存在工卡编号重复风险。
4. **投产后未生成工卡零件与齐套需求**（`WorkCardPart=0`、`WorkCardKitRequirement=0`），齐套校验恒通过、结卡合格数恒为 `null`，件级处置/线边库/委外链路接不上。

## 1. 测试场景与数据

| 项 | 值 |
| --- | --- |
| 工厂令号（PCS 同步） | `FO-PCS-202612-02`，来源 `PCS`，型号 `A320`，质量履历本 `HB-PCS-202612-02`，架次 `A320-B-6088` |
| 扩展信息 `extInfo` | `{"pcsNo":"PCS-2026-1202","line":"L1","priority":"normal","vendor":{"name":"总厂 PCS","code":"PCS"}}` |
| 产品 | `LG-A320-NLG`（A320 前起落架，型号 A320） |
| 修理方式 / BOP 方案 | `CHECK` / `A320 前起落架检修方案`（已发布，8 道工序） |
| 计划窗口 | 2026-12-15 ~ 2026-12-20（投产时填写） |
| 生成车间令号 | `WO-CH-202612-01`（id `c501dd94-561e-4ae7-9d65-fe6b743273d8`） |
| 生成工卡 | `WC-2-01-001` ~ `WC-2-01-008`（8 张；每道工序 3 个工步，共 24 个工步实例） |
| 检验项 | 11 项（`WC-2-01-002` 外观目视 5 项、`WC-2-01-003` 尺寸精度 6 项） |
| 服务 | EADAF 29526/29527、IPS BFF 6081、IPS 前端 6082、OPWeb BFF 5180、OPWeb 前端 5181 |

工卡顺序（修复后与 BOP `sortOrder` 一致）：

| 序号 | 工卡号 | 工序 | 工位 | 派工（修复后） | 检验项 |
| --- | --- | --- | --- | --- | --- |
| 1 | WC-2-01-001 | 入厂清点与标识核验 | OP01 分拣 | 12-14 AM / 2h | 0 |
| 2 | WC-2-01-002 | 外观目视与缺陷标记 | OP02-1 故检1 | 12-14 AM / 3h | 5 |
| 3 | WC-2-01-003 | 尺寸精度检测（三坐标/气动量仪） | OP02-1 故检1 | 12-14 AM / 5h（AM 1h + PM 4h） | 6 |
| 4 | WC-2-01-004 | 表面损伤打磨与机加修复 | OP03 修理 | 12-14 AM / 6h（AM 4h + PM 2h） | 0 |
| 5 | WC-2-01-005 | 密封件更换与组装 | OP03 修理 | 12-14 PM / 5h（PM 2h + 12-15 AM 3h） | 0 |
| 6 | WC-2-01-006 | 线边库出入库登记 | OP04 收发 | 12-14 AM / 2h（AM 1h + PM 1h） | 0 |
| 7 | WC-2-01-007 | 委外收发与立库交接 | OP04 收发 | 12-14 PM / 3h | 0 |
| 8 | WC-2-01-008 | 封存包装与交付 | OP04 收发 | 12-15 AM / 3h | 0 |

## 2. 执行过程与结果

脚本单次运行（`--all`）实测时间线：

| 阶段 | 操作 / 接口 | 结果 | 耗时 |
| --- | --- | --- | --- |
| 1 PCS 同步 | `POST /api/ips/factory-orders/sync/pcs`（`x-sync-token`） | 200，`source=PCS`，字段/扩展 JSON/`syncedAt` 落库；upsert 语义（复跑为 updated=1） | 0.2s |
| — 主数据 | 工厂令号 / 产品 / 已发布 BOP 查询 | `FO-PCS-202612-02`、`LG-A320-NLG`、`A320 前起落架检修方案` 匹配成功 | — |
| 2 投产 | `POST /api/ips/orders/launch` | 200：`RELEASED`，8 张 `PENDING_EFFECTIVE` 工卡，BOM 实例、WBS 根、单台计划已建 | 3.4s |
| 3 排产派工 | `POST /api/ips/engine/run`（按令号） | `effected=8, skipped=0, total=8`；工卡→`PENDING_ACCEPT`，分配工位/计划日期/半日/工时/计划时段；令号→`IN_PROGRESS` | 2.3s |
| 4 工位端接受 | 登录 OPWeb（SSO）→ `POST /api/op/workcards/:id/accept` | 8/8 成功，IPS `status=REPAIRING`，写入 `acceptedAt/repairStartedAt/acceptOperatorName=admin` | 约 0.7s/卡 |
| 5 检验记录 | `POST /api/op/workcards/:id/inspection-result`（11 项） | 200；`InspectionRecord` 11 条（`PASS`，检验人 admin，实测值/描述已写） | 含在下一阶段 |
| 6 提交完工 | `POST /api/op/workcards/:id/submit` | 8/8 成功；IPS `REPAIR_DONE`、`progress=100`、`repairFinishedAt` 写入 | 共约 7.5s |
| 7 核对 | 令号/工卡/检验/WBS/甘特/工厂令号 | 8/8 卡 `REPAIR_DONE`、11 条检验记录、甘特 8 卡落位正确；令号/WBS 未推进（见问题） | 1.8s |

> 说明：工位端执行用真实 OPWeb BFF（`http://localhost:5180/api/op/*`）与 SSO 会话 Cookie，等价于工位端页面上的「接受 → 保存检验结果 → 提交」；OPWeb 页面同步验证见截图与 §3。

## 3. 结果核对

### 3.1 通过项

| 检查点 | 结果 |
| --- | --- |
| 工厂令号列表显示 PCS 来源、型号、质量履历本、扩展 JSON、同步时间 | ✅（截图 01） |
| 投产校验（方案已发布 / 修理方式 / 产品型号） | ✅ 校验逻辑生效，本次数据匹配 |
| 工卡顺序 / 工卡编号 / 工卡依赖 DAG / WBS L5 顺序与 BOP 一致 | ✅ 修复后复测通过（见 §4.1） |
| 排产 8/8 派工无跳过；工卡、计划时段、单台计划任务三者日期一致 | ✅ 修复后复测通过 |
| 工位端可见新卡（分拣/故检1/修理/收发） | ✅ OPWeb 故检1 列表出现 `WC-2-01-002`、`WC-2-01-003`（截图 07） |
| 接受 → 检验 → 提交状态流转 | ✅ REPAIRING → REPAIR_DONE，操作人/时间/进度落库 |
| 11 条检验记录落库并在「检验记录」页可见 | ✅ 截图 05 |
| 甘特图：8 卡显示在正确日期/半日，状态为修理结束（绿） | ✅ 截图 03 |
| 工作台「今日完工」统计包含本轮 8 张卡 | ✅ 8/9 张，完成率 88.9%（截图 06） |
| OPWeb 工卡详情显示已完成 | ✅ 截图 08 |

| 截图 | 内容 |
| --- | --- |
| ![工厂令号](assets/全流程-01-工厂令号PCS.png) | 工厂令号列表：`FO-PCS-202612-02` 来源 PCS |
| ![令号详情](assets/全流程-02-令号详情-工卡完工.png) | 令号详情：8 张工卡全部「修理结束」；令号仍 `IN_PROGRESS` |
| ![甘特图](assets/全流程-03-甘特图.png) | 甘特图：8 张卡按派工日期显示为绿色（修理结束） |
| ![工卡详情](assets/全流程-04-工卡详情.png) | 工卡详情：状态 `REPAIR_DONE`，工步仍 `PENDING/待检`（问题 2） |
| ![检验记录](assets/全流程-05-检验记录.png) | 检验记录页：本轮 11 条 PASS 记录 |
| ![工作台](assets/全流程-06-工作台.png) | 工作台：今日完工 8/9 |
| ![OPWeb 工卡列表](assets/全流程-07-OPWeb工卡列表.png) | OPWeb 故检1 工卡列表：`WC-2-01-002/003` 已完成 |
| ![OPWeb 工卡详情](assets/全流程-08-OPWeb工卡详情.png) | OPWeb 工卡详情：已完成（工步 S01~S03） |

### 3.2 完工后数据状态（脚本核对，快照见 `.tmp/pcs-flow-final.json`）

| 对象 | 字段 | 值 |
| --- | --- | --- |
| 工厂令号 | 来源/型号/履历本 | PCS / A320 / HB-PCS-202612-02 ✅ |
| 车间令号 | status | `IN_PROGRESS`（全部工卡已完工后仍未推进）⚠️ |
| 工卡（8 张） | status / progress | `REPAIR_DONE` / 100 ✅ |
| 工卡 | acceptedAt / repairFinishedAt / acceptOperatorName | 已写入 / 已写入 / admin ✅ |
| 工卡 | qualifiedCount / unqualifiedCount | `null` / `null`（未生成零件）⚠️ |
| 工卡 | 齐套 `kit` | `satisfied=true, total=0`（无需求，天然通过）⚠️ |
| 工卡 | 工卡零件数 | 0 ⚠️ |
| 工步实例（24 个） | status / inspectionResult | 全部 `PENDING` / `PENDING` ⚠️ |
| 检验记录 | 数量 / 结果 | 11 条 / 全部 `PASS` ✅ |
| WBS | 根 / L5 状态 | `PENDING_EFFECTIVE` / `PENDING_EFFECTIVE` ⚠️ |
| 甘特 | 8 卡日期/状态 | 12-14 AM/PM、12-15 AM，`REPAIR_DONE` ✅ |

## 4. 问题清单

### 4.1 已修复并复测（4 项）

| # | 严重度 | 问题 | 根因 | 修复 | 复测 |
| --- | --- | --- | --- | --- | --- |
| F1 | 严重 | 投产生成的工卡顺序、工卡编号、工卡依赖 DAG、WBS L5 顺序、管道顺序全部错乱（首轮实测：工卡按 6/2/8/4/7/3/1/5 的随机顺序生成，`WC-2-01-001` 实际是「线边库出入库登记」，DAG 出现「尺寸检测 → 入厂清点」） | EADAF `Find` 不保证顺序，`bopOperationNodeRepo.listByScheme` / `processStepRepo.listByOperation` 未按 `sortOrder` 排序 | `repositories.ts`：按 `sortOrder`（再按 `nodeNo`/`stepNo`）排序；工卡流程因此恢复 | 工卡 001~008 与 BOP N01~N08 一一对应，DAG/ WBS 顺序正确 |
| F2 | 严重 | 排产派工后甘特图/计划时段与工卡计划日期不一致：全部卡仍显示 12-15 与投产时的旧半日（如 002 卡计划 12-14 AM、时段却是 12-15 PM），5/6h 工卡也只占 4h | 投产时为每张卡预置了 1 条占位计划时段（`WorkCardPlanSlot`）；引擎重算只在「无时段」时创建，未替换旧时段，且占位时段仍占产能 | `op.routes.ts` 引擎重算前先删除待生效工卡的旧时段再重建（并剔除其对产能的占用） | 时段与工卡计划逐项一致；5h/6h 正确拆成 AM/PM 多段；甘特日期恢复正确 |
| F3 | 中 | 甘特图/单台计划日期仍显示投产计划日期（12-15），与派工结果（12-14 等）不符 | 甘特图按 `WorkCardTask.plannedDate` 绘制，引擎只更新了工卡 `plannedDate`，未同步任务表 | 引擎同步更新 `WorkCardTask` 的 `plannedDate/plannedHalfDay` | 甘特 8 卡日期/半日与工卡、时段一致 |
| F4 | 中 | IPS 工卡详情工步顺序随机（S02/S01/S03）；令号详情工卡顺序随机 | `stepInstanceRepo.listByOperation` / `getOrderOverview` 未排序 | `repositories.ts`：工步按 `stepNo` 排序；令号详情工卡按 `pipelineOrder` + `workCardNo` 排序 | 工步 S01→S02→S03；令号详情 001→008 |

> 修复文件：`IPS/backend/src/eadaf/repositories.ts`、`IPS/backend/src/routes/op.routes.ts`。新增回归手段：`IPS/backend/scripts/simulate-pcs-flow.mjs`（`sim:pcs-flow`）。

### 4.2 待决策 / 未修复（按优先级）

| # | 优先级 | 问题 | 证据 / 影响 | 建议 |
| --- | --- | --- | --- | --- |
| 1 | **P0** | 令号 / WBS 完工闭环缺失 | 8/8 卡 `REPAIR_DONE` 后，令号仍 `IN_PROGRESS`、WBS 根/L5 仍 `PENDING_EFFECTIVE`、甘特仍显示「生产中」；令号详情无完工动作，底部仍提示「可在工卡作业页接受并推进」 | 明确完工口径：a) 工卡全部 `REPAIR_DONE` 自动推进令号 `COMPLETED`、WBS 完成；或 b) 增加「令号完工/交付」动作与校验（完工检验、交付单）。建议两者结合：自动建议 + 人工确认 |
| 2 | **P1** | 工步实例无执行闭环 | 24 个工步实例全程 `PENDING`；OPWeb 不提供工步完成动作，IPS 工卡详情仅「保存检验」时才更新 `StepInstance.inspectionResult`（且只有 IPS 页面这条路径）；OPWeb 保存检验结果只写 `InspectionRecord`，不回写工步。工卡详情仍显示「检验结果 -/待检」，与 11 条 PASS 记录不一致 | 定义工步状态机（准备/作业/检验确认），工位端提供工步开始/完成；保存检验结果时回写工步结果；工卡提交校验必检工步；修正工卡详情展示口径 |
| 3 | **P0**（工艺链路复测升级） | 工卡编号规则与新车间令号格式冲突 | `WO-CH-202612-01` 的后 4 位=`2-01` → `WC-2-01-001`（可读性差）；且后 4 位只含「月序号」，同月、同序号、不同修理方式时（如 `WO-CH-202612-01` 与 `WO-UL-202612-01` / `WO-DE-202612-01`）会得到相同工卡号（`WC-2-01-001`）→ **工艺链路复测中检测令号默认取号投产直接报 EADAF 唯一约束错误**（`ips_work_card_workCardNo_key`），并残留半成品令号；详见 [工艺链路报告 §4.1](IPS-工艺BOM维修方案全流程模拟测试报告.md) | 建议改为 `WC-{修理方式缩写}{YYYYMM}-{3位流水}`（如 `WC-CH-202612-001`），或取「方式 + 数字尾号」；需同步 `genWorkCardNo`、通用设置页规则说明与文档；并补编号唯一性预检与失败回滚 |
| 4 | **P1** | 投产后未实例化零件与齐套需求 | `WorkCardPart=0`、`WorkCardKitRequirement=0`（即使 `OP-REP-001/003` 的 `kitRequired=true`）；齐套校验恒通过；结卡合格/不合格数为 `null`；件级处置、线边库、委外链路无法从投产生成数据承接 | 投产时按 BOM 实例生成 `WorkCardPart`，按工序物料/齐套规则生成 `WorkCardKitRequirement`；或明确由分拣/线边库环节生成并补投产→分拣的衔接 |
| 5 | **P1** | 流程约束弱（依赖、接受、必检） | a) 排产不按 `WorkCardEdge` 拓扑：本轮 N06 线边库排 12-14 AM，早于 N05 密封件 12-14 PM；b) OPWeb 接受/提交不校验前序工卡是否完成；c) OPWeb `submit` 不校验是否已接受（代码允许未接受的卡直接提交），只排除已完成/已取消；d) 提交不校验必检项是否 PASS；IPS 提交仅校验齐套（当前恒通过） | a) 排产加入 DAG 最早开始约束（前序完成/计划结束才可排）；b) 接受/提交增加前序校验（可配开关）；c) 提交要求 `REPAIRING`；d) 必检项未 PASS 禁止结卡 |
| 6 | **P1** | 排产忽略令号计划窗口 | 令号计划 12-15~12-20，引擎从今天 12-14 开始排（8 卡中 7 张排到 12-14），令号计划日期实际未约束排产 | 明确计划窗口语义：以 `max(今天, planStartDate)` 为排产起点；超出 `planEndDate` 时预警或禁止派工 |
| 7 | **P2** | PCS 回传未实现 | 本轮仅验证 PCS 入站；工卡接受/完工、零件处置、委外、报废、线边库等事件不会通知 PCS（`docs/PCS上报触发说明.md` 明确「待联调」：EADAF 未配 Hook、IPS/工位端无推送代码） | 与 PCS 约定协议后，配置 EADAF Hook 或 BFF 推送 + 重试/对账；补充回传失败的兜底 |
| 8 | **P2** | 大修（OVERHAUL）方案工位类型缺失（静态发现，本轮 CHECK 未触发） | `A320 主起落架大修维修方案` 22 道工序中 6 道挂 `WS-DIS-01`/`WS-WASH-01`/`WS-ASM-01`/`WS-TEST-01`，这些工位 `stationType` 为空；OPWeb 只支持五类工位（分拣/故检1/故检2/修理/收发），排产后这些卡在工位端不可见、无法接受 | 给专机工位补 `stationType`（并扩展枚举），或 OPWeb 支持按工位编号查看「专机工位」卡 |
| 9 | **P3** | 展示/体验小问题 | 令号详情状态显示原始枚举 `IN_PROGRESS`（甘特显示「生产中」）；OPWeb 工卡详情「产品/令号/序列号」均为 `-`（未带出）；OPWeb 默认停在 S01，而检验项都在 S03（显示 0 项），需手动切到 S03；IPS 工步「检验结果」与检验记录不一致（与 #2 同源） | 统一状态中文映射；OPWeb 工卡详情补齐产品/令号；打开卡时自动定位到首个含检验项的工步；工步结果随检验回写 |

## 5. 建议的整改顺序

1. **P0**：完工闭环（令号/WBS/甘特）——否则「完成工卡」之后系统仍显示生产中，演示和验收都说不通。
2. **P1**：工步执行闭环 + 必检校验 + 接受/提交状态约束——保证执行数据可信。
3. **P1**：零件/齐套实例化——让件级处置、线边库、委外与投产数据接上。
4. **P1**：排产依赖顺序 + 令号计划窗口——让排产结果符合工艺顺序与计划。
5. **P2**：PCS 回传 + 大修工位类型。
6. 小问题随页面迭代修。

## 6. 复现步骤

```powershell
# 0) 服务：EADAF(29526/29527)、IPS BFF(6081)、IPS 前端(6082)、OPWeb BFF(5180)、OPWeb 前端(5181) 均启动
# 1) 浏览器登录 OPWeb（http://localhost:5181 → 登 录 → EADAF admin/123456），
#    导出会话 Cookie 到 %TEMP%\op-cookies.json（[{ "name": "fmms_session", "value": "..." }]），
#    或运行脚本时传 --cookie "fmms_session=..." / 环境变量 OP_COOKIE
cd IPS/backend

pnpm run sim:pcs-flow -- --all       # 1–7：PCS 同步 → 投产 → 排产 → OPWeb 执行 → 核对（约 15s）
pnpm run sim:pcs-flow -- --prepare   # 仅 1–3
pnpm run sim:pcs-flow -- --execute   # 仅 4–6（需 Cookie）
pnpm run sim:pcs-flow -- --verify    # 仅 7
pnpm run sim:pcs-flow -- --cleanup   # 清理本次令号/工卡（保留工厂令号；加 --delete-factory-order 一并删）
```

- 脚本会自动完成 PCS 同步（`x-sync-token`，默认取 `.env.development` 的 `IPS_SYNC_TOKEN`）、投产、排产、OPWeb 接受/检验/提交、完成态核对；状态文件在 `IPS/backend/.tmp/`（已 gitignore）。
- 本轮数据保留在库中供查看：工厂令号 `FO-PCS-202612-02`、车间令号 `WO-CH-202612-01`（8 张工卡全部完工）。执行 `--cleanup` 可清除。
- Cookie 获取备选：Chrome/Edge DevTools → Application → Cookies → `localhost` → 复制 `fmms_session`；或 Network 面板复制请求头 Cookie。

## 7. 附录

- 本轮修复的代码：`IPS/backend/src/eadaf/repositories.ts`、`IPS/backend/src/routes/op.routes.ts`。
- 新增模拟脚本：`IPS/backend/scripts/simulate-pcs-flow.mjs`，`IPS/backend/package.json` 增加 `sim:pcs-flow`。
- 数据快照：`IPS/backend/.tmp/pcs-flow-state.json`、`IPS/backend/.tmp/pcs-flow-final.json`（本地）。
- 关联文档：`docs/部署与联调手册.md`（同步接口、脚本用法）、`docs/EADAF数据结构设计-IPS.md`、`docs/故检修理线系统技术方案v0.6-IPS实现版.md`、`docs/PCS上报触发说明.md`、`docs/IPS-问题与风险清单.md`（§十七 本轮发现）。
- 回归提示：`pnpm --filter @ips/backend run demo:verify` 当前有 4 项失败，均为既有 GAN 演示数据（`GAN-WC-01..14` 无 `wbsNodeId`、GAN 任务/卡悬空、`PENDING_EFFECTIVE=0` 导致游离池不足），**不是本轮模拟引入**；本轮 8 张模拟卡及其 WBS/任务/时段引用均有效。

---

## 8. 修复与复测（2026-12-14 晚）

> 针对 §3/§4 问题清单的修复与复测；同时补齐了原先未覆盖的编号/校验/齐套/专机工位路径。缺陷状态与补测明细统一见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §十九。

### 8.1 复测结果（全部通过）

本轮重新执行 `simulate-pcs-flow.mjs --all`（脚本已更新：新增齐套确认、零件处置合格、完成态断言），在修复后新令号上得到：

| 项目 | 修复前（旧令号 `WO-CH-202612-01`） | 修复后（新令号 `WO-CH-202612-02`） |
| --- | --- | --- |
| 工卡编号 | `WC-2-01-001..008`（旧规则） | `WC-CH-202612-02-001..008`（新规则，同月不同修理方式不冲突） |
| 工卡零件 | 0 | 3/5/4/2/3/4/4/2（按工序材料 ∪ BOM 命中检验项 partCode） |
| 齐套需求 | 0（恒通过） | 卡 004=2 项、卡 005=3 项；先被齐套拦截，Kit 页/接口确认后满足 |
| 检验/工步 | 11 条记录；工步全 `PENDING` | 11 条记录；工步 `S01..S03` 全 `DONE`，含检验项工步 `S03` 结果 `PASS` |
| 提交校验 | 未接受可提交、缺必检不拦截 | 未接受 409；FAIL/缺必检 400；齐套未满足 400；已接受+检验 PASS+齐套满足才可提交 |
| 令号状态 | `IN_PROGRESS`（无完工动作） | `COMPLETED`（全部工卡终态自动收口） |
| WBS | 根/L5 `PENDING_EFFECTIVE` | 根/L5 `REPAIR_DONE`（接受时任务节点先同步 `REPAIRING`） |
| 结卡统计 | `qualifiedCount=null` | 等于合格零件数（3/5/4/2/3/4/4/2） |
| 断言 | 无断言（仅展示） | 6/6 断言通过（令号/WBS/工卡/工步/齐套/合格数） |

核对快照：`IPS/backend/.tmp/pcs-flow-final.json`（脚本输出“全部断言通过”）。数据保留：`FO-PCS-202612-02`、`WO-CH-202612-02`（8 卡 `WC-CH-202612-02-001..008`，计划 12-15~12-20，实际排产 12-15AM~12-22AM，含 DAG 前序约束与计划窗口）。

### 8.2 本轮修复对应（详见 §十九）

- **IPS-071** 令号/WBS 自动完工（`syncOrderStatusAfterCardChange`）。
- **IPS-072/083** 工步闭环 + 强制检验点校验 + 先校验后落库 + 提交收口 `DONE`。
- **IPS-073** 工卡编号新规则 + 预检（重复令号/预测工卡号）。
- **IPS-074** 零件/齐套实例化 + 齐套确认接口/UI + OPWeb 提交齐套校验 + 结卡统计。
- **IPS-075** DAG 排产 + 前序/已接受校验（IPS+OPWeb）+ 演示开关 `IPS_FLOW_GUARDS=off`。
- **IPS-076** 排产计划窗口（起点 `max(今天, planStartDate)`，窗口覆盖 planEndDate）。
- **IPS-078** 专机工位归类+存量回填（OVERHAUL 验证见 §8.3 / 问题清单 E1）。
- **IPS-079** 令号详情中文状态、OPWeb 产品/令号/序列号、默认定位检验工步等。

### 8.3 补测（新增脚本）

- `pnpm --filter @ips/backend run qa:regression`：23/23 通过（编号/预检/排产 DAG+窗口/工位端校验/齐套/零件/完工闭环/专机工位可见）；快照 `.tmp/qa-regression-final.json`，明细见问题清单 §19.2。
- `pnpm --filter @ips/backend run qa:craft-regression`：29/29 通过（BOM REF/impact/refresh/promote/版本、BOP/工序版本、标签/族/替代）；快照 `.tmp/qa-craft-final.json`。
- 工艺链路复测：`simulate-craft-flow.mjs` 9/9 断言通过（见 [工艺链路报告 §8](IPS-工艺BOM维修方案全流程模拟测试报告.md)）。

### 8.4 遗留说明

- 旧令号 `WO-CH-202612-01` 保留为修复前对照（旧编号、无 parts/kit、`IN_PROGRESS`）；清理可用 `--cleanup`（注意 state 只指向最近一次令号，旧令号需手工或按脚本清理逻辑处理）。
- PCS 回传仍待联调（IPS-077）；`demo:verify` 4 项失败仍为既有 GAN 数据问题（见 §7）；补测新发现的 `refs/refresh` 错绑、工序作废引用旁路等见问题清单 §19.3。

---

## 9. 二次修复（2026-12-14 深夜）

> 承接 §8 遗留项：PCS 上报、专机工位独立入口、`demo:verify` 本地演示数据、BOP/BOM 作废引用校验及工艺侧 NEW-001~004。明细见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §二十。

### 9.1 本报告相关修复

- **专机工位（NEW-005）**：不再采用 §8 的「归入 repair/inspection_large」临时方案；`WORKSTATION_TYPES` 新增 `special`（专机工位），`WS-DIS/WASH/ASM/TEST/STORE/EXC` 迁为 `special` 并回填存量卡；OPWeb 新增「专机工位」入口，工卡列表按 `station_type=special` 展示，`repair`/`inspection_large` 不再混入 WS-*。大修 4 张专机卡在 special 入口可见（`qa:regression` E1 复测：special 6 个工位、4 张卡可见、repair 仅 OP03）。
- **PCS 上报（IPS-077）**：IPS BFF 与 OPWeb BFF 均已落地主动推送（`lib/pcsReporter.ts`）；`workcard.accepted`、`workcard.completed`、`part.disposed` 在本流程中触发，`qa:regression` D14 用本地 Mock 实测收到 8 条事件且 `x-pcs-token` 正确。配置 `PCS_CALLBACK_URL`/`PCS_CALLBACK_TOKEN` 或 `data/pcs-callback.json`；未配置不推送。协议字段仍待 PCS 侧最终联调。
- **BOP/BOM 作废与发布校验（NEW-004）**：BOP 作废检查未完工令号的 BOP 实例（C7：仍有未完工令号使用时 400）；BOP 发布复核工序 PUBLISHED 与关联 BOM PUBLISHED；BOM 作废检查 REF 引用 + 非作废 BOP 关联；工序作废检查 BOP 引用。
- **物料标签/物料族（NEW-003）**：自定义标签可赋物料、停用标签拦截；物料族支持删除（被引用 400）与 `seriesId=null` 清空（新增 `/master/material-series` 管理页）；不影响本流程数据。
- **本地演示数据 / `demo:verify`（NEW-006）**：修正 `seed-gantt.ts`（补 WBS 五层并回填 `wbsNodeId`、任务/悬空任务清理、3 张 `PENDING_EFFECTIVE`）并重建 `GAN-DEMO-001`；`demo:verify` 由 4 项失败变为 **PASS**。

### 9.2 复测结果

| 项目 | 结果 |
| --- | --- |
| `simulate-pcs-flow --verify`（`WO-CH-202612-02`） | **8/8 断言通过**（数据未变） |
| `simulate-craft-flow --verify`（`WO-DE-202612-01`） | **10/10 断言通过**（新增每令号 WBS 五层/全部节点 REPAIR_DONE） |
| `qa:regression` | **34/34 通过**（含 C7 BOP 作废保护、D14 PCS Mock、C8/C8b/C9/C10、D5a~D5d、D13b 等 WBS 用例） |
| `qa:craft-regression` | **37/37 通过**（原 29 项 + B6/F4/E3/D3/D4/H5/I2/J3/B7 等） |
| `demo:verify` | **PASS（全部通过）**：`工卡.wbsNodeId` 0 无效、任务无悬空、8 状态齐全（`PENDING_EFFECTIVE=3`）、游离池≥3 |
| typecheck（shared/IPS/web 前后端） | 全通过 |

> 说明：本轮未重新执行 PCS 执行流程（8 张卡仍为 `REPAIR_DONE`）；`PCS 回调` 仅在 `qa:regression` 的独立令号上做了 Mock 验证，配置在测试后自动清理，不影响既有数据。`demo:verify` 需保留 GAN 演示数据；若再次执行 `seed:gantt --apply`，新脚本已内置 WBS/任务清理，不会再产生悬空数据。

---

## 10. 单台计划 WBS 修复与复测（2026-12-15）

> 触发：`/plan/wbs?orderId=bd5f8b51…`（`LG-LH-20261101`）的 `REPAIR_DONE` 节点仍显示「调整时段/工时切换」。对 WBS 页面、后端接口、数据与跨页口径做完整 review，问题与修复明细见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §二十一。

- **只读/操作规则**：仅未开工卡可操作；`REPAIRING/REPAIR_DONE/CANCELLED`、终态令号只读（前端隐藏按钮 + 后端 400）；`PENDING_EFFECTIVE` 仅可切工时。
- **同步修复**：调整时段 / 工时切换 / 批量顺延均以 `WorkCardPlanSlot` 为准，同步 `WorkCard`、`WorkCardTask`、slot 名称/小时与 WBS 预计工时，并做前序/后续 DAG 校验；多时段卡先按时间排序再一一写回；`/engine/run` 派工后刷新 WBS 投影；OPWeb BFF accept/submit 与 IPS BFF 同口径。
- **五层补全**：投产生成 ROOT→PHASE→PACKAGE→GROUP→TASK；`wbs:backfill` 补齐历史平铺（8 个令号全部五层，补 32 父节点/20 TASK）、修复 7 张计划漂移卡、24 个 TASK 标记、4 个 ROOT 元数据，并收口 `WO-CH-202612-01`、`WO-DE-202612-02` 两个历史令号。
- **状态 rollup/收口**：TASK=工卡状态；汇总节点按全部 TASK 后代归并（空分支不参与，前端显示 `—`）；全部工卡终态时自动收口令号并同步根状态；本轮本令号及全部 8 个令号数据均已一致。
- **安全/分页**：WBS 树一次返回 order/cards/planSlots（修复 >100 截断）；令号列表分页拉全；通用 CRUD 对 `WorkCard/WorkCardTask/WorkCardPlanSlot/WbsNode` 写操作 403；`PATCH /wbs/nodes/:id` 加结构/终态/状态保护。
- **复测**：`qa:regression` **34/34**（新增 C8/C8b/C9/C10、D5a~D5d、D13b）；`demo:verify` **PASS**（新增 8 项 WBS 一致性检查）；本报告 PCS 流程 **8/8**、工艺链路 **10/10**、`qa:craft-regression` **37/37**；8 个令号 168 个 WBS 节点：单根/五层/层级链/TASK=卡状态/非例行标记/工卡与任务起始=首时段全部一致。
- **仍待后续（2026-12-15 第二轮已继续修复，见 §11）**：非例行插单纳入 WBS（1.09 分支）、节假日/工作历与手工调整产能预留、写路径读失败不降级、权限/审计、事务/并发、PlanSlot 生命周期、seed 逻辑统一、甘特按 PlanSlot 渲染与跨页实时刷新（详见问题清单 §21.2/§22.5）。

---

## 11. 组织/角色权限与 §21.2 后续项修复（2026-12-15 第二轮）

> 用户新增要求：设计组织架构与角色（独立 Top 部门「故检修理线」，参考奈丽生产部，绑定 IPS，下设 7 个组织单位；角色按 v0.5 §五），并继续修改 §21.2 未改项。完整明细见问题清单 §二十二。

- **组织/角色/权限**：EADAF 建独立 Top 部门「故检修理线」（绑定 IPS）+ 7 个组织单位（产线管理组、技术专家组、分拣班组、故检1班组、故检2班组、修理班组、收发班组）+ 8 个业务角色 + 19 个 `ips:*` 权限（v0.5 §5.1 矩阵 + `ips:wbs:write`）+ 12 个演示账号（每角色至少 1 个、覆盖 7 个组织，初始密码 123456，角色直接授予成员）。`org:setup`/`org:verify` 幂等初始化与校验；`org:verify` PASS。
- **WBS 权限/审计/并发**：WBS 写接口按 `ips:wbs:write` 门禁（产品技术员/生产准备技术员；超管直通），无权限 403；前端按 `canWrite` 隐藏/禁用并提示；操作人/时间/前后值写入节点 `remark`（抽屉「操作记录」）；写路径 `loadWbsContext(strict)` 读失败即 5xx；单实例 WBS 写串行化；`loadWbsContext` 批量拉取 PlanSlot 消除 N+1。OPWeb `line_issue` 权限判定同步修复（原 `/permissions/users/:id` 返回范围过大）。
- **非例行 1.09 分支**：`POST /workcards/non-routine` 新建独立工序实例/任务，并生成 `L2-04 异常返工/追加排故阶段（1.09）→L3-08→{工位}异常返工组→TASK`，`isRoutine=false`、卡 `wbsNodeId` 回填、直接 `PENDING_ACCEPT`（不预占时段）；校验参照工序归属/令号终态；失败补偿。前端新增工序名称/预计工时。
- **工作历与产能**：`/plan` 拒绝非工作日、`/hours` 新增时段跳过周末/节假日、`/postpone` 改按工作日、引擎跳过节假日；WBS 手工调整增加跨令号半日产能校验（历史已超订不阻断裁剪）。
- **甘特/实时**：`/gantt/overview` 返回真实 PlanSlot/placeholder/edgeType；甘特按 PlanSlot 渲染（待生效占位不画成已排、无时段卡按工时兜底）、`predCount` 仅 NORMAL；甘特/管道/工卡详情 WS 防抖刷新；`seed-demo` 改用 `resolveWbsBucket`/完整 mpath/连续 L5/`recomputeWbsStatuses`。
- **复测**：`qa:regression` **38/38**（新增 F1 非例行 1.09、F2 负向、F3 非例行 WBS 操作、F4 工作历+产能）；`qa:craft-regression` **37/37**；PCS **8/8**、工艺链路 **10/10**；`demo:verify` **PASS**；`org:verify` **PASS**；四包 typecheck + frontend build 通过。
- **仍待后续**（问题清单 §22.5）：OPWeb/IPS 其余业务路由按角色全量门禁、独立审计日志、跨实例事务/版本号、PlanSlot 生命周期与历史占位清理、`seed-gantt` 统一、WBS 调整联动 `pipelineOrder`、WBS PATCH 子节点类型兼容、非例行是否预留产能。
