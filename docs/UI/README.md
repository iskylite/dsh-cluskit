# `docs/UI` — DeepSeek Harness 实测对标与 8 张全业务流程 SVG 原型

本目录存放 `dsh-cluskit` 在直接启动本地 **`dsh web` 实测丈量各页面 DOM 与尺寸** 之后，严格遵循 **「最大化复用 DSH 原生能力 + 不侵入普通会话 UI + 统一规范与通俗中文」** 重建的全部 **8 张全业务流程 SVG 原型**。

## 1. 实测校准后的 DSH 真实 UI 尺寸与复用规范

| 界面区域 | 本地 `dsh web` 实测尺度与样式 | 复用与对齐硬性规范 |
| :--- | :--- | :--- |
| **助手主会话与顶部 3 按钮** | 顶栏右上 3 个 `28×28` 幽灵图标按钮（`会话面板`、`更多操作`、`打开右侧边栏`），间距 `8px` | 直接复用 `ui-conversation` 与 `对话 / 轨迹` 标签条；向第 1 个按钮 `ui-session-panel`（`280px`）注册「运维后台作业」与灵动岛计数 |
| **底部 Composer 与 Hover 栏** | `28px` 圆角白卡 + 细环阴影；内置 `+`、`工作区内修改 ▾`、模型选择、圆发送钮；底部居中 `StatsPills`（`22px` 高，`#81858C`） | 100% 复用 DSH 原生 Composer 与右下角 Hover 栏 / Token 用量弹窗（仅 Hover 栏挂「标记为纠正」）；正上方 `conversation.input.dock` 挂「活跃运维事项清单」 |
| **右侧栏 DockKit** | 固定宽 **`380px`**，顶部页签条总高 **`38px`**、**纯白无底色无底边**；激活页签 **`#F1F3F5`** 胶囊（高 `28px`、`8px` 圆角、带 `×`）；非激活透明带 `0.5px` 竖隔线；右侧 `+` 及 `分栏 / 全屏 / 收起`（各 `28×28`） | 100% 复用 DockKit 外壳与原生 `文件`/`终端`（直接浏览助手工作区 `materials/` 与 `outputs/`），仅注册「事项详情」Tab 的 4 个功能子页内容 |
| **原生设置弹窗** | 居中 **`824×752`** 白框、左侧垂直导航、右侧 **`1 个 Tab 对应 1 个完整独立页面`** | 向 `settings.section` 分别注册 3 个独立单页 Tab（受控 MCP 网关、备份与恢复、经验与 Skill）；普通会话开放权限集中于 MCP 设置页开关控制 |
| **文案与一致性红线** | 主操作按钮 `#0F1115` 白字；卡片标题+状态胶囊统一对齐 | 所有打开右侧详情的按钮统一命名为 **`查看详情`**；禁用代码符号（改为`仅只读观测`、`已验只读`、`危险写操作`、`恢复隔离中`等通俗中文） |

## 2. 8 张全业务流程 SVG 原型索引

1. **[01-assistant-main-and-task-dock.svg](01-assistant-main-and-task-dock.svg)**（`1160 × 880`）
   - 个人运维助手主界面：右上角 3 按钮、状态更新轻通知（点击 **`查看详情`** 跳转右栏）、原地自动刷新进度的任务卡与发现复核卡（统一 **`查看详情`**）、右下角 Hover 工具栏（含原生 Token 用量弹窗触发）、Composer 正上方可折叠 **「活跃运维事项清单」**（`定位消息` / `查看详情`）、以及 100% 原生浮动 Composer 与底部 `StatsPills`。
2. **[02-action-cards-complete.svg](02-action-cards-complete.svg)**（`1260 × 1260`）
   - 全部 6 类交互卡片（严格对齐状态胶囊与列表行权限列）：发现候选纳管复核、Cluskit2 基准受理预演、POD 交付验收与上线、受控 MCP 工具安全审查、助手工作区 `outputs/` 原子发布确认、RCCL 断线留空曲线与 HSL 有向热力矩阵。
3. **[03-rightbar-overview-and-incident.svg](03-rightbar-overview-and-incident.svg)**（`1160 × 840`）
   - 按 `dsh web` 真实 `38px` DockKit 顶栏复刻的右侧栏 Tab 1 **「概览」** 完整双场景：左为基准/台账任务全生命周期与 Track A/B 控制；右为 **故障五步调查（含「仅只读观测」护栏）** 完整交互视图。
4. **[04-rightbar-reconcile-and-locks.svg](04-rightbar-reconcile-and-locks.svg)**（`1160 × 840`）
   - 右侧栏 Tab 2 **「作业对账」** 完整双视图：左为防重发作业账本、`3.5s 单飞轮询 / >7s 转状态待核对` 降级态展示与「按原键重新对账」按钮；右为物理占用互斥锁（D-17 整组拦截）、暂停/恢复与续办指令队列。
5. **[05-rightbar-coverage-and-assets.svg](05-rightbar-coverage-and-assets.svg)**（`1160 × 840`）
   - 右侧栏 Tab 3 **「双覆盖与证据」**（受理基线 vs 修订计划双分母覆盖、独立 NHC 复检 24h TTL 与换件降级校验）+ Tab 4 **「回执与资产」**（`materials/` 快照、`outputs/` SHA-256 验真、硬件三元台账与 7 日趋势）。
6. **[06-settings-mcp-gateway.svg](06-settings-mcp-gateway.svg)**（`920 × 780`）
   - 严格对齐 `824×752` 原生设置弹窗的单页 **「受控 MCP 网关」**：stdio/HTTP 连接管理、离线握手预检、工具权限对齐列表、以及 **集中控制「仅个人运维助手 / 同步开放给普通会话」开关**（零侵入普通会话 UI）。
7. **[07-settings-backup-and-quarantine.svg](07-settings-backup-and-quarantine.svg)**（`920 × 780`）
   - 独立单页 **「备份与恢复」**：v3 SHA-256 双向闭合备份导出、导入恢复包，以及恢复后的 **「恢复隔离中（仅可查证原作业，禁止新派发）」** 人工核对与解除隔离流程卡。
8. **[08-settings-rsi-and-skills.svg](08-settings-rsi-and-skills.svg)**（`920 × 780`）
   - 独立单页 **「经验与 Skill」**：个人运维记忆管理、「标记为纠正」沉淀的经验候选、同模型禁工具三组盲测对比表，以及 Skill 签核生效与一键回滚台。
