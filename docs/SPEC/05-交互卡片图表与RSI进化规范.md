# 05 — 交互卡片、专业运维图表与 RSI 进化规范（`plugin-ops-ui` + `plugin-rsi-eval`）

## 1. 受控交互卡片体系（`dsh-action-cards` 替代原 A2UI 1.0）

原 Go 版通过自定义 A2UI 1.0 JSON 线协议让后端生成白名单 UI 组件并防止模型伪造动作。在 `dsh` 中，原生已存在设计高度一致的 **`@deepseek-ai/dsh-action-cards`**（`third_party/deepseek-harness/packages/interaction/action-cards/src/index.ts`）和前端 **`@deepseek-ai/dsh-client-ui-action-cards`**，因此无需再造第二套线协议：

### 1.1 `ActionCardKind` 契约映射

每个运维交互卡片均注册为一个强类型 `ActionCardKind<Details>`：
1. **Schema 强校验（`details: ZodType<Details>`）**：字段校验不通过时，前端自动降级为只含 `dismiss` 的安全兜底视图，拒绝渲染伪造字段或非法 URL；
2. **白名单动作（`verbs`）**：仅暴露注册过的动作名（如 `admit_batch`、`apply_benchmark_preview`、`accept_pod`、`activate_pod`、`confirm_publication`），动作参数由服务端重新检验；
3. **点击前强制对账（`reconcile(agent, proposal)`）**：`dsh-action-cards` 原生会在响应任何用户按钮点击（包括 `dismiss`）**之前**自动等待 `reconcile()` 完成——在此钩子中从 `ops.db` 重新读取目标资产/批次/占用的最新修订与终态：
   - 若外部状态已过期或已由其他操作完成，卡片立即结算为最新事实，**绝不拿旧卡片状态重放操作**；
   - 若读库失败，动作被拒为不可用（Fail-Closed）；
4. **回放与兼容降级**：历史 Session 回放或详情不兼容时，仅读取 `ops.db` 已保存快照做确定性文本/结构渲染，**零模型请求、零现场探测、零重放动作**。

### 1.2 核心卡片清单

| Action Kind | 用途 | `reconcile()` 核对权威表 |
| :--- | :--- | :--- |
| `clusclaw.discovery.admit` | 发现候选批次纳管确认（支持行内编辑归属/角色/位置标签） | `discovery_candidates` + `ops_assets` |
| `clusclaw.benchmark.preview` | 基准方案受理/修订预演确认（展示冲突/占用与差异） | `benchmark_plans` + `physical_holds` |
| `clusclaw.pod.delivery` | POD 验收（`accept`）与上线（`activate`）确认 | `pod_deliveries` + `pod_acceptance_evidence` |
| `clusclaw.publication.save` | 工作区 `outputs/` 写入覆盖 Diff 确认（SHA-256 绑定） | `publications` |
| `clusclaw.ops.query_card` | 只读事实卡（任务进度、资产台账、提供方状态、覆盖摘要） | `ops.db` 只读投影 |

---

## 2. 专业性能图表与运维界面（`plugin-ops-ui`）

`dsh` 前端（React 19 + `ui-slots` + `ui-dockkit`）与原 `Clusclaw/web/src` 技术栈完全一致（均为 React 19 + TypeScript + Vite），可以直接抽取并复用原仓成熟的视觉规范与组件。

### 2.1 `ui-slots` 界面挂载方案

通过 `@deepseek-ai/dsh-client-ui-slots/client` 的 `SlotMap` 声明合并注册以下扩展位，保留桌面端 **1280 × 820（最小 1100 × 700）** 与 `#5B5FC7` 蓝紫主题基线：

1. **`main` (keyed slot) 新增运维主视图**：
   - **运维工作台（`operations`）**：整合资产台账/发现状态（`setup-status`）、拓扑编辑器（`AssetTopology`）、基准执行与双覆盖查看、POD 上线与五步故障排查（复用 `OperationsPage.tsx`、`DiscoveryPanel.tsx`、`PodOnboarding.tsx`、`PodIncidents.tsx`）；
   - **工作总览（`overview`）**：按待决定、处理中、最近完成排列受托任务与待办事项；
   - **MCP 网关与连接（`ops-connections`）**：可信接入表单、逐工具 `readOnlyHint` 审查开关、手动调试台与脱敏调用历史；
   - **恢复与备份台（`ops-recovery`）**：`backup`/`restore` 状态、隔离门禁查看与在途 `Operation` 原键查证。
2. **`rightbar` (single slot) / `ui-sidebar-right` 任务详情抽屉**：
   - 复用 `ChatTaskDrawer.tsx`（380–412 px 宽度），提供「概览 / 运行 / 产物 / 回执」四标签页；
   - 单事项可见时保留 **3.5 秒**落定刷新与 **7 秒**连续失败转 `待核对` 单飞轮询规则，切换会话或关栏时立即清理定时器与作废在途响应（D-19）。
3. **`action-cards` & Chat 内嵌视图**：
   - 挂载 `BenchmarkChartsDisclosure`、`ClusterInventoryCard`、`DualCoverageView`。

### 2.2 HPC / AI 性能图表精确数据规则（必须完整移植）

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
