# BOM 与物料主数据重构方案

> **状态**：✅ 已实施（2026-11-23，P0~P4 全部落地；实施记录见 §12）
> **日期**：2026-11-23
> **范围**：IPS 管理端 `工艺管理`（`/craft/bom`）+ `基础配置`（新增物料主数据）；涉及 EADAF `master` / `bom` / `process` / `production` 四个域
> **触发**：`/craft/bom` 页面评审反馈（物料复用、属性标签化、版本替代、部件引用、工序挂载协作性）
> **结论**：反馈的 4 点**全部成立**；现场盘点另外发现 **7 个缺陷**（2 个 P0，可直接复现）。本方案给出目标模型、页面、接口、迁移与实施计划。

---

## 0. 一句话结论

现在的 BOM 是「**一张方案表 + 一棵只认物料叶子的小树 + 一个把 UUID 当名字的树控件**」：物料没有主数据管理入口、属性被一个枚举捆死、部件只能复制不能复用、版本替代无处记录、协作性在三个地方各存一份。建议按「**物料主数据（可复用 + 标签多值）+ BOM 结构（零件 / 部件 / 部件引用）+ 版本替代关系**」三段重构，分 5 个阶段（P0~P4）落地，EADAF 需新增 3 个实体、扩展/调整 5 个既有实体字段。

---

## 1. 反馈评估：逐条结论

| # | 反馈 | 评估 | 现状证据 | 处理 |
|---|------|------|----------|------|
| 1 | 物料应可复用，但没有物料管理页面；`小型/大型零件`、`协作件` 应是可共存的标签；列表要能按常用标签 + 模式搜索过滤 | ✅ **成立**。物料在结构上已可复用（BOM 节点、工序挂载都只存 `materialId`），但**没有任何管理入口**，`nodeType` 把 4 类互斥语义塞进 1 个枚举，导致「大型零件 + 协作件」无法表达；列表页不存在，只有 BOM/工序里两个写死 100 条的硬编码下拉 | 前端只有 2 处调用 `listMaterials()`（BOM 编辑、工序详情），均为下拉取数（`IPS/frontend/src/services/master.ts:17`）；`Material.nodeType` 枚举 6 值混装（`packages/shared/src/ips/enums.ts:68-75`）；实测 19 条物料中 `COLLABORATION` 2 条、`PART_LARGE` 3 条，二者不能同时成立；下拉被 `pageSize:200` 截断到 100（`IPS/backend/src/lib/paging.ts:21-23`） | 新增物料主数据域 + 标签体系 + 聚合检索接口 |
| 1b | 物料之间可能有版本关系（TK-2021-A1 / TK-2024-A1 可互换），要管理和记录 | ✅ **成立**，且现有模型**完全没有位置**放它 | 无 `seriesId`、无替代实体；`Material` 实测字段仅 `materialNo / name / nodeType / independentRepair / bizNo / remark / outsourceType / outsourceParty / binCode` | 新增 `MaterialSeries`（物料族）+ `MaterialSubstitution`（替代/互换关系） |
| 1c | BOM 少了 `生产单位`、`行业统一编码` 等可选属性 | ✅ **成立**。这是**物料主数据**的属性，不是 BOM 节点属性；挂在节点上会让同一物料在不同方案里各写一份 | `Material` 无 `industryCode / manufacturer / unit / spec`；`BomSchemeNode` 只有 `materialId / nodeType / quantity / parentId / name` | 属性落物料主数据；BOM 节点仅对「生产单位」保留可选覆盖 |
| 1d | BOM 树太简陋，还用 id 当名称展示 | ✅ **成立**，而且接口**已经返回了 `name`**，是前端把它丢了 | `Edit/index.tsx:84` 把 `title` 覆盖成 `n.materialId`；`:43` 渲染 `${nodeType} · ${title}`（`IPS/frontend/src/pages/Craft/Bom/Edit/index.tsx`）；实测接口 `GET /bom-schemes/:id` 的节点带 `name`（=物料名） | 重做 BOM 结构编辑页（树 + 属性 + 明细清单 + 校验面板） |
| 2 | BOM 树可引用一个零件，也可引用**其它 BOM 树的非叶节点（部件）** | ✅ **成立**，是本次最核心的结构缺口。当前「部件」只能在本方案内**复制展开**，无法复用；一个部件在 N 个方案出现就要维护 N 份 | `BomSchemeNode` 只有 `materialId + parentId`，无引用字段；`copyBomNodes()` 复制整树（`craft.routes.ts:124-163`） | 节点三态：`PART` / `ASSEMBLY` / `REF`（部件引用），带版本冻结、环检测、展开规则 |
| 3 | 工序物料挂载可引用部件或零件，且**不能**在此设置协作性（已在 BOM 里定了） | ✅ **成立**。协作性现在在物料、BOM 节点、工序挂载**三处各存一份**，实测已出现重复 | `Material.nodeType=COLLABORATION`（2 条）+ `BomSchemeNode.nodeType=COLLABORATION`（2 条）+ `ProcessOperationMaterial.isCollaboration`（6 条，`PLATE`×5 / `WELD`×1）；三处写入口：`craft.routes.ts:656-663`、`Operations/Detail/index.tsx:665-682` | 工序挂载统一引用物料（零件/部件由标签区分），移除协作性录入 |

> 一句话：**用户的判断是对的，而且现状比反馈里说的更糟**——不只是「找不到页面」，而是「属性模型错位 + 结构能力缺失 + 三处真相不一致」。

---

## 2. 现状盘点

### 2.1 现有数据模型

```mermaid
erDiagram
  BomScheme ||--o{ BomSchemeNode : bomSchemeId
  BomSchemeNode ||--o{ BomSchemeNode : parentId
  Material ||--o{ BomSchemeNode : materialId
  Material ||--o{ ProcessOperationMaterial : materialId
  BomScheme ||--o{ BomInstance : bomSchemeId
  BomInstance ||--o{ BomInstanceNode : bomInstanceId
  BomInstanceNode ||--o{ BomInstanceNode : parentId
  Material ||--o{ BomInstanceNode : materialId
  BopScheme }o--o| BomScheme : bomSchemeId
  ProcessOperation ||--o{ ProcessOperationMaterial : operationId
```

| 实体 | 现有字段 | 问题 |
|------|----------|------|
| `Material` | `materialNo`(唯一)、`name`、`nodeType`(枚举)、`independentRepair`(必填)、`bizNo`、`remark`、`outsourceType`、`outsourceParty`、`binCode` | 无单位/规格/型号/行业编码/生产单位/标签/族/启用状态；`nodeType` 语义混装 |
| `BomScheme` | `productModel`、`version`、`versionStatus`、`bizNo`、`name` | **无「适用主体」维度**，无方案编码；实测 2 条 `A320 v1` 并存（MLG / NLG），唯一约束形同虚设 |
| `BomSchemeNode` | `bomSchemeId`、`materialId`、`nodeType`(枚举)、`quantity`、`parentId`、`name` | 无节点种类/单位/排序/引用；`nodeType` 与物料重复；`name` 冗余但可用 |
| `ProcessOperationMaterial` | `operationId`、`materialId`、`quantity`、`isCollaboration`、`kitCheck` | 协作性与物料重复；无法表达「挂的是部件」 |
| `BomInstanceNode` | `bomInstanceId`、`parentId`、`materialId`、`nodeType`、`quantity` | 无展开路径/项号/引用溯源；投产时不做引用展开 |

`MaterialNodeType` 单枚举实际混了 **4 个正交维度**：

| 枚举值 | 真实语义维度 |
|--------|--------------|
| `LANDING_GEAR` | 结构角色（维修主体） |
| `MAJOR_ASSEMBLY` | 结构角色（部件） |
| `PRIMARY_PART` | 零件层级（一级零件） |
| `PART_LARGE` / `PART_SMALL` | 零件尺寸 |
| `COLLABORATION` | 加工来源（协作/委外） |

→ 因此「大型零件 + 协作件」在类型上不可表达，这正是反馈 1 的根因。

### 2.2 消费点清单（改动影响面）

| 消费方 | 位置 | 读什么 | 本次是否受影响 |
|--------|------|--------|----------------|
| BOM 方案列表 | `IPS/frontend/src/pages/Craft/Bom/List/index.tsx` | `BomScheme`、BOP 引用 | ✅ 增加方案编码/主体/被引用 |
| BOM 结构编辑 | `IPS/frontend/src/pages/Craft/Bom/Edit/index.tsx` | `GET /bom-schemes/:id`、`Material` 下拉 | ✅ 重做 |
| BOP 结构编辑 / 克隆校验 | `craft.routes.ts:840-856` | `BomSchemeNode.materialId` 集合 | ⚠️ 改为按展开集校验 |
| 工序详情 · 物料挂载 | `Operations/Detail/index.tsx:594-705`、`craft.routes.ts:546-555,656-664` | `ProcessOperationMaterial` | ✅ 去掉协作性、支持部件 |
| 令号投产 · BOM 实例 | `op.routes.ts:221-257` | `BomSchemeNode` 全树 | ✅ 引用展开 + 项号/路径 |
| 分拣引导 · 物料分类 | `sorting-guide.routes.ts:129-171` | 「有子件」节点 → 分类与槽位 | ✅ 改用展开树 |
| 线边库 · 大件判定 | `web/backend/src/services/inventory.ts:226-235` | `Material.nodeType === 'PART_LARGE'` | ⚠️ 改为标签优先、旧值兜底 |
| demo 数据 / 校验 | `seed-demo.ts`、`demo-fields.ts`、`verify-demo.ts` | 全部 | ✅ 同步 |

> 好消息：`BomInstance*` 目前**没有页面读取**（问题清单「有数据但无页面读取」已记录），下游工位端（`web/`）完全不读 BOM。改动集中在 IPS 管理端 + BFF，回归面可控。

### 2.3 实测数据快照（2026-11-23，EADAF `:29527`）

| 项 | 值 |
|----|-----|
| `Material` | 19 条；`nodeType` 分布：`PART_SMALL` 5、`MAJOR_ASSEMBLY` 4、`LANDING_GEAR` 3、`PART_LARGE` 3、`COLLABORATION` 2、`PRIMARY_PART` 2 |
| `MaterialTag` | **不存在**（`Find` 返回 404「API 服务不存在」） |
| `BomScheme` | 3 条：`B737NG v1 DRAFT`(3 节点)、`A320 v1 PUBLISHED`(4 节点，前起)、`A320 v1 PUBLISHED`(13 节点，主起) |
| `BomSchemeNode` | 20 条；每方案 1 个根；`name` 均已有值 |
| `ProcessOperationMaterial` | 62 条，`isCollaboration=true` 6 条（重复记录同一物料属性） |
| `BomInstanceNode` | 30 条（无页面读取，仅投产写入） |

---

## 3. 已确认缺陷（建议登记为 IPS-080 ~ IPS-086）

| 编号 | 级别 | 缺陷 | 证据 | 影响 |
|------|------|------|------|------|
| IPS-080 | **P0** | BOM 树用 `materialId`（UUID）作节点标题，接口明明返回了 `name` | `Bom/Edit/index.tsx:43,84` | 页面不可读，无法用于评审/演示 |
| IPS-081 | **P0** | 层级校验规则与既有数据自相矛盾：规则禁止「零件挂主体根下」，但演示/正式数据里 `扭力臂`、`轮轴`、`高强螺栓` 就挂在 `A320 主起落架总成` 根下 → 任何人在页面点「保存结构」都会被 400 拒绝 | 规则 `craft.routes.ts:235-241`；数据 `seed-demo.ts:283-288` 及实测节点 | BOM 结构**不可维护**（改任一节点即报错） |
| IPS-082 | **P1** | 物料/工序下拉硬编码 `pageSize:200`，被 BFF 钳到 100 且无搜索 → 物料超 100 条后**选不到** | `Bom/Edit/index.tsx:95`、`Operations/Detail/index.tsx:161`、`paging.ts:22` | 主数据一扩容即失效 |
| IPS-083 | **P1** | `BomScheme` 缺「适用主体」与方案编码：同型号多主体（MLG/NLG）只能靠 `name` 区分，`unique(productModel, version)` 未生效 | `entities.ts:397`；实测 2×`A320 v1` | 升版/克隆/引用/分拣绑定会串方案 |
| IPS-084 | **P1** | 属性三处重复：物料 `nodeType` / BOM 节点 `nodeType` / 工序挂载 `isCollaboration`，无同步机制 | 实测三处各有 `COLLABORATION`/`true` | 改一处漏两处，下游按谁算不可预期 |
| IPS-085 | **P2** | 节点无排序、无单位、无项号；BOM 明细无法导出/打印 | 见 2.1 | 工艺员无法出 BOM 清单 |
| IPS-086 | **P2** | 分拣引导以「有子件的节点」当物料分类；一旦引入部件引用（子树来自其它方案），分类与槽位生成会漏子件 | `sorting-guide.routes.ts:144-166` | 引用功能上线后分拣必错 |

> 编号待确认后并入 [`IPS-问题与风险清单.md`](IPS-问题与风险清单.md)。

---

## 4. 设计目标与原则

### 4.1 目标

1. **物料是一等主数据**：可复用、可检索、可停用（不物理删除），被哪些 BOM/工序引用一目了然。
2. **属性多值标签化**：尺寸、来源、关键性等互不排斥的属性用标签表达；结构角色（主体/部件/零件）用**互斥的 `ROLE` 标签组**表达，保证「大型 + 协作」这类组合可以共存。
3. **BOM 可组合**：零件、本方案内维护的部件、以及对其它方案部件的**引用**，三种节点并存；引用冻结版本。
4. **版本与替代可追溯**：同族型号可互换/单向替代，带适用范围与依据。
5. **单一真相**：协作性、大件、尺寸只在物料上定义；BOM 与工序只引用，不重复定义。

### 4.2 原则（决定实现取舍的 5 条）

| # | 原则 | 落地含义 |
|---|------|----------|
| P1 | **属性归物料，用量归节点** | 标签、生产单位、行业编码放 `Material`；数量/单位/项号/引用放 `BomSchemeNode`。节点仅保留「生产单位覆盖」一个例外 |
| P2 | **多值用标签，互斥用规则** | 可叠加的（大型/协作/关键性）用标签；真正互斥的维度用「标签组的 `exclusive` 约束」或枚举（版本状态）保证唯一 |
| P3 | **引用即冻结** | 引用其它方案时固定到具体方案版本行，不随对方升版漂移；提供显式「更新引用」 |
| P4 | **旧字段先降级、验证后再删** | `nodeType` 保留为兼容列（BFF 派生写回/兜底读）；`isCollaboration` 经一轮验证后已删除（2026-11-23） |
| P5 | **检索在 BFF，平台不假设 LIKE** | EADAF `Find` 只支持等值过滤（`filter` 参数说明为「字段等值」）且 `limit ≤ 100`，标签/关键字检索在 BFF 内存完成并设规模上限 |

---

## 5. 目标模型

### 5.1 实体总览

```mermaid
erDiagram
  MaterialSeries ||--o{ Material : seriesId
  Material ||--o{ MaterialSubstitution : "fromMaterialId"
  Material ||--o{ MaterialSubstitution : "toMaterialId"
  MaterialTag ||..o{ Material : "tagCodes 编码串"
  Material ||--o{ BomSchemeNode : materialId
  BomScheme ||--o{ BomSchemeNode : bomSchemeId
  BomSchemeNode ||--o{ BomSchemeNode : parentId
  BomSchemeNode }o..o| BomSchemeNode : "refBomNodeId (REF)"
  BomSchemeNode }o..o| BomScheme : "refBomSchemeId (REF)"
  BomScheme ||--o{ BomInstance : bomSchemeId
  BomInstance ||--o{ BomInstanceNode : bomInstanceId
  BomSchemeNode ||..o{ BomInstanceNode : "展开实例化"
  Material ||--o{ ProcessOperationMaterial : materialId
  ProcessOperation ||--o{ ProcessOperationMaterial : operationId
```

新增实体 3 个：`MaterialTag`、`MaterialSeries`、`MaterialSubstitution`；扩展 4 个：`Material`、`BomScheme`、`BomSchemeNode`、`BomInstanceNode`；调整 1 个：`ProcessOperationMaterial`。

### 5.2 `Material`（物料主数据）扩展

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `materialNo` | varchar(64) | ✅ | 物料编码（唯一）。建议编码规则：`{大类}-{机型/系统}-{件号}`，如 `MAT-LG-OUTCYL` |
| `name` | varchar(256) | ✅ | 名称（基类字段） |
| `spec` | varchar(128) | — | 规格，如 `Φ120×320` |
| `modelNo` | varchar(64) | — | 型号/图号（版本族内的具体型号，如 `TK-2024-A1`） |
| `industryCode` | varchar(64) | — | **行业统一编码**（航材目录/行业标准件号，可空，重复仅告警） |
| `manufacturer` | varchar(128) | — | **生产单位**（承制单位，可空；后续可升级为供应商主数据） |
| `unit` | varchar(16) | — | 计量单位（件/套/根/米/kg），默认 `件` |
| `tagCodes` | text | — | 标签编码串，逗号分隔，如 `ROLE_PART,SIZE_LARGE,SRC_COLLAB` |
| `seriesId` | uuid | — | 所属物料族（版本关系的锚点） |
| `enabled` | boolean | — | 是否启用（默认 `true`）。停用后不再出现在新 BOM/工序选择器中，但历史引用保留 |
| `nodeType` | enum | ⚠️ | **降级为兼容列**：由 BFF 按标签派生写回，前端不再直接编辑 |
| `independentRepair` | boolean | ✅ | 保留（承载「可独立建方案/工卡」流程语义，不适合标签化） |
| `outsourceType` / `outsourceParty` / `binCode` / `bizNo` / `remark` | — | — | 保留不动 |

> **为什么生产单位不放在 BOM 节点？** 同一物料的承制单位是**物料身份**的一部分；放节点会在 N 个方案里各写一份并产生分歧。BOM 只在「本方案指定了不同承制单位」时用 `sourceManufacturer` 覆盖（可选，见 5.7）。

### 5.3 `MaterialTag`（标签字典）

| 字段 | 类型 | 说明 |
|------|------|------|
| `tagCode` | varchar(64) 唯一 | 编码，大写蛇形，如 `SIZE_LARGE` |
| `tagName` | varchar(64) | 显示名，如 `大型零件` |
| `tagGroup` | varchar(32) | 分组：`ROLE` / `SIZE` / `SOURCE` / `CRITICALITY` / `OTHER` |
| `exclusive` | boolean | 分组级互斥开关（同组内取值一致）：`ROLE`/`SIZE`/`SOURCE` 为 `true`，同组最多选 1 个；`CRITICALITY`/`OTHER` 为 `false`，可多选 |
| `color` | varchar(16) | 展示色（可选） |
| `sortOrder` | number | 排序 |
| `enabled` | boolean | 是否启用 |

初始字典见 [附录 A](#附录-a初始标签字典)。

> **为什么用「字典 + 物料上的编码串」而不是物料-标签关联表？**
> EADAF 无 JOIN、`Find` 只支持等值过滤，关联表会退化成「先查关联再按 id 逐个取物料」的 N+1，且标签筛选仍然无法在服务端完成。编码串写法与仓库既有约定一致（`CallType.roleIds`、`TraySlot.hotZone` 均为 JSON/文本），读写一次到位；代价是删除标签时需要扫描清理脏编码（由字典维护页的「被引用检查」兜住）。若未来物料量级上万，再考虑关联表 + 平台视图。

### 5.4 `MaterialSeries`（物料族：版本关系的容器）

| 字段 | 类型 | 说明 |
|------|------|------|
| `seriesCode` | varchar(64) 唯一 | 族编码，如 `SER-TK-SEAL` |
| `seriesName` | varchar(128) | 族名，如 `作动筒密封组件` |
| `baseNo` | varchar(64) | 基础件号（族内共用前缀） |
| `category` | varchar(32) | 归类（可选） |
| `enabled` | boolean | 是否启用 |

族内物料各自用 `modelNo` 区分型号，用 `MaterialSubstitution` 记录可替换关系：

```
MaterialSeries(SER-TK-SEAL)
  ├─ TK-2021-A1  (modelNo=TK-2021-A1, 2021 年产)
  └─ TK-2024-A1  (modelNo=TK-2024-A1, 2024 年产)
        └─ MaterialSubstitution: TK-2021-A1 ⇄ TK-2024-A1 (EQUIVALENT，双向可互换)
```

### 5.5 `MaterialSubstitution`（替代/互换关系）

| 字段 | 类型 | 说明 |
|------|------|------|
| `substitutionNo` | varchar(64) | 关系编号（自动生成 `SUB-yyyymm-###`） |
| `fromMaterialId` | uuid | 原物料 |
| `toMaterialId` | uuid | 替代物料 |
| `relationType` | varchar(32) | `EQUIVALENT` 等效互换（双向）/ `UPGRADE` 新版替旧（单向）/ `TEMPORARY` 临时替代（单向，带有效期） |
| `scopeModel` | varchar(64) | 适用范围·机型（如 `A320`，可空=全适用） |
| `scopeBatch` | varchar(64) | 适用范围·批架次（可空） |
| `effectiveFrom` / `effectiveTo` | date | 生效期（`TEMPORARY` 必填） |
| `approvalNo` | varchar(64) | 依据/审批文号（可空） |
| `enabled` | boolean | 是否启用 |
| `remark` | text | 备注 |

规则：

- `EQUIVALENT` 视为**双向**，列表/详情只展示一次（`fromMaterialId` 存编码较小者，读取时合并）；
- `UPGRADE` 组成「版本链」视图（旧 → 新），链上不得成环；
- 任一侧物料停用不影响关系记录，只是不再参与推荐；
- 写入时做一步/两步可达性检查，防止 A⇄B 与 B⇄C 与 C⇄A 形成等效闭环。

### 5.6 `BomScheme` 扩展

| 字段 | 类型 | 说明 |
|------|------|------|
| `bomNo` | varchar(64) | **方案编码**（唯一，如 `BOM-MLG-A320-001`） |
| `rootMaterialId` | uuid | **适用主体物料**（根节点物料）。与 `version` 组成业务唯一键 |
| `productModel` | varchar(64) | 保留（机型/装备型号） |
| `name` | varchar(256) | 方案名（如 `A320 主起落架大修 BOM`） |
| `version` / `versionStatus` | int / enum | 保留 |
| `remark` | text | 保留 |

校验（BFF 软约束，EADAF 无复合唯一索引能力时以此代理）：

- 同一 `rootMaterialId` 只允许存在一个 `DRAFT`；
- `(rootMaterialId, version)` 不得重复；
- 发布要求：根节点存在、根节点物料 = `rootMaterialId`、无校验错误（见 6.2 R1~R12）。

> 迁移：现有 3 个方案按「根节点物料 + 机型」回填 `rootMaterialId` / `bomNo`，`A320 v1` 的两条靠根物料（主起/前起）自然区分。

### 5.7 `BomSchemeNode`：三种节点 + 引用

| 字段 | 类型 | 说明 |
|------|------|------|
| `bomSchemeId` | uuid | 所属方案 |
| `nodeKind` | varchar(16) | `PART` 零件 / `ASSEMBLY` 部件（本方案内维护子件）/ `REF` 部件引用（指向其它方案的非叶节点） |
| `materialId` | uuid | `PART`/`ASSEMBLY` 必填；`REF` 冗余存被引用节点的物料（便于展示/齐套，保存时自动带出） |
| `refBomSchemeId` | uuid | 仅 `REF`：被引用节点所属方案（=**冻结的版本**） |
| `refBomNodeId` | uuid | 仅 `REF`：被引用节点 |
| `quantity` | decimal(12,4) | 本节点用量 |
| `unit` | varchar(16) | 用量单位（默认取物料 `unit`，可覆盖） |
| `bizNo` | varchar(128) | **项号**（如 `1`、`1.2`、`1.2.3`），保存时自动生成，可手工微调 |
| `sortOrder` | number | 同级排序（拖拽结果） |
| `sourceManufacturer` | varchar(128) | 生产单位覆盖（可空=继承物料） |
| `parentId` | uuid | 父节点 |
| `remark` | text | 备注 |
| `nodeType` | enum | ⚠️ 兼容列：BFF 由物料标签派生写回（旧读逻辑仍可用） |

节点语义矩阵：

| `nodeKind` | 有子节点 | 含义 | 典型场景 |
|-----------|----------|------|----------|
| `PART` | ❌ | 零件（叶子） | 螺栓、密封圈、销轴 |
| `ASSEMBLY` | ✅ | 部件，子件在**本方案内**维护 | 主支柱筒体总成、活塞杆组件 |
| `REF` | ✅（只读，来自被引用节点） | 部件引用：子件在**被引用方案内**维护，本方案只记用量与位置 | 「A320 主起落架 BOM」引用「主支柱筒体总成 BOM」的根部件节点 |

> **为什么不是「每个部件都建独立方案」？** 那会强迫工艺员把每个部件都升格为方案（编码/版本/发布/作废全流程），对「只在 2 个方案里复用的中间组件」过重。`REF` 到非叶节点最贴近业务描述；当某个部件确实需要独立管理时，用「提升为部件方案」（`POST /bom-schemes/:id/promote-node`，见 8.3）把子树抽出建方案，原节点自动改写为 `REF`——**演进路径是通的**。

### 5.8 `BomInstanceNode` 扩展

| 字段 | 类型 | 说明 |
|------|------|------|
| `bizNo` | varchar(128) | 项号（沿用方案节点的路径号） |
| `occurrencePath` | varchar(256) | 出现路径（如 `/root/strut/outcyl`，用于溯源与去重） |
| `refSchemeId` | uuid | 该节点来自哪个方案（`REF` 展开后为被引用方案） |
| `depth` | number | 展开深度 |
| `unit` | varchar(16) | 单位 |
| `quantity` | decimal | 累计用量（沿途相乘） |
| `parentId` / `materialId` / `nodeType` | — | 保留 |

### 5.9 `ProcessOperationMaterial` 调整

| 字段 | 处理 |
|------|------|
| `materialId` | **统一引用物料**：零件与部件都是物料，类型由标签/结构角色区分 |
| `quantity` | 保留 |
| `kitCheck` | 保留 |
| `isCollaboration` | ❌ **已删除**（2026-11-23：实体字段 + 物理列 + 服务接口一并下线；协作性只看物料标签 `SRC_COLLAB`） |
| （新）`unit` | 可选，默认取物料单位 |
| （新）`matchState` | 可选：`MATCHED` / `NOT_IN_BOM` / `BOM_UNKNOWN`，由 BFF 计算（不落库，返回时附带） |

### 5.10 旧字段处置矩阵

| 字段 | 处置 | 读 | 写 | 删除条件 |
|------|------|----|----|----------|
| `Material.nodeType` | 降级 | 标签优先、旧值兜底 | BFF 派生写回（保证旧读） | 全部消费方切标签后（阶段 4 可选） |
| `BomSchemeNode.nodeType` | 降级 | 同上 | BFF 派生写回 | 同上 |
| `BomInstanceNode.nodeType` | 降级 | 同上 | 投产时派生 | 同上 |
| `ProcessOperationMaterial.isCollaboration` | **已删除** | — | — | ✅ 2026-11-23 删除（实体字段/物理列/服务接口） |
| `Material.independentRepair` | 保留 | 业务字段 | 正常 | — |
| `Material.outsourceType/outsourceParty` | 保留 | 委外安排（计划属性），与「协作件」标签（加工属性）并存，文档需说明差异 | 正常 | — |

派生规则（BFF `deriveLegacyNodeType(tags, independentRepair)`）：

```
ROLE_ROOT                 → LANDING_GEAR
ROLE_ASSEMBLY             → MAJOR_ASSEMBLY
ROLE_PART + SIZE_LARGE    → PART_LARGE
ROLE_PART + TIER_L1 且无 SIZE_* → PRIMARY_PART
其余 ROLE_PART            → PART_SMALL
无 ROLE 标签              → 保留原值不动（不猜测）
```

---

## 6. 关键机制

### 6.1 标签驱动的属性模型

**分组与叠加规则**：互斥性由标签字典的 `exclusive` 决定，而不是「分组一律互斥」——`ROLE`/`SIZE`/`SOURCE` 互斥（同组最多 1 个），`CRITICALITY`/`OTHER` 可任意叠加。这样「大型零件 + 协作件 + 关键件」可以同时挂在一条物料上。

| 分组 | 用途 | 必选 | 互斥 | 示例 |
|------|------|------|------|------|
| `ROLE` | 结构角色 | ✅（物料恰有一个） | 是 | `ROLE_ROOT` 维修主体 / `ROLE_ASSEMBLY` 部件 / `ROLE_PART` 零件 |
| `SIZE` | 尺寸/规格级别 | — | 是 | `SIZE_LARGE` 大型零件 / `SIZE_SMALL` 小型零件 |
| `SOURCE` | 加工来源 | — | 是 | `SRC_COLLAB` 协作件（委外）/ `SRC_SELF` 自制 / `SRC_PURCHASE` 外购 |
| `CRITICALITY` | 关键性 | — | 否 | `CRIT_KEY` 关键件 / `CRIT_SAFETY` 安全件 |
| `OTHER` | 管理属性 | — | 否 | `TIER_L1` 一级零件 / `STD_PART` 标准件 / `CONSUMABLE` 消耗件 / `ROTABLE` 周转件 |

**下游派生**：

| 下游判断 | 旧实现 | 新实现 |
|----------|--------|--------|
| 大件（货位/大件检测站） | `Material.nodeType === 'PART_LARGE'` | `hasTag('SIZE_LARGE') \|\| nodeType === 'PART_LARGE'` |
| 协作件（委外登记/齐套） | `Material.nodeType === 'COLLABORATION'` 或 `ProcessOperationMaterial.isCollaboration` | `hasTag('SRC_COLLAB') \|\| nodeType === 'COLLABORATION'` |
| 是否部件（可展开） | `nodeType ∈ {LANDING_GEAR, MAJOR_ASSEMBLY}` | `hasTag('ROLE_ASSEMBLY')` 或节点有子节点 |
| 是否零件 | `nodeType ∈ {PART_*, PRIMARY_PART, COLLABORATION}` | `hasTag('ROLE_PART')` 或无子节点 |

改动点：`web/backend/src/services/inventory.ts:226-235`、`IPS/backend/src/routes/craft.routes.ts`（层级校验）、`seed-demo.ts:961`。

### 6.2 BOM 引用（部件复用）

**校验规则（保存 + 发布两处）**

| # | 规则 | 级别 |
|---|------|------|
| R1 | 整棵树只能有一个根 | 阻断 |
| R2 | `parentId` 必须存在且不形成自环 | 阻断 |
| R3 | `nodeKind` 必须合法；`PART`/`ASSEMBLY` 必须有 `materialId` | 阻断 |
| R4 | `REF` 必须有 `refBomNodeId`，且目标节点存在、在其方案内**有子节点**（非叶） | 阻断 |
| R5 | `REF` 目标方案不得是自身（禁止自引用）；不得指向本方案内节点 | 阻断 |
| R6 | 引用图（方案 → 方案）不得成环 | 阻断 |
| R7 | 引用链深度 ≤ 6 层 | 阻断 |
| R8 | 发布时：被引用方案必须 `PUBLISHED`；作废被引用方案前须先解除引用 | 阻断 |
| R9 | `quantity > 0` | 阻断 |
| R10 | 同一父节点下相同物料重复出现 | 提示（可合并） |
| R11 | 零件直接挂主体根下 | **提示**（不阻断，见 IPS-081） |
| R12 | 物料无 `ROLE` 标签 / 无单位 | 提示 |

**展开算法（`expandScheme`）**

```
栈：[(node, parentPath, qtyAccum, depth, sourceScheme)]
对每个节点：
  path      = parentPath + '/' + node.bizNo
  qtyAccum *= node.quantity
  输出 {itemNo: node.bizNo, path, materialId, name, unit, qtyAccum, depth, nodeKind,
        sourceSchemeId: 当前节点定义所属方案, viaRef: depth>0 && 跨方案}
  若 nodeKind === REF：
      if depth >= 6 → 记问题并停止
      载入被引用方案节点树（refBomSchemeId 的根 = refBomNodeId 子树）
      以该子树为子节点继续递归，sourceScheme 切换为被引用方案
  否则：按 parentId 递归本方案子节点
```

产物用于：BOM 明细清单、投产实例化、分拣引导分类、BOP 克隆校验。

**版本冻结与更新**

- `refBomSchemeId` 指向具体版本行 → 对方升版不影响引用方；
- BOM 详情显示「引用来源：BOM-STRUT-A320 v1（有新版本 v2）」；
- 提供「更新引用到 v2」动作：仅改 `refBomSchemeId`，保存前展示差异（物料增删/数量变化）并要求确认。

**影响面**

- `GET /bom-schemes/:id/impact` 返回：`referencedBy[]`（谁引用了我，含节点路径/数量）、`refTargets[]`（我引用了谁，含版本/是否有新版本）；
- 列表页加「被引用」列；作废前强制检查。

### 6.3 版本与替代

| 场景 | 界面承载 |
|------|----------|
| 同一件的多个型号 | 物料详情「版本族」页签：族内成员时间轴（`modelNo` + 生效日期 + 启用状态） |
| 哪个型号可替换哪个 | 物料详情「替代关系」页签：关系表（类型/适用范围/依据/有效期）+ 新增/停用 |
| BOM 里选了这个件 | 物料选择器与明细清单只做**提示**：「可替代：TK-2021-A1（等效互换）」，不自动替换（替换是工艺决策） |
| 工序挂载 | 同上提示；齐套/领料按实际库存型号匹配替代关系（阶段 3 预留） |

### 6.4 工序物料挂载

- 选择器支持「零件 / 部件 / 全部」切换，行内显示类型徽标（来自 `ROLE`/`SIZE`/`SRC` 标签）；
- 删除「协作件」列；`isCollaboration` 字段已整体下线；
- 新增只读列「BOM 位置」：当 BOP 已关联 BOM 且该物料在展开集中出现时，显示 `1.2.3 主支柱筒体总成/外筒`；未出现则标灰 `不在本方案 BOM 中`；
- 发布工序时：`NOT_IN_BOM` 仅提示，不阻断（允许工艺上有额外辅料/临时件）。

### 6.5 检索：在 BFF 做，不在 EADAF 做

| 约束 | 事实 | 对策 |
|------|------|------|
| 过滤语义 | `filter` 为「字段等值」，无 LIKE/IN/OR | 关键字与多标签筛选在 BFF 内存完成 |
| 单页上限 | `limit ≤ 100` | `eadafClient.findAll()` 逐页拉全（已有，上限 100 页） |
| 无法聚合 | 无 `aggregate` | 被引用计数、标签分布由 BFF 扫描后统计 |
| 规模 | 当前 19 条物料，可预见 < 2000 | 设软上限 5000：超过时 `/materials` 返回 `warning: 'IN_MEMORY_FILTER_LIMIT'`，并建议平台增加 `q` 关键字能力 |

缓存策略：标签字典 60s 内存缓存（变更时主动失效）；物料全量快照不缓存（写入后立即失效会引入一致性风险，当前量级每次扫描成本可接受）。

> 平台能力诉求（按 `.agents/rules/eadaf-api-issues.mdc` 上报）：建议 EADAF `Find` 支持 `q` 模糊匹配与 `in` 列表过滤，否则一切列表检索都要靠 BFF 拉全量。

---

## 7. 页面设计

### 7.1 导航与路由变更

`IPS/frontend/src/routes/config.ts` 与 `routes.tsx`：

```diff
  // ===== 基础配置 =====
  { path: '/master', name: '基础配置', icon: 'SettingOutlined' },
  { path: '/master/area-types', name: '区站分类' },
  { path: '/master/workstations', name: '工位配置' },
+ { path: '/master/materials', name: '物料主数据' },          // 主列表
+ { path: '/master/materials/:id', name: '物料详情', hideInMenu: true },
+ { path: '/master/material-tags', name: '物料标签' },
  { path: '/master/measurement-equipment', name: '测量设备', icon: 'ExperimentOutlined' },
```

工艺管理侧只增强、不提级：

```diff
  { path: '/craft/bom', name: 'BOM方案', icon: 'ApartmentOutlined' },
  { path: '/craft/bom/:id/edit', name: 'BOM结构编辑', hideInMenu: true, noContentPadding: true },
+ { path: '/craft/bom/:id', name: 'BOM方案详情', hideInMenu: true },   // 只读 + 被引用 + 版本
```

### 7.2 物料主数据列表 `/master/materials`

```
┌ 物料主数据 ───────────────────────────────────────────────────────────────┐
│ [关键字：编码/名称/规格/型号/行业编码]  [标签▾ 多选]  [角色▾]  [启用▾]  [新建] │
├─────┬──────────┬──────────┬────────┬──────────┬──────┬────────┬────┬──────┤
│编码 │名称      │规格/型号 │行业编码│生产单位  │单位  │标签    │被引用│操作  │
│MAT-LG-OUTCYL│外筒(主支柱)│Φ120   │HB-…    │XX厂    │件    │零件 一级│ 5   │编辑 ⋯│
│MAT-LG-PLATE │电镀协作件│—       │—       │YY公司  │件    │零件 协作│ 3   │编辑 ⋯│
└─────┴──────────┴──────────┴────────┴──────────┴──────┴────────┴────┴──────┘
```

- 组件沿用 `UrlSyncedProTable` + `TableActions` + `useProTableSearchCollapse`（与 BOM 列表一致）；
- 「标签」列：`Tag` 按 `tagGroup` 配色；「被引用」列：`BOM n · 工序 m`；
- 行操作：编辑（Drawer）、停用/启用、详情、复制为新物料；
- 筛选栏顺序：关键字 → 标签 → 角色 → 启用；标签支持「任一/全部」切换。

### 7.3 物料详情 `/master/materials/:id`

Tabs：

1. **基本信息**：编码、名称、规格、型号、行业编码、生产单位、单位、启停、独立修理、委外安排、默认货位、备注；保存时标签必有一个 `ROLE`。
2. **标签**：按分组勾选，实时显示派生 `nodeType`（只读，帮助理解兼容行为）。
3. **版本族**：所属族、族内成员表格（`modelNo` / 生效日期 / 启停 / 当前主用标记）。
4. **替代关系**：关系表（对方物料、类型、适用范围、有效期、依据、启停）+ 新建/停用；只有 `EQUIVALENT` 显示「双向」。
5. **被引用**：`BOM 方案（节点路径 · 用量）` 与 `工序（工序号 · 名称 · 用量）` 两张表，点击可跳转。

### 7.4 BOM 结构编辑 `/craft/bom/:id/edit`（重做）

三区布局（替换现有「树 + 三字段表单」）：

```
┌ 工艺管理 / BOM方案 / A320 主起落架总成 [BOM-MLG-A320-001] v1 [已发布]       │
│ [添加零件][添加部件][引用部件][批量粘贴][展开2层▾][搜索定位][校验(2)][保存]   │
├──────────────────────────────┬───────────────────────────────────────────┤
│ 结构树（支持拖拽排序/移动）   │ 节点属性                                  │
│ ▾ A320 主起落架总成  主体 ×1 │  类型：○零件 ●部件 ○引用                  │
│   ▾ 主支柱筒体总成  部件 ×1  │  物料：[外筒(主支柱) MAT-LG-OUTCYL ▾][详情]│
│     • 外筒(主支柱) 零件 ×1   │  用量：[1] 单位[件] 项号[1.1]             │
│     • 内筒(活塞筒) 零件 ×1   │  标签：大型零件 / 一级零件（只读，来自物料）│
│     • 缓冲密封圈组 小型 ×4   │  生产单位覆盖：[____________]             │
│   • 扭力臂  大型 ×1          │  备注：[____________]                     │
│   ↗ 活塞杆组件 ×1            │  ── 引用信息（REF 只读）──                │
│     （引用 BOM-PISTON v1）   │  方案：BOM-PISTON-A320 v1 [有新版 v2]     │
│                              │  源路径：/root/活塞杆组件                  │
├──────────────────────────────┴───────────────────────────────────────────┤
│ 明细清单（摊平） 项号│层级│编码│名称│规格│单位│用量│总用量│标签│来源│备注   │
│ 1        │ 0 │MAT-LG-A320-MLG│A320 主起落架总成│…│件│1│1│主体│本方案│    │
│ 1.1      │ 1 │MAT-LG-STRUT  │主支柱筒体总成│…│件│1│1│部件│本方案│        │
│ 1.1.1    │ 2 │MAT-LG-OUTCYL │外筒(主支柱)│…│件│1│1│零件 一级│本方案│      │
│ 1.2      │ 1 │MAT-LG-PISTON │活塞杆组件│…│件│1│1│部件│↗BOM-PISTON v1│   │
│ 1.2.1    │ 2 │MAT-PIS-ROD   │活塞杆│…│件│1│1│零件 大型│↗引用│            │
│ [导出 CSV/Excel] [打印]                                                    │
└───────────────────────────────────────────────────────────────────────────┘
```

**节点标题渲染**（解决 IPS-080）：

```
[图标] 物料编码  名称  (规格)  ×用量 单位   [标签徽标…]   [↗ 引用方案名 vN]
缺失物料时：[⚠ 未选物料]（红色，可点击定位）
```

**交互清单**

| 操作 | 说明 |
|------|------|
| 添加零件 / 添加部件 | 打开物料选择器（远程搜索 + 标签过滤 + 「只看零件/只看部件」） |
| 引用部件 | 先选方案（已发布），再选该方案中的非叶节点；显示「该节点下 N 个子件」 |
| 拖拽 | 同级排序（写 `sortOrder`）、拖到新父节点（改 `parentId`，触发校验） |
| 批量粘贴 | 从「编码 × 数量」清单批量加子件（工艺员现有 Excel 直接粘贴） |
| 展开层级 | 1/2/全部；`REF` 节点展开时只读展示被引用子件（灰底 + 水印方案名） |
| 搜索定位 | 按编码/名称过滤并高亮路径 |
| 校验 | 打开问题面板（R1~R12），点击定位到节点 |
| 保存 | 先校验（阻断项拒绝），成功后刷新并保持选中节点 |

**只读态**：已发布/已作废显示只读 + 「升版后编辑」提示；`REF` 子件区始终只读。

### 7.5 BOM 方案列表 `/craft/bom`

新增列：`bomNo` 方案编码、`rootMaterialId` 适用主体（显示物料编码+名称）、`被引用`、`引用数`；筛选增加「适用主体」「机型」。

### 7.6 工序详情 · 物料挂载

- 列：物料（选择器，带类型徽标）| 类型（只读）| 数量 | 单位 | 齐套 | BOM 位置（只读）| 操作；
- 删除「协作件」列与相关写入；
- 顶部提示：「协作性由物料标签定义，此处不重复设置」。

### 7.7 物料标签字典 `/master/material-tags`

分组折叠表：编码、名称、分组、颜色、排序、启停、被引用物料数；删除前检查引用（有引用则只能停用）。

### 7.8 新增/复用前端组件

| 组件 | 说明 |
|------|------|
| `MaterialPicker` | 远程搜索（`/materials/options?keyword=`），支持标签过滤、类型过滤、已选回显、停用物料灰显 |
| `TagSelect` / `TagBadges` | 按分组渲染；互斥组单选、非互斥组多选（由字典 `exclusive` 驱动） |
| `BomTree` | 基于 antd `Tree` 的自定义 `titleRender` + `draggable` + 引用节点样式 |
| `BomFlatTable` | 摊平明细（含总用量），支持导出 CSV |
| `IssuePanel` | 校验问题列表 + 定位 |

---

## 8. 接口设计（BFF，`/api/ips/*`）

> 全部经 `authenticate`；返回沿用 `{ code, message, data }`；分页统一 `{ items, pagination }`。

### 8.1 物料

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/materials` | 聚合列表。参数：`keyword`（编码/名称/规格/型号/行业编码，包含匹配）、`tagCodes`（逗号分隔）、`tagMode=and\|or`、`role`、`enabled`、`seriesId`、`page`、`pageSize`、`sort`。返回 `items[]`（含 `tagNames[]`、`seriesName`、`refCount{bomNodes,operations}`）、`pagination`、可选 `warning` |
| GET | `/materials/options` | 轻量下拉。`keyword`、`tagCodes`、`role`、`limit≤50` → `[{value,label,materialNo,name,unit,tags,role,enabled}]` |
| GET | `/materials/:id` | 详情：`{ material, tags[], series, substitutions[], references{bomNodes[],operations[]}, derived:{nodeType,isLarge,isCollaboration} }` |
| POST | `/materials` | 创建。校验：`materialNo` 唯一、`ROLE` 标签恰好一个、互斥组内不超过一个、`industryCode` 重复仅告警；派生写回 `nodeType` |
| PATCH | `/materials/:id` | 更新（同上）。`enabled=false` 时返回被引用提示（不阻断） |
| POST | `/materials/:id/duplicate` | 复制为新物料（编码加 `-C`，不带引用） |

### 8.2 标签 / 族 / 替代

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/material-tags` | 字典（按 `tagGroup` 分组，含 `usedCount`） |
| POST/PATCH/DELETE | `/material-tags[/:id]` | 维护；删除前校验引用，有引用 → 400 |
| GET/POST/PATCH | `/material-series[/:id]` | 物料族 |
| GET | `/material-substitutions?materialId=&seriesId=&enabled=` | 关系查询（`EQUIVALENT` 合并为一条，标注双向） |
| POST | `/material-substitutions` | 新建；校验：两端不同、无自连、无等效闭环、`TEMPORARY` 必须有有效期 |
| PATCH/DELETE | `/material-substitutions/:id` | 停用/删除 |

### 8.3 BOM

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/bom-schemes/:id/tree?expand=0\|1\|2\|all` | **已解析树**：节点含 `material{materialNo,name,spec,unit,tagCodes,tagNames}`、`refInfo{schemeId,bomNo,schemeName,version,hasNewer}`、`itemNo`、`totalQty`、`issues[]` |
| GET | `/bom-schemes/:id/flat?includeRefs=1` | 摊平明细（`expandScheme` 产物），用于清单/导出 |
| PUT | `/bom-schemes/:id/tree` | 保存。Body `{ nodes: [{ clientKey, parentClientKey, nodeKind, materialId, refBomNodeId, quantity, unit, sortOrder, sourceManufacturer, remark }] }`；执行 R1~R7 校验；服务端生成 `bizNo`（项号）与派生 `nodeType` |
| POST | `/bom-schemes/:id/validate` | 只校验不保存，返回 `{ issues:[{level,code,nodeId,message}] }` |
| GET | `/bom-schemes/:id/impact` | 被引用 / 引用他人 / 有新版引用 |
| POST | `/bom-schemes/:id/refs/refresh` | 把引用更新到最新版本（body 指定节点与目标版本，返回差异供确认） |
| POST | `/bom-schemes/:id/promote-node` | （阶段 3）把子树提升为独立部件方案，原节点改 `REF` |

`issues[].code` 枚举：`ROOT_MULTIPLE`、`PARENT_MISSING`、`MATERIAL_REQUIRED`、`REF_TARGET_INVALID`、`REF_SELF`、`REF_CYCLE`、`REF_TOO_DEEP`、`REF_TARGET_NOT_PUBLISHED`、`QTY_INVALID`、`DUP_MATERIAL`、`PART_UNDER_ROOT`、`TAG_ROLE_MISSING`、`UNIT_MISSING`。

### 8.4 工序物料

- `PUT /process-operations/:id/structure` 的 `materials[]` 不再接受 `isCollaboration`（字段已删除）；
- `GET /process-operations/:id` 返回 `materials[]` 增加 `material{materialNo,name,unit,tags}`、`bomPath`、`matchState`。

---

## 9. 数据迁移与 EADAF 建模

### 9.1 新增/变更字段清单

**`IPS/master/Material`（+8）**

| 字段 | typeormConfig |
|------|---------------|
| `industryCode` | `varchar(64) nullable` |
| `manufacturer` | `varchar(128) nullable` |
| `unit` | `varchar(16) nullable` |
| `spec` | `varchar(128) nullable` |
| `modelNo` | `varchar(64) nullable` |
| `tagCodes` | `text nullable` |
| `seriesId` | `uuid nullable` |
| `enabled` | `boolean nullable` |

**`IPS/bom/BomScheme`（+2）**：`bomNo` varchar(64)、`rootMaterialId` uuid

**`IPS/bom/BomSchemeNode`（+6）**：`nodeKind` varchar(16)、`refBomSchemeId` uuid、`refBomNodeId` uuid、`unit` varchar(16)、`sortOrder` int、`sourceManufacturer` varchar(128)

**`IPS/production/BomInstanceNode`（+4）**：`occurrencePath` varchar(256)、`refSchemeId` uuid、`depth` int、`unit` varchar(16)

**`IPS/process/ProcessOperationMaterial`（+1）**：`unit` varchar(16)

> 新增字段一律 `nullable`（EADAF 写入不校验必填，必填性由 BFF 保证），避免存量数据迁移期报错。

### 9.2 新增实体（3 个）

| 实体 code | 字段 |
|-----------|------|
| `IPS/master/MaterialTag` | `tagCode`、`tagName`、`tagGroup`、`exclusive`、`color`、`sortOrder`、`enabled` + 基类（`bizNo/name/remark/created_at/updated_at`） |
| `IPS/master/MaterialSeries` | `seriesCode`、`seriesName`、`baseNo`、`category`、`enabled` + 基类 |
| `IPS/master/MaterialSubstitution` | `substitutionNo`、`fromMaterialId`、`toMaterialId`、`relationType`、`scopeModel`、`scopeBatch`、`effectiveFrom`、`effectiveTo`、`approvalNo`、`enabled` + 基类 |

每个新实体需要 4 个数据 API 服务（`Find/Create/Update/Delete`）。本机既有做法：**克隆 `ScrapRecord` 的服务**生成（见 [`部署与联调手册.md`](部署与联调手册.md) §10.1）。

### 9.3 操作步骤（按序，不可跳）

1. **建模**：EADAF 管理台（`:29527`）新建 3 个实体 + 为 5 个既有实体加字段；
2. **物化**：`POST /api/v1/business-data/materialization/execute`（`targetSchema=bizdata_mat`，本地 PG 连接）；
3. **改服务脚本**：把受影响的 `Find/Create/Update` 服务 `definition_script` 改为动态 SQL（`Find=SELECT * …`），同步 `parameters_schema`，否则**新字段写不进也读不出**；
4. **重启 EADAF 后端**（nodemon；`touch backend/src` 任一文件），否则字段缓存不刷新；
5. **迁移数据**：`IPS/backend` 下 `pnpm exec tsx src/scripts/migrate-material-bom-model.ts`（默认 dry-run，`--apply` 执行）；
6. **同步契约**：重新拉 `docs/apis.json` → `pnpm --filter @ips/backend run schema:meta` 生成 `schemaMeta.ts` → 更新 `demo-fields.ts`；
7. **同步类型**：`packages/shared/src/ips/{types,enums,routes}.ts` 与 `IPS/docs/{entities,enums}.ts`；
8. **种子与校验**：`pnpm --filter @ips/backend run seed:demo` + `demo:verify`。

### 9.4 迁移脚本 `migrate-material-bom-model.ts`

| 步骤 | 内容 | 幂等 |
|------|------|------|
| M1 | 写入 16 个标签字典（附录 A） | 按 `tagCode` 存在则跳过 |
| M2 | `Material` 回填 `tagCodes`（旧 `nodeType` → 标签，见附录 C） | 已有 `tagCodes` 不覆盖 |
| M3 | `Material` 回填 `unit='件'`、`enabled=true` | 仅空值 |
| M4 | `Material` 按旧值回填 `nodeType`（不变），并校验标签与旧值一致 | — |
| M5 | `BomScheme` 回填 `rootMaterialId`（根节点物料）、`bomNo`（`BOM-{机型}-{主体短码}-{序号}`） | 已有值跳过 |
| M6 | `BomSchemeNode` 回填 `nodeKind`（有子节点→`ASSEMBLY`，否则 `PART`）、`unit`（取物料）、`sortOrder`（按创建序）、`bizNo`（项号） | 已有值跳过 |
| M7 | 历史已执行：`isCollaboration=true` 6 条归档后清零；字段已于 2026-11-23 删除（脚本仅打印跳过） | 幂等 |
| M8 | 输出汇总（新增/跳过/失败计数） | — |

### 9.5 演示数据改造

- 新增部件方案 `BOM-STRUT-A320-001`（主支柱筒体总成，根 = `MAT-LG-STRUT`，子件 = 外筒/内筒/密封圈）；
- 把 `A320 主起落架 BOM` 里的「主支柱筒体总成」节点改为 `REF` → 演示「部件被复用」；
- 第二个引用方：新增部件方案 `BOM-ACTUATOR-A320-001`（收放作动筒组件，根为新物料 `MAT-LG-ACTUATOR`），被 `A320 主起落架 BOM` 与 `A320 前起落架 BOM` **同时引用**，演示「一处维护、两处复用」（标注 `demo-only`，物料为演示件）；
- 新增物料族 `SER-TK-SEAL` + 两个型号物料 + `EQUIVALENT` 替代关系，演示版本互换；
- `verify-demo.ts` 增加断言：① 每个 `REF` 目标非叶且方案已发布；② 引用图无环、深度 ≤6；③ 每物料恰有一个 `ROLE` 标签；④ 每节点 `unit` 非空；⑤ 展开后明细项数 = 手工统计值。

### 9.6 风险与回滚

| 风险 | 影响 | 缓解 |
|------|------|------|
| 新字段加完但服务脚本未改 | 页面读不到/写不进（静默失败） | 9.3 第 3 步列为硬门禁；迁移后用 `GET /materials/:id` 抽查 5 个新字段 |
| EADAF 重启窗口 | 演示/联调中断约 1 分钟 | 选非演示时段；脚本全程幂等可重跑 |
| 存量数据非法（孤儿节点、非法枚举） | 迁移中断 | M 系列逐条 try/catch，汇总失败清单，不阻塞其余项 |
| 标签编码手滑 | 属性丢失 | 字典校验 + 迁移后 `verify` 断言 ROLE 标签数 |
| 引用成环 | 展开死循环 | 保存/发布双校验 + 展开时深度上限（6）硬熔断 |

---

## 10. 实施计划

### 10.1 分阶段

| 阶段 | 内容 | 交付 | 粗估 |
|------|------|------|------|
| **P0 建模与地基** | 3 新实体 + 5 实体扩字段 + 服务脚本/物化/重启；`schemaMeta`/`apis.json`/`demo-fields`/shared 类型同步；迁移脚本 M1~M8 | 数据模型可用，旧页面不回归 | 2.5 d |
| **P1 物料主数据** | `/materials`、`/materials/:id`、`/material-tags`、`/material-series`、`/material-substitutions` 五组接口 + 3 个页面 + `MaterialPicker`/`TagSelect` | 物料可管、可搜、可标、可替代 | 4 d |
| **P2 BOM 结构** | `nodeKind/REF` 模型与校验、`/bom-schemes/:id/{tree,flat,validate,impact,refs/refresh}`、BOM 编辑页重做（树+属性+明细+校验面板）、方案列表增强 | 部件可复用、树可读可维护 | 5.5 d |
| **P3 下游贯通** | 工序挂载改造（去协作性、类型徽标、BOM 位置）、投产实例化展开、分拣引导改展开树、BOP 克隆校验改展开集、大件/协作判定改标签 | 全链路一致 | 3 d |
| **P4 收口** | 演示数据改造、`demo:verify` 断言、文档同步（v0.6/数据结构/部署手册/问题清单）、回归 | 可演示、可交付 | 1.5 d |

合计约 **16.5 人日**（单人；可按 P1/P2 并行压缩到 ~12 d）。

### 10.2 每阶段验收标准

| 阶段 | 验收 |
|------|------|
| P0 | `GET /materials` 能返回 `industryCode/manufacturer/unit/spec/modelNo/tagCodes/seriesId/enabled`；旧 BOM 页仍可加载 |
| P1 | 新建「大型且协作」物料成功（两个标签并存，派生 `nodeType=PART_LARGE`）；按标签 + 关键字筛选命中正确；替代关系支持双向等效展示；删除被引用的标签被拒 |
| P2 | 在页面 3 分钟内搭出一棵含「零件 + 部件 + 引用部件」的树；保存/发布通过；引用成环被拒；明细清单总用量与手工计算一致；导出 CSV 正确 |
| P3 | 工序挂载能选部件且无协作性列；投产令号生成的 `BomInstanceNode` 含引用展开子件与 `occurrencePath`；分拣引导能列出 REF 子件 |
| P4 | `demo:verify` 全绿；文档与实现一致；回归 4 包 `tsc --noEmit` 通过 |

### 10.3 任务清单（可直接拆 issue）

```
P0-1  EADAF 新建 MaterialTag / MaterialSeries / MaterialSubstitution + 4×3 服务
P0-2  EADAF 扩字段 5 实体；改服务动态 SQL；物化；重启
P0-3  shared types/enums/routes + IPS docs entities/enums 同步
P0-4  apis.json 快照 → schemaMeta 重生成 → demo-fields 更新
P0-5  migrate-material-bom-model.ts（M1~M8）+ 干跑/执行
P1-1  material.routes.ts（materials/tags/series/substitutions）
P1-2  物料列表页 + 详情页（5 tabs）+ 标签字典页
P1-3  MaterialPicker / TagSelect / TagBadges
P1-4  inventory.ts 大件判定改标签优先
P2-1  bom 树读写接口重构（tree/flat/validate/impact/refresh）
P2-2  引用校验器（R1~R12）+ expandScheme
P2-3  BOM 编辑页重做（BomTree/BomFlatTable/IssuePanel）
P2-4  BOM 列表页增强（bomNo/主体/被引用）
P2-5  refs/refresh 差异确认
P3-1  工序详情物料挂载改造
P3-2  投产 BomInstanceNode 展开
P3-3  分拣引导改展开树
P3-4  BOP 克隆校验改展开集
P4-1  seed-demo / verify-demo 改造
P4-2  文档同步 4 处
P4-3  全量回归（4 包 tsc + demo:verify + 手工用例附录 D）
```

---

## 11. 待确认决策

| # | 决策 | 推荐 | 备选 | 影响 |
|---|------|------|------|------|
| D1 | 标签存储 | **字典 + `Material.tagCodes` 编码串** | 物料-标签关联表 | 关联表查询需 N+1，且筛选仍在 BFF；编码串与仓库现有 JSON/文本约定一致 |
| D2 | 部件复用方式 | **`REF` 引用其它方案的非叶节点** | 每个部件独立建方案（部件库） | 后者流程更重但可控性更强；本方案保留「提升为部件方案」演进 |
| D3 | 生产单位归属 | **物料主数据 + 节点可选覆盖** | 只放物料 / 只放节点 | 放节点会在多方案间产生分歧 |
| D4 | 零件是否可直接挂主体根下 | **允许 + 提示**（修 IPS-081） | 继续禁止（需改造既有数据） | 现有 4 个零件节点挂在主体根下（MLG 3 + B737NG 1）；禁止等于逼用户改数据 |
| D5 | 工序挂载是否强制在 BOM 内 | **提示不阻断**（`NOT_IN_BOM`） | 发布时阻断 | 阻断会挡住辅料/临时件 |
| D6 | `MaterialSeries` 是否本期做 | **本期做**（P1，轻量） | 只用替代关系、不做族 | 不做族时「同名多型号」在列表里并列，检索体验差 |

---

## 附录 A：初始标签字典

| tagCode | tagName | tagGroup | exclusive | 说明 |
|---------|---------|----------|-----------|------|
| `ROLE_ROOT` | 维修主体 | ROLE | 是 | 起落架/独立修理大部件 |
| `ROLE_ASSEMBLY` | 部件 | ROLE | 是 | 有子件、可被引用 |
| `ROLE_PART` | 零件 | ROLE | 是 | 叶子件 |
| `SIZE_LARGE` | 大型零件 | SIZE | 是 | 大件（货位 D-04 / 大件检测站） |
| `SIZE_SMALL` | 小型零件 | SIZE | 是 | 小件（货位 D-05） |
| `SRC_COLLAB` | 协作件（委外） | SOURCE | 是 | 由协作单位加工 |
| `SRC_SELF` | 自制件 | SOURCE | 是 | 厂内加工 |
| `SRC_PURCHASE` | 外购件 | SOURCE | 是 | 直接采购 |
| `CRIT_KEY` | 关键件 | CRITICALITY | 否 | 关键特性件 |
| `CRIT_SAFETY` | 安全件 | CRITICALITY | 否 | 影响飞行安全 |
| `TIER_L1` | 一级零件 | OTHER | 否 | 直接挂在主体/部件下的零件 |
| `STD_PART` | 标准件 | OTHER | 否 | 国标/行标件 |
| `CONSUMABLE` | 消耗件 | OTHER | 否 | 一次性使用 |
| `ROTABLE` | 周转件 | OTHER | 否 | 可重复使用 |
| `HG_LIMITED` | 有限寿命件 | OTHER | 否 | 有寿命限制（**预留**，现场确认后启用） |
| `OUTSOURCE_REPAIR` | 委外修理件 | OTHER | 否 | 修理外协（**预留**，现场确认后启用） |

> 共 16 项：14 项 P0 写入 + 2 项预留（`HG_LIMITED`、`OUTSOURCE_REPAIR`）。「是否标准件」放在 `OTHER` 而非 `SOURCE`，因为它与「自制/外购/协作」是两个维度，放同一互斥组会互相打架。

## 附录 B：既有实体字段总表（新增/变更）

> 新增实体（`MaterialTag` / `MaterialSeries` / `MaterialSubstitution`）的字段见 §5.3 ~ §5.5 与 §9.2，不在此重复。

| 实体 | 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|------|
| Material | industryCode | varchar(64) | — | 行业统一编码 |
| Material | manufacturer | varchar(128) | — | 生产单位 |
| Material | unit | varchar(16) | — | 计量单位 |
| Material | spec | varchar(128) | — | 规格 |
| Material | modelNo | varchar(64) | — | 型号/图号 |
| Material | tagCodes | text | — | 标签编码串 |
| Material | seriesId | uuid | — | 物料族 |
| Material | enabled | boolean | — | 启停 |
| BomScheme | bomNo | varchar(64) | ✅ | 方案编码 |
| BomScheme | rootMaterialId | uuid | ✅ | 适用主体物料 |
| BomSchemeNode | nodeKind | varchar(16) | ✅ | PART/ASSEMBLY/REF |
| BomSchemeNode | refBomSchemeId | uuid | — | 引用方案 |
| BomSchemeNode | refBomNodeId | uuid | — | 引用节点 |
| BomSchemeNode | unit | varchar(16) | — | 用量单位 |
| BomSchemeNode | sortOrder | int | — | 同级排序 |
| BomSchemeNode | sourceManufacturer | varchar(128) | — | 生产单位覆盖 |
| BomInstanceNode | occurrencePath | varchar(256) | — | 出现路径 |
| BomInstanceNode | refSchemeId | uuid | — | 来源方案 |
| BomInstanceNode | depth | int | — | 展开深度 |
| BomInstanceNode | unit | varchar(16) | — | 单位 |
| ProcessOperationMaterial | unit | varchar(16) | — | 单位 |

## 附录 C：旧值 → 新值映射

| 旧 `nodeType` | 新 `tagCodes` | 派生写回 `nodeType` |
|---------------|---------------|---------------------|
| `LANDING_GEAR` | `ROLE_ROOT` | `LANDING_GEAR` |
| `MAJOR_ASSEMBLY` | `ROLE_ASSEMBLY` | `MAJOR_ASSEMBLY` |
| `PRIMARY_PART` | `ROLE_PART,TIER_L1` | `PRIMARY_PART` |
| `PART_LARGE` | `ROLE_PART,SIZE_LARGE` | `PART_LARGE` |
| `PART_SMALL` | `ROLE_PART,SIZE_SMALL` | `PART_SMALL` |
| `COLLABORATION` | `ROLE_PART,SRC_COLLAB` | 保留原值（不猜测尺寸） |

| 旧字段 | 新承载 |
|--------|--------|
| `ProcessOperationMaterial.isCollaboration=true` | 物料的 `SRC_COLLAB` 标签（迁移时已补写；原字段已删除） |
| `Material.binCode` 由 `nodeType` 决定 | 标签优先，`nodeType` 兜底（保持 D-01~D-06 映射） |
| `BomSchemeNode.name` | 保留（快照），展示优先取物料 `name` |

## 附录 D：验收用例

| # | 用例 | 期望 |
|---|------|------|
| D1 | 新建物料「电镀协作件」勾选 `ROLE_PART` + `SIZE_LARGE` + `SRC_COLLAB` | 保存成功；列表显示 3 个标签；派生 `nodeType=PART_LARGE`；线边库判定为大件且为协作件 |
| D2 | 物料列表按标签「协作件」+ 关键字「镀」筛选 | 仅返回命中项；分页/总数正确 |
| D3 | 同一物料编码再次创建 | 400 并提示重复 |
| D4 | 建立 `TK-2021-A1 ⇄ TK-2024-A1` 等效关系后在详情查看 | 展示一条「等效互换（双向）」；从任一侧查询都能看到 |
| D5 | 建立 A⇄B、B⇄C 后尝试 C⇄A（等效） | 400 并提示闭环 |
| D6 | BOM 树加「零件」节点 | 标题显示 `编码 名称 ×用量 单位`，不出现 UUID |
| D7 | 引用 BOM-STRUT-A320 v1 的根部件节点 | 保存成功；树显示 `↗` 与被引用方案名；明细展开出子件 |
| D8 | 引用一个叶子节点 / 未发布方案的节点 | 400 并给出 `REF_TARGET_INVALID` / `REF_TARGET_NOT_PUBLISHED` |
| D9 | A 引用 B、B 引用 A | 保存被拒 `REF_CYCLE` |
| D10 | 在含「零件挂根下」的方案上点保存 | 保存成功，校验面板给出提示（IPS-081 已修） |
| D11 | 已发布方案点编辑 | 只读；「升版后编辑」可用 |
| D12 | 工序挂载选部件 | 可保存；列表显示「部件」徽标；无协作件列 |
| D13 | 投产令号后查 `BomInstanceNode` | 含引用展开子件、`occurrencePath`、累乘 `quantity` |
| D14 | 分拣引导按 BOM 生成槽位（分类节点为 REF 部件） | 子件完整（含被引用方案子件） |
| D15 | 物料被 3 个 BOM 引用时点「停用」 | 提示被引用但允许停用；新 BOM 选择器不再出现 |

## 附录 E：需同步的现有文档

| 文档 | 同步内容 |
|------|----------|
| [`故检修理线系统技术方案v0.6-IPS实现版.md`](故检修理线系统技术方案v0.6-IPS实现版.md) | §4.2 实体总览（14 域 51 实体 → 14 域 54 实体）、§4.3 关系图、§5.2 页面表（BOM 编辑、物料主数据）、§11 实现差距 |
| [`EADAF数据结构设计-IPS.md`](EADAF数据结构设计-IPS.md) | 第 1 节 routePath 清单 + 新实体/字段 |
| [`部署与联调手册.md`](部署与联调手册.md) | §10.1 新增字段表（追加本方案）、新增迁移脚本命令、服务脚本改造提醒 |
| [`IPS-问题与风险清单.md`](IPS-问题与风险清单.md) | IPS-080~086 按用户决定**不登记**台账（缺陷与修复记录见本文档 §3 与 §12） |
| [`docs/README.md`](README.md) | 「方案与基线」表增加本文档；实现后状态改为 ✅ |
| `IPS/docs/entities.ts` / `enums.ts` | 新增实体与字段（spec 侧同步） |
| `IPS/docs/工艺管理模块 页面与功能描述.md` | §1.2 BOM 结构编辑（节点类型/标签/引用/明细）、§2.2 附属挂载·物料（去掉协作性） |

## 12. 实施记录（2026-11-23）

### 12.1 落地清单

| 层 | 产物 |
|----|------|
| EADAF 模型 | 新实体 `MaterialTag`（16 条字典）/`MaterialSeries`/`MaterialSubstitution`；`Material`+8、`BomScheme`+2、`BomSchemeNode`+6、`BomInstanceNode`+4、`ProcessOperationMaterial`+1 字段；每个新实体 4 个数据 API 服务（共 12 个，已发布） |
| 建模脚本 | `IPS/backend/src/scripts/provision-material-bom-model.ts`（幂等，默认 dry-run；`--apply` 建实体/字段/服务 + 物化）；新增 `fields:meta` 生成 `demo-fields.ts` |
| 迁移脚本 | `IPS/backend/src/scripts/migrate-material-bom-model.ts`（M1~M8，已执行：16 标签、19 物料回填 tagCodes、3 方案 bomNo/root、20 节点 nodeKind/项号/单位、6 条工序物料协作性归档后清零） |
| BFF | 新路由 `routes/material.routes.ts`（物料/标签/族/替代 + 引用统计）；`lib/materialTags.ts`（标签常量/派生/校验）、`lib/materialService.ts`（字典缓存/被引用索引/DTO/写入规范化）、`lib/bomTree.ts`（树解析/校验 R1~R12/展开/项号/环检测）；`craft.routes.ts` BOM 段重写（tree/flat/validate/impact/refs/refresh/promote-node）；`op.routes.ts` 投产按展开表冻结实例；`sorting-guide.routes.ts` 改用展开树；BOP 克隆校验改用展开集 |
| 前端 | 新页面 `/master/materials`（列表）、`/master/materials/:id`（5 tabs）、`/master/material-tags`（字典）；组件 `MaterialPicker`/`TagSelect`/`TagBadges`/`MaterialEditDrawer`；BOM 编辑页重做（工具条 + 树 + 属性 + 明细清单 + 校验抽屉 + 引用选择器 + 批量粘贴）；BOM 列表增方案编码/主体/引用关系弹窗；工序详情物料挂载改造 |
| 演示数据 | 5 个 BOM 方案（含部件方案 `BOM-A320-STRUT-001` 被 2 个方案引用）、24 节点（2 个 REF）、21 物料（含版本族 TK-2021/2024）、16 标签、1 族、1 替代关系 |
| 校验 | `verify-demo.ts` 新增 `[物料与 BOM 模型]` 14 项断言（角色标签唯一、标签在字典、节点单位/nodeKind、方案编码唯一、主体有效、REF 非叶、REF 已发布、无环、深度≤6、展开含引用子件、实例含出现路径、工序无协作性、存在等效关系） |

### 12.2 实施中的偏差（与草案不同处）

| # | 偏差 | 原因 | 处理 |
|---|------|------|------|
| 1 | `ProcessOperationMaterial.isCollaboration` **已整体删除**（实体字段 + 物理列 + 服务接口） | 初次实施时被「参数校验」拦下，误判为实体 `nullable:false` 且平台无法改模型。**复核后定位为服务级 `requestParameterInterface` 陈旧**（平台对带接口的服务以接口为准重建 zod）；另有物理列 `NOT NULL` 无默认值的问题 | ① 新增 `sync-service-interfaces.ts` 并按实体字段重建全部 IPS 服务的 Create/Update 接口；② 物理列先 `SET DEFAULT false` + `DROP NOT NULL` 过渡，确认无兼容写后**直接 `DROP COLUMN`**；③ 从 seed/BFF/类型/spec/契约快照全部移除该字段。详见 §12.4 |
| 2 | 新增 `POST /bom-schemes/:id/promote-node` | 草案标为阶段 3 可选，实现成本低且让「引用部件」有演进出口 | 已实现：把子树提升为独立方案，原节点自动改 REF |
| 3 | `BOM-A320-MLG-REV-001` 演示方案 | 需要第二个引用方证明「一处维护、两处复用」 | 已加入演示数据（DRAFT） |
| 4 | 节点 `refSchemeId` 在实例中记录所有节点的来源方案 | 便于追溯，而非只标 REF | 语义为「定义所属方案」，非 REF 行为本方案 |
| 5 | 平台建模后需重启 EADAF 后端 | 实体字段缓存不刷新（与部署手册 §10 一致） | 已在脚本与文档中提示 |
| 6 | 顺带修复 `POST /process-operations` 缺 `category`、BOP 创建/克隆/节点复制传 `null` | 服务接口同步后，`NOT NULL 且无默认值` 字段变为必填（原先被宽松接口掩盖）；null 也被网关拒绝 | BFF 显式补 `category: 'ROUTINE'`；BOP 相关写入统一走 `omitNullish` |

### 12.3 回归结果

- `@ips/backend` / `@ips/frontend` / `@fmms/web-bff` / `@fmms/web` / `@fmms/shared` typecheck 通过；
- `seed:demo` 重建成功（工位 11 / 物料 21 / 标签 16 / BOM 5 方案 24 节点 / 令号 3 / 工卡 46 …）；
- `demo:verify` **PASS**（含新增 14 项物料/BOM 断言）；
- 接口实测：BOM 树（含 REF 只读子件）/ 明细展开（13 行，4 行引用）/ 校验（仅 PART_UNDER_ROOT 提示）/ 影响面 / 物料标签筛选 / 替代关系 / 物料按型号搜索 / 分拣引导分类含引用子件 / 工序物料 BOM 位置匹配 / 投产生成展开实例（13 节点，含 `occurrencePath`、累乘数量）；
- 服务接口同步后全量复查：**165 个 IPS 数据 API 服务的 `requestParameterInterface` 与实体字段语义一致（0 差异）**；`POST /process-operations` + 保存结构（含物料挂载、不带 `isCollaboration`）实测通过。

### 12.4 校验分层与服务接口同步（对「schema 校验升级」的澄清）

EADAF 上有三层与写入相关的约束，此前只对齐了其中两层，因此出现「模型改了、校验还是旧的」：

| 层 | 载体 | 谁在维护 | 本轮状态 |
|----|------|----------|----------|
| 实体模型 | `PUT /business-data/entities/:id/fields` + 物化 | `provision-material-bom-model.ts` | ✅ 新字段/可空性已生效 |
| **服务参数接口** | 每个服务的 `requestParameterInterface`（平台用 `mergeInterfaceIntoZod` 以它为准重建 zod） | 新增 `sync-service-interfaces.ts` | ✅ 165 个服务全部对齐（此前 8 个实体 10 个服务缺新字段） |
| BFF 写入校验 | `schemaMeta.ts`（由 `docs/apis.json` 生成） | `pnpm --filter @ips/backend run schema:meta` | ✅ 已重生成（55 实体） |

要点（已写入部署手册 §10.1）：

1. **PATCH 服务会把状态置回 `draft`，必须紧跟 publish**，否则调用方 403「API 服务未发布」；
2. 接口重建规则：`nullable=false` 且**无库默认值** → 必填；可空或带默认值 → 可选；`created_at/updated_at` 不进接口；枚举字段保留 `getADBEnumByCode` 别名；
3. 物化只 `CREATE TABLE`/`ADD COLUMN`，**不 ALTER / 不删列**；历史 `NOT NULL` 列需一次性 DDL（先 `SET DEFAULT` + `DROP NOT NULL` 过渡），**下线字段**则需 `ALTER TABLE ... DROP COLUMN IF EXISTS ...`（本轮已对 `ProcessOperationMaterial.isCollaboration` 执行，随后重建接口清掉字段）；
4. **IPS 应用令牌可以直接调用** `/business-data/entities`、`/materialization/execute`、`/admin/api-services`（读/写/发布都实测通过），**不需要平台用户令牌**；只有登录验证码（`LOGIN_VERIFY_ENABLED=true`）会挡住 admin 密码登录，与建模权限无关。`provision` 脚本已改为优先用应用令牌。
