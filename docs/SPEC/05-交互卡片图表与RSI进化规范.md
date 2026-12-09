# 05 — 交互卡片、专业运维图表与 RSI 进化规范（`plugin-ops-ui` + `plugin-rsi-eval`）

## 1. 受控交互卡片体系（沿用 A2UI 分类与安全语义 + `dsh-action-cards` 原生重构）

原 Go 版通过自定义 A2UI 1.0 JSON 线协议让后端生成白名单 UI 组件并防止模型伪造动作。在 `dsh` 中，原生已存在设计理念高度一致的 **`@deepseek-ai/dsh-action-cards`**（`third_party/deepseek-harness/packages/interaction/action-cards/src/index.ts`）与前端 **`@deepseek-ai/dsh-client-ui-action-cards`**。

因此本方案采取 **「借鉴 A2UI 卡片分类与安全语义 + 采用 DSH 原生框架与视觉样式灵活重构」** 的策略——不照搬旧版紫框样式与独立线协议，而是把每一类业务卡片注册为原生的 `ActionCardKind`：

### 1.1 `ActionCardKind` 契约映射

每个运维交互卡片均注册为一个强类型 `ActionCardKind<Details>`：
1. **Schema 强校验（`details: ZodType<Details>`）**：字段校验不通过时，前端自动降级为只含 `dismiss` 的安全兜底视图，拒绝渲染伪造字段或非法 URL；
2. **白名单动作（`verbs`）**：仅暴露注册过的动作名（如 `admit_batch`、`apply_benchmark_preview`、`accept_pod`、`activate_pod`、`confirm_publication`），动作参数由服务端重新检验；
3. **点击前强制对账（`reconcile(agent, proposal)`）**：`dsh-action-cards` 原生会在响应任何用户按钮点击（包括 `dismiss`）**之前**自动等待 `reconcile()` 完成——在此钩子中从 `ops.db` 重新读取目标资产/批次/占用的最新修订与终态：
   - 若外部状态已过期或已由其他操作完成，卡片立即结算为最新事实，**绝不拿旧卡片状态重放操作**；
   - 若读库失败，动作被拒为不可用（Fail-Closed）；
4. **回放与兼容降级**：历史 Session 回放或详情不兼容时，仅读取 `ops.db` 已保存快照做确定性文本/结构渲染，**零模型请求、零现场探测、零重放动作**。

### 1.2 核心卡片清单（参考原 A2UI 场景、按 DSH 风格重新设计）

> 6 类完整卡片与图表原型见 [docs/UI/02-action-cards-complete.svg](../UI/02-action-cards-complete.svg)。

| Action Kind | 参考原 A2UI 卡片功能 | DSH 重构设计要点 | `reconcile()` 核对权威表 |
| :--- | :--- | :--- | :--- |
| `cluskit.discovery.review` | 发现候选纳管卡 | 保持 DSH 卡片圆角与层级；行内紧凑展示硬件三元徽标（SN/UUID/MAC）、冲突警示胶囊与位置/归属行内编辑 | `discovery_candidates` + `ops_assets` |
| `cluskit.benchmark.preview` | 基准受理/修订预演卡 | 展示 `snapshotDigest` / `reviseBenchmark` 差异、物理占用检测状态、测项清单与跳过说明 | `benchmark_plans` + `physical_holds` |
| `cluskit.pod.delivery_gate` | POD 验收与上线卡 | 展示双分母覆盖条（受理基线 vs 修订计划）、NHC 独立复检状态与「验收 / 上线」分段确认按钮 | `pod_deliveries` + `pod_acceptance_evidence` |
| `cluskit.mcp.tool_review` | 受控 MCP 工具审查卡 | 清晰区分 `readOnlyHint: true` 绿标工具与被拦截写工具（`destructiveHint` / 未声明注解），支持一键同步/逐项开关 | `mcp_connections` + `mcp_connection_tools` |
| `cluskit.workspace.publish` | 工作区 `outputs/` 写入审批 | 内嵌 DSH 原生 `DiffBlock` 风格差异预览与 `SHA-256` 摘要绑定 | `publications` |
| `cluskit.chart.metric_view` | 只读事实卡与性能图表卡 | 嵌入 Recharts 折线/散点/柱图或 HSL/ROCm 热力图矩阵（支持图例联动、悬停与 CSV 导出） | `ops.db` 只读投影 |

---

## 2. 专业性能图表与运维界面（`plugin-ops-ui`）

`dsh` 前端（React 19 + `ui-slots` + `ui-dockkit`）与原 `Cluskit/web/src` 技术栈完全一致（均为 React 19 + TypeScript + Vite），业务逻辑与数据处理函数可直接复用，但**视觉语言与交互控件 100% 对齐实测运行态的 DeepSeek Harness 原生 Design Tokens**（核对自 `third_party/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css`、`ui-action-cards/src/client/Card.module.css` 与本地 `dsh web` 实测页面）：

- **主按钮与文本对比体系（关键校正：主按钮并非蓝色，而是近黑色）**：
  - 主操作按钮（CTA）：`--dsw-alias-button-primary-fill`（`#0F1115` / `rgb(15, 17, 21)`）配纯白字（`#FFFFFF`），悬停 `#43454A`；
  - 次操作按钮（描边/幽灵）：纯白底 + `1px` 细边框 `#E5E7EB`，悬停 `--dsw-alias-interactive-bg-hover`；
  - 文本三级阶梯：主文字 `--dsw-alias-label-primary`（`#0F1115`）、次级文字 `--dsw-alias-label-secondary`（`#61666B`）、说明弱文字 `--dsw-alias-label-tertiary`（`#81858C`）。
- **克制的 DeepSeek 蓝强调体系**：`--dsw-alias-link` / `--dsw-static-deepseek-500`（`#4176E6`）与浅蓝底 `--dsw-static-deepseek-50`（`#EDF3FE`）仅用于**预览徽标、软底图标底块、激活标签下划线与链接**，不滥用大面积重蓝色顶栏或渐变头部。
- **表面、描边与圆角**：
  - 主区/右侧栏/设置弹窗背景 `--dsw-alias-bg-base`（`#FFFFFF`）；
  - 左侧栏平台底色 `--dsw-alias-bg-module-platform`（`#F5F6F7`）；
  - 内嵌卡片底色 `--dsw-alias-card-fill`（`#FAFAFA`）或纯白层 `--dsw-alias-bg-layer-1`（`#FFFFFF`）；
  - 细描边 `--dsw-alias-border-l2`（`0.5px` `rgba(0, 0, 0, 0.1)`）；
  - 圆角体系：卡片 `--dsw-radius-lg`（`16px`）、设置内卡与右栏卡片 `12px`、紧凑按钮 `--dsw-radius-md`（`8px`）、状态过滤胶囊全圆角或 `8px`。
- **语义状态色**：
  - 健康/已核实/只读证明：`--dsw-static-green-500`（`#22C55E` / 浅底 `#E6FAED`）；
  - 待决/降级/物理占用提示：`--dsw-static-amber-500`（`#F59E0B` / 标签 `#DD8629` / 浅底 `#FEF5E7`）；
  - 阻断/冲突/未授权：`--dsw-static-red-600`（`#EC1313` / 浅底 `#FEF2F2`）。
- **卡片与一级面板尺度**：
  - ActionCard（对齐 `Card.module.css`）：外边距 `16px 0`、内边距 `12px 20px 20px`、标题 `16px font-weight: 500`、正文 `13px line-height: 1.7`、状态条 `12px`；
  - 一级导航面板（对齐 `TaskManagerPage.module.css`）：居中 `960px` 最大内容列、`28px` 顶部留白、H1 标题 `20px/28px font-weight: 500`、`32px` 紧凑操作按钮。

### 2.1 方案 A：`ui-slots` 最大化复用与增量挂载规范（100% 复用 DSH 原生能力）

遵循 **「最大化复用 DSH 原生能力、不重造组件、不侵入普通会话 UI」** 原则——**严禁**覆盖 DSH 任何 `single` 级整块外壳槽位，**不自建**顶部发起按钮、自定义 Composer、消息右下操作栏或 Token 弹窗；`plugin-ops-ui` 仅向以下官方扩展位注入内容，并直接复用本地 `dsh web` 实测确认的几何尺寸：

1. **左侧栏固定入口（`sidebar.panellist` + `sidebar.panellist.trailing`）**：
   - 在与「插件」「自动化任务」同级的全局导航区注册 **「个人运维助手」**（携带待决计数小角标），直接复用 `ui-sidebar` 行高与选中态；
   - 点击后通过 `SessionProvider` 绑定唯一持久的 `assistant_session_id`，**100% 复用 DSH 原生 `ui-conversation` 渲染**（原生 `对话 / 轨迹` 顶部标签、右上角 3 图标、消息流与右下 Hover 工具栏/Token 弹窗、`28px` 圆角浮动 Composer）；
   - **模型策略切换与下方摘要替换**：Composer 右下模型选择器切换当前 **「模型策略」**（`按阶段路由（默认）` / `单模型` / `仅确定性查询`），明确**仅针对新任务或旧任务的下一回合生效**（不打断在途回合）；Composer 正下方 `conversation.composer.dock`（原生输入卡下方的列表插槽）用 **当前模型策略配置摘要条**（`路由: … · 执行: … · 评测: …`，点击直达设置页）替代普通会话的累计 Token 统计；
   - 消息右下角复用 DSH 原生 `conversation.chat.assistant-actions` Hover 操作栏与原生 Token 用量弹窗（不另做独立用量条），仅在 Hover 栏末尾增量挂载 **「标记为纠正」**（用于沉淀 RSI 经验）。
2. **原生 Composer 上方活跃任务清单（`conversation.input.dock`）+ 右上角 3 按钮（`ui-session-panel` / 更多 / `ui-sidebar-right`）**：
   - 在个人运维助手 Composer 正上方 `conversation.input.dock` **100% 复刻 DSH 原生 `TodoPanel` 折叠与展开两态样式**（实拍图对齐：折叠态单行白底 `16px` 胶囊 `任务 · 2 已验收 · 2 进行中 · 1 待确认 ⌃`；展开态内缩白卡、无分割线、`StateDot` 绿/蓝/橙/红圆点列表，每行右侧轻量提供 `@ 续办 · 定位 · 查看详情 ›`）；
   - 右上角第 1 个按钮 **`会话面板`**（`280px` 面板 + 灵动岛计数）按严格两级层级呈现：**一级主体为「运维任务」**，旗下按需**缩进挂载「↳ 远端作业」与「↳ 子智能体（任务的某一个承担者）」**，绝不把子智能体拆成与任务割裂的独立平级栏（完整展开图见 [09-header-three-buttons-views.svg](../UI/09-header-three-buttons-views.svg)）。
3. **对话内交互卡片与图表（`conversation.chat.turnTail` + `ActionCardRegistry` + `conversation.chat.markdown.fence`）**：
   - 全部 6 类 `ActionCardKind` 严格遵循 `Card.module.css` 与 `#0F1115` 主按钮规范，卡片底部查看类入口统一命名为 **`查看详情`**（效果见 [02-action-cards-complete.svg](../UI/02-action-cards-complete.svg)）。
4. **右侧栏专属标签页（`ctx.sidebarRightTabs` + `sidebar.right.pane.tab`）**：
   - **100% 复用 DSH 原生 `380px` 右侧 DockKit 栏**——对齐 `dockkit.module.css` 源码实测几何：`.tabStrip` 总高 **`38px`**（顶部 `10px` 留白 + **`28px`** 内容带，`gap: 4px`）、无底色与无底边框；左侧 `.tab` 高度 **`28px`**（激活项 `#F1F3F5` `8px` 圆角胶囊配 `20×20px` `×` 关闭钮，非激活项透明配 `0.5px` 竖隔线），`+` 新建钮为 **`28×28px`**；**右侧三个控制按钮（`分栏 / 全屏 / 收起`）必须与左侧 Tab 严格同高对齐，每个 `.iconButton` 命中区为 `28×28px`（`padding: 6px`）、内部矢量图标 `15×15px`（`gap: 4px`）**（所有右侧栏 SVG 已据此校准；同时保留原生 `文件`、`终端` 页签用于浏览工作区 `materials/` 与 `outputs/`）；
   - **仅定制我们注册的「事项详情」Tab 内部 4 个功能子页**：
     - **「概览」**（九态跃迁、暂停/恢复/续办控制 + **故障五步 `仅只读观测`** 阶段视图），见 [03-rightbar-overview-and-incident.svg](../UI/03-rightbar-overview-and-incident.svg)；
     - **「作业对账」**（`Operation/Wait` 防重发账本、原键 Lookup 对账、`physical_holds` 物理互斥锁与续办队列），见 [04-rightbar-reconcile-and-locks.svg](../UI/04-rightbar-reconcile-and-locks.svg)；
     - **「双覆盖与证据」** 与 **「回执与资产」**（D-19 双分母覆盖、独立 NHC 复检、工作区 `outputs/` 哈希验真、三元硬件台账与 7d 趋势），见 [05-rightbar-coverage-and-assets.svg](../UI/05-rightbar-coverage-and-assets.svg)。
5. **原生设置弹窗内容页（`settings.section` 仅注册唯一入口「`Cluskit 运维`」）**：
   - **100% 复用 `824×752` 原生 `ui-settings` 弹窗**——左栏只增加 **一个** 独立导航入口 **「Cluskit 运维」**，右侧通过顶部分段页签切换 4 个完整子页面：
     - 子页 1：**「受控 MCP 管理」**（[06-settings-mcp-gateway.svg](../UI/06-settings-mcp-gateway.svg)）— **完整替代其他已安装 MCP 管理插件**，覆盖增删配置（新增/编辑模态框见 [12-settings-mcp-add-config.svg](../UI/12-settings-mcp-add-config.svg)，支持 `stdio` / `ssh_stdio` Remote Stdio / `streamable_http & http_sse`）、环境变量遮盖、离线握手、能力同步、逐工具审查、只读试调及 **「开放范围：个人运维助手 / 同步开放给普通会话」** 控制（零侵入普通会话 UI）；
     - 子页 2：**「模型策略」**（[10-settings-model-policy.svg](../UI/10-settings-model-policy.svg)）— 直接从 DSH 原生 `设置 → 模型` 池中选取模型，分别绑定 **`路由 (Router)` / `执行 (Worker)` / `盲测评测 (Eval)`** 三阶段模型及 **`仅确定性查询（零模型）`** 模式，明确新策略仅对新任务或下回合生效；
     - 子页 3：**「备份与恢复」**（[07-settings-backup-and-quarantine.svg](../UI/07-settings-backup-and-quarantine.svg)）— v3 SHA-256 备份导出/导入、定期策略与 **「恢复隔离中」** 解除台；
     - 子页 4：**「Skill 管理」**（[08-settings-rsi-and-skills.svg](../UI/08-settings-rsi-and-skills.svg) 与 [13-settings-skill-import-and-viewer.svg](../UI/13-settings-skill-import-and-viewer.svg)）— **说明：日常记忆整理与「标记为纠正」主要在个人运维助手对话内自然完成，此处设置页聚焦 Skill 手动多形态导入、正文/资源只读查看、三组离线盲测审查、签核生效与回滚管理**。
6. **补充完整闭环右栏页签（资产拓扑 + 已受理基准修订预演 + 零模型确定性兜底）**：
   - 见 [11-rightbar-topology-and-benchmark-revise.svg](../UI/11-rightbar-topology-and-benchmark-revise.svg)：补齐「打开资产拓扑视图」（机架/节点/IB 拓扑与「全部」＋八态过滤、定时发现状态）与「已受理基准修订预演（`reviseBenchmark` 锁定已派发、仅改未派发测项）」以及未配置模型时的纯确定性运维操作界面。

#### 2.1.1 UI 实测对齐、组件一致性与中文文案硬性规范

1. **先实测 DSH Web 再画图/编码**：任何新页面或组件设计前，必须运行本地 `dsh web` 或核对 `third_party/deepseek-harness` 源码 DOM 与 CSS 尺寸（如右栏宽 `380px`、页签栏总高 `38px` / `.tabStrip` 内容带 `28px` / 右侧三钮 `.iconButton` `28×28px` + `15×15px` 矢量图标、弹窗 `824×752`），严禁凭空编造结构或用缩放失真的文字代替标准矢量图标。
2. **全局跳转去向明确、按钮与资产状态标签统一**：所有触发打开右侧详情的按钮统一命名为 **`查看详情`**；所有跨视图动作钮（如 `05` 号图「打开资产拓扑视图」→ 右栏 DockKit「资产台账与拓扑」Tab、「查看完整性能曲线」→ 右栏新建「性能曲线」Tab、「在『文件』页签打开报告」→ 切至原生「文件」Tab）必须在页面与 `docs/UI/README.md` 建立清晰映射；全部八种资产生命周期状态无论出现在交互卡片还是右侧栏中，**必须全部渲染为统一样式的圆角状态 Tag 胶囊**（如 `[待复核] → [待调试]`），严禁使用普通纯文本混排；列表行状态与权限标签必须按固定纵轴右对齐或等宽列对齐。
3. **面向用户的通俗中文文案**：UI 界面（标题、徽标、状态胶囊、提示）**禁止**直接暴露内部代码字段或布尔表达式（禁止出现 `observe_only=true`、`readOnlyHint=true`、`destructiveHint=true`、`WAIT_RUNNING`、`recovery_quarantine` 等技术符号），必须转为易懂中文（如 **`仅只读观测`**、**`已验只读`**、**`危险写操作`**、**`远端运行中`**、**`恢复隔离中`**、**`待复审`**）。
4. **「工作区」概念归属明确**：`plugin-ops-ui` 中的工作区直接复用 DSH 会话自身的 **`workingDirectory`**（对应 DockKit 原生 `文件` Tab 与会话面板「环境」路径），`materials/` 与 `outputs/` 即是个人运维助手专属工作目录下的两个受控子目录。
5. **恢复隔离全局警示与 `stale` 漂移显性联动**：
   - 当 `ops.db` 处于 `recovery_quarantine = true` 时，个人运维助手时间线顶部必须渲染**阻断警示横幅**（「当前处于恢复隔离期：历史作业可原键查证，已暂停新派发与定时发现 · `前去解除隔离`」），直达 `07` 号图；
   - 当硬件换件或拓扑变更触发 UModel 漂移后，[08-settings-rsi-and-skills.svg](../UI/08-settings-rsi-and-skills.svg) 的对应 Skill 列表行与对话中按需展开的「记忆来源（限 180 字摘录）」必须显示琥珀色 **`待复审`** 徽标并暂停自动注入，直到人工复审恢复。

#### 2.1.2 双轨任务推进与卡片按钮职责全表（运行时直推 vs. Agent 介入）

> **本次对齐（原约束 → 新约束 → 原因）**：发现、基准和 NHC 只允许人工配置 → Track B 允许模型提议经目录核验的草稿，Track A 在操作者批准后推进 → 既能理解意图，也保持业务状态、原键复验与物理证据确定。

模型可调用 `ops_propose_discovery_plan`、`ops_propose_benchmark`、`ops_propose_health_check`；各自的原生审批显示连接、工具、风险、参数与摘要，不能依模型自行下发。定时发现出现持续失败或工具变化时通知助手重新选工具。第三方发现仍复用既有的发现候选纳管业务卡；工具的逐调用批准使用宿主原生 Approval，而不是占用既有业务 ActionCard 槽。

| 界面位置 | 按钮 / 动作 | 执行轨道 | 执行机制与结果联动 |
| :--- | :--- | :--- | :--- |
| 发现复核卡 | `确认纳管合规节点` / `暂缓忽略` | **Track A（直推，免 Agent）** | RPC 核验发现租约 → `ops.db` 短事务入库为`待调试` → 原地结算原卡 + 发变更轻通知 |
| 基准预演卡 | `锁定机台并启动基准` | **Track A（直推，免 Agent）** | 检查 `physical_holds` 互斥与指纹 → 落盘 `Operation` 并派发至已审基准适配器 → 原地转`远端运行中` |
| 基准预演卡 | `修订测项预演`（口头改参） | **Track B（Agent 介入）** | 将目标任务写入 Composer 引用，由 Agent 只读核算差异并产出新版预演卡（再走 Track A） |
| POD 交付卡 | `仅签署完成验收` / `确认上线切换在役` | **Track A（直推，免 Agent）** | 核查双覆盖、NHC 证据未过期及无换件降级 → 短事务切`在役` + 释放占用锁 |
| MCP 审查卡 | `重新握手校验` / `保存选中只读工具` | **Track A（直推，免 Agent）** | `plugin-ops-mcp` 握手比对摘要 → 更新授权与暴露策略（立即刷新普通会话工具集） |
| 成果发布卡 | `确认发布至工作区` / `拒绝写入` | **Track A（直推，免 Agent）** | 比对旧文件哈希 → 同目录临时文件原子重命名写入 `outputs/` → 原地结算 |
| 图表查询卡 | `切换明细数据表` / `导出 CSV` | **本地客户端计算** | 仅对当前已授权卡片可见数据本地切表或导出 CSV，不调模型、不发远程改库 |
| 右栏「概览/故障」 | `暂停` / `恢复` / `推进维护步骤` | **Track A（直推，免 Agent）** | 更新 `control_intent` / `incident_steps` → `agent.abort()`；步骤 2 根因分析走 Track B 只读调查 |
| 右栏「作业对账」 | `原键 Lookup 核对` | **Track A（直推，免 Agent）** | 在原提供方按 `request_key` 查询状态并接回 Wait 或结案（不重发新作业） |
| 右栏「双覆盖与证据」| `重跑独立 NHC 复检` | **Track A（直推，免 Agent）** | 通过已审 NHC 绑定触发确定性健康复检（禁止大模型口头代替复检） |
| 右栏「回执与资产」| `在对话中引用续办` / `标记为纠正` | **Track B（填入/沉淀）** | 填入 `@task` 到 Composer 待用户发问，或写入纠正样本供设置页离线重放 |
| 设置页 | MCP 开放开关 / `导出或恢复备份` / `解除隔离` / `签核或回滚 Skill` | **Track A（直推，免 Agent）** | 纯管理配置与确定性后端服务直连，零 LLM 介入 |
| 任一位置 | **`查看详情`** | **前端导航联动** | 打开/切换右栏 DockKit「事项详情」Tab 到对应事项；完整保留主输入框草稿与滚动位置 |

### 2.2 单一持续时间线下的多任务防膨胀机制

由于每个时刻只有一条活跃的个人运维助手时间线，必须防止多任务并发推进把模型上下文迅速撑爆：
1. **主时间线只留“摘要 + 卡片指针”**：模型回复正文与 `ActionCard` 仅保留当前决策摘要与状态徽标；繁重的逐节点实测表格、原始 `Cluskit2` 日志、拓扑明细全部留在 `ops.db`，按需在右侧「事项详情」Tab 渲染或通过只读查询按切片取用；
2. **显式目标靶向（`conversation.input.dock` 选定 / `@task` 续办）**：在时间线中可针对某一运行中或已暂停事项补充要求、调优先级或执行控制（经由 `task_followups` 绑定准确 `target_task_id` 与 `control_revision`），不会误伤同时间线上的其他并行事项；
3. **上下文压缩与结构化重注入**：复用 `dsh-compaction-basic` 自动折叠过期轮次，并在每轮 `agent/pre-step` 从 `ops.db` 注入精简的“当前活跃/待决定事项索引摘要”，确保时间线连续运行数周依然保持低 Token 消耗与准确的任务指向。

#### 2.2.1 消息顺序、卡片原地持续更新、轻通知与轮询原理

静态 SVG 无法表达动态状态流转，以下前端运行态行为为强约束契约（必须完整实现并纳入 Playwright E2E 回归）：
1. **严格顺序提交与乐观上屏**：
   - 主时间线按持久 `seq` 单调递增排序；用户发送消息立即携带幂等 `request_key` 乐观上屏（清空已发输入，保留未发草稿与显式目标）；
   - 状态低于 `400ms` 显示「发送中…」，超过 `400ms` 自动转为「正在理解意图…」，后端持久化返回后按原 `request_key` **原地替换**为正式记录；发送失败原地保留并仅允许「重试 / 放回输入框 / 移除」；
   - 后台 SSE 增量流（`message.delta` / `reasoning.delta`）或状态轮询**严禁**插入重复用户气泡、**严禁**改变历史消息 `seq` 顺序。
2. **卡片原地更新 + 状态变更轻通知联动**：
   - 每个运维事项 / 决策卡绑定唯一稳定锚点 `(task_id, anchor_turn_id)`；
   - 当远端基准进度推进（`42% → 68%`）、`nhc` 复检完成或用户在右侧详情页通过 Track A 完成操作时：**消息流中的原任务卡片直接原地刷新状态与进度条**（不刷屏追尾）；同时在时间线顶部或通知栏弹出一行**非阻断变更轻通知**（例如「T-2041 进度更新至 68% · `查看详情`」），点击 **`查看详情`** 立即打开右侧 DockKit 详情面板；
   - 仅当产生真正新的用户指令、模型新一轮完整应答或新的跨阶段确认单时，才在消息流底部追加新 Turn；已解决的卡片遇到迟到或重复观测回包时保持终态幂等，**绝不重开**。
3. **锚定定位、贴底保护与草稿保持**：
   - **48 px 智能贴底**：仅当用户视口距离底部 `≤ 48px` 且未处于特定消息锚定阅读态时，新到达消息才自动滚到底部；若用户正在上翻历史或查看早期卡片，Composer 上方 `10px` 浮出全圆角「回到底部 / 新消息」胶囊而不强行拉走视角；
   - **「定位消息」跳转**：在 `conversation.input.dock` 活跃事项清单中点击某事项的「定位」按钮时，平滑滚动至该 `anchor_turn_id` 对应消息/卡片并给予短时高亮描边提示，同时**完整保留**底部原生 Composer 内已输入草稿、待发材料及 `@task` 靶向选择；
   - **右侧 Tab 联动不丢上下文**：打开、关闭或在不同事项间切换 DockKit「事项详情」Tab 时，不清空草稿、不改变主对话滚动位置；按 `Esc` 或关闭右侧栏时焦点回到原触发控件。
4. **为什么需要「按任务类型分级单飞轮询 / 控制面失联才转待核对 / 切走立即中止」（D-19）**：
   - **先区分两个概念——「控制面存活」≠「算力求解产出新输出」**：
     - 联机多节点 HPL 或大内存 CPU HPL 等重负载基准，单步求解期间可能 **10 多分钟**都没有新的进度行或输出，这完全属于正常运行，**绝不能因为算得慢没有新输出就把任务判成「待核对」**；
     - 系统监测的是**控制面接口是否还活着**（本地运行时/Cluskit2 控制面只需能回答“作业号 `cb_job_xxx` 仍在远端运行中”），只有当控制面查询本身连续超时或报错失联时，才进入「待核对」保护态；对算得慢的重负载作业，允许长时间进度无变化但仍显示「远端运行中」。
   - **分级轮询与阈值矩阵（按任务类型自动匹配）**：

| 任务类型 | 单飞轮询间隔 | 控制面接口失联转「状态待核对」阈值 | 无新进度提示阈值（仅提示，不中断） |
| :--- | :--- | :--- | :--- |
| **快速查证 / 发现扫描 / 独立健康复检** | **3.5 秒** | 连续失败 **`> 15 秒`** | `> 60 秒` 提示检查目标节点响应 |
| **常规集群基准（RCCL / STREAM / OSU / GEMM / HSL）** | **5 秒** | 连续失败 **`> 30 秒`** | `> 3 分钟` 提示处于长测项阶段 |
| **重负载长耗时基准（联机多节点 HPL / 大内存 CPU HPL / HPCG）** | **10 秒** | 连续失败 **`> 60 秒`** | **`> 10 分钟`**（大矩阵求解静默属正常） |

   - **单飞（Single-Flight，同时只许飞一个请求）**：前一次控制面查证若卡住还没回来，到下一个周期**绝不叠加发第二个请求**，避免慢回包堆积后倒灌覆盖新状态；
   - **关闭/切换瞬间中止在途请求（`AbortController`）**：切走事项或关掉右栏瞬间掐断旧请求并清掉定时器，防止旧事项延迟回执覆盖当前页面。

### 2.3 HPC / AI 性能图表精确数据规则（必须完整移植）

直接移植 `Cluskit/web/src/assistantCharts.ts`、`benchmarkChartData.ts`（基于 `Recharts` 折线/散点/柱图 + 自定义 React `Heatmap` 有向矩阵），严格遵守原视觉与口径契约：

| 基准/运维图表 | 数据映射与呈现契约 |
| :--- | :--- |
| **HPL / HPL-MxP** | 横轴为已处理矩阵列比例；分别表达单步、累计与最终 `Rmax` 以及残差/精化结果；**缺少正式表头时不画实测曲线** |
| **RCCL / OSU / STREAM** | RCCL/OSU 以实际消息大小为横轴（OSU barrier 仅标量）；RCCL 保留 placement、数据类型、规约/root，分开 `AlgBW`、`BusBW`、延迟与错误；STREAM 区分 CPU (`Copy/Scale/Add/Triad`) 与 DCU (`Copy/Mul/Add/Triad/Dot`)，带宽与 `min/avg/max` 时长分开 |
| **HPCG / GEMM / HSL / ROCm** | 仅有终值时使用点图或柱图，`INT8 TOPS` 与 `FLOPS` 分开；**HSL** 使用有向热力矩阵展示 `源节点:卡 × 目标节点:卡`；**ROCm** 展示单向/双向带宽、可达性与 NUMA 距离（绝不按节点顺序猜测 MPI rank） |
| **趋势、节点与故障** | 在役率折线图 + 5 类堆叠故障柱图；无覆盖/未测/0 值使用读屏与表格显式区分；断线或缺轮留空（不线性插值补齐） |
| **交互与导出** | 图例为可键盘操作按钮，与下方明细表共享选中态；悬浮、切表与缩放本地完成；仅允许导出当前可见卡片与时间区间的 CSV |

---

## 3. 工作区交付与 RSI 经验进化闭环（`plugin-rsi-eval`）

### 3.1 `materials/` 与 `outputs/` 交付验收

- **输入材料（`materials/`）**：继续支持在工作区 `materials/` 选入 UTF-8 `.md/.txt/.log/.csv/.tsv/.json/.yaml/.yml`（单轮最多 4 份 × 32 KiB 快照）或 10 MiB 分片文件；文本按数据注入上下文，禁止主动执行或内联活性 HTML/SVG；
- **成果发布与验收（`outputs/`）**：生成成果先入 `artifacts`；写入工作区 `outputs/` 必须经 `publications` 预览（展示新建或覆盖 Diff、目标路径与 `expected_old_sha256`，24 小时有效期），经用户明确确认后使用同目录临时文件原子重命名；最终任务验收重新读取 `outputs/` 文件核对 `SHA-256`，文件缺失或被篡改时阻止验收。

### 3.2 个人记忆、经验候选与 Skill 三组重放评测

充分利用 `dsh` 原生的 `dsh-session-query` 与 `dsh-skill-filesystem`，构建透明可控的经验闭环：
1. **记忆与经验来源**：
   - `memories` 表保存显式记住的偏好与长期规则（可编辑、置顶、删除，并在模型请求前按范围匹配注入）；
   - 任务验收通过或用户对某条助手回复点击「标记为纠正」（可附带旧版反例 `counter_artifact_id`）后，自动沉淀为 `experience_candidates`。
2. **三组离线盲测重放（`evaluate-experience`）**：
   - 从评估用例 JSON（含 `goal`、`scope_label`、`prompt`、`required_text`、`forbidden_reuse`、`holdout_task_ids`）出发，排除留出任务来源后，调用**同一个固定模型**、在**禁用一切工具**的纯文本环境下对比三组：
     - 组 A：无经验基线；
     - 组 B：现行生产策略；
     - 组 C：含保留候选经验。
   - 产出结构化报告（成功率、命中 `forbidden_reuse` 误用率、已知 Token 覆盖与耗时）。
3. **Skill 手动 4 形态导入、只读内容查看与提案签核**：
   - **手动导入 4 种来源形态**（对齐原 Cluskit `SkillBundleFile.ts` / `skill_bundle.go`，界面见 [13-settings-skill-import-and-viewer.svg](../UI/13-settings-skill-import-and-viewer.svg)）：
     1. 单个 `SKILL.md` 文档（上限 `48 KiB`）；
     2. 单目录（根目录含 `SKILL.md`，附带 `references/`、`assets/`、`scripts/` 等资源）；
     3. ZIP 压缩包（支持根目录直接包含 `SKILL.md` 或单层外包目录，拒绝符号链接、隐藏文件与加密包）；
     4. **两层/多层目录批量多 Skill 扫描**：前端递归扫描（`maxDepth = 8`、`maxCandidates = 32`、单包 `≤ 128` 文件 / 单文件 `≤ 1 MiB` / 单包 `≤ 4 MiB` / 批量总计 `≤ 32 MiB`），自动忽略 `.DS_Store`、`._*`、`__MACOSX`；展示全部候选供勾选与设置作用域；
   - **预检 → 惰性草稿落库与内容只读查看**：逐项或批量走离线预检（返回文件角色 `main / reference / asset / script`、字节数、`source_sha256`、`preview_binding`），确认后仅保存为**未启用草稿**（附带脚本/HTML/SVG 均保持惰性，禁止自动执行或直接注入模型）；点击任一已保存 Skill 可在「Skill 管理」详情区复用 `ui-sidebar-documentpreview` 风格切换 **`渲染预览` / `SKILL.md 源码`** 并只读浏览 `references/`、`scripts/`、`assets/` 资源清单；
   - **RSI 提案签核与漂移联动**：仅当离线重放存在“候选成功且现行失败”的配对用例且正文重放无退步时，才开放「确认生效」，经人工签核写入 `dsh-skill-filesystem`；若底层 `ops.db` 发生硬件换件或拓扑边变更，受影响 Skill 自动标记 **`待复审（stale）`**（详见 [07-统一对象模型上下文与记忆RSI规范](07-统一对象模型上下文与记忆RSI规范.md)）。
