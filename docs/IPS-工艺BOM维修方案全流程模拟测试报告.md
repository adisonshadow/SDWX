# IPS 工艺链路全流程模拟测试报告：物料 → BOM → 工序/工步/检验项 → 维修方案 → 投产 → 完工

> 日期：2026-12-14（本地开发环境）
> 承接：[IPS-PCS到完工全流程模拟测试报告.md](IPS-PCS到完工全流程模拟测试报告.md)（第一部分：PCS → 投产 → 排产 → OPWeb → 完工，使用已有演示 BOM/BOP）
> 本轮补测：**工艺准备链路**（新建物料、BOM、标准工序/工步/材料/检验项、维修方案 BOP）并用新建的 BOM/BOP 走完 PCS → 完工
> 脚本：`IPS/backend/scripts/simulate-craft-flow.mjs`（`pnpm --filter @ips/backend run sim:craft-flow -- --verify` / `--all --tag=SIM2`）
> 数据快照：`IPS/backend/.tmp/craft-flow-state.json`、`craft-flow-final.json`（本地，已 gitignore）

## 0. 结论摘要

**工艺准备链路可以走通**：新建 2 个物料 → 新建 BOM（4 节点，树/校验/发布/展开）→ 新建 2 道标准工序（各 3 工步 + 检验点；材料挂载、3 个检验项）→ 新建维修方案 BOP（A320 / 检测，N01→N02，关联新 BOM）→ PCS 新工厂令号 → 用新 BOM/BOP 投产 → 2 张工卡 → 排产 → OPWeb 接受/检验/提交 → 2 卡 `REPAIR_DONE`。BOM 实例 4 节点（项号/路径/用量/单位）与 BOP 实例（冻结版本 v1）均正确；工序材料在 BOP 发布后自动匹配到 BOM 位置（项号 `1.1.1`、路径 `/1/1.1/1.1.1`）；3 条检验记录落库。

**负向校验全部符合预期**：空 BOM 发布、重复发布、已发布改结构、BOP 未关联 BOM 发布、BOP 引用草稿工序均被正确拒绝。

**本轮确认 1 个 P0 阻塞缺陷 + 3 个新发现 + 既有问题复现**：

1. **P0（确认，直接阻塞投产）工卡编号规则冲突**：按默认取号投产检测令号（自动 `WO-DE-202612-01`）时，与既有 `WO-CH-202612-01` 生成相同工卡号 `WC-2-01-001/002`，EADAF 唯一约束报错 `duplicate key value violates unique constraint "ips_work_card_workCardNo_key"`，**投产直接失败**；显式传入 `WO-DE-202612-02` 后才成功。第一部分报告中的 P1-3 由此升级为 P0。
2. **P1（新发现）投产失败非原子**：上述失败后残留 `WO-DE-202612-01`（RELEASED，0 张工卡）+ BOM 实例（4 节点）+ BOP 实例 + 单台计划 + WBS 根；需手工清理。
3. **P2（新发现）工序没有名称**：新建工序弹窗与 `POST /process-operations` 均无 `name` 字段/入口，列表、详情、BOP 节点、投产后工卡名称都退化为工序编码（`OP-SIM-001`/`OP-SIM-002`）。
4. **P2（新发现）BOP 关联 BOM 下拉不可区分**：只显示「A320 v1」，而 A320 下有多个 v1 BOM（既有大修 BOM + 本轮新 BOM）；BOP 列表的「关联BOM」「更新时间」也不足以识别；工序下拉同样只有编码+版本。
5. **既有问题复现**：`kitRequired=true` 的工序（OP-SIM-002）+ 材料 `kitCheck=true`，投产后 `WorkCardKitRequirement=0`（齐套恒通过）；`WorkCardPart=0`；工步实例 `PENDING`；令号仍 `IN_PROGRESS`、WBS 仍 `PENDING_EFFECTIVE`（对应第一部分 IPS-071/072/074）。

## 1. 测试场景与工艺对象

| 对象 | 本轮新建/结果 |
| --- | --- |
| 物料（新增） | `MAT-SIM-NLG-ROOT`（A320 前起落架总成（工艺模拟），ROLE_ROOT，件）；`MAT-SIM-SEAL`（前起密封圈组（工艺模拟），ROLE_PART/SIZE_SMALL/CONSUMABLE，套） |
| 引用的既有物料 | `MAT-NLG-STRUT`（前起支柱筒体，ROLE_ASSEMBLY）；`MAT-LG-OUTCYL`（外筒（主支柱），ROLE_PART/TIER_L1） |
| BOM 方案 | `BOM-A320-NLG-SIM-001` v1（A320 前起落架检修 BOM（工艺模拟）），根 `MAT-SIM-NLG-ROOT`；已发布 |
| BOM 结构 | `1` root(ASSEMBLY×1件) → `1.1` 前起支柱筒体(ASSEMBLY×1件) → `1.1.1` MAT-SIM-SEAL(PART×2套)；`1.2` 外筒(PART×1件)；校验 0 error / 1 warn（零件直挂根下，允许） |
| 工序 1 | `OP-SIM-001` 前起落架外观复检（模拟）；ROUTINE；标准工时 2h；目标工位 OP02-1；非齐套；已发布；**名称空** |
| 工序 1 结构 | 工步 S01 准备 / S02 作业 / S03 检验确认（检验点+强制）；DAG S01→S02→S03；检验项 2 个 |
| 工序 2 | `OP-SIM-002` 密封件更换与组装（模拟）；ROUTINE；标准工时 3h；目标工位 OP03；**齐套性=是**；已发布；**名称空** |
| 工序 2 结构 | 工步 S01/S02/S03（S03 检验点+强制）；DAG；材料挂载 `MAT-SIM-SEAL ×2（kitCheck=true）`；检验项 1 个 |
| 检验项 | `SIM-CHK-001` 前起密封圈外观检查（manual）；`SIM-CHK-002` 前起支柱外径复测（tolerance，60±0.1mm，MT-MIC-01）；`SIM-CHK-003` 密封件装配后渗漏检查（manual） |
| 维修方案 BOP | `A320 检测维修方案`（A320 / DETECT / v1）；关联新 BOM；节点 N01→N02（OP-SIM-001→OP-SIM-002）；已发布 |
| 工厂令号 | `FO-PCS-202612-03`（PCS 同步，A320，HB-PCS-202612-03） |
| 车间令号 | `WO-DE-202612-02`（显式指定，避开编号冲突）；DETECT；计划 2026-12-15~12-17 |
| 工卡 | `WC-2-02-001`（OP-SIM-001）、`WC-2-02-002`（OP-SIM-002） |
| 检验记录 | 3 条（2 + 1，全部 PASS） |

## 2. 执行过程与结果

| 阶段 | 操作 / 接口 | 结果 |
| --- | --- | --- |
| 物料创建 | `POST /api/ips/materials` ×2 | 200；`nodeType` 按标签派生（LANDING_GEAR / PART_SMALL） |
| BOM 创建 | `POST /api/ips/bom-schemes` | 200，`BOM-A320-NLG-SIM-001` v1 DRAFT |
| BOM 空发布（负向） | `POST /bom-schemes/:id/publish` | 400「BOM 结构为空，无法发布」 ✅ |
| BOM 结构保存 | `PUT /bom-schemes/:id/tree` | 200，4 节点 |
| BOM 校验/发布 | `POST /validate?forPublish=1` → `POST /publish` | 0 error / 1 warn；PUBLISHED |
| BOM 重复发布/改结构（负向） | `publish` / `PUT tree` | 400「仅编制中可发布」/ 400「仅编制中版本可修改结构」 ✅ |
| BOM 展开 | `GET /bom-schemes/:id/flat` | 4 行，项号/用量/单位正确 |
| 工序创建 | `POST /process-operations` ×2 | 200；DRAFT；**name 为 null** |
| 工序结构 | `PUT /process-operations/:id/structure` ×2 | 200；工步/边/材料落库；OP-SIM-002 材料挂载成功 |
| 检验项 | `POST /api/ips/crud/inspection/InspectionItem` ×3 | 200；挂在 S03 检验点；StepForm 可见（见截图 07） |
| BOP 创建 | `POST /bop-schemes`（A320/DETECT） | 200，名称自动「A320 检测维修方案」，DRAFT |
| BOP 未关联 BOM 发布（负向） | `POST /bop-schemes/:id/publish` | 400「发布前须关联 BOM 方案」 ✅ |
| BOP 引用草稿工序（负向） | `PUT /bop-schemes/:id/structure` | 400「仅可引用已发布工序: OP-SIM-001」 ✅ |
| 工序发布 | `POST /process-operations/:id/publish` ×2 | 200；PUBLISHED（自动带目标工位/标准工时校验） |
| BOP 结构+发布 | `PUT /bop-schemes/:id/structure`（带 `scheme.bomSchemeId`）→ `publish` | 200；N01→N02 + 1 条边；PUBLISHED |
| 工序材料 ↔ BOM 位置 | `GET /process-operations/:op2` | `match=MATCHED`，`bomItemNo=1.1.1`，`bomPath=/1/1.1/1.1.1`；`bopRefs` 含新 BOP/N01 ✅ |
| PCS 同步 | `POST /factory-orders/sync/pcs` | 200，`FO-PCS-202612-03` 来源 PCS |
| 投产（默认取号，负向） | `POST /orders/launch`（不传 `workshopOrderNo`） | **400 `duplicate key value violates unique constraint "ips_work_card_workCardNo_key"`**；残留半成品（见 §4.2） |
| 投产（显式令号） | `POST /orders/launch`（`workshopOrderNo=WO-DE-202612-02`） | 200；2 卡 `WC-2-02-001/002`；BOM 实例、BOP 实例、WBS 根、单台计划创建 |
| 排产 | `POST /engine/run`（按令号） | `effected=2, skipped=0`；卡→`PENDING_ACCEPT`；OP02-1 / OP03 各 1 卡；令号→`IN_PROGRESS` |
| OPWeb 执行 | `/api/op/workcards/:id/accept`、`inspection-result`、`submit` | 2/2 卡：接受→修理中；保存 3 条检验记录（PASS）；提交→`REPAIR_DONE`、进度 100 |
| 完工核对 | 见 §3 | 2 卡完工；BOM/BOP 实例正确；既有问题仍在 |

## 3. 数据核对

### 3.1 通过项

| 检查点 | 结果 |
| --- | --- |
| 新物料创建、标签派生 nodeType | ✅ ROLE_ROOT→LANDING_GEAR；ROLE_PART/SIZE_SMALL/CONSUMABLE→PART_SMALL |
| BOM 结构保存、校验、发布、展开（4 节点，数量/单位/项号） | ✅（截图 01/02） |
| BOM 发布后只读 + 升版/作废入口 | ✅ 标题显示「只读（已发布/作废须升版后编辑）」 |
| BOM 发布负向校验（空、重复、改结构） | ✅ 全部 400 且提示明确 |
| 工序/工步 DAG/检验点/检验项维护（StepForm） | ✅ 3 工步、S03 强制检验点、3 个检验项（截图 05/06/07） |
| 工序发布校验（标准工时、目标工位、引用草稿拒绝） | ✅ |
| 工序材料挂载 ↔ BOM 位置匹配 | ✅ 项号 `1.1.1`、路径 `/1/1.1/1.1.1` |
| BOP 结构（节点/边/拓扑预览）、发布、关联 BOM、负向校验 | ✅ N01→N02；拓扑预览正确（截图 03/04） |
| BOM 实例按新 BOM 展开 | ✅ 4 节点：`1×1件@/1`、`1.1×1件@/1/1.1`、`1.1.1×2套@/1/1.1/1.1.1`、`1.2×1件@/1/1.2` |
| BOP 实例冻结新方案版本 | ✅ `A320 检测维修方案` v1（bopSchemeId 指向新 BOP） |
| 投产生成工卡 = BOP 节点数；排产 2/2 | ✅ 2 卡 2 工位；1 卡=OP02-1、1 卡=OP03 |
| 工卡检验项随工序 S03 下发（2 项 / 1 项） | ✅ OPWeb 读到并保存 3 条检验记录 |
| OPWeb 接受/提交 → IPS 状态 | ✅ 2 卡 `REPAIR_DONE`、进度 100 |
| 重复工卡号检查（显式 WO-DE-202612-02 后） | ✅ 全量工卡无重复 |

截图索引：

| 截图 | 内容 |
| --- | --- |
| ![BOM 列表](assets/工艺-01-BOM列表.png) | BOM 列表：新 BOM `BOM-A320-NLG-SIM-001` 已发布 |
| ![BOM 结构](assets/工艺-02-BOM结构.png) | BOM 结构编辑：4 节点树 + 明细清单 + 只读/校验/升版/作废 |
| ![维修方案列表](assets/工艺-03-维修方案列表.png) | BOP 列表：A320 检测（关联 BOM 仅显示「A320 v1」） |
| ![维修方案结构](assets/工艺-04-维修方案结构.png) | BOP 结构：N01→N02、拓扑预览；工序只显示编码 |
| ![标准工序列表](assets/工艺-05-标准工序列表.png) | 标准工序库：无名称列；OP-SIM-001/002 已发布 |
| ![工序详情](assets/工艺-06-工序详情.png) | 工序详情：基本属性（类别/工时/工位/齐套性） |
| ![工步检验项](assets/工艺-07-工步检验项.png) | 工步编辑（S03）：检验项定义 2 项（人工判定 + 公差 60±0.1mm） |
| ![检测令号](assets/工艺-08-检测令号完工.png) | 检测令号详情：2 张工卡「修理结束」，工卡名为 OP-SIM-001/002 |

### 3.2 完工后数据状态

| 对象 | 值 |
| --- | --- |
| BOM | `BOM-A320-NLG-SIM-001` PUBLISHED，4 节点 |
| BOP | `A320 检测维修方案` PUBLISHED，N01→N02，1 条边，关联新 BOM |
| 工序 | `OP-SIM-001` / `OP-SIM-002` PUBLISHED；**name=null**；各 3 工步（S03 检验点） |
| 令号 | `WO-DE-202612-02` `IN_PROGRESS`（2/2 卡完工后未推进）⚠️ |
| 工卡 | `WC-2-02-001`（2 条检验记录）、`WC-2-02-002`（1 条）均 `REPAIR_DONE`、进度 100；**卡名退化为 `OP-SIM-001/002`** ⚠️ |
| 工步实例 | 全部 `PENDING/PENDING` ⚠️ |
| 齐套/零件 | `kitRequirements=0`（OP-SIM-002 工序 `kitRequired=true` + 材料 `kitCheck=true` 也未生成）、`parts=0`、`qualifiedCount=null` ⚠️ |
| WBS | 根/L5 均 `PENDING_EFFECTIVE` ⚠️ |
| BOM/BOP 实例 | 4 节点 / `A320 检测维修方案` v1 ✅ |

## 4. 问题清单

### 4.1 【P0，确认阻塞】工卡编号规则冲突导致投产失败

- **复现**：库中已有 `WO-CH-202612-01`（工卡 `WC-2-01-001`~`008`）；新建 A320/DETECT 方案后，按默认取号投产 → 车间令号自动 `WO-DE-202612-01`，生成工卡 `WC-2-01-001/002`，与既有工卡号重复 → EADAF `ips_work_card_workCardNo_key` 唯一约束报错，投产返回 400。
- **根因**：`genWorkCardNo` 取 `workshopOrderNo.slice(-4)`。`WO-CH-202612-01` 的后 4 位是 `2-01`（月份末位 + 序号），不含修理方式与完整年月 → 同月、同序号、不同修理方式（CH/DE/UL…）工卡号完全相同。
- **影响**：同月第二种修理方式（或第二个同序号令号）投产直接失败；且可能让 `getByNo` 命中错误卡。
- **本轮绕过**：显式传 `workshopOrderNo=WO-DE-202612-02`（后 4 位 `2-02`）→ 投产成功。
- **建议**：改为 `WC-{修理方式缩写}{YYYYMM}-{3位流水}`（如 `WC-DE-202612-001`）或 `WC-{方式缩写}-{YYYYMM}-{流水}`；同步更新 `genWorkCardNo`、通用设置页规则说明、文档与既有卡号（如不考虑历史兼容，可接受新旧并存）。这是把第一部分 P1-3 升级为 P0 的直接证据。

### 4.2 【P1，新发现】投产非原子：失败后残留半成品

- 默认投产失败后残留：`WO-DE-202612-01`（RELEASED，**0 张工卡**）、BOM 实例 + 4 个节点、BOP 实例、单台计划、WBS 根。
- 影响：演示/生产数据出现「空令号 + 孤悬 BOM/BOP/计划/WBS」；需人工清理（本轮已手工删除）。
- 建议：`POST /orders/launch` 失败时按补偿顺序删除已创建对象（或先做编号冲突预检，再落库）；至少对「工卡编号重复」提前校验并在创建任何对象前返回明确错误。

### 4.3 【P2，新发现】标准工序没有名称

- 新建工序弹窗与 `CreateOpSchema` 均无 `name`；列表无名称列、详情无名称字段；BOP 节点/编辑页工序列只显示 `OP-SIM-001 v1`；投产工卡名称 = `OP-SIM-001`，OPWeb/看板/甘特均不可读。
- 建议：工序增加 `name`（创建/编辑/升版可维护），BOP 节点、工卡、OPWeb 显示「名称（编码）」；或允许 BOP 节点覆盖显示名。

### 4.4 【P2，新发现】BOP 关联 BOM / 工序下拉不可区分

- BOP 编辑页「关联 BOM」下拉 label 为 `${productModel} v${version}`（代码 `Bop/Edit`），A320 下多个 v1 BOM 都显示「A320 v1」；BOP 列表「关联BOM」列同样只显示「A320 v1」。
- BOP 节点工序下拉 label 为 `${operationNo} v${version}`，无名称。
- BOP 列表「更新时间」列全部为空 `-`（字段缺失/未映射）。
- 建议：BOM 下拉显示 `BOM编号 · 名称 · v版本`；工序下拉显示 `编码 · 名称`；列表补更新时间/方案名称；BOP 编辑页标题带方案名+修理方式。

### 4.5 既有问题在工艺链路复现

| 既有项 | 本轮证据 |
| --- | --- |
| IPS-074 零件/齐套未实例化 | OP-SIM-002 工序 `kitRequired=true`、材料 `kitCheck=true`；投产后该卡 `kitRequirements=0`、`kit.satisfied=true`、`parts=0`、`qualifiedCount=null` |
| IPS-072 工步无执行闭环 | 2 卡 6 个工步实例全部 `PENDING/PENDING`；OPWeb 保存 3 条检验记录后工步仍 PENDING；工序详情提示「工序完工条件：末端工步完成且强制检验点均合格后方可报完工（执行层规则）」，但当前报完工未校验 |
| IPS-071 令号/WBS 完工闭环缺失 | 2/2 卡 `REPAIR_DONE` 后令号仍 `IN_PROGRESS`、WBS 根/L5 仍 `PENDING_EFFECTIVE` |
| 工序「完工条件」文案与实际不一致 | 工序详情写明「强制检验点均合格后方可报完工」，但 OPWeb/IPS 提交均未校验检验项 PASS（本轮全部 PASS 未触发差异） |

### 4.6 本轮覆盖范围与未覆盖项

**已覆盖**：物料新建、BOM 新建/结构/校验/发布/展开/只读/负向、工序新建/工步/材料/检验项/发布/负向、BOP 新建/结构/拓扑/关联 BOM/发布/负向、工序材料-BOM 位置匹配、新 BOM/BOP 投产（BOM 实例 + BOP 实例）、排产、OPWeb 执行、完工核对。

**未覆盖（建议后续补测）**：BOM 的 REF 引用/展开与 `impact`/`refs/refresh`/`promote-node`；BOM/BOP/工序的升版（revise）/克隆（clone）/作废（obsolete）全链路；BOP 排故临时路线；物料标签/族/替代维护；BOM 结构编辑页的拖拽编辑与粘贴；工序/工步通过 UI 的新增与 DAG 编辑（本轮结构经 API 保存、UI 只读验证）；测量设备联动；齐套/线边库/委外（已在其他文档与第一部分问题中记录）。

> **上述未覆盖项已在 §8 补测**（`qa:craft-regression` 29 项，2026-12-14 晚）；其中 `refs/refresh` 错绑、工序作废引用旁路、自定义标签不可用等新缺陷见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §19.3。

## 5. 建议整改顺序

1. **P0**：修工卡编号规则（并补唯一性预检）；修复后重跑本报告与第一部分脚本回归。
2. **P1**：投产失败回滚；齐套/零件实例化；工步/令号完工闭环（与第一部分一致）。
3. **P2**：工序名称；BOP 关联 BOM/工序下拉可读性；BOP 列表字段。
4. 补测 4.6 未覆盖的版本/引用/克隆链路。

## 6. 复现步骤

```powershell
# 前提：服务同第一部分（EADAF 29526/29527、IPS 6081/6082、OPWeb 5180/5181）；OPWeb Cookie 见第一部分说明
cd IPS/backend
pnpm run sim:craft-flow -- --verify                 # 复核本轮已有数据（读取 .tmp/craft-flow-state.json）
pnpm run sim:craft-flow -- --prepare --tag=SIM2     # 新建一套工艺对象（换 tag 避免编码重复）+ 投产/排产
pnpm run sim:craft-flow -- --execute --tag=SIM2     # OPWeb 执行（需 Cookie）
pnpm run sim:craft-flow -- --verify --tag=SIM2
```

> 说明：`--prepare` / `--execute` 对应步骤本轮已逐段实测；脚本为整理版，`--verify` 已用本轮数据复跑通过。复跑请换 `--tag`，避免物料/工序/BOM 编码重复。脚本会**自动显式指定一个不与既有工卡号冲突的车间令号**（`WO-DE-<YYYYMM>-<NN>`），因此不会触发默认取号冲突；编号冲突的复现方式见 §4.1。

## 7. 附录：本轮对象 ID

| 对象 | ID / 编码 |
| --- | --- |
| 物料 | `MAT-SIM-NLG-ROOT`（`fe15597c-9c77-4f30-b1c7-026bbb49c3b7`）、`MAT-SIM-SEAL`（`b0cbc315-61d4-4581-b6e4-99b592c7433d`） |
| BOM | `BOM-A320-NLG-SIM-001`（`cb2b10e1-9171-467c-9e3c-2e7d776aebb2`） |
| 工序 | `OP-SIM-001`（`a966e128-ddce-495c-8773-efa33c2b2e01`）、`OP-SIM-002`（`236a7ae3-a73e-4a42-9c40-3bff7bd6102f`） |
| 检验项 | `SIM-CHK-001`（`99fa6eb3-9971-4686-87ee-ce98ad86ce2d`）、`SIM-CHK-002`（`278f86f1-47a5-4723-8a48-fcecf18e41ee`）、`SIM-CHK-003`（`1aede038-a347-43bf-8a4e-d44855991af3`） |
| BOP | `A320 检测维修方案`（`f78b8ca3-b90b-4172-b823-a061eb347591`） |
| 工厂令号 | `FO-PCS-202612-03` |
| 车间令号 | `WO-DE-202612-02`（`6e52c9f9-ab10-4c46-88be-dbe3fa720559`） |
| 工卡 | `WC-2-02-001`（OP-SIM-001）、`WC-2-02-002`（OP-SIM-002） |
| BOM 实例 / BOP 实例 | `7dabbceb-f53e-467c-abbc-075bdaf1a5c6` / `a9942f2e-fae8-4028-97bc-c36d8f7633ce` |

---

## 8. 修复后复测与补测（2026-12-14 晚）

> 针对 §4 问题清单的修复与复测，以及 §4.6 未覆盖项的补测。缺陷状态与明细统一见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §十九。

### 8.1 复测结果（`--tag=SIM2`，全部通过）

修复后新建一套工艺对象并重跑全链路（`simulate-craft-flow.mjs --prepare --execute --verify --tag=SIM2`），核对结果：

| 项目 | 修复前（`WO-DE-202612-02`，旧 tag SIM） | 修复后（`WO-DE-202612-01`，tag SIM2） |
| --- | --- | --- |
| 工卡编号 | `WC-2-02-001/002`（默认取号冲突，显式令号绕过） | `WC-DE-202612-01-001/002`（自动取号规则生效，无需绕过） |
| 工序名称 | 空（无 name 字段） | `前起落架外观复检（模拟）`、`密封件更换与组装（模拟）`；工卡名=工序名 |
| 工卡零件 | 0 | 卡 001=3、卡 002=1（工序材料 ∪ BOM 命中检验项 partCode） |
| 齐套需求 | 0（`kitRequired=true` 的 OP-SIM-002 场景恒通过） | 卡 002=1 项（`kitCheck=true` 材料），先被齐套拦截→确认后满足 |
| 检验/工步 | 3 条记录；工步全 `PENDING` | 3 条记录；工步 `S01..S03 DONE`，两卡 `S03:PASS` |
| 结卡统计 | `qualifiedCount=null` | 3 / 1（等于合格零件数） |
| 令号/WBS | 令号 `IN_PROGRESS`、WBS `PENDING_EFFECTIVE` | 令号 `COMPLETED`、WBS 根/L5 `REPAIR_DONE` |
| 断言 | 无 | 9/9 通过（名称、卡名、令号、WBS、工卡、工步、齐套、零件/合格数） |

复测对象（现库保留）：物料 `MAT-SIM2-NLG-ROOT`、`MAT-SIM2-SEAL`；BOM `BOM-A320-NLG-SIM2-001`（`de13b6e8-dd20-4412-ad2d-b37123cb7746`，4 节点）；工序 `OP-SIM2-001/002`（带名称）；BOP `A320 检测维修方案`（`4c5f2a11-19cf-4380-93d2-8fcc04971aeb`，DETECT v1）；工厂令号 `FO-PCS-202612-03`；车间令号 `WO-DE-202612-01`（`a1f407b4-30ca-4850-8e77-bad4bf7c90ed`）；工卡 `WC-DE-202612-01-001/002`。

> 注：补测清理时曾重建 SIM2 BOM（现 id 如上、名称 `A320 前起落架总成 BOM（工艺模拟）`），BOP 与 `WO-DE-202612-01` 的 BOM 实例已指向新 BOM，`--verify` 基于现库通过。

### 8.2 本轮修复对应（工艺侧）

- **IPS-073**：编号新规则生效，默认取号不再冲突；预检重复令号/预测工卡号。
- **IPS-080**：失败回滚（含零件/齐套）；预检前移。
- **IPS-071/072/074/075/083**：与第一部分相同（完工收口、工步/必检、零件/齐套、DAG+前序、计划窗口）。
- **IPS-081**：工序名称全链路；BOP 节点/工卡名取名称；克隆保留 `name`。
- **IPS-082**：BOP 关联 BOM/工序下拉可读、BOP 列表名称/更新时间。
- **其他修复**：环路校验仅看 `NORMAL` 边；工序克隆/升版复制检验项补 `name`；`listByWorkCard` 不再跨工序兜底。

### 8.3 补测（29/29 通过，`qa:craft-regression`）

覆盖：BOM REF 展开/`impact`、REF 保存/发布校验、引用环/自引用/不存在、BOM 克隆/升版/作废及负向、`refs/refresh`、`promote-node` 正常/负向、排故免 BOM BOP、BOP 克隆/升版/作废、工序升版/克隆/结构约束/作废旁路、物料标签/族/替代的维护与校验。结果快照：`IPS/backend/.tmp/qa-craft-final.json`；逐项结果见问题清单 §19.2。

**补测新发现（未修复，已登记 §19.3）**：`refs/refresh` 按项号匹配错绑（D2 复现）；`promote-node` 深层孤儿（静态发现）；自定义标签可建不可用（I2）；工序作废不校验 BOP 引用、BOP 发布不校验工序状态（H4）；物料族无删除、`seriesId` 不能清空；BOM/BOP 作废缺少下游引用检查。

### 8.4 复现与清理

```powershell
cd IPS/backend
pnpm run qa:regression          # 23 项，自动清理测试令号（约 45s）
pnpm run qa:craft-regression    # 29 项，自动清理测试对象（约 20s）
pnpm run sim:craft-flow -- --prepare --execute --verify --tag=SIM2   # 复测（换 tag 需清理旧对象）
pnpm run sim:craft-flow -- --verify                                  # 基于当前 state 复核
```

- 旧令号 `WO-DE-202612-02`（修复前数据：旧编号、无 parts/kit、`IN_PROGRESS`）与 `BOM-A320-NLG-SIM-001`（`cb2b10e1…`，被原 BOP `f78b8ca3…` 关联）保留作对照；新数据 `WO-DE-202612-01` 为修复后复测对象。
- 大修方案（OVERHAUL）专机工位可见性补测见 `qa:regression` E1 与问题清单 §19.1/19.3。

---

## 9. 二次修复（2026-12-14 深夜）：NEW-001~005 全部修复

> 承接 §8.3 补测新发现：`refs/refresh`、深层 `promote-node`、自定义标签/物料族、作废与发布引用校验、专机工位独立类型；明细见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §二十。

### 9.1 修复内容

| 项 | 修复 |
| --- | --- |
| `refs/refresh`（NEW-001） | 目标节点按「物料一致的非叶节点」匹配（无物料取目标根），不再按 bizNo；仅 DRAFT 方案可刷新、目标须 PUBLISHED；刷新后校验引用环/链深；响应带目标 `nodeId/itemNo` |
| `promote-node` 深层孤儿（NEW-002） | 删除整棵子树（含孙节点）；复制不继承原 `bizNo`，原/新方案重算项号；深层提升后无 `PARENT_MISSING` |
| 自定义标签/物料族（NEW-003） | 标签校验改用实时 DB 字典（自定义可用、停用拦截、互斥/ROLE 按 DB）；新增 `DELETE /material-series/:id`（被物料引用 400）；`MaterialUpdate` 接口移除 `seriesId` 允许 `null` 清空（生成器 `OMIT_FROM_UPDATE` 固化）；新增 `/master/material-series` 管理页 |
| 作废/发布引用校验（NEW-004） | 工序作废被非作废 BOP 引用 → 400；BOP 发布复核工序 PUBLISHED 与 BOM PUBLISHED；BOP 作废被未完工令号使用 → 400；BOM 作废检查 REF + BOP 引用 |
| 专机工位（NEW-005） | `WORKSTATION_TYPES` 增 `special`，WS-* 迁为 `special` 并回填；OPWeb 独立「专机工位」入口；不再混入修理/故检2 |

### 9.2 复测结果

- `qa:craft-regression` **37/37 通过**：D2 刷新指向新版本根（目标项号=1）、D3 已发布方案刷新 400、D4 目标 DRAFT 400；E3 深层提升（9 节点、无 `PARENT_MISSING`、根项号 1、两方案发布 200）；I1/I2 标签（自定义持久化、停用拦截、被引用保护）；J1/J3 物料族（空族删除、引用 400、`seriesId=null` 清空后删除 200）；B6/F4/H4/H5 作废/发布引用校验；**B7** 有子件节点按部件处理（读取/校验/保存口径一致，修复 BOM 编辑页刷新种类跳变）；原 29 项保留。
- `qa:regression` **38/38 通过**（含 special 独立入口 E1、BOP 作废保护 C7、PCS 回调 Mock D14，以及 WBS 五层/计划/工时/顺延/CRUD 保护、非例行 1.09 分支、工作历/产能用例）。
- 工艺链路复测数据（`WO-DE-202612-01`、`BOM-A320-NLG-SIM2-001` 等）未变；`simulate-craft-flow --verify` **10/10 断言通过**（新增每令号 WBS 五层/全部节点 REPAIR_DONE）。

---

## 10. 单台计划 WBS 修复后的工艺链路复测（2026-12-15）

- 本轮按用户反馈对单台计划 WBS 做了详细 review 与修复（只读规则、五层补齐、计划/工时/顺延同步、DAG 校验、状态 rollup/令号收口、CRUD 写保护、分页与前端竞态等），详见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §二十一 与 [PCS 报告 §10](IPS-PCS到完工全流程模拟测试报告.md#10-单台计划-wbs-修复与复测2026-12-15)。
- 工艺链路相关影响：投产生成 WBS 由 ROOT+TASK 平铺改为五层；`WO-DE-202612-01` 经 `wbs:backfill` 补为五层（补 3 个父节点 + 2 个 TASK 挂接），状态与工卡一致；`simulate-craft-flow --verify` 更新为按 TASK 后代汇总断言，**10/10 通过**。
- `qa:craft-regression` 仍 **37/37**；`demo:verify` **PASS**；本报告工艺数据（`WO-DE-202612-01`、`BOM-A320-NLG-SIM2-001`、`BOP-A320 检测维修方案` 等）未变。

---

## 11. 组织/角色与后续项修复后的复测（2026-12-15 第二轮）

- 新增 EADAF 组织「故检修理线」（绑定 IPS，7 个组织单位）、8 个业务角色、19 个 `ips:*` 权限与 12 个演示账号；`org:verify` **PASS**。WBS 写权限按 `ips:wbs:write` 门禁，操作留痕写入节点 `remark`。
- 非例行插单纳入 WBS 1.09 异常返工分支；工作历（周末/节假日）与 WBS 手工调整产能校验；甘特按 PlanSlot 渲染、跨页 WS 刷新；`seed-demo` 五层生成统一。明细见 [IPS-问题与风险清单.md](IPS-问题与风险清单.md) §二十二。
- 复测：`qa:regression` **38/38**、`qa:craft-regression` **37/37**、PCS 流程 **8/8**、工艺链路 **10/10**、`demo:verify` **PASS**；工艺链路数据未变，BOM/BOP 相关 37 项补测全部通过。
- `demo:verify` 现 **PASS**；`seed-gantt.ts` 已补 WBS/任务清理（详见 PCS 报告 §9 与问题清单 §20）。
