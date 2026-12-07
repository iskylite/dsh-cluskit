# `docs/UI` — DeepSeek Harness 实测对标与 9 张全业务流程 SVG 原型

本目录存放 `dsh-cluskit` 在直接启动本地 **`dsh web` 实测丈量各页面 DOM 与尺寸** 之后，严格遵循 **「最大化复用 DSH 原生能力 + 不侵入普通会话 UI + 统一规范与通俗中文」** 设计的全部 **9 张全业务流程 SVG 原型**。

## 1. 实测校准后的 DSH 真实 UI 尺寸与复用规范

| 界面区域 | 本地 `dsh web` 实测尺度与样式 | 复用与对齐硬性规范 |
| :--- | :--- | :--- |
| **助手主会话与顶部 3 按钮** | 顶栏右上 3 个 `28×28` 幽灵图标按钮（`会话面板`、`更多操作`、`打开右侧边栏`），间距 `8px` | 直接复用 `ui-conversation` 与 `对话 / 轨迹` 标签条；第 1 钮接入 `ui-session-panel`（`280px`）与灵动岛计数，第 3 钮打开 `380px` 右侧 DockKit |
| **Composer 上方活跃清单** | 直接复刻 **`TodoPanel.module.css`**：宽度较下方 Composer 内缩、悬浮白卡 `16px` 圆角、`6px 12px` 紧凑内边距、轻投影无粗边、无横隔线、单行 `StateDot` | 折叠显示分类计数，展开展示活跃事项并附轻量 **`@ 续办 · 定位 · 查看详情`** 动作 |
| **底部 Composer 与 Hover 栏** | `28px` 圆角白卡 + 细环阴影；内置 `+`、`工作区内修改 ▾`、模型选择、圆发送钮；底部居中 `StatsPills` | 100% 复用 DSH 原生 Composer 与右下角 Hover 栏 / Token 用量弹窗（仅 Hover 栏挂「标记为纠正」） |
| **右侧栏 DockKit** | 固定宽 **`380px`**，顶栏 **`38px`** 纯白无底色无底边；激活页签 **`#F1F3F5`**（`28px` 高配 `×`）；非激活透明带 `0.5px` 竖隔线 | 100% 复用外壳与原生 `开始`/`文件`/`终端`（直接浏览助手工作区 `materials/` 与 `outputs/`），仅定制「事项详情」Tab 内部 4 页 |
| **原生设置弹窗** | `824×752` 白框；**左栏仅注册唯一导航入口「`Cluskit 运维`」**，右侧顶部用分段页签切 3 个完整功能页 | 受控 MCP（**完整 MCP 管理 + 开放范围控制，完全替代其他 MCP 管理插件**）/ 备份恢复 / Skill 管理（日常记忆与纠正在助手对话内完成） |

## 2. 9 张全业务流程 SVG 原型索引

1. **[01-assistant-main-and-task-dock.svg](01-assistant-main-and-task-dock.svg)**（`1160 × 880`）
   - 个人运维助手主界面：右上角 3 按钮、状态更新轻通知、原地刷新进度卡与发现复核卡、右下角 Hover 工具栏、完全复刻原生 `TodoPanel` 样式的活跃运维事项清单，以及 100% 原生浮动 Composer 与 `StatsPills`。
2. **[02-action-cards-complete.svg](02-action-cards-complete.svg)**（`1260 × 1260`）
   - 全部 6 类交互卡片（严格列对齐安全标签与统一 `查看详情` 按钮）：发现纳管、Cluskit2 基准预演、POD 交付验收与上线、受控 MCP 审查、助手目录 `outputs/` 发布审批、RCCL 断线留空曲线与 HSL 热力矩阵。
3. **[03-rightbar-overview-and-incident.svg](03-rightbar-overview-and-incident.svg)**（`1160 × 840`）
   - 右栏实测 `38px` DockKit 顶栏 + Tab 1「概览」：正常基准九态跃迁 vs. 故障五步（`仅只读观测`）。
4. **[04-rightbar-reconcile-and-locks.svg](04-rightbar-reconcile-and-locks.svg)**（`1160 × 840`）
   - 右栏 Tab 2「作业对账」：按任务类型分级单飞轮询（常规基准 5s / 重负载 HPL 10s，区别于计算静默，仅控制面失联超时才转 **`状态待核对`**）+ 防重发账本与物理互斥锁。
5. **[05-rightbar-coverage-and-assets.svg](05-rightbar-coverage-and-assets.svg)**（`1160 × 840`）
   - 右栏 Tab 3「双覆盖与证据」（双分母 + 独立复检 24h TTL）+ Tab 4「回执与资产」（`materials/`/`outputs/` 哈希验真、硬件三元台账与 7d 趋势）。
6. **[06-settings-mcp-gateway.svg](06-settings-mcp-gateway.svg)**（`920 × 780`）
   - 单一入口「`Cluskit 运维`」→ 子页 1「**受控 MCP 管理**」：完整 MCP 管理Console（替代其他 MCP 管理插件）+ 个人助手/普通会话开放范围开关。
7. **[07-settings-backup-and-quarantine.svg](07-settings-backup-and-quarantine.svg)**（`920 × 780`）
   - 单一入口「`Cluskit 运维`」→ 子页 2「**备份与恢复**」：v3 导出/导入与恢复后「恢复隔离中」人工核对解除。
8. **[08-settings-rsi-and-skills.svg](08-settings-rsi-and-skills.svg)**（`920 × 780`）
   - 单一入口「`Cluskit 运维`」→ 子页 3「**Skill 管理**」：聚焦 Skill 提案三组离线盲测对比、签核生效与回滚停用（日常记忆与纠正主要在助手对话内完成）。
9. **[09-header-three-buttons-views.svg](09-header-three-buttons-views.svg)**（`1240 × 760`）
   - **对话头右上角 3 个按钮各自打开的真实页面对照图**：第 1 按钮「`会话面板`」（`280px`，`环境` + 运维后台作业 + 灵动岛）、第 2 按钮「`更多操作`」（菜单）、第 3 按钮「`右侧边栏`」（`380px` DockKit 默认「开始」页签与工作区文件/终端/事项详情切换）。
