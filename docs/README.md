# 故检修理线系统文档

航空 MRO 故检修理线执行层系统（IPS 管控端 + 工位客户端 + EADAF 数据底座）。

> **文档根目录只保留“现行、会被引用”的文档**；过期方案、阶段性清单、导出工作目录统一归档到 [`bak/`](bak/README.md)。

## 1. 现行文档

### 方案与基线

| 文档 | 说明 | 状态 |
|------|------|------|
| [故检修理线系统技术方案v0.6-IPS实现版.md](故检修理线系统技术方案v0.6-IPS实现版.md) | **现行技术方案**。按 IPS + 工位端 + EADAF 的实际实现重写：架构、数据模型（14 域/51 实体）、接口、关键机制、部署、demo 数据设计、实现差距 | ✅ 2026-11-21 |
| [故检修理线系统技术方案v0.5.md](故检修理线系统技术方案v0.5.md) | **需求基线**。PCS 视角的原始需求；本项目 IPS 承担其中 PCS 的生产组织职责 | 📌 基线，不再改 |
| [BOM与物料主数据重构方案.md](BOM与物料主数据重构方案.md) | **已实施方案**。物料主数据（标签化/版本族/替代关系）+ BOM 结构（零件/部件/部件引用）+ 工序挂载调整；含现状缺陷 IPS-080~086、接口、迁移、实施记录与回归结果 | ✅ 2026-11-23 |
| [IPS-问题与风险清单.md](IPS-问题与风险清单.md) | **缺陷台账**。源码走查 + EADAF 实测发现的问题（P0/P1/P2），含证据、影响与修复建议 | 🔧 持续更新 |

### 数据与架构

| 文档 | 说明 |
|------|------|
| [EADAF数据结构设计-IPS.md](EADAF数据结构设计-IPS.md) | 现行 IPS 实体、调用约定与 routePath 对照（第 1、2 节）；`fmms` 旧草案已拆出归档 |
| [apis.json](apis.json) | EADAF `IPS` 应用已发布 API 快照（2026-12-14，292 个 path / 220 个数据端点，OpenAPI 3.0.3，压缩存储）。契约有变时重新从 `/api/v1/applications-public/IPS/apis.json` 拉取 |
| [工位客户端架构说明.md](工位客户端架构说明.md) | Electron 工位客户端：双屏、配置、采集转发、与 BFF/EADAF 的数据流 |
| [部署与联调手册.md](部署与联调手册.md) | 本地启动顺序、端口、EADAF/SSO/measurement-exe 联调、demo 数据与验收清单 |
| [IPS-PCS到完工全流程模拟测试报告.md](IPS-PCS到完工全流程模拟测试报告.md) | 2026-12-14 全流程模拟（PCS 同步工厂令号 → 投产 → 排产派工 → OPWeb 接受/检验/提交 → 完工）：脚本、结果、已修复缺陷与待办问题；**§8 修复后复测、§9 二次修复、§10 单台计划 WBS 修复、§11 组织/角色与后续项修复** |
| [IPS-工艺BOM维修方案全流程模拟测试报告.md](IPS-工艺BOM维修方案全流程模拟测试报告.md) | 2026-12-14 工艺链路补测（物料 → BOM → 工序/工步/检验项 → 维修方案 → 投产 → 完工）：负向校验、BOM/BOP 实例核对、编号冲突 P0 与工艺侧问题；**§8 修复后复测与版本/引用/标签补测、§9 二次修复、§10 WBS 修复后的工艺链路复测** |
| [测量适配程序联调.md](测量适配程序联调.md) | 「去测量」下发 → measurement-exe 采集 → 回调写 IPS 的完整链路、回调地址推导、设备/参数映射、演示工卡、设备台账与冒烟脚本 | ✅ 2026-11-23 按代码复核 |

### 业务与设备

| 文档 | 说明 |
|------|------|
| [分拣工位-分拣示意图与行迹盘操作说明.md](分拣工位-分拣示意图与行迹盘操作说明.md) | 分拣示意图（形迹盘）制作 → 上传 → 绑定 → 发布 → 工位端操作的全流程 |
| [异常呼叫.md](异常呼叫.md) | 呼叫类型、呼叫流水、工位端喇叭与通知接收端现状 |
| [PCS上报触发说明.md](PCS上报触发说明.md) | PCS 上报触发点与 BFF 主动推送实现（`pcsReporter.ts`、回调配置、事件载荷）；协议字段待 PCS 侧最终联调 |
| [标准测量参数.md](标准测量参数.md) | 设备能测哪些参数（编码/类型/单位/取值形态）、发起与回调口径、版本与兼容；5 类已实现设备 13 项 + 千分尺 3 项预留 | ✅ 2026-11-23 按实现复核 |
| [面向IPS的设备测量接口.md](面向IPS的设备测量接口.md) | 测量设备 ↔ IPS 的接口定义（采集管道/检验记录） |
| [弱业务测量设备对接方案.md](弱业务测量设备对接方案.md) | 多类型测量设备通用适配 API 设计（逻辑设备、Mapping、异步任务） |
| [Electron 兼容 Windows7 开发完整注意事项.md](Electron%20兼容%20Windows7%20开发完整注意事项.md) | Win7 兼容版客户端（Electron 22 / Chromium 109）开发约束 |

### 资源

| 路径 | 说明 |
|------|------|
| [assets/](assets) | 文档引用的图片（分拣示意图示例等） |

## 2. 归档

[`bak/`](bak/README.md) 保存历史版本、阶段性清单与导出中间产物，**不再维护、不要作为实现依据**。当前包含：

- 技术方案 v0.4（md）、v0.5（docx）
- 项目验收明细 v0.2（docx）
- 旧实体草案、旧功能清单、旧工位客户端 v0.5 差距清单
- 旧接口契约、WBS 参考、SSO 系列说明、旧 API 快照
- `plans/`（admin 接入 EADAF、第一阶段实施计划）
- `*_mdscape/`（md → docx 导出工作目录与 mermaid 图片缓存）

## 3. 项目结构与端口

```
SDWX/
├── IPS/
│   ├── backend/            # IPS BFF :6081（无数据库，数据在 EADAF）
│   ├── frontend/           # IPS 管理端 :6082
│   └── packages/shared/    # @fmms/shared（含 ./ips 子路径，原 @ips/shared）
├── web/
│   ├── backend/            # 工位 BFF :5180
│   └── frontend/           # /OPWeb 主副屏 :5181
├── packages/shared/        # @fmms/shared（工位端契约）
├── app-workstation-client/ # Electron 工位客户端（主副屏壳）
├── app-notification-reciver/ # 通知接收客户端
├── measurement-exe/        # 测量采集服务
└── docs/                   # 本文档目录
```

- EADAF：API `http://localhost:29526`，管理台 `http://localhost:29527`
- 应用：`IPS`（`…0005`，排产/管控）、`FMMS`（`…0006`，工位登录与采集回调；数据范围含 `IPS` 域）

## 4. 快速开始

```powershell
# IPS 管理端
cd D:\DEV\SDWX\IPS
pnpm install
pnpm --filter @ips/backend dev     # :6081
pnpm --filter @ips/frontend dev    # :6082

# 工位端
cd D:\DEV\SDWX
pnpm install
pnpm --filter @fmms/web-bff dev    # :5180
pnpm --filter @fmms/web dev        # :5181

# Demo 数据（重建 + 校验）
pnpm --filter @ips/backend run seed:demo
pnpm --filter @ips/backend run demo:verify

# 排产甘特演示令号（当天起 7 天、12 张工卡；seed:demo 之后可重跑）
pnpm --filter @ips/backend run seed:gantt -- --apply

# 质量回归（修复/补测；详见《部署与联调手册》§11）
pnpm --filter @ips/backend run qa:regression        # 38 项：编号/预检/排产 DAG+窗口/工位端校验/齐套/零件/完工/专机工位/PCS 回调 Mock/WBS 五层+调整/工时/顺延/CRUD 保护/非例行 1.09/工作历+产能（约 65s，自动清理测试令号）
pnpm --filter @ips/backend run qa:craft-regression  # 37 项：BOM REF/impact/refresh/promote/版本与种类口径、BOP/工序版本与引用校验、标签/族/替代（约 40s，自动清理测试对象）
pnpm --filter @ips/backend run wbs:backfill         # WBS 五层补齐/计划漂移修复/状态重算（默认 dry-run；--apply 写入；幂等）
pnpm --filter @ips/backend run demo:verify          # 演示数据一致性（含 WBS 单根/五层/TASK=卡状态/令号收口/计划对齐）
pnpm --filter @ips/backend run org:setup -- --apply # 故检修理线组织/8 角色/19 权限/12 演示账号初始化（幂等；--no-users 只建组织/角色/权限）
pnpm --filter @ips/backend run org:verify           # 组织/角色/权限/演示账号/SSO/WBS 写权限校验
```

## 5. 文档维护约定

1. **根目录只放现行文档**：被代码/方案/部署引用、且内容与当前实现一致的文档。
2. **过期即归档**：被新版本替代、阶段性清单、导出中间产物，移到 `bak/` 并在 [`bak/README.md`](bak/README.md) 登记；不要留在根目录。
3. **改实现同步改文档**：涉及以下内容时必须更新对应文档——
   - EADAF 实体/字段/枚举 → `EADAF数据结构设计-IPS.md` 第 1 节 + `apis.json` 快照
   - BFF 路由/契约 → `故检修理线系统技术方案v0.6-IPS实现版.md` §6
   - 部署/端口/环境变量 → `部署与联调手册.md`
   - 已确认缺陷/差距 → `IPS-问题与风险清单.md`
4. **文档内引用**：使用相对路径 Markdown 链接；归档文档之间的引用保持不变，现行文档不要引用 `bak/`。
5. **协作约定**：仓库根 [`AGENTS.md`](../AGENTS.md) 记录「用 IPS 应用令牌调 EADAF 内置 API」的方法、平台约束（三层写入校验、Find 限制、null/DDL）与提交前自检清单。
