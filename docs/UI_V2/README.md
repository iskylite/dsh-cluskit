# `docs/UI_V2` — 个人运维助手 V2 全量 29 张视觉与交互设计图集（00–29，不含已移除 03）

本目录存放基于 **「四层解耦（能力提供 × 主助手协调 × 执行 Worker / 受控 Subagent × 运行时安全管控）+ 统一资源模型（UModel）+ 三层并发与动态 TaskFlow 编排 + Composer 权限控制 + 右侧栏 5 类纯粹多 Tab 详情与管控中心 + Watchdog 监控与 AI 报错分析」** 全量重构的 **29 张 SVG 设计原型（`00`–`29`，`03` 已移除直接复用原生会话）**。

> **100% 覆盖声明**：旧目录 [`docs/UI`](../UI/README.md) 仅保留 V1 历史归档（`00`–`32`，早期过渡草图 `33–37` 已清理）；本目录 `docs/UI_V2` 已按 V2 最终架构、Patch 1 及 **Patch 2（万卡规模容量基线、单任务两阶段闭环、全领域任务详情统一 `⋯` 收归标题行、步骤详情分层渲染）** **无遗漏**全量同步，对应正式设计文档 [《个人运维助手-V2架构与交互重构设计.md》](../个人运维助手-V2架构与交互重构设计.md)、[《V2补丁1》](../个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md) 及 [《V2补丁2》](../个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md)。

---

## 1. 核心架构、DSH 原生复用铁律与制图标准

1. **100% 复用 DSH 原生 UI 外壳与公开组件（严守框架边界）**：
   - **不改左侧栏，不改右侧栏 `38px` 顶栏**：所有 V2 设计严格收敛在 **中间会话区（`#FFFFFF`）+ 右侧栏 `ui-dockkit` 内容区（严禁修改 DSH 38px 框架顶栏，插件仅注册 Tab 标题与渲染内容区）+ 设置弹窗**；统一资源台账挂在右栏 DockKit「开始」页并支持右上 `⛶` 全屏展开宽表。
   - **保留原生「对话 | 轨迹」顶栏 + 最新灵动岛「任务 N」**：中栏顶栏完整保留 DSH 原生 `对话 | 轨迹` 一级切换（享有全宽审阅空间，不藏入 `···`）；右上角复用 DSH 最新灵动岛 `SessionPanelToggle`（有活跃任务时显示 `[• 任务 N]` 胶囊，点击展开 3 级任务树浮窗）。
   - **Composer 与权限选择器**：1:1 复用 `ui-conversation/InputBar.tsx` + `ui-permission-presets/PermissionSelect.tsx`（`仅可查看` / `工作区内修改` / `完全权限` / `自动审查 EXP`[推荐默认]）+ 紧凑无留白原生 `RiskConfirmation`；彻底移除 Composer 上方冗余 `TodoPanel`（由右上角灵动岛「任务 N」唯一承担任务清单），并归零空 Dock 占高使 Composer 下移贴底。
   - **Worker / Subagent 实时投影**：100% 复用 `ui-subagent/sidebar-chat` + `SubagentHeaderLineage` + `SubagentReadOnlyComposer`。
   - **设置内容区（不画、不改宿主左菜单）**：全部设置类 SVG（`08`/`15`/`16`/`17`/`23`）**仅绘制「Cluskit 运维」右侧插件内容区（自原生 `SegmentedTabs` 起）**，不绘制 DSH 设置弹窗左侧系统菜单栏与外框，避免实施 Agent 误改宿主菜单栏。
   - **右侧栏 5 类纯粹 Tab（职责不混杂）**：① `任务详情`（`cluskit-matter-detail`）、② **独立 `步骤详情`（`cluskit-trace-detail`，从轨迹或失败节点点开，红框置顶完整报错诊断，与任务详情双向互链）**、③ `Worker / Subagent 实时投影`、④ `统一资源台账 / 资产详情`（4 子 Tab + `⛶` 全屏）、⑤ `Skill 评测对比 / 曲线 / 文件`。
2. **助手气泡 + 引用回复双层投递 + 全场景表格化 + 外置标注制图标准**：
   - **气泡精细状态与一次性引用条**：每条用户气泡下方展示 6 种精细状态；助手回复底栏提供 `引用回复` 图标钮，复用原生 Composer `accessory` 单槽位精准区分 **Tier 1 待办直投** 与 **Tier 2 锚定续聊**，发送后立即清空（详见 `24`）。
   - **显式助手气泡与表格优先**：助手自然语言回复带浅灰气泡（`#F4F5F7`），多字段资产、配置差异、候选设备、工具策略与节点明细一律表格呈现；资产台账支持直接展开查看「绑定模板完整内容（含 `runc` 算例）」。
   - **紧凑空间统一图标按钮**：表格操作列与紧凑节点卡采用 `22×22` / `28×28` 清晰矢量图标按钮（悬停显示中文 Tooltip），节省横向空间、避免文本拥挤。
   - **纯 UI vs 外部标注栏分离**：左侧为 **100% 纯真实产品界面**，右侧独立标注边栏用编号圆点 `①②③` + 虚线箭头说明设计意图；**全部 29 张 SVG 底部均统一追加「原型外标注 · 按钮动作与跳转路由」虚线规范卡（不属真实 UI）**，逐一标明每个按钮/控件的触发动作与目标页面链接（含关联 `图XX` 编号）；同行按钮严格等高共基线。
3. **关键业务规则严格对齐真实底座**：
   - **TaskFlow 动态编排与节点内嵌智能体**：串/并行/条件/确认流均由 L1 主助手按需动态编排（非固定死步骤），顺序与产出存本地数据库自动推进（重启/换模型不丢）；任务详情编排节点内直接展示归属 `Worker` 与 `↳ Subagent`，失败节点直达独立「步骤详情」Tab。
   - **三梯队硬件身份去重（对齐 `Cluskit2-MCP` `clusconf`）**：`主板 SN → 主板 UUID → 首个物理以太网永久 MAC` 逐级判定，有效首物理 MAC 直接进入「可直接纳管」，仅真实冲突或无有效物理 MAC 才需人工处理。
   - **性能模板接入 `runc` 容器算例并彻底移除 `hpc.efficiency.yaml`**：严格对齐 `Cluskit2-MCP` `bench_list` + `runc_case_list`（支持 `dry_run=true` 预演与物理独占锁），阈值仅保留标杆/历史实测导入或手工填写；固件精准区分 `BMC=RESET`（仅复位 BMC）vs `BIOS/驱动=REBOOT`（需重启宿主机）。
   - **全领域标配基础批处理层（`shared_base` · `clusconf.exec`）与权限解耦**：握手自动将 `Cluskit2-MCP` 的 `clusconf.exec` 批处理与探活能力（`run`/`copy`/`ping`/`check`/`nhc`/`cluset`/`star_*`/`tree_*`，排除凭据写工具）标为 `shared_base` 全域标配，按权限模式主导 + 轻量危险/写变更命令识别实现全领域顺畅批处理分析（不搞死板白名单）；4 个确定性专职域不跨界注入其他专职工具，`incident` 与 `general` 全量开放；全套文档与 SVG 统一遵循单张助手独立权限矩阵（严格隔离于普通会话），交付签收明确区分「资产交付验收」与「实际服务上线」。
   - **MCP 官方 Skill 本地增强补丁 + 可选离线沙箱验证三面联动**：RSI 永不篡改上游 MCP Skill，通过 `local_overlay` (`extends`) 叠加并支持上游升级漂移核对；可选离线只读沙箱验证（零真实写调用）打通对话卡、右栏 `Skill 评测对比` Tab 与设置页（详见 `16`/`25`）。

---

## 2. V2 全量 29 张设计图索引（00–29）

### A. 核心架构与主工作区（00–07）

| 编号 | 原型文件 | 尺寸 | 核心覆盖场景与 V2 改造要点 |
| :--- | :--- | :---: | :--- |
| **`00`** | [00-assistant-home.svg](00-assistant-home.svg) | `1320 × 1004` | **空态首页（纯中间会话区）**：保留原生 `对话 \| 轨迹` 顶栏与右上灵动岛入口，居中极简 DSH `EmptyHero` + 原生 `InputBar` 与 `PermissionSelect` 4 档展开菜单 |
| **`01`** | [01-main-workspace-and-composer-permissions.svg](01-main-workspace-and-composer-permissions.svg) | `1440 × 1290` | **主工作区（纯中间会话 + 右侧栏 · Patch 升级）**：原生 `对话 \| 轨迹` + 灵动岛「任务 2」（唯一任务清单）+ 气泡精细状态与 `引用回复` + 表格化资产答复 + 动态编排 TaskFlow 卡；彻底移除 Composer 上方 `TodoPanel`，空 Dock 归零且 Composer 下移贴底 |
| **`02`** | [02-rightbar-taskflow-and-worker-control.svg](02-rightbar-taskflow-and-worker-control.svg) | `1520 × 1232` | **右侧栏「任务详情与管控」（串行 + 并行/条件对称视图）**：严守 38px 框架顶栏不动；编排节点内嵌 `Worker` / `↳ Subagent`；失败节点提供「查看报错详情 ›」直跳独立「步骤详情」Tab；串/并行对称节点明细表 |
| **`03`** | *(已移除：直接复用 DSH 原生会话)* | — | **右侧栏独立 Tab · Worker / Subagent 完整实时投影**：不再手绘或自建卡片外框，直接以完整 DSH 原生普通会话视图呈现（极简血缘栏 + `conversation.content` 全高会话流 + 原生只读状态条） |
| **`04`** | [04-rightbar-domain-and-general-task-views.svg](04-rightbar-domain-and-general-task-views.svg) | `1360 × 1252` | **全 Domain 与通用任务详情全景 + 完整管理操作矩阵**：覆盖 5 大确定性 Domain + 通用探索域（全量开放已启用 MCP + `bash` 降级护栏）与右侧栏管理矩阵 |
| **`05`** | [05-rightbar-asset-detail-and-topology.svg](05-rightbar-asset-detail-and-topology.svg) | `1520 × 1260` | **统一资源台账（右栏全屏宽表 + 单节点 4 子 Tab + Patch 2 万卡分页/拓扑聚合）**：三梯队硬件标识、服务端分页与 `asset_role`/nodeset 筛选、拓扑 >48 台自动切 POD/机架/交换机聚合下钻、点击「绑定模板」直查内容 |
| **`06`** | [06-runtime-approval-and-discovery-cards.svg](06-runtime-approval-and-discovery-cards.svg) | `1520 × 1200` | **运行时审批卡、紧凑「完全权限」弹窗与三梯队去重纳管卡（Patch 2 万卡）**：精准区分 BMC 仅复位 vs BIOS 需重启；审批卡展折叠 nodeset 与滚动波次；纳管卡（SSH/Redfish）按 POD 聚合分页 |
| **`07`** | [07-architecture-context-and-sensing-flow.svg](07-architecture-context-and-sensing-flow.svg) | `1360 × 1184` | **系统架构与数据流全景图**：双源驱动、三层并发、Worker 持久档案袋 × UModel × 按 Domain 能力 → 工作上下文组装器、独立运行时安全管控层 |

### B. 顶栏抽屉、全业务确认卡与右栏专项视图（09–13）

| 编号 | 原型文件 | 尺寸 | 核心覆盖场景与 V2 改造要点 |
| :--- | :--- | :---: | :--- |
| **`09`** | [09-header-three-buttons-and-task-panel.svg](09-header-three-buttons-and-task-panel.svg) | `1480 × 1100` | **顶栏三按钮全景**：左钮 100% 复用 DSH 原生 `SessionPanelToggle`（收起态灵动岛「任务 N」/展开态图标钮）+ 原生 `ActivitySection` / `HoverCard` / `item.content` 编排树抽屉；中钮 `···` 保留原生；右钮展示仅改内容区的 DockKit 开始页 |
| **`26`** | [26-native-dsh-session-panel.svg](26-native-dsh-session-panel.svg) | `1520 × 1172` | **基于真实 DSH 窗口的 `ui-session-panel` 原生复用方案全景**：展示实际 DSH 顶栏三按钮、停靠面板 `环境` + `任务` 原生 `ActivitySection`、向左弹出的 `PanelDetails` HoverCard 与收起态灵动岛 |
| **`10`** | [10-action-cards-complete-and-charts.svg](10-action-cards-complete-and-charts.svg) | `1360 × 1212` | **高影响确认卡家族与交互式性能曲线 Tab（Patch 2 万卡）**：卡片展折叠 nodeset + 波次；性能曲线支持 `P50/P95/Min/Max` 分位带 + 慢节点离群下钻 |
| **`11`** | [11-intake-config-and-baseline-seeding.svg](11-intake-config-and-baseline-seeding.svg) | `1540 × 1220` | **配置核对、对话内创建/更新模板与标杆采集建模板**：精准区分 BMC 仅复位 vs BIOS 需重启；对话内自然语言创建/更新组合模板确认卡（严格对齐 `Cluskit2-MCP`）+ 标杆 3 步差异回填 |
| **`12`** | [12-rightbar-reconcile-locks-and-coverage.svg](12-rightbar-reconcile-locks-and-coverage.svg) | `1360 × 1160` | **右侧栏专精视图：远端作业对账与设备锁 / 双覆盖验收（Patch 2 万卡）**：按活跃波次动态加解锁（禁全集群预锁）；双覆盖采用「集群→POD→异常节点」层级汇总 |
| **`13`** | [13-rightbar-incident-and-benchmark-revise.svg](13-rightbar-incident-and-benchmark-revise.svg) | `1360 × 1160` | **右侧栏专精视图：故障处置全流程与基准测项修订预演（Patch 2 万卡）**：故障支持按交换机/POD 故障域聚合为单父单防风暴；基准修订作用于折叠 nodeset/待跑波次 |
| **`27`** | [27-rightbar-general-task-and-watchdog-diagnostics.svg](27-rightbar-general-task-and-watchdog-diagnostics.svg) | `1620 × 1220` | **右侧栏「通用探索任务详情」真实 420px 三态完整页（Patch 新增）**：统一 5 段黄金骨架，覆盖失败诊断态（红框置顶原生退出码/Watchdog/AI 报错提炼）、运行中 Watchdog 告警态与已完成完整结论态（不截断、去噪音） |
| **`28`** | [28-rightbar-discovery-and-config-task-detail.svg](28-rightbar-discovery-and-config-task-detail.svg) | `1200 × 1200` | **右侧栏确定性任务详情：发现与纳管域 × 配置与固件域（420px 完整页 · Patch 新增）**：淘汰 V1 5-Tab 老壳子；发现与纳管统一为单任务两阶段（`扫描 ✓ → 核验与纳管确认 ◉`），`待纳管确认` / `待审批确认` 强绑定第 2 段就地确认/审批卡并与对话 A2UI 同步 |
| **`29`** | [29-rightbar-benchmark-incident-delivery-task-detail.svg](29-rightbar-benchmark-incident-delivery-task-detail.svg) | `1620 × 1200` | **右侧栏确定性任务详情：基准压测域 × 故障排查域 × 交付上线域（420px 完整页 · Patch 新增）**：统一 5 段骨架，含 `runc` 算例+双覆盖+物理锁心跳、故障按阶段渐进表单、交付 3 项硬门禁与台账/上线清晰区分 |

### C. 设置弹窗内容区全子页（08、14–17、23 · 严禁绘左菜单）

| 编号 | 原型文件 | 尺寸 | 核心覆盖场景与 V2 改造要点 |
| :--- | :--- | :---: | :--- |
| **`08`** | [08-settings-mcp-domain-and-policy.svg](08-settings-mcp-domain-and-policy.svg) | `1280 × 1360` | **设置内容区：Cluskit2 自动识别 + 第三方组合下拉同步 + AI 报错诊断抽屉 + 普通会话放开**：仅绘插件内容区；展示握手自动识别 `Cluskit2-MCP`（零 AI 分域+同步官方 `skill://`）与第三方 AI 识别报错三层可排查输出（内嵌条 + 展开详情抽屉 + 一键复制 + 轨迹留痕）；手改域永不覆盖 |
| **`14`** | [14-settings-mcp-add-and-model-policy.svg](14-settings-mcp-add-and-model-policy.svg) | `1520 × 1300` | **新增/编辑 MCP 弹窗 + 模型与并发策略（Patch 1+2 · 5 角色）**：新增默认启用的 **`4. Watchdog 监控 Agent`（默认「仅告警提醒」`alert_only`，不默认杀 Worker）** 与 **`5. AI Worker 报错分析 Agent`**；明确解除 Worker 硬上限 |
| **`15`** | [15-settings-templates-and-baselines.svg](15-settings-templates-and-baselines.svg) | `1280 × 1230` | **设置内容区「基线与组合模板」（含 `runc` 容器算例 · 彻底移除 `hpc.efficiency.yaml`）**：仅绘插件内容区；拆分 `BMC 固件 (仅复位 BMC)` 与 `BIOS 固件 (需重启主机)`；配套基础基准（`bench_list`）+ `runc` 容器算例（`runc_case_list`）动态目录 |
| **`16`** | [16-settings-skills-import-and-viewer.svg](16-settings-skills-import-and-viewer.svg) | `1560 × 1230` | **设置内容区「Skill 管理」（含 MCP 官方只读 Skill 与本地补丁）+ 对话内 Skill Diff 提炼闭环**：仅绘插件内容区；区分 `MCP 官方只读`、`本地增强补丁 (extends)`、`本机个人` 三层，带验证状态徽标并链向图 25 |
| **`17`** | [17-settings-backup-and-quarantine.svg](17-settings-backup-and-quarantine.svg) | `1460 × 1136` | **设置内容区「备份与恢复」（含可选范围重置）**：仅绘插件内容区；离线目录导出/恢复（不导出明文凭据）、定期自动备份、恢复后安全观察态一步解除、5 类可选范围重置（默认全选 · 可保留 MCP 与模型策略）、二次确认清空/保留对照弹窗及待重启状态条 |
| **`23`** | [23-settings-sensing-schedules-and-defaults.svg](23-settings-sensing-schedules-and-defaults.svg) | `1280 × 1094` | **设置内容区展开态：外部感知、定时巡检计划表与新会话默认权限模式**：仅绘插件内容区，承接图 08 底部展开项，含外部感知 3 档单选卡、定时发现/巡检表（图标操作 ▶/✎/🗑 + 防误报顺延）、DSH 原生 4 档默认权限与 MCP 优先开关 |

### D. 并发流式交互、轨迹步骤诊断、引用投递、Skill 沙箱验证与全局规范（18–22、24–25）

| 编号 | 原型文件 | 尺寸 | 核心覆盖场景与 V2 改造要点 |
| :--- | :--- | :---: | :--- |
| **`18`** | [18-assistant-parallel-streaming-lifecycle.svg](18-assistant-parallel-streaming-lifecycle.svg) | `1360 × 1064` | **并发流式回复全生命周期**：双气泡生成中 → 首条原位完成 → 全部收敛统一汇总 + 随时插话不阻塞 |
| **`19`** | [19-assistant-a2ui-resize-and-receipt.svg](19-assistant-a2ui-resize-and-receipt.svg) | `1560 × 1152` | **A2UI 表格三档容器自适应（`@container a2ui-card`）+ 首列 Sticky + 万卡分页（Patch 2）**：三档平滑切换杜绝竖排，超宽表首列 Sticky，大表支持按 POD 分组、搜索与服务端分页并跨页保留勾选 |
| **`20`** | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) | `1560 × 1230` | **全局轨迹（短徽章零重影 + Watchdog/报错分析留痕）与独立右栏「步骤详情」Tab（Patch 升级）**：行内模块徽章严格 ≤4 字消除重影，全量 MCP 显示真实工具名与报错，默认隐藏用量流水，Watchdog 与 AI 报错分析完整留痕 |
| **`21`** | [21-troubleshooting-logs-custom-time-picker.svg](21-troubleshooting-logs-custom-time-picker.svg) | `1440 × 1152` | **全局轨迹 · 自定义起止时间筛选**：周一开头单月日历与时/分/秒三列时钟互斥浮层、非法区间禁用应用与失配空态保护 |
| **`22`** | [22-v2-plain-language-copy-and-ia-spec.svg](22-v2-plain-language-copy-and-ia-spec.svg) | `1480 × 1184` | **V2 信息架构总览、DSH 复用铁律与人话文案词典（终版）**：同步全部 26 张图规范、右栏 5 类 Tab 边界、实机验收硬门禁与 13 条人话替换表 |
| **`24`** | [24-reply-quote-and-message-states.svg](24-reply-quote-and-message-states.svg) | `1520 × 1172` | **回复气泡引用（Tier 1 待办直投 vs Tier 2 锚定续聊）、一次性引用条与用户气泡 6 态全集**：展示点击助手气泡「引用回复」置入原生 `accessory` 单槽位、发送后立即自动清空、气泡留紧凑回溯锚点与 6 种精细状态 |
| **`25`** | [25-skill-eval-verification-flow.svg](25-skill-eval-verification-flow.svg) | `1560 × 1220` | **Skill 可选离线沙箱验证三面联动 + MCP 官方 Skill 本地增强补丁（Overlay）**：展示对话内离线只读沙箱回放进度与汇总表、右栏独立 `Skill 评测对比` Tab（旧新并排 Diff + 带问题回对话修订）及上游 MCP Skill 升级漂移核对 |
| **`30`** | [30-rightbar-task-detail-waiting-answer.svg](30-rightbar-task-detail-waiting-answer.svg) | `1280 × 1080` | **右侧栏布局重构：任务详情「待补充答复」× Worker 实时投影**：① 两阶段进度条置顶并修正发现完成态；② 琥珀焦点卡紧贴头部（无重复投影按钮与中间「任务进程」干扰）；③ 「任务进程」沉到底部折叠区；④ Worker 投影页待答仅保留单行提示条，保持原生会话流全高可见 |

---

## 3. 全局交互跳转与深链矩阵（Entity Deep-Link）

| 触发来源 | 交互动作 / 芯片 | 目标界面 / 页签 | 关键体验约束 |
| :--- | :--- | :--- | :--- |
| 消息区气泡 / TaskFlow 卡 / 灵动岛任务栏 | 点击 `@任务` / `@任务流` / `任务详情 ›` | 右栏 **`任务详情与管控` Tab**（`02 / 04`） | 绑定持久化业务 ID，刷新不失效；不改动右栏 38px 框架顶栏 |
| 任务详情内嵌节点 / 灵动岛执行树 | 点击投影图标或 `Worker Agent` / `Subagent` 行 | 右栏新开 **`Worker / Subagent 投影` Tab**（`30`） | 100% 复用 DSH 普通会话流；底部仅放单行待答提示条，不压扁原生流 |
| 消息区表格 / 任务详情关联资产 / 轨迹 | 点击 `@p1c9` / `POD1` 芯片或 `👁` 图标 | 右栏 **`资产详情` Tab**（`05` 右栏） | 纯净 UModel 事实视图，支持直查绑定模板完整内容 |
| 右栏「开始」页 / 顶栏 `···` | 点击 `统一资源台账` | 右栏 **`统一资源台账` Tab**（`05` 左栏） | 支持右上原生 `⛶` 一键全屏宽表、三梯队标识与模板内容预览 |
| 压测卡 / 双覆盖视图 / 产出报告 | 点击 `性能曲线` / `文件 Tab 打开` | 右栏 **`性能曲线`（`10`） / 原生 `文件` Tab** | 支持分栏对比、全屏放大与 CSV 导出 |
| `轨迹` 列表行 / 任务详情失败节点 / 气泡红标报错 | 点击任意轨迹行或「查看报错详情 ›」 | 右栏独立 **`步骤详情` Tab**（`20`） | 与「任务详情」严格分离，异常红框置顶展示完整报错原文/退出码/复制钮，一键互跳任务详情与 Worker 投影 |
| 对话内 Skill 提案卡 | 点击 `右栏详细对比 ›` | 右栏独立 **`Skill 评测对比` Tab**（`25`） | 并排对比旧版 vs 新版/本地补丁输出，支持「带此用例回对话修订」 |
| 资产详情 `任务与轨迹` 子 Tab / 中栏顶栏 `轨迹` | 点击「在轨迹中筛选 `@p1c9` ›」或顶栏 `轨迹` | **`轨迹` 原生全宽只读视图**（`20 / 21`） | 保留宽敞空间与 5 维筛选，自动预填实体筛选条件 |
| Composer 权限选择器 / 气泡 `引用回复` / 设置入口 | 点击 `完全权限` / `引用回复` / `MCP 设置` | 紧凑 `RiskConfirmation`（`06`） / Composer 一次性引用条（`24`） / **`Cluskit 运维设置内容区`**（`08 / 14–17 / 23`） | 区分 Tier 1 待办直投 vs Tier 2 锚定续聊，发送即清空引用条 |

---

## 4. 100% V1 历史原型对照映射表（`docs/UI/00–32` → `docs/UI_V2/00–30`，不含已移除 `03`）

下表逐一核对旧目录 `docs/UI/` 中的全部 **33 张 V1 归档原型（`00–32`）**，确保**零遗漏**（早期 `33–37` 过渡草图已清理）：

| 旧版 `docs/UI/` 文件 | V2 对应文件（`docs/UI_V2/`） | V2 演进与升级说明 |
| :--- | :--- | :--- |
| `00-assistant-home.svg` | [00-assistant-home.svg](00-assistant-home.svg) | 纯中间会话区，保留原生 `对话 \| 轨迹` 顶栏、灵动岛入口与原生 `PermissionSelect` |
| `01-assistant-main-and-task-dock.svg` | [01-main-workspace-and-composer-permissions.svg](01-main-workspace-and-composer-permissions.svg) | 原生 `对话 \| 轨迹` + 灵动岛「任务 2」+ 助手回复气泡 + 表格化资产与动态 TaskFlow 卡 |
| `02-action-cards-complete.svg` | [10-action-cards-complete-and-charts.svg](10-action-cards-complete-and-charts.svg) + [06-runtime-approval-and-discovery-cards.svg](06-runtime-approval-and-discovery-cards.svg) | 四要素单卡一次完成（精准区分 BMC 复位 vs BIOS 重启）；完整保留交互式 RCCL 曲线 Tab |
| `03-rightbar-overview-and-incident.svg` | [02-rightbar-taskflow-and-worker-control.svg](02-rightbar-taskflow-and-worker-control.svg) + [13-rightbar-incident-and-benchmark-revise.svg](13-rightbar-incident-and-benchmark-revise.svg) | 节点内嵌 Worker/Subagent + 串/并行对称节点表；故障五步解除双证据与在役关单死锁 |
| `04-rightbar-reconcile-and-locks.svg` | [12-rightbar-reconcile-locks-and-coverage.svg](12-rightbar-reconcile-locks-and-coverage.svg)（左栏） | 去除裸 UUID 与人工「接任释放」黑话，支持自动查证、退出自动解锁与单步取消 |
| `05-rightbar-coverage-and-assets.svg` | [12-rightbar-reconcile-locks-and-coverage.svg](12-rightbar-reconcile-locks-and-coverage.svg)（右栏） + [05-rightbar-asset-detail-and-topology.svg](05-rightbar-asset-detail-and-topology.svg) | 补齐 CPU + GPU/DCU 双覆盖、工作区报告与健康趋势；统一资源台账支持直查绑定模板内容 |
| `06-settings-mcp-gateway.svg` | [08-settings-mcp-domain-and-policy.svg](08-settings-mcp-domain-and-policy.svg) + [23-settings-sensing-schedules-and-defaults.svg](23-settings-sensing-schedules-and-defaults.svg) | 四层解耦：平等接入 + AI 域识别 + 普通会话完整放开 MCP（含读写）+ 感知/定时/默认权限详页 |
| `07-settings-backup-and-quarantine.svg` | [17-settings-backup-and-quarantine.svg](17-settings-backup-and-quarantine.svg) | 升级覆盖 UModel/TaskFlow/记忆离线备份、定期备份、清晰恢复隔离一步复核与安全重置 |
| `08-settings-rsi-and-skills.svg` | [16-settings-skills-import-and-viewer.svg](16-settings-skills-import-and-viewer.svg)（左栏） | 解除多文件 Skill 包启停死锁，补齐对话内 Diff 审校闭环，清除「本地 RSI 素材」黑话 |
| `09-header-three-buttons-views.svg` | [09-header-three-buttons-and-task-panel.svg](09-header-three-buttons-and-task-panel.svg) | 灵动岛「任务 2」+ 3 级执行树；保留原生 `···` 与 `轨迹` 顶栏；右栏仅定制内容区 |
| `10-settings-model-policy.svg` | [14-settings-mcp-add-and-model-policy.svg](14-settings-mcp-add-and-model-policy.svg)（右栏） | 更新为主助手/执行/评测三角色模型策略，并新增 TaskFlow 并发槽与 Subagent 并发预算 |
| `11-rightbar-topology-and-benchmark-revise.svg` | [05-rightbar-asset-detail-and-topology.svg](05-rightbar-asset-detail-and-topology.svg)（右栏） + [13-rightbar-incident-and-benchmark-revise.svg](13-rightbar-incident-and-benchmark-revise.svg)（右栏） | 资产拓扑拆入独立资产视图；基准修订完整保留无模型确定性修订能力 |
| `12-settings-mcp-add-config.svg` | [14-settings-mcp-add-and-model-policy.svg](14-settings-mcp-add-and-model-policy.svg)（左栏） | 保留三协议支持，SSH 默认密码/私钥直连（不默认 SSH Agent），保存自动同步并 AI 识别域 |
| `13-settings-skill-import-and-viewer.svg` | [16-settings-skills-import-and-viewer.svg](16-settings-skills-import-and-viewer.svg)（右栏） | 同步升级多文件资源包预检、Domain 选择与只读附带脚本查看器 |
| `14-assistant-parallel-streams.svg` | [18-assistant-parallel-streaming-lifecycle.svg](18-assistant-parallel-streaming-lifecycle.svg) | 整合并行流完整生命周期与实时插话不阻塞约束 |
| `15-assistant-streaming.svg` | [18-assistant-parallel-streaming-lifecycle.svg](18-assistant-parallel-streaming-lifecycle.svg)（阶段 1） | 升级气泡标题与资产芯片直达右栏 Worker 投影/资产详情 |
| `16-assistant-partial.svg` | [18-assistant-parallel-streaming-lifecycle.svg](18-assistant-parallel-streaming-lifecycle.svg)（阶段 2） | 只读巡检先完成即自动结案原位定格，不刷新或重排另一流 |
| `17-assistant-complete.svg` | [18-assistant-parallel-streaming-lifecycle.svg](18-assistant-parallel-streaming-lifecycle.svg)（阶段 3） | 全部收敛后主助手统一汇总交付，支持一键转故障单 |
| `18-assistant-a2ui-resize.svg` | [19-assistant-a2ui-resize-and-receipt.svg](19-assistant-a2ui-resize-and-receipt.svg)（左栏） | 保留 640–824px 边缘拖宽与右栏让位，明确并发流刷新不重置勾选框 |
| `19-assistant-a2ui-receipt.svg` | [19-assistant-a2ui-resize-and-receipt.svg](19-assistant-a2ui-resize-and-receipt.svg)（右栏） | 宽列原位回执同步 + 「继续纳管剩余 N 台」入口 + 网络抖动幂等核对保护 |
| `20-assistant-trajectory.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) | 保留在原生 `对话 \| 轨迹` 顶栏，全宽表格式呈现，根治红标「未能处理」误导 |
| `21-assistant-trajectory-time.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) + [21-troubleshooting-logs-custom-time-picker.svg](21-troubleshooting-logs-custom-time-picker.svg) | 覆盖时间维度与未关联外部感知事件详情（绝不强行构造任务） |
| `22-assistant-trajectory-task.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) | 升级为按 TaskFlow / 单任务 / 定时计划批次筛选并一键跳右栏详情 |
| `23-assistant-trajectory-source.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) | 覆盖用户对话 / 外部感知告警 / 定时巡检 / 远端回执四类来源筛选 |
| `24-assistant-trajectory-module.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) | 模块维度升级对齐 V2：主助手 / Worker / Subagent / MCP 工具 / 权限策略护栏 / 调度器 |
| `25-assistant-trajectory-status.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg) | 保留历史状态不可变原则，红标「未能处理」根治绿勾误导 |
| `26-assistant-trajectory-time-custom.svg` | [21-troubleshooting-logs-custom-time-picker.svg](21-troubleshooting-logs-custom-time-picker.svg) | 1:1 保留单月日历与三列时钟互斥浮层、非法区间禁应用与右栏失配空态 |
| `27-assistant-intake-and-sync-cards.svg` | [11-intake-config-and-baseline-seeding.svg](11-intake-config-and-baseline-seeding.svg)（左栏） | 精准区分 BMC 复位 vs BIOS 重启，修通模板选单与真实 MCP 更新链路 |
| `28-rightbar-unified-known-and-general.svg` | [04-rightbar-domain-and-general-task-views.svg](04-rightbar-domain-and-general-task-views.svg) | 升级全 5 大确定性 Domain + 通用探索域（全量开放已启用 MCP）与 4 档管控矩阵 |
| `29-settings-templates-and-baselines.svg` | [15-settings-templates-and-baselines.svg](15-settings-templates-and-baselines.svg) | 严格对齐 Cluskit2-MCP 固定枚举与 5 项标准基准，拆分 BMC 仅复位与 BIOS 需重启 |
| `30-rightbar-asset-template-binding.svg` | [05-rightbar-asset-detail-and-topology.svg](05-rightbar-asset-detail-and-topology.svg)（左/右栏） | 融合 UModel 三梯队硬件标识、台账内直查绑定模板完整内容与免调试直入在役 |
| `31-baseline-seeding-flow.svg` | [11-intake-config-and-baseline-seeding.svg](11-intake-config-and-baseline-seeding.svg)（右栏） | 新增对话内自然语言创建/更新组合模板确认卡，保留标杆采集 3 步差异对比回填向导 |
| `32-assistant-trajectory-proposal-details.svg` | [20-troubleshooting-logs-overview-and-filters.svg](20-troubleshooting-logs-overview-and-filters.svg)（右栏） | 升级为独立「步骤详情」Tab（红框置顶完整报错诊断 + 与任务详情/Worker 双向直达） |

> **V2 纯新增核心架构/视图（旧版 `docs/UI/` 无对应原型）**：
> - ~~03-rightbar-worker-live-projection-tab.svg~~（已移除：直接复用 DSH 原生会话投影，不再单独绘制自定义卡片原型）
> - [07-architecture-context-and-sensing-flow.svg](07-architecture-context-and-sensing-flow.svg)（双源驱动 + 三层并发 + 上下文四件套 + 运行时安全管控全景架构图）
> - [23-settings-sensing-schedules-and-defaults.svg](23-settings-sensing-schedules-and-defaults.svg)（设置内容区展开态：外部感知策略、定时巡检计划表、新会话默认权限模式与 MCP 优先开关）
> - [24-reply-quote-and-message-states.svg](24-reply-quote-and-message-states.svg)（回复气泡引用双层投递 Tier 1 vs Tier 2、Composer 一次性引用条与用户气泡 6 态全集）
> - [25-skill-eval-verification-flow.svg](25-skill-eval-verification-flow.svg)（Skill 可选离线沙箱验证三面联动 UI + MCP 官方只读 Skill 本地增强补丁 Overlay 机制）
