# `docs/UI` — DeepSeek Harness 实测对标与 13 张全业务闭环 SVG 原型

> 状态术语：原图沿用“九态”设计名；单用户产品依 SPEC 03 §3 和实际 DDL 仅有八个可写生命周期，旧「借出」排除。筛选菜单有九项（「全部」＋八态）；「全部」不是资产状态。八种状态一律使用同一个圆角 Tag。

本目录存放 `dsh-cluskit` 在结合本地 **`dsh web` 实测 DOM 与 `third_party/deepseek-harness` 源码 CSS** 后，按 **「最大化复用 DSH 原生能力 + 不侵入普通会话 UI + 全流程零断点」** 设计的 **13 张完整 SVG 原型**。

## 1. 实测校准后的核心复用与一致性规范

| 界面区域 | 真实 DSH 对照与尺寸 | 个人运维助手设计要点 |
| :--- | :--- | :--- |
| **助手主会话与右下模型选择** | 原生 `ui-conversation` + `28px` 浮动 Composer + 下方 `conversation.composer.dock` | 右下角显示当前 **模型策略名**（`按阶段路由（默认）▾`），切换**仅对新任务或旧任务下回合生效**；下方替换累计 Token 统计条，展示 **模型策略具体配置摘要**（`路由 / 执行 / 评测`），点击直达设置 |
| **Composer 上方任务清单** | 完全对齐实拍 `TodoPanel`（折叠态单行白胶囊 `任务 · … ⌃`；展开态无框 `StateDot` 绿/蓝/橙/红单行列表 `⌄`） | 展开态每行提供轻量 **`@ 续办 · 定位 · 查看详情 ›`**；折叠态收起为一行白胶囊不占空间 |
| **右上角 3 按钮与两级面板** | `会话面板`（`280px`）、`更多操作`、`右侧边栏`（`380px` / 顶栏高 `38px` = 上留白 `10px` + 内容带 `28px`） | `会话面板` 明确两级层级：**一级「运维任务」→ 二级缩进执行者（`↳ 远端作业` / 受委托 `↳ 子智能体`）**；DockKit 左 Tab 高 `28px`，右侧 `分栏 / 全屏 / 收起` `.iconButton` **同为 `28×28px` 命中区 + `15×15px` 矢量图标（间距 `4px`）** |
| **状态 Tag 与全按钮一致性** | 统一圆角状态 Tag 胶囊 + `#0F1115` 主动作按钮 | 资产八态均用圆角 Tag 渲染（如 `[待复核] → [待调试]`）；全部详情入口统一为 **`查看详情`**；所有跨视图按钮均在底部与 §3 注明去向 |
| **单一入口设置弹窗 (`Cluskit 运维`)** | 居中 `824×752` 白框，左栏仅注册唯一导航入口 **`Cluskit 运维`** | 内部分 **4 个分段子页**：`受控 MCP 管理`（替代原生 MCP 插件 + 三协议增改弹窗 + 开放范围控制）/ `模型策略`（复用 `设置 → 模型` 池）/ `备份与恢复` / `Skill 管理`（4 形态批量导入 + 只读查看 + 三组盲测） |

## 2. 全业务流程 13 张 SVG 原型索引（覆盖所有业务入口，无流程断点）

1. **[01-assistant-main-and-task-dock.svg](01-assistant-main-and-task-dock.svg)**（`1160 × 930`）
   - 个人运维助手主对话区：对齐实拍折叠与展开两态的 `TodoPanel` 任务清单、右下模型策略选择器、下方模型策略具体配置摘要栏、状态更新轻通知、原地刷新进度卡与发现复核卡、以及消息右下 Hover 操作栏（含原生 Token 弹窗与「标记为纠正」）。
2. **[02-action-cards-complete.svg](02-action-cards-complete.svg)**（`1260 × 1260`）
   - 全部 6 类交互卡片（统一 `查看详情`、列对齐安全标签、状态跃迁圆角 Tag）：发现纳管、基准受理预演、POD 交付门禁、MCP 工具安全审查、`outputs/` 报告原子发布、RCCL 断线留空曲线与 HSL 热力矩阵。
3. **[03-rightbar-overview-and-incident.svg](03-rightbar-overview-and-incident.svg)**（`1160 × 840`）
   - 右栏实测 `38px` DockKit 顶栏（`28×28` / `15×15` 对齐矢量图标）+ Tab 1「概览」：正常基准九态 Tag 跃迁 vs. 故障五步处置（`仅只读观测`）。
4. **[04-rightbar-reconcile-and-locks.svg](04-rightbar-reconcile-and-locks.svg)**（`1160 × 840`）
   - 右栏 Tab 2「作业对账」：按任务类型分级单飞轮询（常规基准 5s / 重负载 HPL 10s；仅控制面失联超时转 **`状态待核对`**）+ 防重发账本与物理互斥锁。
5. **[05-rightbar-coverage-and-assets.svg](05-rightbar-coverage-and-assets.svg)**（`1160 × 840`）
   - 右栏 Tab 3「双覆盖与证据」（双分母 + 独立健康检查 TTL）+ Tab 4「回执与资产」（`materials/`/`outputs/` 哈希验真、三元台账、7d 趋势与明确的页面跳转去向标注）。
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
    - 左为右栏 **「资产台账与拓扑」** 页签（机架/节点/IB 拓扑、「全部」＋八态筛选与定时发现计划）；右为 **「已受理基准修订预演（锁定已派发、只改未派发测项）」** + **「未配置模型时的纯确定性运维兜底态」**。
12. **[12-settings-mcp-add-config.svg](12-settings-mcp-add-config.svg)**（`1160 × 820`）
    - 从 `06` 号图点击 **「+ 新增 MCP 服务」** 弹出的完整配置弹窗：覆盖 **本地 `Stdio` / 远程 `Stdio (SSH + 跳板机 + SHA256 指纹/严格 known_hosts/确认后跳过)` / `Streamable HTTP & HTTP SSE`** 三协议切换与「预检 → 登记 → 显式握手 → 逐工具审查」四步受控接入状态机。
13. **[13-settings-skill-import-and-viewer.svg](13-settings-skill-import-and-viewer.svg)**（`1160 × 820`）
    - 从 `08` 号图点击 **「+ 手动导入 Skill」**（支持 `SKILL.md` 单文件 / 单目录 / ZIP 压缩包 / 两层目录批量扫描多个 Skill、逐项作用域、离线预检与惰性未启用草稿）与点击 **「预览 SKILL.md」** 展开的只读内容及附带资源查看器。

## 3. 全局视图跳转映射表（按钮 / 动作 → 目标页面）

| 来源页面 | 按钮 / 交互动作 | 目标界面 / 页签 | 说明 |
| :--- | :--- | :--- | :--- |
| 主会话卡 / `TodoPanel` / `会话面板` | **`查看详情`** / 点击 `›` | 右侧 DockKit **`事项详情` Tab**（`03 / 04 / 05`） | 打开或聚焦右栏对应任务；完整保留主输入框草稿与阅读位置 |
| `01` 下方模型策略配置摘要栏 | 点击配置摘要或齿轮 | 设置弹窗 **`Cluskit 运维 → 模型策略`**（`10`） | 切换预设或调整 Router / Worker / Eval 绑定 |
| `02` 基准预演卡 / `05` 双覆盖页 | **`查看完整性能曲线`** | 右侧 DockKit 新建 **`性能曲线` Tab**（见 `02` 图表样式） | 支持右上 `⛶` 全屏放大、切明细表与导出当前区间 CSV |
| `05` 交付回执与资产页 | **`打开资产拓扑视图`** | 右侧 DockKit **`资产台账与拓扑` Tab**（`11` 左栏） | 支持「全部」＋八态过滤、IB 拓扑图与定时发现状态查看 |
| `05` 交付回执与资产页 | **`在「文件」页签打开报告`** | 右侧 DockKit 原生 **`文件` Tab**（`ui-sidebar-files`） | 直接打开助手工作区 `outputs/pod-b03-acceptance.md` |
| `03 / 04 / 05 / 11` 任一右栏页 | **`在对话中引用续办`** | 左侧主会话 **Composer 输入框** | 自动插入 `@task` / `@pod` 胶囊并聚焦，原草稿不清空 |
| `06` 受控 MCP 管理 | **`+ 新增 MCP 服务`** / 编辑 | **`新增/编辑 MCP 服务` 模态框**（`12`） | 覆盖 `Stdio` / `SSH 远程 Stdio` / `HTTP · SSE` 三协议与预检登记 |
| `08` Skill 管理 | **`+ 手动导入 Skill`** | **`手动导入 Skill` 模态框**（`13` 左栏） | 支持 4 形态与两层目录批量扫描、批量预检与惰性草稿落库 |
| `08` Skill 管理 | **`预览 SKILL.md`** / 点列表项 | **`Skill 内容只读查看器`**（`13` 右栏） | 切换渲染预览 / 原文源码，只读浏览 `references / scripts / assets` |
