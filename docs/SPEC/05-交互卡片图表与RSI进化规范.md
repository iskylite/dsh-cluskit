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
| `clusclaw.discovery.admit` | 发现候选纳管卡 | 保持 DSH 卡片圆角与层级；行内紧凑展示硬件三元徽标（SN/UUID/MAC）、冲突警示胶囊与位置/归属行内编辑 | `discovery_candidates` + `ops_assets` |
| `clusclaw.benchmark.preview` | 基准受理/修订预演卡 | 展示 `snapshotDigest` / `reviseBenchmark` 差异、物理占用检测状态、测项清单与跳过说明 | `benchmark_plans` + `physical_holds` |
| `clusclaw.pod.delivery` | POD 验收与上线卡 | 展示双分母覆盖条（受理基线 vs 修订计划）、NHC 独立复检状态与「验收 / 上线」分段确认按钮 | `pod_deliveries` + `pod_acceptance_evidence` |
| `clusclaw.mcp.review` | 受控 MCP 工具审查卡 | 清晰区分 `readOnlyHint: true` 绿标工具与被拦截写工具（`destructiveHint` / 未声明注解），支持一键同步/逐项开关 | `mcp_connections` + `mcp_connection_tools` |
| `clusclaw.publication.save` | 工作区 `outputs/` 写入审批 | 内嵌 DSH 原生 `DiffBlock` 风格差异预览与 `SHA-256` 摘要绑定 | `publications` |
| `clusclaw.ops.query_card` | 只读事实卡与性能图表卡 | 嵌入 Recharts 折线/散点/柱图或 HSL/ROCm 热力图矩阵（支持图例联动、悬停与 CSV 导出） | `ops.db` 只读投影 |

---

## 2. 专业性能图表与运维界面（`plugin-ops-ui`）

`dsh` 前端（React 19 + `ui-slots` + `ui-dockkit`）与原 `Clusclaw/web/src` 技术栈完全一致（均为 React 19 + TypeScript + Vite），业务逻辑与数据处理函数可直接复用，但**视觉语言与交互控件 100% 对齐实测运行态的 DeepSeek Harness 原生 Design Tokens**（核对自 `third_party/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css`、`ui-action-cards/src/client/Card.module.css` 与本地 `dsh web` 实测页面）：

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

遵循 **「最大化复用 DeepSeek Harness 原生组件、零重复造轮子」** 原则——**严禁**覆盖 DSH 任何 `single` 级整块外壳槽位（`root`、`sidebar`、`rightbar`、`main.conversation`、`conversation.header`、`conversation.composer.bar`、`settings.header`），**不单独发明自定义 Composer、消息列表或多余的“发起任务”独立入口按钮**；`plugin-ops-ui` 仅向以下官方扩展位注入内容，桌面端以 **1280 × 820（最小 1100 × 700）** 为基准：

1. **左侧栏固定入口（`sidebar.panellist` + `sidebar.panellist.trailing`）**：
   - 在与「插件」「自动化任务」同级的全局导航区注册 **「个人运维助手」**（携带待决/阻塞计数小角标），完全复用 `ui-sidebar` 的行高、选中灰色胶囊与折叠态行为；
   - 点击该入口后，直接通过 `SessionProvider` 绑定唯一持久的 `assistant_session_id`，**100% 复用 DSH 原生 `ui-conversation` 渲染**（原生 `对话 / 轨迹` 顶部标签页、原生消息流、原生 `@` / `/` 补全、`+` 附件与底部浮动 Composer，**无额外重造的聊天壳或“+ 发起运维”独立入口**）；
   - 下方「工作区与普通会话树」100% 保留 DSH 原生样式与交互。
2. **原生 Composer 上方活跃事项清单（`conversation.input.dock`）**：
   - 在个人运维助手会话中，直接挂载在 DSH 原生 Composer **正上方**的 `conversation.input.dock` 槽位（对齐原生 `TodoPanel` / `QueueDock` 的折叠交互与样式），渲染 **「活跃运维事项清单」**：
     - **折叠态**：单行显示分类汇总计数（如 `2 待确认 · 1 运行中 · 2 已验收`）与展开箭头；
     - **展开态**：逐行展示当前活跃/待决定/调查中的运维事项（任务号、名称、实时阶段/进度胶囊），每行右侧直接提供两个确定性快捷动作：**「定位消息」**（滚动并高亮消息流中的锚定卡片）与 **「右侧详情」**（打开或切换右侧 DockKit「事项详情」Tab），以及「快捷续办」（在 `@task` 显式目标中选中该事项，效果见 [01-assistant-conversation-and-task-dock.svg](../UI/01-assistant-conversation-and-task-dock.svg)）。
3. **对话内交互卡片与图表（`conversation.chat.turnTail` + `ActionCardRegistry` + `conversation.chat.markdown.fence`）**：
   - 全部 6 类 `ActionCardKind`（发现候选纳管、基准预演、POD 交付门禁、受控 MCP 审查、工作区成果发布审批、性能图表与热力矩阵）严格遵循 `Card.module.css` 与 `#0F1115` 主按钮规范（效果见 [02-action-cards-complete.svg](../UI/02-action-cards-complete.svg)）。
4. **右侧栏专属标签页（`ctx.sidebarRightTabs.register()` + `sidebar.right.pane.tab` + `sidebar.right.pane.tab.title`）**：
   - **100% 复用 DSH 原生右侧栏（DockKit）外壳**——顶部的标签栏、分栏、全屏、收起按钮以及原生「开始 / 工作区文件 / 终端 / 文档预览」标签全部保留原样，**仅定制我们注册的「事项详情」Tab 内部页面**；
   - 点击时间线卡片或 `conversation.input.dock` 中的「右侧详情」时按需打开或聚焦该 Tab（`380–412px` 宽），内部以干净的白色/浅灰卡片组织 4 个功能子页签：
     - **「概览」**（含资产九态跃迁、目标节点、暂停/恢复/续办控制与**故障五步调查 `observe_only=true`** 阶段视图）与 **「作业对账」**（`Operation/Wait` 防重发账本、原键 Lookup 对账、`physical_holds` 物理锁表），见 [03-rightbar-task-overview-and-reconcile.svg](../UI/03-rightbar-task-overview-and-reconcile.svg)；
     - **「双覆盖与证据」**（D-19 双分母覆盖对比、逐测项状态、独立 `nhc` 健康复检、24h 证据有效期与换件降级拦截）与 **「回执与资产」**（`materials/` 快照、`outputs/` SHA-256 验真、SN/UUID/MAC 三元硬件台账、7d 趋势与只读拓扑），见 [04-rightbar-coverage-evidence-and-assets.svg](../UI/04-rightbar-coverage-evidence-and-assets.svg)。
5. **原生设置弹窗内容页（`settings.section` + `settings.section.icon`）**：
   - **100% 复用 `ui-settings` 原生设置弹窗壳**（居中 `824×752` 白框、`设置 / 打开配置文件 / ×` 顶栏与左侧垂直导航），**仅向 `settings.section` 注册并定制设置页右侧内容区**：**受控 MCP 网关**（stdio/HTTP、离线握手、`readOnlyHint` 逐工具授权与遮盖规则）、**备份恢复与隔离**（v3 SHA-256 清单导出/导入与 `recovery_quarantine` 解除台）、**RSI 经验与 Skill 提案**（经验候选列表、三组离线盲测重放指标对比与 Skill 签核生效/回滚，效果见 [05-settings-sections-and-ordinary-mcp.svg](../UI/05-settings-sections-and-ordinary-mcp.svg)）。
6. **普通会话按需 MCP 轻量开关（`conversation.input.right`）**：
   - 仅在普通会话的原生 Composer 右下工具栏增量挂入极简「只读 MCP」胶囊开关（**默认关闭 / 0 工具**）；点击弹出浮层按会话显式勾选已通过 C-02 正向证明的只读工具，不影响普通会话任何原生体验（见 [05-settings-sections-and-ordinary-mcp.svg](../UI/05-settings-sections-and-ordinary-mcp.svg) 下半部分）。

### 2.2 单一持续时间线下的多任务防膨胀机制

由于「个人运维助手」长期只有一条连续时间线，必须防止多任务并发推进把模型上下文迅速撑爆：
1. **主时间线只留“摘要 + 卡片指针”**：模型回复正文与 `ActionCard` 仅保留当前决策摘要与状态徽标；繁重的逐节点实测表格、原始 `Cluskit2` 日志、拓扑明细全部留在 `ops.db`，按需在右侧「事项详情」Tab 渲染或通过只读查询按切片取用；
2. **显式目标靶向（`conversation.input.dock` 选定 / `@task` 续办）**：在时间线中可针对某一运行中或已暂停事项补充要求、调优先级或执行控制（经由 `task_followups` 绑定准确 `target_task_id` 与 `control_revision`），不会误伤同时间线上的其他并行事项；
3. **上下文压缩与结构化重注入**：复用 `dsh-compaction-basic` 自动折叠过期轮次，并在每轮 `agent/pre-step` 从 `ops.db` 注入精简的“当前活跃/待决定事项索引摘要”，确保时间线连续运行数周依然保持低 Token 消耗与准确的任务指向。

#### 2.2.1 消息顺序、卡片原地持续更新与滚动/轮询行为契约

静态 SVG 无法表达动态状态流转，以下前端运行态行为为强约束契约（必须完整实现并纳入 Playwright E2E 回归）：
1. **严格顺序提交与乐观上屏**：
   - 主时间线按持久 `seq` 单调递增排序；用户发送消息立即携带幂等 `request_key` 乐观上屏（清空已发输入，保留未发草稿与显式目标）；
   - 状态低于 `400ms` 显示「发送中…」，超过 `400ms` 自动转为「正在理解意图…」，后端持久化返回后按原 `request_key` **原地替换**为正式记录；发送失败原地保留并仅允许「重试 / 放回输入框 / 移除」；
   - 后台 SSE 增量流（`message.delta` / `reasoning.delta`）或状态轮询**严禁**插入重复用户气泡、**严禁**改变历史消息 `seq` 顺序。
2. **卡片原地持续更新（In-Place Card Reconciliation，不刷屏追尾）**：
   - 每个运维事项 / 决策卡绑定唯一稳定锚点 `(task_id, anchor_turn_id)`；
   - 当远端进度推进（例如 `Cluskit2` 基准 `42% → 68%`）、`Operation/Wait` 阶段迁移、`nhc` 独立复检回传、或用户在右侧详情页完成受理/暂停/恢复时，客户端通过响应式 Store 与 `ActionCardKind.reconcile()` **原地刷新原锚定卡片的内容与状态胶囊**，**禁止**每次轮询都在时间线末尾追加新卡片把旧聊天顶走；
   - 仅当产生真正新的用户指令、模型新一轮完整应答或新的跨阶段确认单时，才在消息流底部追加新 Turn；已解决的卡片遇到迟到或重复观测回包时保持终态幂等，**绝不重开**。
3. **锚定定位、贴底保护与草稿保持**：
   - **48 px 智能贴底**：仅当用户视口距离底部 `≤ 48px` 且未处于特定消息锚定阅读态时，新到达消息才自动滚到底部；若用户正在上翻历史或查看早期卡片，Composer 上方 `10px` 浮出全圆角「回到底部 / 新消息」胶囊而不强行拉走视角；
   - **「定位消息」跳转**：在 `conversation.input.dock` 活跃事项清单中点击某事项的「定位」按钮时，平滑滚动至该 `anchor_turn_id` 对应消息/卡片并给予短时高亮描边提示，同时**完整保留**底部原生 Composer 内已输入草稿、待发材料及 `@task` 靶向选择；
   - **右侧 Tab 联动不丢上下文**：打开、关闭或在不同事项间切换 DockKit「事项详情」Tab 时，不清空草稿、不改变主对话滚动位置；按 `Esc` 或关闭右侧栏时焦点回到原触发控件。
4. **单飞轮询与失联降级（D-19）**：
   - 仅当「事项详情」Tab 处于可见态或主时间线有未完结运行态卡片可见时，启动 **3.5 秒**单飞（single-flight）定时核对轮询；
   - 若连续失败超过 **7 秒**，卡片与右侧 Tab 状态胶囊自动降级标注 **`待核对`**（只读保留最后可信事实，禁止自动重派）；
   - 一旦用户关闭、切走 Tab 或切换事项，**立即 `AbortController.abort()` 作废一切在途响应并清理定时器**，彻底杜绝旧请求覆盖新事项面板的竞态问题。

### 2.3 HPC / AI 性能图表精确数据规则（必须完整移植）

直接移植 `Clusclaw/web/src/assistantCharts.ts`、`benchmarkChartData.ts`（基于 `Recharts` 折线/散点/柱图 + 自定义 React `Heatmap` 有向矩阵），严格遵守原视觉与口径契约：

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
3. **Skill 提案与签核生效**：
   - 仅当报告存在“候选成功且现行失败”的配对用例时，允许生成 Skill 提案；
   - 执行正文重放对比（无退步且无新增误用）后，才开放「确认生效」，经人工签核（校验 `proposal_id`、`version`、`revision`、`sha256`）将正式 `SKILL.md` 写入 `dsh-skill-filesystem` 生效目录；支持一键回滚或停用。
