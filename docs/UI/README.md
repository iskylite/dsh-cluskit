# `docs/UI` — DeepSeek Harness 最大化复用方案与 5 张完整功能级 SVG 原型

本目录存放 `dsh-cluskit` 在实际运行与观测 **DeepSeek Harness (`dsh-v0.2.3-alpha.4`)** 后，按 **「最大化复用 DSH 原生能力 + 方案 A 增量挂载」** 原则绘制的全部前端功能原型（**5 张 SVG 覆盖全部主面板、6 类 A2UI 衍生卡片、右侧栏 4 大详情子页、设置页 3 个管理区与普通会话只读开关**）。

## 1. 核心原则：最大化复用，绝不重复造轮子

1. **左栏「个人运维助手」直接运行在 DSH 原生 `ui-conversation` 上**：
   - 不自建顶部“+ 发起运维”独立按钮，不重画自定义 Composer；直接复用 DSH 原生 `对话 / 轨迹` 顶部标签、原生消息流、原生 `@`/`/` 补全与原生底部浮动 Composer。
2. **活跃运维事项清单复用 Composer 上方的 `conversation.input.dock`（同原生 `TodoPanel` 槽位）**：
   - 折叠显示分类计数（`待确认 / 运行中 / 已验收`），展开列出正在并行推进的运维事项；每行直接提供 **「定位」**（平滑定位到消息流中的锚定卡片）与 **「详情 ›」**（在右侧 DockKit 打开「事项详情」Tab）。
3. **全部卡片遵守 `Card.module.css` 与 `#0F1115` 主操作按钮**；所有低频管理复用 `ui-settings` 原生设置弹窗壳；普通会话只读 MCP 仅在输入栏右下挂载轻量开关（默认关闭）。
4. **产品 UI 内不混入调试/开发者槽位注记**：SVG 内部只展示真实产品界面元素，外部或顶部仅保留简洁图题。

## 2. 实测校准的 DSH 原生视觉基准

- **主画布与侧栏底色**：主对话/右栏/设置弹窗 `#FFFFFF`；左栏 `#F5F6F7`；内嵌块 `#FAFAFA`；选中胶囊 `#EBEEF2`
- **主操作按钮（CTA）**：`#0F1115` 近黑实底白字（`32px` 高 / `8px` 圆角）；次按钮 `#FFFFFF` + `#E5E7EB` 细边框
- **DeepSeek 蓝强调色**：`#4176E6` 与浅蓝 `#EDF3FE` 仅克制用于状态底色、激活 Tab 下划线、链接与图表系列
- **语义状态色**：健康/只读 `#22C55E` (`#E6FAED`)；待决/警告 `#F59E0B` (`#FEF5E7`)；阻断/冲突 `#EC1313` (`#FEF2F2`)

## 3. 5 张完整功能级 SVG 原型索引

1. **[01-assistant-conversation-and-task-dock.svg](01-assistant-conversation-and-task-dock.svg)**（`1120 × 860`）
   - 个人运维助手主界面：100% 原生 DSH `ui-conversation`（`对话 / 轨迹` 顶栏 + 原地刷新任务进度卡 + 发现复核 `ActionCard`）、正上方 `conversation.input.dock` 可折叠 **「活跃运维事项清单」**（含「定位」与「详情 ›」动作）、以及原生浮动 Composer。
2. **[02-action-cards-complete.svg](02-action-cards-complete.svg)**（`1240 × 1240`）
   - 全部 6 类受控 `ActionCard` 全家福：
     1. 发现候选纳管复核（三元身份 SN/UUID/MAC + 冲突拦截 + 位置编辑）
     2. 基准受理/修订预演（`snapshotDigest` + `physical_holds` + 测项与跳过说明）
     3. POD 交付验收与上线（D-19 双分母覆盖对比 + NHC 独立复检 + `Accept`/`Activate`）
     4. 受控 MCP 工具审查（`readOnlyHint=true` 绿标工具 vs 强制屏蔽写工具 + 同步与开关）
     5. 工作区成果发布审批（`outputs/` 目标路径 + Diff 差异块 + `SHA-256` 绑定确认）
     6. 性能图表与热力矩阵（RCCL 断线留空折线 + HSL 有向矩阵含 0/未测显式区分 + CSV 导出）
3. **[03-rightbar-task-overview-and-reconcile.svg](03-rightbar-task-overview-and-reconcile.svg)**（`1160 × 840`）
   - 右侧栏 DockKit 专属 Tab（复用原生 `开始` 页签与 `分栏/全屏/收起` 顶栏）前两项子页完整设计：
     - 左：**「概览」子页签**（资产九态跃迁、目标机台、暂停/恢复/续办控制 + **故障五步调查 `observe_only=true`** 全过程追踪）；
     - 右：**「作业对账」子页签**（`Operation/Wait` 防重发账本、`request_key` 与远端 Job ID、3.5s 单飞轮询 / >7s `待核对`、`physical_holds` 物理互斥锁与原键 Lookup）。
4. **[04-rightbar-coverage-evidence-and-assets.svg](04-rightbar-coverage-evidence-and-assets.svg)**（`1160 × 840`）
   - 右侧栏 DockKit 专属 Tab 后两项子页完整设计：
     - 左：**「双覆盖与证据」子页签**（原始受理基线 vs 修订计划双分母覆盖、逐测项明细、`nhc` 独立复检报告、24h 证据 TTL 与换件降级门禁）；
     - 右：**「回执与资产」子页签**（`materials/` 快照、`outputs/` SHA-256 验收回执、三元硬件身份台账与 7d 可用率趋势/只读拓扑）。
5. **[05-settings-sections-and-ordinary-mcp.svg](05-settings-sections-and-ordinary-mcp.svg)**（`1200 × 920`）
   - 上：原生 `ui-settings` 弹窗内 **3 个完整功能设置页**（受控 MCP 网关、v3 离线备份与 `recovery_quarantine` 恢复隔离解除台、RSI 经验候选与三组离线重放 Skill 签核台）；
   - 下：普通会话原生 Composer 上的 **「只读 MCP（默认关闭）」** 轻量开关与按会话只读勾选浮层。
