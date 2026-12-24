# `docs/UI_V2` — 个人运维助手 V2 全量 34 张索引视觉与交互设计图集（`00–34`）

本目录存放基于 **「四层解耦（能力提供 × 主助手协调 × 执行 Worker / 受控 Subagent × 运行时安全管控）+ 统一资源模型（UModel）+ 四大 UI Shell 模块化（`TaskDetailShell` / `A2UI Card Shell` / `EntityDetailShell` / `SettingsPageShell`）+ 在线热备份 `.tar.gz` 一键导入/导出 + `MatrixHeatmapView` & `RawLogViewer` 共享组件」** 全量重构并按相关性重排的 **34 张正式索引 SVG 设计原型（不含未登记扩展图 `30`；零 `TMP-*` 临时图）**。

> **100% 三方强一致声明**：本目录与 [《个人运维助手-V2架构与交互重构设计.md》](../个人运维助手-V2架构与交互重构设计.md)、[《V2补丁1》](../个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md)、[《V2补丁2》](../个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md)、[《V2补丁3》](../个人运维助手-V2补丁3-双模定时任务、本地加密凭据库与台账层级认证设计Patch.md) 及前后端代码（`packages/plugin-ops-ui/`、`packages/plugin-ops-store/`、`packages/plugin-cluskit-ops/`）保持严格一致；旧目录 [`docs/UI`](../UI/README.md) 仅保留 V1 历史归档。

---

## 1. 核心架构、DSH 原生复用铁律与制图规范（S1–S7）

1. **严守 DSH 宿主边界**：
   - 不改 DSH 左侧栏、右侧栏 `38px` 框架顶栏、设置弹窗宿主左菜单；插件仅注册 Tab 标题、右侧栏内容区与「Cluskit 运维」设置右侧插件内容区（自原生 `SegmentedTabs` 起）。
   - 保留原生 `对话 | 轨迹` 顶栏 + 右上角灵动岛 `SessionPanelToggle`（「任务 N」胶囊），彻底移除 Composer 上方冗余 `TodoPanel`。
   - Worker / Subagent 实时投影 100% 复用 `ui-subagent/sidebar-chat` + `SubagentHeaderLineage` + `SubagentReadOnlyComposer`。
2. **强制制图与交互规范 S1–S7**：
   - **S1 · 底排按钮统一靠右**：所有卡片/弹窗底部操作条主次按钮一律靠右对齐（左侧仅放统计/摘要/状态提示）。
   - **S2 · 左文右钮单行省略 + 通用 Hover 全文（`OverflowTooltip` / `OverflowTooltipHost`）**：同行左文右钮时，左侧文本必须单行溢出省略（`…`）+ Hover Tooltip 全文，不得挤压右侧按钮或换行错位。
     - **统一组件与全局兜底**：全插件统一使用 `OverflowTooltip` + `OverflowTooltipHost`（`packages/plugin-ops-ui/client/overflow-tooltip.tsx` + `overflow-tooltip.css`），复用 DSH 原生 Tooltip token（`--dsw-alias-tooltip-bg` / `--dsw-alias-tooltip-label` / `--dsw-radius-sm`）与 `onlyWhenClipped` + `portal` 机制；全局宿主 `OverflowTooltipHost` 在 `sidebar.panellist` 与 `main` 槽位挂载（单例所有权防重复），仅在真正横向溢出（`scrollWidth > clientWidth + 1`）时触发（悬停延迟 `250ms`、支持视口边界自适应与减少动态效果偏好），并自动暂存/恢复元素及同文本父按钮/链接上的原生 `title`，避免延迟与双重弹窗。
     - **单图标操作按钮统一 Tooltip**：`OverflowTooltipHost` 同时覆盖插件范围内全部无可见文本的单图标 `<button>`（`findIconButtonTooltipTarget`，文案优先级：`data-overflow-label` > 暂存 `title` > `title` > `aria-label`），悬停与键盘聚焦时统一渲染 DSH 样式 Tooltip 并暂存原生 `title` 防双弹窗；已显式包裹 `<Tooltip>` 的按钮必须标记 `data-cluskit-overflow-managed=""` 防重复提示。
     - **Flex 按钮省略铁律**：`Button`（`inline-flex`）内承载可截断文本时，必须在按钮内再包一层 `<span>`（`display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`），避免 flex 容器对匿名文本硬切半个字，并确保 `onlyWhenClipped` 溢出检测准确。
     - **宿主协同与防重复边界**：与 DSH 原生 `ActivitySection` 协同——折叠态交由 DSH `HoverCard`，展开态（`data-expanded="true"` 且 `data-activity-row` 以 `task:` / `flow:` 开头）由 `OverflowTooltipHost` 补齐截断全文；已显式包裹 `<OverflowTooltip>` 的节点须标记 `data-cluskit-overflow-managed=""`（且不重复写原生 `title`），输入框/文本域/下拉框、已挂 `aria-describedby` 的锚点及大尺寸多行 `overflow: hidden` 容器（`clientHeight > 64px` 或 `childElementCount > 4`）自动跳过防误弹。
     - **自定义全文约定**：截断节点提示全文与自身 `textContent` 不一致时，优先使用 `<OverflowTooltip label="完整文本">` 包裹或在节点上设置 `data-overflow-label="完整文本"`（取值优先级：`data-overflow-label` > 暂存 `title` > `title` > `textContent`）。
   - **S3 · 纯 UI 与外置虚线标注分离**：原型框内严禁夹杂设计备注、`※/注：`；说明统一放在外置虚线标注区。
   - **S4 · 全分支/全状态显式落地**：弹窗、下拉菜单、参数/阈值编辑态、测试项变体均须画出真实 UI 线框。
   - **S5 · 统一表格规范（`OpsDataTable`）、消息区 A2UI 卡片动态高度上限、单列单语义、动态首列冻结与分页**：
     - **消息区 A2UI 卡片动态高度上限**：以顶栏下至 Composer 上之间的实际可视空间为基准，通过 `ResizeObserver` 监听 `[data-conversation-scroll]` 与 `[data-composer-seat]`（含 `MutationObserver` 挂载补偿与窗口 `resize`），动态维护 CSS 变量 `--cluskit-a2ui-max-height`（`max(220px, scroll.clientHeight - composer.offsetHeight - 32px)`）。消息区所有 A2UI 卡片（`section[data-action-card]:has(> [data-cluskit-surface])`、`.cluskit-a2ui-card`、`.cluskit-asset-answer-card`、`.cluskit-inline-flow-card`、`.cluskit-inline-question-card`、Skill 提案卡等）统一受此上限约束并内部纵向滚动（`overscroll-behavior-y: auto` 允许滚动链穿透；含头尾/分页栏的卡片头尾固定可见、主体区滚动，避免双层嵌套滚动条），取代固定 `260px` 硬编码；全屏弹窗与右栏台账保留各自视口高度策略。
     - **统一组件**：全部业务表格一律复用通用组件 `OpsDataTable`（`packages/plugin-ops-ui/client/ops-data-table.tsx` + `ops-data-table.css`），严禁各处手写散装 `<table>` 与重复表格样式。
     - **单列单语义与单行优先（显式双行白名单）**：严禁把多个独立字段拼进同一列（禁止 `状态 / 健康`、`带内 / 带外地址`、`节点 / IP`、`SN / MAC` 等混列）；单元格默认一律单行不挤压（`white-space: nowrap`），空间不足时走横向滚动 + 动态首列冻结，严禁随意折成多行；多行单元格仅限两类显式白名单：① **结构化双行复合字段**（如「唯一标识」列的主标签 + 副说明 `.cluskit-discovery-tier-cell`），② **显式声明 `wrap: true` 的长文本说明列**。长文本列通过 `maxWidth` 做省略截断并由 S2 通用 `OverflowTooltipHost` / `OverflowTooltip` 提供 Hover 全文。
     - **操作列按钮组永不折行**：表格单元格内的操作按钮组（`.cluskit-icon-bar` / `.ck-ot-actions`）统一强制 `display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 4px; white-space: nowrap;`，避免与 `fit: true`（`width: 1%`）的 min-content 宽度计算冲突导致多个按钮被挤压成竖排。
     - **自适应横向滚动与动态首列冻结**：表格采用 `width: max-content; min-width: 100%; border-collapse: separate; border-spacing: 0;`。通过 `ResizeObserver` + `scroll` 监听动态判断实际横向溢出（`scrollWidth > clientWidth`）：仅在超宽时激活首列冻结（`data-sticky-first="true"`）并允许其余列左右滚动，横向滚动后显示右侧阴影（`data-scrolled-x="true"`）；容器够宽时不冻结、不显示多余竖线或阴影。
     - **统一分页**：默认内置 `TablePagination`（默认每页 `10` 条），总行数 `<= pageSize` 时自动隐藏分页条；严禁使用 `.slice(0, 10)` 等硬截断丢数据。
     - **合规约束**：滚动与尺寸监听统一通过 `ref` + `useEffect` 命令式绑定，不在原生 HTML 元素上挂 JSX DOM 事件，所有交互控件统一复用 DSH 原生组件。
   - **S6 · 真实视口宽度、竖向排布与自然宽 Tab**：右栏 `420px` 多图/多表一律上下竖向排布；设置页插件内容区 `680px` 宽且顶部 `SegmentedTabs` 按内容自然宽度左对齐（等字号 `12px`、等内边距，严禁 `flex: 1 1 0%` 撑满）。
   - **S7 · 严格对齐 `Cluskit2-MCP` 真实实现**：
     - 保持已移除 `MMP`/`group_size` 与 `deterministic_only` 的架构约束；
     - 全部压测 / 网络 / `runc` 卡片统一提供 **`[原始日志]`** 入口（`RawLogViewer`，读取 `run.log`）；
     - `HSL 联机`（卡×卡 `node:D# × node:D#` 8×8 双向 + 单向 Forward/Reverse + `D2RD/RD2D/H2RD/RD2H`）与 `ROCm 单机带宽`（全 6 矩阵：Uni/Bi × D2D/D2H/H2D）统一复用 `MatrixHeatmapView`，消费 `Details["DeviceHeaders"]`、`UnidirectionalMatrix`、`BidirectionalMatrix`、`HSLUniData`。

---

## 2. V2 全量 30 张正式设计图索引（`00–29` · 按相关性 8 组）

### A. 主工作区与对话交互（`00–05`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`00`** | [00-assistant-home.svg](00-assistant-home.svg) | `1320 × 1004` | 原 `00`：空态首页（原生 `对话 \| 轨迹` 顶栏 + `EmptyHero` + `PermissionSelect`） |
| **`01`** | [01-main-workspace-and-composer-permissions.svg](01-main-workspace-and-composer-permissions.svg) | `1440 × 1290` | 原 `01`：主工作区（灵动岛「任务 2」+ 气泡精细状态 + 动态 TaskFlow 卡） |
| **`02`** | [02-header-three-buttons-and-task-panel.svg](02-header-three-buttons-and-task-panel.svg) | `1480 × 1100` | 原 `09`：顶栏三按钮与 3 级任务面板 |
| **`03`** | [03-native-dsh-session-panel.svg](03-native-dsh-session-panel.svg) | `1520 × 1172` | 原 `26`：原生 `ui-session-panel` 与 `HoverCard` 复用全景 |
| **`04`** | [04-assistant-parallel-streaming-lifecycle.svg](04-assistant-parallel-streaming-lifecycle.svg) | `1360 × 1064` | 原 `18`：并发流式回复全生命周期 |
| **`05`** | [05-reply-quote-and-message-states.svg](05-reply-quote-and-message-states.svg) | `1520 × 1172` | 原 `24`：引用回复（Tier 1 / Tier 2）与用户气泡 6 态 |

### B. 对话内 A2UI 交互卡（`06–09`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`06`** | [06-a2ui-cards-modular.svg](06-a2ui-cards-modular.svg) | `2288 × 3436` | **`TMP-02` 升格 + 合并原 `10` 核心**：A2UI 统一模块化规范、4 模式预演卡、`--args`/镜像/多基准阈值弹窗、高影响确认卡与 P50/P95 性能曲线 |
| **`07`** | [07-runtime-approval-and-discovery-cards.svg](07-runtime-approval-and-discovery-cards.svg) | `1520 × 1200` | 原 `06`：运行时审批卡（BMC 仅复位 vs BIOS 重启）、完全权限弹窗与三梯队纳管卡 |
| **`08`** | [08-intake-config-and-baseline-seeding.svg](08-intake-config-and-baseline-seeding.svg) | `1540 × 1220` | 原 `11`：配置核对、对话内创建/更新模板与标杆采集建模板 |
| **`09`** | [09-assistant-a2ui-resize-and-receipt.svg](09-assistant-a2ui-resize-and-receipt.svg) | `1560 × 1152` | 原 `19`：A2UI 表格三档自适应与万卡分页回执 |

### C. 右侧栏任务详情与 4 领域（`10–14`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`10`** | [10-rightbar-task-detail-modular.svg](10-rightbar-task-detail-modular.svg) | `2280 × 1940` | **`TMP-01` 升格（统合替代旧 `02/04/28/29`）**：`TaskDetailShell` 统一模块化壳层（Header / ExecutorCard / FocusSlot / DomainCardFrame / DualPrompt / Audit） |
| **`11`** | [11-rightbar-task-detail-waiting-answer.svg](11-rightbar-task-detail-waiting-answer.svg) | `1280 × 1080` | 原 `30`：待补充答复 × Worker 实时投影（多行 `textarea` 直连挂起 Worker） |
| **`12`** | [12-rightbar-general-task-and-watchdog-diagnostics.svg](12-rightbar-general-task-and-watchdog-diagnostics.svg) | `1620 × 1220` | 原 `27`：通用探索任务三态与 Watchdog 异常诊断 |
| **`13`** | [13-rightbar-reconcile-locks-and-coverage.svg](13-rightbar-reconcile-locks-and-coverage.svg) | `1360 × 1160` | 原 `12`：远端作业对账、维护锁与 CPU+GPU/DCU 双覆盖 |
| **`14`** | [14-rightbar-incident-and-benchmark-revise.svg](14-rightbar-incident-and-benchmark-revise.svg) | `1360 × 1160` | 原 `13`：故障闭环（5 步分步用时/因果图）与基准修订预演 |

### D. 压测 / 联机 / 网络 / `runc` 与原始日志（`15–18`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`15`** | [15-bench-compute-hpl-stream-gemm.svg](15-bench-compute-hpl-stream-gemm.svg) | `2200 × 1900` | **`TMP-05` 升格**：算力基准 HPL / STREAM / GEMM / MP 实时曲线 + 共享 `RawLogViewer` |
| **`16`** | [16-bench-rccl-and-scaling.svg](16-bench-rccl-and-scaling.svg) | `2160 × 1480` | **`TMP-06` 升格**：RCCL 单次 Size 扫频 + 2卡→10节点40卡梯度扩展宽表 |
| **`17`** | [17-bench-network-osu-ibperf-hsl-rocm.svg](17-bench-network-osu-ibperf-hsl-rocm.svg) | `2420 × 1120` | **`TMP-07` 升格**：OSU / IBPerf + HSL 卡×卡 8×8 热力图 + ROCm 单机全 6 矩阵（`MatrixHeatmapView`） |
| **`18`** | [18-bench-runc-deepep-and-cases.svg](18-bench-runc-deepep-and-cases.svg) | `2240 × 1760` | **`TMP-08` 升格**：`runc` DeepEP（ALL/HT/LL + 1→10 节点）与其余 4 类算例 |

### E. 台账与实体详情（`19–20`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`19`** | [19-rightbar-entity-detail-modular.svg](19-rightbar-entity-detail-modular.svg) | `1920 × 1296` | **`TMP-03` 升格**：统一实体详情模块化规范（`EntityDetailShell`：节点/POD/交换机 + 原生 SSH 终端） |
| **`20`** | [20-rightbar-asset-ledger-and-topology.svg](20-rightbar-asset-ledger-and-topology.svg) | `1520 × 1260` | 原 `05`：统一资源台账全屏宽表与万卡拓扑聚合 |

### F. 轨迹诊断与 Skill 评测（`21–23`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`21`** | [21-troubleshooting-logs-overview-and-filters.svg](21-troubleshooting-logs-overview-and-filters.svg) | `1560 × 1230` | 原 `20`：全局轨迹与独立右栏「步骤详情」Tab |
| **`22`** | [22-troubleshooting-logs-custom-time-picker.svg](22-troubleshooting-logs-custom-time-picker.svg) | `1440 × 1152` | 原 `21`：轨迹自定义起止时间筛选 |
| **`23`** | [23-skill-eval-verification-flow.svg](23-skill-eval-verification-flow.svg) | `1560 × 1220` | 原 `25`：Skill 离线沙箱验证三面联动与本地增强补丁 |

### G. 设置中心全子页 · 680px + 自然宽 Tab（`24–27`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`24`** | [24-settings-mcp-and-sensing.svg](24-settings-mcp-and-sensing.svg) | `2160 × 1560` | **`TMP-04A` 升格**：MCP 服务与外部感知巡检（双层紧凑行、同步/指纹/展开工具下拉，整合原 `23` 感知/定时要点） |
| **`25`** | [25-settings-templates-policy-skills-backup.svg](25-settings-templates-policy-skills-backup.svg) | `2200 × 1720` | **`TMP-04B` 升格**：模板/模型并发/Skill/备份总览（Worker 双下拉 / Router 单下拉锁定 `off` / 多基准阈值 / 重置弹窗） |
| **`26`** | [26-settings-mcp-diagnostics-and-skill-viewer.svg](26-settings-mcp-diagnostics-and-skill-viewer.svg) | `2924 × 1458` | **合并原 `08` + 原 `16` 精华**：MCP 第三方 AI 分域报错诊断抽屉与 Skill 只读查看器 / Diff 审校 |
| **`27`** | [27-settings-backup-import-export.svg](27-settings-backup-import-export.svg) | `2180 × 1240` | **`TMP-04C` 升格（替代旧 `17`）**：备份与恢复一键导入导出（系统原生保存/选择框 + 核验预览弹窗 + `每日 03:00` 完整宽度 + 折叠离线 CLI） |

### H. 架构与全局规范（`28–29`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`28`** | [28-architecture-context-and-sensing-flow.svg](28-architecture-context-and-sensing-flow.svg) | `1360 × 1184` | 原 `07`：系统架构与双源感知数据流全景 |
| **`29`** | [29-v2-plain-language-copy-and-ia-spec.svg](29-v2-plain-language-copy-and-ia-spec.svg) | `1480 × 1184` | 原 `22`：V2 信息架构总览与人话文案词典 |

### I. v0.0.8 Patch 3 增量设计（`30–34`）

| 编号 | 原型文件 | 尺寸 | 来源 / 说明 |
| :--- | :--- | :---: | :--- |
| **`30`** | [30-file-upload-management-and-staging-progress.svg](30-file-upload-management-and-staging-progress.svg) | `2160 × 1860` | **`V2 补丁 3`**：Composer 待发态与静态前置校验（无上传进度）；对话内 A2UI 本地文件投递确认卡与 SFTP 3 步进度/秒传/失败卡；右栏 `TaskDetailShell` 任务文件清单；右栏独立「文件与暂存」管理 Tab；全局「轨迹」文件里程碑留痕与右栏「步骤详情」Tab |
| **`31`** | [31-settings-dual-mode-scheduled-tasks.svg](31-settings-dual-mode-scheduled-tasks.svg) | `1520 × 1540` | **`V2 补丁 3`**：双模统一定时任务（`MCP 与能力开放` 下五 Tab 规范 + 模式 A/B 双模 + 统一触发周期组件/五格 Cron + S4 展开 10 个下拉与日历快捷态） |
| **`32`** | [32-credential-vault-and-ledger-hierarchy.svg](32-credential-vault-and-ledger-hierarchy.svg) | `1520 × 1400` | **`V2 补丁 3`**：本地隐藏目录 AES-256-GCM 加密凭据库、编辑弹窗（含可选免密引导）、四级继承树、台账两独立认证列 + S4 展开 3 个下拉 |
| **`33`** | [33-runtime-auth-card-and-secret-injection-flow.svg](33-runtime-auth-card-and-secret-injection-flow.svg) | `1520 × 1340` | **`V2 补丁 3`**：运行时认证补录 A2UI 卡（`waiting_auth` + `auth_failed` 熔断两态）、Secret Bypass 旁路注入时序 + S4 展开 2 个下拉 |
| **`34`** | [34-trajectory-empty-states.svg](34-trajectory-empty-states.svg) | `1440 × 840` | 全局轨迹空态（场景 A：首次/全局无记录与「前往对话」引导；场景 B：筛选/搜索无匹配与一键重置/显示用量流水；0 条隐藏「已到最早」及底部统计栏） |

---

## 3. 全局交互跳转与深链矩阵（Entity Deep-Link）

| 触发来源 | 交互动作 / 芯片 | 目标界面 / 页签 | 关键体验约束 |
| :--- | :--- | :--- | :--- |
| 消息区气泡 / TaskFlow 卡 / 灵动岛任务栏 | 点击 `@任务` / `任务详情 ›` | 右栏 **`TaskDetailShell` Tab**（`10 / 11 / 12`） | 绑定持久化业务 ID；不改右栏 38px 框架顶栏 |
| 任务详情内嵌 Worker / Subagent 行 | 点击投影按钮 | 右栏 **`Worker / Subagent 投影` Tab**（`11`） | 100% 复用 DSH 普通会话流 |
| 消息区表格 / 任务详情 / 轨迹 | 点击 `@p1c9` / `POD1` 芯片 | 右栏 **`EntityDetailShell` Tab**（`19`） | 节点页支持一键打开 DSH 原生 SSH 终端 |
| 右栏「开始」页 / 顶栏 `···` | 点击 `统一资源台账` | 右栏 **`统一资源台账` Tab**（`20`） | 支持 `⛶` 全屏宽表、万卡拓扑聚合与模板预览 |
| 压测 / 网络 / `runc` 卡片 | 点击 `[原始日志]` / `[⤢放大]` | **`RawLogViewer`** / **全屏浮窗**（`15–18`） | 读取 `run.log` 支持节点/轮次/搜索/换行/仅看错/复制/下载；无基线标注「无基线标准 · 仅实测」并显示 L1/L2/L3 能力来源 |
| `轨迹` 列表行 / 任务详情失败节点 | 点击轨迹行或「查看报错详情 ›」 | 右栏独立 **`步骤详情` Tab**（`21 / 22`） | 标题置顶、入参去重、红框报错诊断，一键互跳任务详情 |
| 消息气泡附件芯片 / 任务文件 / 轨迹「文件/投递」行 | 点击芯片 / `管理全部 ›` / 轨迹行 | 右栏独立 **`文件与暂存` Tab** / **`步骤详情` Tab**（`30`） | 活跃任务文件加锁禁删；轨迹仅记 5 类里程碑，`200ms` 进度帧走 `ui-change-bus` |
| 对话内 Skill 提案卡 | 点击 `右栏详细对比 ›` | 右栏独立 **`Skill 评测对比` Tab**（`23`） | 并排 Diff + 离线沙箱验证三面联动 |
| 设置入口 | 打开「Cluskit 运维」 | **`SettingsPageShell` 680px + 自然宽 Tab**（`24–27`） | 一键在线热备份导出/导入核验弹窗、`每日 03:00` 无截断、配置基线表含「包路径」列、备份卡片无跳号（`1 → 2 → 3`） |

---

## 3.1 V3 业务规则解耦与 `Cluskit2-MCP` 后续增强建议（P0 同步）

1. **执行与基线解耦**：
   - **确定性一键上线 / POD 正式交付流**：必须同时存在已发布的配置基线与性能基准；缺失时在立项前直接拦截并引导绑定模板或从健康节点采集建基线。
   - **单点 / 多测项即席测试（HPL / STREAM / GEMM / RCCL / HSL / OSU / ROCm / `runc`）**：不要求 `benchmark_profiles` 存在；优先走 `bench_run`（支持 `bench_configs` / `-c` 或多步提交）。有基准按阈值判定 PASS/FAIL；无基准照常运行并标注「无基线标准 · 仅实测」。
   - **测试能力 3 级路由**：① **L1 MCP 原生直跑**（`bench_list`/`bench_run`/`runc_exec`）→ ② **L2 Skill 指南驱动**（`skill_list`/`skill_get` + 本地 `skill_bundles`）→ ③ **L3 AI 分析 + 用户确认**。
   - **配置检查与更新边界**：
     - 配置检查有基线走 `config_node(check_node)` / `config_check`（严格只读）；无基线走 `config_gather` 只读采集现状或询问指定比对基线。
     - 纯参数类更新（sysctl / NTP / SNMP Trap / BMC 时钟等）**无需文件**，有基线或用户明确目标值即可审批执行；两者皆缺才追问。
     - 固件 / 驱动 / 软件包类更新（DCU 驱动/VBIOS、IB/SHCA 驱动固件、BMC/BIOS/PCIeSW 等）**不强求基线，但强制要求 `packagePath`**——发起前一次性追问缺失路径后再审批执行。
     - 带内配置当前仅支持 Cluskit2 内置项；**带外固件不局限于代码内置映射**——先经 BMC 只读查询（`gather_fw` 等）确认固件名存在且可更新，再配合用户提供的固件包路径发起审批（明确区分「仅复位 BMC」与「需重启宿主机」）。
2. **UI 规范与联动补强**：
   - A2UI 卡片上方禁止冗余短文本气泡；所有卡片/弹窗/设置页底排按钮严格 S1 右对齐、主操作最右、同排禁止混用 `ghost` 与带边框按钮。
   - `TaskDetailShell` 严格 6 段顺序：① 头部 → ② 步进/Worker → ③ 焦点卡 → ④ 领域核心业务区 → ⑤ 原始委托 + 实际下发 Worker 提示词 → ⑥ 折叠任务进程与审计。
   - A2UI 写操作成功后派发 `cluskit-ui:dock-refresh` 驱动右栏立即刷新；统一资源台账在窄宽下始终保持真表格（`position: sticky; left: 0` 固定首列 + 横向滚动），实体详情接入 `EntityDetailShell`（2 列严格对齐 KV + SSH 终端入口）。
3. **给 `Cluskit2-MCP` 侧的 4 项后续增强建议**：
   1. `bench_run` 支持内联 `bench_config_inline`（多测项 `-c` 免落盘）。
   2. `config_node` / `config_check` / `config_update` 支持内联 `config_yaml`（更新时允许基线期望留空）。
   3. `config_update(update_fw)` 支持顶层直传 `firmware_name` + `package_path`。
   4. 将只读 `check_node` 独立或标为只读工具（`readOnlyHint: true`）。

---

## 4. 编号迁徙与 V1→V2 对照映射表

| 旧 `docs/UI_V2/` / `TMP-*` | 新 `docs/UI_V2/00–29` | 归属分组 |
| :--- | :--- | :--- |
| `00` | `00-assistant-home.svg` | A. 主工作区 |
| `01` | `01-main-workspace-and-composer-permissions.svg` | A. 主工作区 |
| `09` | `02-header-three-buttons-and-task-panel.svg` | A. 主工作区 |
| `26` | `03-native-dsh-session-panel.svg` | A. 主工作区 |
| `18` | `04-assistant-parallel-streaming-lifecycle.svg` | A. 主工作区 |
| `24` | `05-reply-quote-and-message-states.svg` | A. 主工作区 |
| `TMP-02` + `10` 核心 | `06-a2ui-cards-modular.svg` | B. A2UI 卡片 |
| `06` | `07-runtime-approval-and-discovery-cards.svg` | B. A2UI 卡片 |
| `11` | `08-intake-config-and-baseline-seeding.svg` | B. A2UI 卡片 |
| `19` | `09-assistant-a2ui-resize-and-receipt.svg` | B. A2UI 卡片 |
| `TMP-01`（替代 `02/04/28/29`） | `10-rightbar-task-detail-modular.svg` | C. 任务详情 |
| `30` | `11-rightbar-task-detail-waiting-answer.svg` | C. 任务详情 |
| `27` | `12-rightbar-general-task-and-watchdog-diagnostics.svg` | C. 任务详情 |
| `12` | `13-rightbar-reconcile-locks-and-coverage.svg` | C. 任务详情 |
| `13` | `14-rightbar-incident-and-benchmark-revise.svg` | C. 任务详情 |
| `TMP-05` | `15-bench-compute-hpl-stream-gemm.svg` | D. 压测/网络/`runc` |
| `TMP-06` | `16-bench-rccl-and-scaling.svg` | D. 压测/网络/`runc` |
| `TMP-07` | `17-bench-network-osu-ibperf-hsl-rocm.svg` | D. 压测/网络/`runc` |
| `TMP-08` | `18-bench-runc-deepep-and-cases.svg` | D. 压测/网络/`runc` |
| `TMP-03` | `19-rightbar-entity-detail-modular.svg` | E. 台账与实体 |
| `05` | `20-rightbar-asset-ledger-and-topology.svg` | E. 台账与实体 |
| `20` | `21-troubleshooting-logs-overview-and-filters.svg` | F. 轨迹与 Skill |
| `21` | `22-troubleshooting-logs-custom-time-picker.svg` | F. 轨迹与 Skill |
| `25` | `23-skill-eval-verification-flow.svg` | F. 轨迹与 Skill |
| `TMP-04A`（整合 `23` 要点） | `24-settings-mcp-and-sensing.svg` | G. 设置中心 |
| `TMP-04B`（整合 `14/15` 精华） | `25-settings-templates-policy-skills-backup.svg` | G. 设置中心 |
| `08` + `16` 精华 | `26-settings-mcp-diagnostics-and-skill-viewer.svg` | G. 设置中心 |
| `TMP-04C`（替代 `17`） | `27-settings-backup-import-export.svg` | G. 设置中心 |
| `07` | `28-architecture-context-and-sensing-flow.svg` | H. 架构与规范 |
| `22` | `29-v2-plain-language-copy-and-ia-spec.svg` | H. 架构与规范 |
| 新增 | `35-async-background-task-monitor.svg` | C. 通用后台异步作业实时输出与异常收敛 |
