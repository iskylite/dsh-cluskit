# `docs/UI` — DeepSeek Harness 实测视觉规范与方案 A 插件组件原型

本目录存放 `dsh-cluskit` 在实际观察 **DeepSeek Harness (`dsh` Web/Desktop `v0.2.3-alpha.4`)** 运行态画面后，严格按 **方案 A（Additive Slots Only）** 重新绘制的插件自有界面 SVG 原型。

## 1. 界面边界铁律：只画插件内容，100% 复用 DSH 外壳

经过实测验证 DSH 原生渲染页面后，本工程在 UI 上严格区分「宿主壳层」与「插件贡献内容」：

- **禁止替换的 DSH 原生壳层（保留 100% 原样）**：
  - 左侧栏品牌行、`+ 新会话`、`工作区` 会话树、底部账号胶囊（`ui-sidebar` / `ui-workspace`）；
  - 普通会话顶栏（`对话 / 轨迹`）、消息流、工具栏、底部浮卡输入框与遥测条（`ui-conversation`）；
  - 右侧栏 DockKit 顶栏（页签条 + `分栏 / 全屏 / 收起右侧边栏`）与原生 `开始 / 文件 / 终端 / 文档预览` 页签（`ui-sidebar-right`）；
  - 设置弹窗外框（`824×752` 居中圆角弹窗 + `设置 / 打开配置文件 / ×` + 左侧导航栏，`ui-settings`）。
- **插件仅通过增量 Slot 贡献内部组件**：
  1. `sidebar.panellist` + `sidebar.panellist.trailing`：在左栏「自动化任务」同级注册「个人运维助手」入口与待决角标；
  2. `main` (`keyed: cluskit-assistant`)：主内容区专属面板（唯一持续时间线）；
  3. `conversation.chat.turnTail` + `ActionCardRegistry`：内嵌受控交互卡片与专业运维图表；
  4. `ctx.sidebarRightTabs` + `sidebar.right.pane.tab`：右侧栏专属「事项详情」Tab 内部页面；
  5. `settings.section` + `settings.section.icon`：原生设置弹窗内的「受控 MCP 网关 / 备份与恢复 / RSI」内容页；
  6. `conversation.input.right`：普通会话输入框旁的极简「只读 MCP（默认关闭）」按需开关。

## 2. 实测校准后的 DSH 视觉规范（对齐 `design-platform.css` 与 `dsh web` 实拍）

| 视觉维度 | 实测 Token / 数值 | 使用约定 |
| :--- | :--- | :--- |
| **主画布与侧栏底色** | 主面 `#FFFFFF`（`--dsw-alias-bg-base`）<br>左栏 `#F5F6F7`（`--dsw-alias-bg-module-platform`） | 保持大量纯白呼吸感，不用重色背景或渐变大头部 |
| **内嵌卡片与选中胶囊** | 卡片 `#FAFAFA` / `#FFFFFF`、`#EBEEF2` 选中态 | 卡片 `16px` 圆角（`ActionCard`）或 `12px` 圆角（右栏/设置卡） |
| **描边与分割线** | `0.5px` / `1px solid rgba(0,0,0,0.1)`（`#E5E7EB`） | 极细淡边框，不用深色重阴影或厚边框 |
| **主操作按钮（CTA）** | **`#0F1115`** 近黑实底白字（`--dsw-alias-button-primary-fill`） | `32px` 高、`8px` 圆角；次按钮白底 + `#E5E7EB` 细框 |
| **DeepSeek 蓝强调色** | **`#4176E6`** / 浅底 **`#EDF3FE`** | 克制地用于小图标底块、预览徽标、当前页签下划线与链接 |
| **语义状态色** | 成功 `#22C55E` / `#E6FAED`；警告 `#F59E0B` / `#FEF5E7`；阻断 `#EC1313` / `#FEF2F2` | 仅在徽标与状态胶囊内克制出现 |

## 3. 原型索引（全部仅刻画插件自有区域，不伪造 DSH 外壳）

1. **[01-ops-assistant-main-panel.svg](01-ops-assistant-main-panel.svg)**（`1120 × 820`）
   - `main [keyed: cluskit-assistant]` 主面板内容原型：顶部 `20px/500` 标题与任务状态过滤胶囊、单时间线多任务流（进行中基准等待、待复核发现卡、POD 交付摘要）与目标靶向浮卡输入区（`@task` / `/` 命令）。右上角附左栏 `sidebar.panellist` 注册项示意（仅示意行样式）。
2. **[02-ops-action-cards-and-charts.svg](02-ops-action-cards-and-charts.svg)**（`1200 × 860`）
   - `conversation.chat.turnTail` / `ActionCardRegistry` 四张核心卡片（严格遵循 `Card.module.css` 与 `#0F1115` 主按钮）：`clusclaw.discovery.admit`、`clusclaw.benchmark.preview`、`clusclaw.pod.delivery`（含 D-19 双分母覆盖对比）、`clusclaw.ops.query_card`（RCCL `AlgBW/BusBW` 断线留空折线图 + HSL 有向热力矩阵与 0/未测显式区分）。
3. **[03-rightbar-tab-and-settings-content.svg](03-rightbar-tab-and-settings-content.svg)**（`1200 × 780`）
   - 三个依赖宿主容器的增量扩展位内部设计（虚线框明确标注“复用 DSH 原生外框”）：
     - 左侧（`400px` 宽）：`sidebar.right.pane.tab`「事项详情」4 子页签、3.5s 单飞轮询、物理占用锁与 `Operation/Wait` 对账列表；
     - 右上：`settings.section`「受控 MCP 网关 & 备份恢复」设置卡片内容；
     - 右下：`conversation.input.right` 普通会话「只读 MCP（默认关闭）」按需启用胶囊与勾浮层。
