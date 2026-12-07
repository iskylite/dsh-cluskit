# `docs/UI` — DeepSeek Harness 实测对标与 11 张全业务闭环 SVG 原型

本目录存放 `dsh-cluskit` 在结合本地 **`dsh web` 实测 DOM 与真实客户端截图** 后，按 **「最大化复用 DSH 原生能力 + 不侵入普通会话 UI + 全流程零断点」** 设计的 **11 张完整 SVG 原型**。

## 1. 实测校准后的核心复用与一致性规范

| 界面区域 | 真实 DSH 对照与尺寸 | 个人运维助手设计要点 |
| :--- | :--- | :--- |
| **助手主会话与右下模型选择** | 原生 `ui-conversation` + `28px` 浮动 Composer + 下方 `conversation.composer.dock` | 右下角显示当前 **模型策略名**（`按阶段路由（默认）▾`），切换**仅对新任务或旧任务下回合生效**；下方替换累计 Token 统计条，展示 **模型策略具体配置摘要**（`路由 / 执行 / 评测`），点击直达设置 |
| **Composer 上方任务清单** | 完全对齐实拍 `TodoPanel`（折叠态单行白胶囊 `任务 · … ^`；展开态无框 `StateDot` 绿/蓝/橙/红单行列表 `⌄`） | 展开态每行提供轻量 **`@ 续办 · 定位 · 查看详情 ›`**；折叠态收起为一行白胶囊不占空间 |
| **右上角 3 按钮与两级面板** | `会话面板`（`280px`）、`更多操作`、`右侧边栏`（`380px` / `38px` 顶栏） | `会话面板` 明确两级层级：**一级「运维任务」→ 二级缩进执行者（`↳ 远端作业` / 受委托 `↳ 子智能体`）**，不拆成割裂平级栏 |
| **9 态 Tag 与全按钮一致性** | 统一圆角状态 Tag 胶囊 + `#0F1115` 主动作按钮 | 全部九态状态均用圆角 Tag 渲染（如 `[待复核] → [待调试]`）；全部详情入口统一为 **`查看详情`** |
| **单一入口设置弹窗 (`Cluskit 运维`)** | 居中 `824×752` 白框，左栏仅注册唯一导航入口 **`Cluskit 运维`** | 内部分 **4 个分段子页**：`受控 MCP 管理`（完整替代原生 MCP 插件 + 控制开放范围）/ `模型策略`（复用 `设置 → 模型` 池）/ `备份与恢复` / `Skill 管理` |

## 2. 全业务流程 11 张 SVG 原型索引（覆盖所有业务入口，无流程断点）

1. **[01-assistant-main-and-task-dock.svg](01-assistant-main-and-task-dock.svg)**（`1160 × 910`）
   - 个人运维助手主对话区：对齐实拍折叠与展开两态的 `TodoPanel` 任务清单、右下模型策略选择器、下方模型策略具体配置摘要栏、状态更新轻通知、原地刷新进度卡与发现复核卡、以及消息右下 Hover 操作栏（含原生 Token 弹窗与「标记为纠正」）。
2. **[02-action-cards-complete.svg](02-action-cards-complete.svg)**（`1260 × 1260`）
   - 全部 6 类交互卡片（统一 `查看详情`、列对齐安全标签、状态跃迁圆角 Tag）：发现纳管、基准受理预演、POD 交付门禁、MCP 工具安全审查、`outputs/` 报告原子发布、RCCL 断线留空曲线与 HSL 热力矩阵。
3. **[03-rightbar-overview-and-incident.svg](03-rightbar-overview-and-incident.svg)**（`1160 × 840`）
   - 右栏实测 `38px` DockKit 顶栏 + Tab 1「概览」：正常基准九态 Tag 跃迁 vs. 故障五步处置（`仅只读观测`）。
4. **[04-rightbar-reconcile-and-locks.svg](04-rightbar-reconcile-and-locks.svg)**（`1160 × 840`）
   - 右栏 Tab 2「作业对账」：按任务类型分级单飞轮询（常规基准 5s / 重负载 HPL 10s；区别于计算静默，仅控制面失联超时转 **`状态待核对`**）+ 防重发账本与物理互斥锁。
5. **[05-rightbar-coverage-and-assets.svg](05-rightbar-coverage-and-assets.svg)**（`1160 × 840`）
   - 右栏 Tab 3「双覆盖与证据」（双分母 + 独立健康检查 TTL）+ Tab 4「回执与资产」（`materials/`/`outputs/` 哈希验真、三元台账与 7d 趋势）。
6. **[06-settings-mcp-gateway.svg](06-settings-mcp-gateway.svg)**（`920 × 780`）
   - 「`Cluskit 运维`」→ 子页 1 **「受控 MCP 管理」**：完整 MCP 管理控制台（替代原生 MCP 插件）+ 个人助手/普通会话开放范围控制。
7. **[07-settings-backup-and-quarantine.svg](07-settings-backup-and-quarantine.svg)**（`920 × 780`）
   - 「`Cluskit 运维`」→ 子页 3 **「备份与恢复」**：v3 导出/导入与恢复后「恢复隔离中」人工核对解除。
8. **[08-settings-rsi-and-skills.svg](08-settings-rsi-and-skills.svg)**（`920 × 780`）
   - 「`Cluskit 运维`」→ 子页 4 **「Skill 管理」**：聚焦 Skill 提案三组离线盲测对比、签核生效与回滚停用（日常记忆与纠正主要在助手对话中完成）。
9. **[09-header-three-buttons-views.svg](09-header-three-buttons-views.svg)**（`1240 × 760`）
   - 对话头右上角 3 个原生按钮展开全貌：左钮 `会话面板`（展示「一级运维任务 → 二级远端作业/子智能体」两级树与灵动岛）、中钮 `更多操作`、右钮 `380px` DockKit 默认「开始」导览与多页签联动。
10. **[10-settings-model-policy.svg](10-settings-model-policy.svg)**（`920 × 780`）
    - 「`Cluskit 运维`」→ 子页 2 **「模型策略」**：复用原生 `设置 → 模型` 池配置 `路由 (Router)` / `执行 (Worker)` / `盲测评测 (Eval)` 绑定、`单模型` 与 `仅确定性查询（零模型）` 模式，以及策略切换「仅对新任务或下回合生效」与修订回滚记录。
11. **[11-rightbar-topology-and-benchmark-revise.svg](11-rightbar-topology-and-benchmark-revise.svg)**（`1160 × 840`）
    - 补齐闭环的最后两块运维视图：左为右栏 **「资产台账与拓扑」** 页签（机架/节点/IB 拓扑、九态 Tag 筛选与定时发现计划）；右为 **「已受理基准修订预演（锁定已派发、只改未派发测项）」** + **「未配置模型时的纯确定性运维兜底态」**。
