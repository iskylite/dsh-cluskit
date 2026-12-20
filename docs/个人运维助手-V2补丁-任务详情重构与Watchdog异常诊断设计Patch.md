# 个人运维助手 V2 补丁：任务闭环、右侧栏详情重构、Watchdog 异常诊断与主区/A2UI 自适应设计 Patch

> **最新增量补丁**：请结合 [《个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md》](./个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md)（AC81–AC96，万卡规模容量、MCP 超时做减法、全领域右栏 `⋯` 统一、单任务两阶段闭环与步骤详情分层渲染）一并执行。

> **适用范围**：增量修订并覆盖 [《个人运维助手-V2架构与交互重构设计.md》](./个人运维助手-V2架构与交互重构设计.md) 中的发现与纳管建模（§2/§3）、主工作区与 Composer 布局（§4）、A2UI 表格响应式规范（§4.3）、任务状态与右侧栏任务详情（§10.1/§10.3）、Worker 运行时限制与报错链路（§3.4/§11）、模型策略配置（§6/§11）以及轨迹视图（§10.1），并同步升级/补齐 `docs/UI_V2/` 中的 7 张关键效果图。  
> **核查基线**：已直接核对 DSH 宿主真实内核 [`agent-loop/src/agent.ts`](../third_party/deepseek-harness/packages/core/agent-loop/src/agent.ts)、[`session/src/types.ts`](../third_party/deepseek-harness/packages/core/session/src/types.ts)、[`agent/src/runtime-types.ts`](../third_party/deepseek-harness/packages/core/agent/src/runtime-types.ts)、[`InputBar.module.css`](../third_party/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.module.css) 及本仓 `plugin-ops-ui` / `plugin-ops-store` 实际源码。

> [!IMPORTANT]
> **零历史兼容性铁律（Clean-Slate V2）**：
> 本 Patch **完全不考虑任何 V1 历史兼容性**。实施时直接按 V2 终态重构与清理，**严禁保留 V1 双轨回退分支、老版外壳组件、旧状态别名兼容或废弃字段兜底**。明确整块删除以下历史遗留物：
> 1. 删除 `DockMatterPage` 中 V1 5-Tab 老壳子（`概览与阶段 | 配置与固件 | 作业对账与锁 | 双覆盖与交付 | 回执与文件`）及老版 `Overview` / `TaskSummaryControls` / 老版 `Discovery` 表单 / 老版 `ConfigFirmware` Tab；
> 2. 删除 `RuntimeTaskPanel` 中散落裸文案、底部 8 按钮堆积卡、预算预留提示、`无结构化报告` 兜底提示及双重折叠箭头；
> 3. 删除 Composer 上方冗余任务条 `.cluskit-todo`（`TodoPanel`）；
> 4. 删除 `assistant-router.ts` / `task-runs.ts` 中将「纳管/续管」错分到 `general` 或依赖硬超时/64 步/预算截断的旧逻辑。

---

## 一、本 Patch 明确包含的 SVG 效果图清单（共 7 张：新增 3 张 + 升级 4 张）

所有 SVG 均严守 DSH 原生 38px 右栏顶栏边界、纯 UI 画布与右侧标注栏分离规范，并已全部通过 XML 校验与 Chrome 实机渲染逐像素复核：

| 编号 | 类型 | 文件路径 | 核心展现与覆盖场景 | 对应章节 |
| :--- | :---: | :--- | :--- | :---: |
| **`01`** | **升级** | [docs/UI_V2/01-main-workspace-and-composer-permissions.svg](./UI_V2/01-main-workspace-and-composer-permissions.svg) | **主工作区精简与 Composer 下移贴底**：<br>彻底移除 Composer 上方冗余的 `TodoPanel` 任务条（由右上角原生灵动岛 `● 任务 N` 唯一承担任务清单）；原 Dock 移除后空位同步归零，Composer 自然下移贴底（仅留 `12px` 底边距），大幅释放对话阅读区 | §八 |
| **`19`** | **升级** | [docs/UI_V2/19-assistant-a2ui-resize-and-receipt.svg](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg) | **A2UI 表格三档容器自适应（`@container a2ui-card`）+ 超宽表首列 Sticky + 原位回执**：<br>彻底取代失效的视口 `@media` 与无保护 `table-layout: fixed`：<br>① 宽态（`≥680px`）全列舒展；② 中态（`480–679px`，开右栏最常见）次要列自动合入副行；③ 窄态（`<480px`）自动切堆叠行卡片杜绝单字竖排；④ 8+ 列超宽表首列 Sticky 锁定 + 受控横滑 + 一键全屏；切换档位与并发流刷新绝不重置复选框 | §九 |
| **`27`** | **新增** | [docs/UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg) | **右侧栏「通用探索任务详情」真实 420px 三态完整页**：<br>① **状态 A（失败诊断态）**：以真实通用探索任务（`分析 Slurm 作业挂起与节点日志异常`）为例，首屏置顶 ≤3 操作钮 + 红框置顶「失败原因与诊断卡」（原生退出码 / Watchdog 检出 / AI 报错提炼与明面证据）+ 异常调用置顶/正常调用聚合折叠<br>② **状态 B（运行中 + Watchdog 告警态）**：实时监控标签 + 长时间无输出/反复打转置顶提醒卡（立即中止并诊断 / 继续等待 / 看投影）<br>③ **状态 C（已完成态）**：完整 Markdown 结论（取消 400 字硬截断、解除正则误杀）+ 零垃圾卡片 | §四、§五、§六、§七 |
| **`28`** | **新增** | [docs/UI_V2/28-rightbar-discovery-and-config-task-detail.svg](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg) | **右侧栏确定性任务详情（发现与纳管域 × 配置与固件域 · 状态与就地确认强绑定 · 420px 完整页）**：<br>① 左栏「发现与纳管域」完整展示 **单任务两阶段**（`1. 只读扫描发现 ✓ → 2. 核验与纳管确认 ◉`），头部 `待纳管确认` 与第 2 段就地确认卡（`确认纳管 14 台直管` / `逐台勾选 ›` / `暂不纳管`）强绑定并与对话 A2UI 卡实时同步<br>② 右栏「配置与固件域」展示头部 `待审批确认` 与第 2 段就地审批卡（`批准并执行` / `拒绝更新` / `对话追问`）+ 差异项置顶对照（`仅复位 BMC` vs `需重启主机`） | §二、§三、§七 |
| **`29`** | **新增** | [docs/UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg) | **右侧栏确定性任务详情（基准压测域 × 故障排查域 × 交付上线域 · 420px 完整页）**：<br>① 压测域：基础基准 + `runc` 容器算例进度表 + 双覆盖进度条 + 远端心跳与物理锁条（Watchdog 盯远端心跳不误杀）<br>② 故障域：4 步紧凑管线 + 单证据根因链 + 仅展示当前阶段操作表单<br>③ 交付域：3 项硬门禁核验清单 + 诚实区分「台账验收」与「实际服务上线」 | §三、§七 |
| **`14`** | **升级** | [docs/UI_V2/14-settings-mcp-add-and-model-policy.svg](./UI_V2/14-settings-mcp-add-and-model-policy.svg) | **设置 → Cluskit 运维 → 「模型与并发策略」5 角色完整页**：<br>新增 **`4. Watchdog 监控 Agent`（默认启用，可配模型、静默阈值、告警/中止动作）** 与 **`5. AI Worker 报错分析 Agent`（默认启用，仅表面分析无工具）**；并发区明确标注已解除 Worker 步数 / 超时 / Token 硬上限 | §四、§六 |
| **`20`** | **升级** | [docs/UI_V2/20-troubleshooting-logs-overview-and-filters.svg](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg) | **全局轨迹（短徽章零重影 + Watchdog/诊断留痕）与独立「步骤详情」Tab**：<br>行内模块徽章严格 ≤4 字（`MCP` / `Worker` / `护栏` / `主助手` / `监控 WD` / `报错分析`）根治重影；所有 MCP 行显示真实工具名与报错；高频模型用量流水默认折叠；展示 Watchdog 与 AI 报错分析轨迹记录及对应步骤详情 | §十 |

---

## 二、发现与纳管业务建模：单任务两阶段（非双任务、非 TaskFlow）

对应原型：[SVG 28 左栏](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg)、[SVG 19](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg)。

### 2.1 明确结论：发现与纳管 = 「发现与纳管域（`discovery`）」同一个任务的两个阶段
- **为什么不是两个独立任务？** 资产扫描的唯一目的就是产出候选清单并确认入库，拆成「发现任务 + 纳管任务」会人为割裂批次号（`batchId`）、去重结果和残余未纳管设备，用户无法一眼看清“扫了 16 台、纳了 14 台、还剩 2 台待处理”。
- **为什么不是多节点 TaskFlow？** 同域内的「扫描 → 确认入库」是天然强耦合的固定两阶段确定性闭环，不需要 L1 动态编排多节点 DAG。
- **单任务两阶段状态流转**（对外领域名统一为 **「发现与纳管域」**，内部 `task_kind = 'discovery'`）：
  1. **阶段 1 · 只读扫描发现**：调用集群发现 MCP 扫描网段/主机池，执行三梯队硬件去重（`主板 SN → 主板 UUID → 首物理以太网 MAC`），落盘候选批次 `batchId`；
  2. **阶段 2 · 核验与纳管确认（`waiting_admission`）**：同步在主对话出 A2UI 纳管确认卡 + 右侧栏任务详情第 2 段置顶就地确认卡；用户勾选确认后原子入库至 UModel（状态进入 `待调试（可用）`），支持分批继续纳管剩余设备，全部处理完毕或显式结束即关闭任务。
- **什么时候才建立多节点 `TaskFlow`？** 仅当用户发起**跨不同业务域的联动流程**时（如“发现并纳管 pod2，接着核查配置，然后跑一轮压测”），此时 **「发现与纳管」作为一个整体担任 TaskFlow 的节点 1**（节点内部完成阶段 1→2，入库成功后自动推进至节点 2「配置核查」）。

### 2.2 根治「重新发起纳管」被误分到通用探索域的 Bug
- **源码根因**：[`packages/plugin-ops-ui/src/assistant-router.ts:50`](../packages/plugin-ops-ui/src/assistant-router.ts#L50) 仅写了 `发现资产用 discovery/prepare/draft`，漏掉了“纳管 / 重新发起纳管 / 续管 / 补纳管 / 确认纳管”，导致用户说「重新发起纳管 pod2 这 16 台资产」时被误判为 `task_kind = 'general'`，进而拉起无头 AI Worker 瞎转圈。
- **V2 强制路由与续管规则**：
  1. 凡涉及 **发现、扫描、纳管、重新发起纳管、继续纳管剩余设备、冲突复核入库** 的意图，Router 必须**100% 归口 `discovery`（发现与纳管域）**，严禁落入 `general`；
  2. **命中有效批次（续管 / 重新确认）**：若目标对象/范围已存在未过期且仍有待处理候选设备的 `discovery` 批次（`batchId`），**直接复用并激活该 `discovery` 任务**，原位重新弹出 A2UI 纳管确认卡并同步聚焦右侧栏详情（**零重复扫描、零 AI Worker 消耗**）；
  3. **无有效批次 / 上次扫描失败 / 用户显式要求重扫**：在 `discovery` 任务内原位执行阶段 1 重新扫描（或在既有扫描失败任务上原位重跑），生成新 `batchId` 后自动进入阶段 2 `待纳管确认`。

---

## 三、任务状态与任务详情单一真值契约（待确认必有就地按钮，零断线）

对应原型：[SVG 28](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg)（发现待纳管确认 + 配置待审批确认）、[SVG 27](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)、[SVG 29](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)。

### 3.1 单一真值函数 `deriveTaskDisplayState()`（全界面四处强一致）
禁止前端各页面各自用 `if/else` 拼凑任务状态！宿主/客户端共享唯一权威状态推导结果 `TaskVisualState`，统一驱动以下 4 处 UI：
1. **右上角原生灵动岛任务面板**（`SessionPanelToggle` + `ActivitySection`）；
2. **主对话区气泡状态行与 TaskFlow / A2UI 卡片状态徽章**；
3. **右侧栏任务详情第 1 段头部状态徽章**；
4. **右侧栏任务详情第 2 段焦点卡与首屏主动作按钮**。

### 3.2 「状态 ↔ 就地操作」强绑定契约表（零死态、双端实时同步）

| 权威展示态 (`TaskVisualState`) | 顶部徽章 | 右侧栏第 2 段焦点卡（强制渲染） | 与主对话同步与防重机制 |
| :--- | :---: | :--- | :--- |
| **`waiting_admission`** | 琥珀 `待纳管确认` | **就地纳管确认卡**：`确认纳管 N 台直管` / `逐台勾选 ›` / `暂不纳管`（+ 原位重扫入口） | 绑定同一 `batchId` + 幂等键；任一入口确认后双端实时同步定格为「已纳管回执」 |
| **`waiting_approval`** | 琥珀 `待审批确认` | **就地高风险审批卡**：写明影响范围与重启属性（如 `仅复位 BMC` / `需重启主机`），直出 `批准并执行` / `拒绝` / `对话追问` | 与对话 `ApprovalCard` 共享 `approvalId`；批复后另一端立即变为「已批准/已拒绝」不可重复点击 |
| **`waiting_answer`** | 琥珀 `待补充答复` | **就地澄清/答复表单**：呈现当前待答问题与选项/输入框，直出 `提交答复` | 绑定 `questionId + version`；在对话引用回复或右侧栏提交均实时核销 |
| **`waiting_acceptance`** | 琥珀 `待交付验收` | **就地验收签收卡**：直出 3 项硬门禁核验结果 + `签署资产验收` / `驳回返工` | 与对话交付验收卡共享 `deliveryGateId`，签收后同步推进资产态 |
| **`running` + Watchdog 告警** | 蓝 `执行中` + 琥珀 `WD 告警` | **Watchdog 实时监控提醒卡**：静默秒数/循环次数 + `立即中止并诊断` / `继续等待观察` / `看实时投影 ›` | 实时订阅 Watchdog 事件流，中止后立即切入诊断态 |
| **`failed` / `blocked`** | 红 `执行失败` | **失败原因与诊断卡**：原生退出码 / Watchdog / AI 报错提炼 + `查看报错步骤 ›` / `打开 Worker 投影 ›`（第 1 段置顶 `重新执行`） | 绝不再出现顶部红标失败而下方绿标「已有阶段成果」的精神分裂 |
| **`completed`** | 绿 `已完成` | 无告警焦点卡，直接进入第 3 段完整业务结果与结论 | 取消 400 字截断与误杀 |

### 3.3 防“幽灵待确认”自动对账门禁（Hard Invariant）
- **硬性不变式**：任何任务绝不允许呈现 `waiting_*` 状态却缺失对应的可执行 `pendingAction`（`pendingAdmissionBatch` / `pendingApproval` / `pendingQuestion` / `pendingAcceptance`）。
- **读写边界自动对账**：每次拉取任务详情或发生动作提交时，宿主执行轻量对账校验——若数据库任务态标为 `waiting_*` 但关联待办记录已不存在、已过期或已被消费，宿主**自动纠偏任务状态**（若已有后续成果则收敛为实际状态；若确需重新决策则明确转为「待办已过期 · 可原位重新发起」并给出可执行恢复按钮），彻底消灭「状态写着待确认但满屏找不到确认按钮」的断线 Bug。

---

## 四、解除 AI Worker 硬限制，改由 Watchdog 主动监控异常

对应原型：[SVG 14](./UI_V2/14-settings-mcp-add-and-model-policy.svg)（角色 4 配置）、[SVG 27](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)（状态 B 实时告警）、[SVG 20](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg)（轨迹留痕）。

### 4.1 彻底解除 3 处旧版硬上限（不再靠硬阈值盲杀正常长任务）

| 旧版硬限制 | 原源码位置 | V2 Patch 改造要求 |
| :--- | :--- | :--- |
| **120 秒单轮硬超时** | `packages/plugin-ops-ui/src/assistant-workers.ts:948` (`setTimeout(..., 120_000)`) | **彻底移除**。Worker 不再设固定墙钟超时，交由 Watchdog 基于真实活动心跳与进展判断。 |
| **64 步硬步数截断** | `packages/plugin-ops-ui/src/assistant-workers.ts:718` (`frame.step > 64`) | **彻底移除**。不再按步数强制 `reject`。 |
| **Worker Token / 调用数预算硬拦截** | `packages/plugin-ops-store/src/task-runs.ts:735-736` (`runtime_budget_exhausted`) | **解除对 Worker 的硬截断**。`run_model_charges` 仍保留真实模型用量供底层审计与「技术与审计详情」查看，但不再阻断 Worker 执行，也不在主视图裸露预算预留提示。 |

### 4.2 Watchdog 监控架构（默认启用 · 有运行中 Worker 即自动触发）

Watchdog 采用 **「零成本活动探针初筛 + Watchdog Agent 智能确认」** 双级结构：

1. **第一级：零模型成本活动探针（宿主常驻，每 10 秒巡检所有活跃 Worker）**
   - 订阅运行中 Worker 的 `agent/assistant-stream`、`step/start`、`step/end`、`tool/call`、`tool/result` 与异步远端作业（`ops_operations`）心跳，维护内存遥测态 `WorkerWatchdogState`（`lastStreamAt`、`lastStepAt`、`activeToolCall`、最近 8 步滑动窗口 `recentWindow`）。
   - **两类异常初筛触发条件**：
     - **A. 长时间无输出不动（`stalled`）**：`now - max(lastStreamAt, lastStepAt) >= silentThresholdSec`（默认 `90s`）；**防误杀豁免**：若正处于已知异步长作业轮询期（如 `bench_run` / 固件升级）且控制面心跳正常，不计为卡死。
     - **B. 持续反复输出 / 原地打转（`repetitive_loop`）**：最近窗口内 ① 相同工具 + 近似参数连续重复 ≥ 4 次且无新进展；② 在 2~3 个工具间往复循环 ≥ 3 个周期（如 `task_list → task_status → skill_list` 反复打转）；③ 连续输出高度重复文本片段。
2. **第二级：Watchdog Agent 判定与直接反馈（角色 `watchdog`，无工具 `tools: []`）**
   - 初筛命中疑似异常时自动唤起 **Watchdog Agent**（默认复用主助手轻量快速模型，独立于 Worker 并发槽，输入严格裁剪为直接遥测摘要 + 最近 6 条表面步骤，≤ 3K tokens，`maxTokens: 2048`、`reasoningEffort: 'low'`，超时 20s；无可用模型时按确定性规则直接降级判定）。
   - 输出强结构化 JSON（`verdict: healthy_slow | stalled | repetitive_loop`、`headline`、`detail`、`recommendedAction: wait | alert_only | abort_worker`）。
   - **处置与留痕**：
     - 无论选择「**仅告警提醒**（默认，Patch 2 修订）」还是「**告警并中止**」，立即 ① 写入原生「轨迹」（模块 `watchdog`，短徽章 `监控 WD`，见 [SVG 20](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg)），② 实时推送至右侧栏任务详情第 2 段提醒卡（[SVG 27 状态 B](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)）及主对话状态提示；
     - 策略为「告警并中止」且判定 `abort_worker` 时，调用 DSH 原生取消原语：
       ```ts
       agent.cancel({ kind: 'hook', reason: `watchdog:${verdict}:${compactHeadline}` }, { keepInbox: true })
       ```
       该原因将由 DSH 原生写入 `turn/end`；若仍缺少明面业务报错（如循环打转），自动衔接 §五 的报错分析 Agent 补齐明面根因。

---

## 五、不借助 AI 的原生退出码直出 + 表面 AI 报错分析（`error_analyst`）

对应原型：[SVG 14](./UI_V2/14-settings-mcp-add-and-model-policy.svg)（角色 5）、[SVG 27 状态 A](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)、[SVG 20](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg)。

### 5.1 不借助 AI：直接读取 DSH 原生 `turn/end` 退出原因（零 AI 成本）

> **内核实锤**：DSH `AgentLoop` 在 [`agent-loop/src/agent.ts:385-414`](../third_party/deepseek-harness/packages/core/agent-loop/src/agent.ts#L385-L414) 每次回合结束必定写入 `turn/end`（携带强类型 `reason: TurnEndReason`），并实时发射 `agent/error` 与 `agent/request-error`（[`agent/src/runtime-types.ts:390-430`](../third_party/deepseek-harness/packages/core/agent/src/runtime-types.ts#L390-L430)）。此前出现大量 `"受阻：本次执行已结束，但没有提交可校验的结构化报告..."`，是因为 `assistant-workers.ts` 完全未读取这些原生信号。

在 `assistant-workers.ts` 的 `consume()` 中新增 `WorkerExitObserver`，彻底废除上述笼统兜底文案，直接按原生 `turn/end.reason` 精准反馈：

| DSH 原生 `turn/end.reason` | 附带原生结构化字段 | 零 AI 直接反馈给用户的人话结论 | 是否触发 `error_analyst` |
| :--- | :--- | :--- | :---: |
| **`{ kind: 'error', error: LlmFailure }`** | `code`、`status` (401/403/429/5xx)、`message`、`requestId` | **直接反馈模型/框架具体报错**：如 `模型接口报错 HTTP 429 (rate_limit)：请求过于频繁（Request ID: xxx）` / `工具初始化失败 (TOOL_ACTIVATION_FAILED)：...` | **否** |
| **`{ kind: 'aborted', reason: { kind: 'hook', reason } }`** | `watchdog:stalled:...` / `watchdog:repetitive_loop:...` | **直接反馈 Watchdog 中止原因**：如 `Watchdog 监控中止：连续 95 秒无输出，停留在 clusconf.run` | **按需**（循环无明面业务错时） |
| **`{ kind: 'aborted', reason: { kind: 'user' \| 'parent' \| 'disposed' } }`** | 取消来源枚举 | `任务已由用户停止/暂停` / `父任务取消连带中止` / `宿主进程重启或退出导致中断` | **否** |
| **`{ kind: 'max-tokens' }`** | 输出达到 `maxTokens` 上限 | `单次模型输出达到最大长度上限被截断，未完成结单（可点重试继续）` | **否** |
| **`{ kind: 'blocked' }`** | `pre-step` reject 原因 | `执行被运行时策略或前置守卫拦截：<具体 reject 原因>` | **否** |
| **`{ kind: 'interrupted' }`** | 异常崩溃未闭合回合 | `Worker 进程异常中断，已保留已完成步骤，可点击恢复继续` | **否** |
| **`{ kind: 'completed' }`（未调 `assistant_worker_report`）** | 最后 `assistant/message` 与失败 `tool/result` | **三级优雅兜底**：① `agent/turn-stopping` 钩子允许轻推 1 次补交报告；② 有失败工具则直接透出最后失败的 `tool_name + error_code + error_detail`；③ 纯只读任务无工具失败且有清晰结论文本时直接采纳为完成结论（轻标注 `直接提取自模型最终输出`），不再误杀 | **仅当 ②③ 均无清晰明面报错时触发** |

**同步修复 3 个底层截断/误杀 Bug**：
1. **修复 `unverifiedReadonlyReasonIn` 正则误杀**（`task-runs.ts:58-78`）：先检查真实工具/MCP 调用证据（`evidenceRefs`、`mcp_connection_calls`、`ops_operations`）；只要存在真实调用记录，**绝不再用正文正则误判为缺少证据失败**。
2. **取消 `reports[].summary` 400 字符硬截断**（`plugin-ops-ui/src/index.ts:704,863`）：`scrub()` 保留脱敏但放宽至 8000 字符，彻底消除 `message: "GridVie` 式腰斩。
3. **全链路透传 `mcp_connection_calls.error_detail` 与 `args_redacted_json`**（`index.ts:818-828` & `trajectory-facts.ts:591-607`）。

### 5.2 AI Worker 报错分析 Agent（`error_analyst`）：只看表面输出，绝不深挖
- **触发时机**：默认启用。当且仅当异常/受阻/Watchdog 中止结束且 §5.1 原生退出信号与工具错误字段仍未能给出明确可读的报错时自动触发（有结果即触发，异步不阻塞 UI）。
- **严格边界**：
  - **只输入直接表面数据**：任务目标 + 原生 `turn/end.reason` + Watchdog 信号 + 最近 6–10 条 `tool/call` / `tool/result` 表面摘要与最后 2 段可见文本（≤ 4K tokens）；
  - **`tools: []`（零工具权限）**，绝不重连 MCP、不查远端、不深挖无关历史；独立并发槽、超时 10s，失败静默回退至 §5.1 原生诊断。
- **统一输出结构 `RunErrorDiagnostic`**（落盘 `task_run_diagnostics` 并同步写入轨迹 `analyst` / `报错分析`，四处界面统一消费）：`diagnosticId`、`taskId`、`runId`、`source ('native_exit' | 'watchdog' | 'error_analyst')`、`nativeTurnEndKind`、`headline (≤60字)`、`surfaceEvidence (1–3条)`、`suggestedAction`、`modelRef`、`durationMs`。

---

## 六、模型策略新增 Watchdog 与报错分析 Agent（5 角色）

对应原型：[SVG 14](./UI_V2/14-settings-mcp-add-and-model-policy.svg)（右栏）。

| 序号 | 角色键 (`Role`) | 界面名称 | 默认启用 | 默认模型策略 | 专属可配参数 |
| :---: | :--- | :--- | :---: | :--- | :--- |
| 1 | `router` | 主助手协调模型 | 必选（智能路由时） | 用户所选快速模型（推理关闭） | 推理强度 |
| 2 | `worker` | 任务执行模型 | 必选 | 用户所选执行模型 | 推理强度（**不限步数/超时/Token**） |
| 3 | `eval` | 评测与提炼模型 | 可选 | 复用 `worker` | — |
| **4** | **`watchdog`** | **Watchdog 监控 Agent** | **默认启用（ON）** | **默认复用 `router`（可独立指定）** | ① 开关（默认开）<br>② 无输出静默阈值（默认 `90s`，可选 `60s / 90s / 180s / 300s`）<br>③ 异常处置方式（默认「仅告警提醒」，可选「告警并中止」） |
| **5** | **`error_analyst`** | **AI Worker 报错分析 Agent** | **默认启用（ON）** | **默认复用 `router`（可独立指定）** | ① 开关（默认开）<br>② 固定「仅表面分析 · 无工具」 |

**数据迁移（`050_watchdog_and_error_diagnostics.sql`）**：扩展策略持久化字段（`watchdog_enabled=1`, `watchdog_model_ref=NULL`, `watchdog_silent_sec=90`, `watchdog_action='alert_only'`, `error_analyst_enabled=1`, `error_analyst_model_ref=NULL`）；新增 `task_run_diagnostics` 与 `watchdog_events` 表供右侧栏详情与轨迹投影统一读取。

---

## 七、右侧栏任务详情重构：统一 5 段式黄金骨架

对应原型：[SVG 27](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)（通用探索三态）、[SVG 28](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg)（发现与纳管 + 配置与固件）、[SVG 29](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)（基准压测 + 故障排查 + 交付上线）。

全领域统一采用 **5 段式黄金骨架**（彻底删除 V1 5-Tab 壳子、独立「调度来源与范围」废卡、底部 8 按钮堆积卡、裸露「执行中断」/计费提示与双重折叠箭头）：
1. **第 1 段 · 头部摘要与首屏管控**：标题 + 单一权威状态徽章（来自 `deriveTaskDisplayState`）+ 单行副标题（`领域 · 来源 · 时间 · 耗时`）+ 紧跟 ≤ 3 个高频动作按钮与 `⋯` 菜单（发现与纳管域附加紧凑两阶段进度条）。
2. **第 2 段 · 状态焦点卡（按 §3.2 强绑定）**：`waiting_admission` / `waiting_approval` / `waiting_answer` / `waiting_acceptance` 就地确认/审批/答复/签收卡；Watchdog 实时告警卡；红框「失败原因与诊断卡」。
3. **第 3 段 · 领域核心业务结果区**：
   - **通用探索域（[SVG 27](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)）**：完整 Markdown 结论（不截断）+ 产出文件 + 关联资产芯片；多节点 TaskFlow 展 [SVG 02](./UI_V2/02-rightbar-taskflow-and-worker-control.svg) 编排图与节点表；
   - **发现与纳管域（[SVG 28 左](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg)）**：候选设备分类摘要（三梯队去重：`可直接纳管 / 待人工核验 / 身份冲突`）+ `原位重新扫描` / `在资源台账查看全表 ›`；
   - **配置与固件域（[SVG 28 右](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg)）**：差异项置顶对照表（`目标 ← 实测`，精准标明 `仅复位 BMC` / `需重启主机` / `仅检查`）+ 一致项折叠 + `查看完整对比全表 ›`；
   - **基准压测域（[SVG 29 左](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)）**：基础基准 + `runc` 容器算例进度表 + 紧凑双覆盖条 + 远端作业心跳与物理锁状态条；
   - **故障排查域（[SVG 29 中](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)）**：4 步紧凑进度条 + 根因与证据链 + **仅渲染当前阶段唯一操作表单** + 经验沉淀入口；
   - **交付上线域（[SVG 29 右](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)）**：3 项硬门禁核验清单 + 诚实标注「台账验收 vs 实际服务状态」+ 产出交付文件。
4. **第 4 段 · 执行摘要与关键调用**：合并原重复的两张执行卡；**异常/关键调用置顶高亮**（工具名 + 参数摘要 + 耗时 + `errorDetail`，点击直达独立「步骤详情」Tab），正常调用默认聚合折叠（不再 `.slice(0, 8)` 丢数据）。
5. **第 5 段 · 底部默认折叠区**：`▸ 历史执行记录与报告`（仅多轮时展示）+ `▸ 技术与审计详情`（修复双重箭头，严禁手写 `▸ ` 叠加原生箭头）。

---

## 八、主工作区精简：移除 Composer 上方任务清单 & Composer 下移贴底

对应原型：[SVG 01](./UI_V2/01-main-workspace-and-composer-permissions.svg)（左下 Composer 区 + 右侧标注 ⑤）。

1. **彻底移除 Composer 上方 `TodoPanel`（`.cluskit-todo`）**：
   - 右上角 DSH 原生灵动岛 `SessionPanelToggle`（`● 任务 N`）已经唯一承担全局任务清单与 3 级执行树入口；
   - 删除 [`packages/plugin-ops-ui/client/index.tsx:234`](../packages/plugin-ops-ui/client/index.tsx#L234) 挂载在 Composer 上方的 `.cluskit-todo`（`cluskit-todo-panel`）及其配套样式；
   - Composer 顶部原生 `accessory` 单槽位**仅专用于一次性「引用回复 / `@任务`」锚定条**（发送后立即自动清空，常态高度 `0`）。
2. **清除空 Dock 死白，Composer 自然下移贴底**：
   - **源码根因定位**：DSH 底座 [`InputBar.module.css:27-29`](../third_party/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.module.css#L27-L29) 对 `.root:not(.hero) > .dock` 设定了 `min-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px))` 与 `padding-top: 4px`；即使助手侧不再渲染 `StatsPills` / `ContextMeter`，空的 `data-composer-dock` 容器仍白白占位 `~30–34px`，叠加 `.cluskit-composer-stack` 的底部间距导致 Composer 悬空偏高。
   - **精确修复（不改宿主源码，纯助手样式作用域收敛）**：
     ```css
     .cluskit-composer [data-composer-dock]:empty {
       display: none;
       min-height: 0;
       padding-top: 0;
     }
     .cluskit-composer-stack {
       padding-bottom: 12px;
     }
     ```
   - 组合移除 `.cluskit-todo` 与归零空 Dock 后，主对话流净增约 **70px** 有效阅读高度，Composer 贴底均衡。

---

## 九、A2UI 表格三档容器自适应规范（彻底根治挤碎与竖排）

对应原型：[SVG 19](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg)。

### 9.1 源码根因
[`packages/plugin-ops-ui/client/biz-cards.css:70-95, 221-229`](../packages/plugin-ops-ui/client/biz-cards.css#L70-L95) 对 A2UI 表格使用了无保护的 `table-layout: fixed` 与写死的列宽百分比（`26% / 18% / 32% / 17% / 32px`），且仅配了视口宽度 `@media (max-width: 560px)`。当 1280px 桌面窗口打开 420px 右侧栏时，中间消息卡片容器宽度降至 `~500–540px`，但视口宽仍为 1280px 导致 `@media` 永不触发，单元格被硬挤成单字竖排、徽章折断。

### 9.2 统一组件 `AdaptiveA2uiTable` 与三档容器断点（`@container a2ui-card`）
所有对话内 A2UI 表格（发现纳管确认卡、资产查询表、配置差异对比卡、压测结果表、工具策略表等）必须统一包裹在容器查询根中：
```css
.cluskit-a2ui-card {
  container-type: inline-size;
  container-name: a2ui-card;
}
```

| 档位 | 容器断点 (`@container a2ui-card`) | 适用典型场景 | 布局与单元格铁律 |
| :--- | :--- | :--- | :--- |
| **宽态（Wide）** | `min-width: 680px` | 右侧栏收起或手动拉宽消息列（680–824px） | 全列舒展表格；数值列统一 `font-variant-numeric: tabular-nums`；操作列 `22×22` 矢量图标钮；零水平滚动 |
| **中态（Medium）** | `480px <= width < 680px` | **打开右侧栏时最常见态** | 保留 3–4 个核心主列（复选+设备、硬件/核心值、核验状态、详）；**次要列自动折入主单元格副行（`<small>`）**（如带内/带外 IP 合入设备副行、梯队/网卡数合入 SN 副行）；状态徽章永不折行（`white-space: nowrap; flex-shrink: 0`）；长串 SN/MAC/路径省略并带完整 Tooltip |
| **窄态（Narrow）** | `max-width: 479px` | 极窄分屏 / 双侧栏极限宽度 | 同一份语义 DOM 纯 CSS 切换为 **「堆叠行卡片列表」**（顶行：复选框 + 名称 + 不折行状态徽章 + 详情图标；主体：2 列键值网格）；底部主按钮全宽堆叠；**彻底杜绝单字竖排** |
| **超宽多列表（8+ 列）** | 任意宽度下多于 6 列（如全量配置对照/资产宽表） | 信息密度极高的宽表 | 容器内嵌受控水平滚动（`overflow-x: auto`），**首列（节点/配置项）`position: sticky; left: 0` 锁定**，右边缘显示柔和渐变阴影提示可横滑，卡片右上提供 `右栏全屏宽表 ⛶` 一键展开 |

**零状态重置铁律**：宽/中/窄三档切换必须由纯 CSS 容器查询驱动（严禁用 JS 条件分支卸载重挂组件），确保拖拽消息列宽、开关右侧栏或后台并行流刷新期间，用户已勾选的复选框、表单输入与展开状态**永不重置**。

---

## 十、轨迹列表文字重影根治与可读性升级

对应原型：[SVG 20](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg)。

1. **分离「筛选器全称」与「轨迹行短徽章」**：
   - 列表行内 `<Tag>` 严格 ≤ 4 字：`用户`、`主助手`、`路由`、`Worker`、`工具`、`MCP`、`护栏`、`定时`、`感知`、新增 **`监控 WD`**、新增 **`报错分析`**；
   - 修复 `assistant-trajectory.css` 第 3 列轨道为 `minmax(72px, 92px)`，强制徽章单元格 `min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis;`，根治文字重影。
2. **全量 MCP 调用显示真实工具名与报错**：移除 `trajectory-facts.ts:605` 仅限 6 个旧工具名的硬编码白名单，补查并透传 `error_code`、`error_detail`、`args_redacted_json`、`preview_text`、`duration_ms`。
3. **默认隐藏/折叠内部模型用量流水**：工具栏增加轻量切换（默认隐藏 `执行模型用量登记`），用量异常或手动展开时仍可全量查阅。

---

## 十一、工程改造文件清单与增量验收矩阵（AC66–AC78）

### 11.1 关键改造文件清单（零 V1 兼容直改）
1. `packages/plugin-ops-store/migrations/050_watchdog_and_error_diagnostics.sql`：新增 `task_run_diagnostics`、`watchdog_events` 及模型策略 `watchdog` / `error_analyst` 配置字段。
2. `packages/plugin-ops-store/src/task-runs.ts`：解除 Worker `call_limit` / `token_limit` 硬截断；修复 `unverifiedReadonlyReasonIn` 优先校验真实调用证据；新增 `deriveTaskDisplayState` 与 `waiting_*` 自动对账门禁。
3. `packages/plugin-ops-ui/src/assistant-router.ts`：修正路由提示词与意图归口，将「发现 / 纳管 / 重新发起纳管 / 续管」100% 归口 `discovery` 域（命中有效 `batchId` 原位续管，否则原位重扫），杜绝掉入 `general`。
4. `packages/plugin-ops-ui/src/assistant-workers.ts`：移除 `120_000ms` 超时与 `frame.step > 64` 截断；接入 DSH 原生 `turn/end`、`agent/error`、`agent/request-error`、`agent/turn-stopping` 与 Watchdog 心跳采集。
5. `packages/plugin-ops-ui/src/worker-watchdog.ts`（新增）& `packages/plugin-ops-ui/src/worker-error-analyst.ts`（新增）：实现常驻 Watchdog 双级巡检/判定与 `error_analyst` 表面报错提炼器。
6. `packages/plugin-ops-ui/src/settings-policy.ts` & `client/settings-policy.tsx`：扩展模型策略 5 角色（默认启用 Watchdog 与报错分析 Agent）。
7. `packages/plugin-ops-ui/src/index.ts` & `src/trajectory-facts.ts`：取消 `reports[].summary` 400 字截断；透传 `toolCalls[].errorDetail`、`diagnostic` 与 `pendingAction`；轨迹支持 `watchdog` / `analyst` 模块、全量 MCP 工具名与错误详情。
8. `packages/plugin-ops-ui/client/dock-pages.tsx` & `client/runtime-task.tsx` & `client/dock.css`：彻底删除 V1 5-Tab 壳子与零散废卡，按 5 段黄金骨架与「状态 ↔ 就地操作」强绑定契约重构全部领域任务详情（对齐 [SVG 27](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg) / [28](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg) / [29](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)）。
9. `packages/plugin-ops-ui/client/index.tsx` & `client/style.css`：移除 Composer 上方 `.cluskit-todo`（`TodoPanel`）；归零空 `[data-composer-dock]:empty` 占高并统一下移 Composer（对齐 [SVG 01](./UI_V2/01-main-workspace-and-composer-permissions.svg)）。
10. `packages/plugin-ops-ui/client/biz-cards.tsx` & `client/biz-cards.css`：引入 `AdaptiveA2uiTable` 与 `@container a2ui-card` 三档响应式表格 + 8+ 列首列 Sticky 锁定（对齐 [SVG 19](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg)）。
11. `packages/plugin-ops-ui/client/assistant-trajectory.tsx` & `assistant-trajectory-filters.tsx` & `assistant-trajectory.css`：短徽章与列宽防重影，默认折叠用量流水（对齐 [SVG 20](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg)）。

### 11.2 增量端到端验收标准（AC66–AC78）

| 编号 | 验证场景 | 强制通过标准 |
| :--- | :--- | :--- |
| **AC66** | 轨迹列表渲染 `MCP` / `Worker` / `监控 WD` / `报错分析` 多行记录 | 任意窗宽下模块徽章与标题列**零重叠、零重影**；所有 MCP 行展示真实 `tool_name`；失败行点开「步骤详情」可见真实脱敏入参与 `error_detail`；常规用量流水默认折叠 |
| **AC67** | AI Worker 执行超长多步任务（>120 秒、>64 步或高 Token） | **不被硬超时、64 步或 `runtime_budget_exhausted` 误杀**；有持续有效进展或远端作业心跳即稳定跑完 |
| **AC68** | 制造 Worker 长时间无输出（≥ 静默阈值）或重复调用同一工具打转 | Watchdog 自动触发并在任务详情第 2 段置顶反馈（静默秒数/循环次数与停留工具），按策略写入轨迹并可中止失控 Worker，原生 `turn/end` 保留 `hook: watchdog:...` |
| **AC69** | 制造模型接口 429/401/断流、输出截断或工具返回明确报错 | **不调用 AI 分析**，直接通过 DSH 原生 `turn/end` / `agent/error` / `error_detail` 在任务详情置顶红框展示精确报错；**全界面彻底不再出现「没有提交可校验的结构化报告」笼统提示** |
| **AC70** | Worker 多次调用后未正常结单且原生信号无单一明确错误 | **`error_analyst` 自动介入**，仅读表面输出（`tools: []`，零远端调用），提炼 1 句话明面报错 + 表面证据 + 建议写入诊断卡与轨迹 |
| **AC71** | 设置 → Cluskit 运维 → 模型与并发策略 | 展示 5 角色，`Watchdog 监控 Agent` 与 `AI Worker 报错分析 Agent` **默认启用**且可独立切换模型/阈值/开关；无旧版 Worker 硬上限截断 |
| **AC72** | 查看通用探索任务失败态、运行态与已完成态右侧栏（对齐 [SVG 27](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg)） | 核心操作置顶 ≤3 钮 + `⋯`；结论摘要完整不截断；有真实 MCP 调用不被正则误杀；异常调用置顶带报错、正常调用聚合折叠；无废卡、无裸露计费提示、无双重箭头 |
| **AC73** | 分别打开 5 大确定性任务右侧栏（对齐 [SVG 28](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg) / [29](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg)） | 统一 V2 5 段黄金骨架，彻底删除 V1 5-Tab 壳子；首屏直出领域核心结果与专属操作 |
| **AC74** | 对话发起「发现 pod2」后再次说「重新发起纳管 pod2 / 继续纳管剩余 N 台」 | **100% 归口 `discovery`（发现与纳管域）单任务两阶段**，绝不新建 `general` 任务；命中有效批次时零重扫、零 AI Worker 直接复用原任务弹出确认卡；仅跨领域编排时才建多节点 TaskFlow |
| **AC75** | 校验任意 `waiting_admission` / `waiting_approval` / `waiting_answer` / `waiting_acceptance` 任务 | 灵动岛、对话气泡/卡片、右栏头部徽章与第 2 段焦点卡**状态 100% 一致**；右侧栏第 2 段**必须存在可执行确认/拒绝按钮**且与对话 A2UI 卡双端实时同步核销；底层待办失效时自动对账纠偏，零“幽灵待确认” |
| **AC76** | 检查主工作区 Composer 上下方区域（对齐 [SVG 01](./UI_V2/01-main-workspace-and-composer-permissions.svg)） | Composer 上方不再渲染 `TodoPanel` 任务清单（仅一次性引用回复条按需出现且发送清空）；空 `data-composer-dock` 占高为 `0`，Composer 下移贴底（底边距 `12px`），无悬空死白 |
| **AC77** | 对同一张 A2UI 表格分别测试宽态（`≥680px`）、开右栏中态（`480–679px`）、极窄态（`<480px`）及 8+ 列超宽表（对齐 [SVG 19](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg)） | `@container a2ui-card` 自动平滑切换全列 / 副行折叠 / 堆叠行卡片，**零单字竖排、徽章零折行**；超宽表首列 Sticky 锁定 + 受控横滑；切换档位与并发流刷新绝不重置复选框 |
| **AC78** | 零历史兼容代码清理验收 | 源码中彻底无 V1 5-Tab `DockMatterPage` 壳子、无老版 `Overview`/`TaskSummaryControls` 回退分支、无 `.cluskit-todo` 渲染残留 |

---

## 十二、补充对齐记录：原生 DSH (`0.3.0-rc.2`) Agent 参数与自动压缩统一

为消除人为硬截断并对齐宿主内核（`@deepseek-ai/dsh*` `0.3.0-rc.2`）设计，已统一以下参数与机制：

1. **输出 `maxTokens` 交由模型默认值与父子继承**：主助手、Router、Chat Worker、Task Worker 及 Subagent 均移除写死的 `maxTokens: 4096`，对齐 `dsh-llm` `prepareCall`（回退模型 `defaultMaxTokens`）与 `dsh-subagent`（子继承父）；`policy-output-reserve.ts` 上限由 `16_384` 对齐为 `65_536`，`worker-manifest.ts` 与 `router-manifest.ts` 的 `rawReserve` 回退采用 `Math.max(4096, Math.min(65_536, Math.floor(window * 0.25)))` 并保留安全夹逼；`streamAssistantChat` 同步对齐 DSH 原生可选 `maxTokens` 语义，将 `undefined` 与非正/非法 `maxTokens` 统一交由 `turnBudget(kind, declared, explicitMaxTokens ?? info.defaultMaxTokens)` 计算本地预留与 `envelopeProof`，且不修改发往模型的 `o.maxTokens`。
2. **全 Agent 接入自动压缩**：
   - 主助手：`PrivateCompaction`（已有）；Router：`CheckpointCompaction`（已有）；
   - Task Worker：挂载隔离 `PrivateCompaction({ auto: false })` 并在 `agent/pre-step` 达到 `0.8` 阈值时主动触发；
   - Subagent：挂载 `BasicCompactionEngine({ auto: true })`（采用原生默认 `thresholdRatio = 0.8`、`retainRatio = 0.16`、`headroomTokens = 65_536`）。
3. **辅助短分类/诊断 Agent 与子智能体并发**：
   - `watchdog` / `error_analyst` 对齐 `dsh-session-title-llm` 轻量化策略，显式使用 `timeout: 20_000`、`maxTokens: 2048`、`reasoningEffort: 'low'`；
   - `worker-subagents.ts` 的 `maxSubagents` 默认与上限由 `3` 提升至 `8`（对齐 `dsh-subagent`），移除 Subagent MCP 工具硬编码 `timeoutMs: 12000`，`spawn_subagent` 默认超时 `120000ms`。
4. **上下文与分片读取上限对齐**：`read` / `context` / `skill` / `readWorkerMaterial` 分片上限统一对齐至 `32768`（与 `workspace-io.ts` 一致）；`injectWorkingContext` 动态按窗口 `25%`（钳制 `16KB–64KB`）计算；`tokenBudget` 按可用窗口 `5%`（钳制 `1024–8192`）计算。
5. **只读语义与审批透传**：保留 `task_runs.purpose = 'readonly_worker'` 数据库 `CHECK` 约束与展示兼容性，在 `run_deliveries` 载荷中新增 `effectivePermissionMode` 与 `hasApprovedAnswer` 表达真实授权态，并在 `capabilityPrompt` 中明确说明。
6. **待答状态右栏布局**：新增 [SVG 30](./UI_V2/30-rightbar-task-detail-waiting-answer.svg)，确认顺序为「头部 + 两阶段进度条 → 执行单元与实时投影 → 待补充答复（琥珀焦点卡） → 执行调用摘要 → 底部折叠区（任务进程 / 技术审计）」。

---

## 十三、补充对齐记录：解除 Router `maxTokens` 硬预留拦截与「步骤详情」同步诊断

### 13.1 根因复盘（`router_budget_exhausted` 误拦 + 误报）
十二章已将输出 `maxTokens` 交由模型默认值，但 `RouterState.reserveWireIn` 仍残留旧版硬编码 `bounds.maxTokens = 131072` 的事前拦截。对比 DSH 原生（`0.3.0-rc.2`）：
- `dsh-agent-loop`：`agent.options.maxTokens` 可选，不传时交由 adapter 默认值并记录 `adapterDefaults: { maxTokens: true }`。
- `dsh-llm-pi-ai`：模型最大输出默认为 `DEFAULT_MAX_TOKENS = 128,000`，上游配置可显式声明更高值（例如 `393,216`）。
- `dsh-compaction-basic`：`reservedCompletionTokens = header.config.maxTokens ?? defaultMaxTokens ?? 0`，仅用于计算 `contextWindow - reservedCompletionTokens - headroomTokens` 的窗口容量与自动压缩阈值，**不存在按 `maxTokens` 事前卡死单批 `131,072` 的硬预算拦截**。

因此在旧实现中，只要模型显式声明 `maxTokens >= 128k`（例如 `393216`），即便输入仅 `15745` tokens 且 `contextWindow = 1000000`，`15745 + 393216 = 408961 > 131072` 也会在发往模型前触发 `router_budget_exhausted` 并以 `turn/end: aborted (hook)` 终止；同时 `assistant-router.ts` 仅读取 `reason.kind === 'error'`，导致真实原因被兜底覆盖为 `router_no_valid_proposal`。

### 13.2 对齐设计决策（Router 与 Worker 一致）
1. **不限制模型配置或请求中的 `maxTokens`**：尊重模型 `defaultMaxTokens`，不再要求用户修改 `settings.yaml` 中的 `maxTokens`。
2. **Router 与 Worker 统一去除事前 Token 硬拦截**：
   - `packages/plugin-ops-store/src/task-runs.ts`（Worker）已在此前移除 `token_limit` 事前硬拦截；
   - `packages/plugin-ops-store/src/router-state.ts`（Router）同步移除 `bounds.maxTokens = 131072` 的事前总 token 硬比较，**仅保留 `bounds.maxCalls = 8` 作为单批防死循环保护**（与 `router_step_limit = 8` 对齐）；
   - `router-manifest.ts` 与 `worker-manifest.ts` 继续负责 DSH 原生口径的 `contextWindow` 压力校验与自动轮转/压缩；
   - `router_model_charges` / `run_model_charges` 继续记录 `reserved_tokens`（仅作审计与可观测）并在回合结束后按真实 `usage` 结算为 `known`（中断未确认时标记 `unknown`）。
3. **边界说明**：若某上游模型自身声明的 `maxTokens` 接近或超过其 `contextWindow`（扣除 `headroomTokens` 后无可用消息空间），DSH 原生 `compaction-basic` 仍会报容量不足，需更换窗口更大的模型或由该模型提供方修正声明。

### 13.3 报错透传与「步骤详情」同步对齐任务详情
1. **拦截错误码零吞没**：`assistant-router.ts` 补充识别 `turn/end` 中 `reason.kind === 'aborted' && reason.reason.kind === 'hook'` 的白名单原因码（包括 `router_budget_exhausted` 等），并同步补齐 `router-rejection.ts`、`assistant-admission.ts`、`error-catalog.ts`、`trajectory-facts.ts` 的人话说明。
2. **步骤详情回溯底层发送证据**：`trajectory-facts.ts` 关联 `rsi_wire_attempts` 与 `rsi_context_selections`，即使面对历史已落盘为 `router_no_valid_proposal` 的记录，也在「路由提案 · 未产生有效提案」和「未能处理」两条步骤详情中回显真实 `错误码`、`上层兜底码`、`脱敏入参摘要`（JSON）与 `原始报错`（如 `wire_attempt: blocked (...)` 与 `estimated_tokens` / `output_reservation` / `total_reserved` / `context_window`）。
3. **步骤详情按需 AI 分析**：新增只读、零工具、20s 超时的 `cluskit.ui/analyzeActivityStep` RPC（`worker-error-analyst.ts` + `assistant-activity.ts` + `index.ts`），在 `trace-detail-tab.tsx` 红框「异常与报错详情」中提供 **「AI 分析原因」** 按钮（复用模型策略中的 `errorAnalyst`，不可用时回退宿主事实摘要），与任务详情能力保持一致。

### 13.4 增量验收点
- **AC79**：将 Router 绑定到 `contextWindow: 1000000`、`maxTokens: 393216` 的模型时，单次 `estimated_tokens + output_reservation > 131072` 的请求正常准入记账并发送，不再触发 `router_budget_exhausted`；单批调用次数达到 `8` 次时仍触发防循环保护。
- **AC80**：打开历史或新产生的路由失败步骤详情（含「路由提案 · 未产生有效提案」与「未能处理」），可见真实错误码、脱敏入参摘要与底层发送诊断；点击 **「AI 分析原因」** 可就地输出结构化根因分析或明确回退摘要。

### 13.5 补充修复：Chat Worker `streamAssistantChat` 对齐 DSH 原生可选 `maxTokens`（AC81）
- **问题现象**：`pi-ai` 路由（如 `magpie`）未显式配置 `maxTokens` 时，`dsh-llm` `prepareCall` 与 `dsh-llm-pi-ai` 保持 `req.maxTokens === undefined`；旧版 `streamAssistantChat` 对 `o.maxTokens` 执行强制 `pos(maxTokens)` 检查，直接抛出 `ops_context_budget_exceeded`，且 `assistant-chat-workers.ts` 的 `safeFailureReply` 未映射该错误码，导致 UI 仅显示「消息已保存，但未能生成完整回复。请重试。」。
- **对齐方案**：
  1. `packages/plugin-rsi-eval/src/context-manifest.ts` 的 `streamAssistantChat` 将非法或缺失的 `o.maxTokens`（非正安全整数 / `undefined`）统一视为 `undefined`，复用 `turnBudget(kind, declared, explicitMaxTokens ?? info.defaultMaxTokens)` 计算本地预算预留 `reserve` 与 `envelopeProof.maxTokens`，同时**不改写 `o.maxTokens`**（避免触发 `dsh-llm` 的 `callConfigEquals` 校验错误，也不强制截断上游响应）。
  2. `packages/plugin-ops-ui/src/assistant-chat-workers.ts` 保持 `ctx.llm.prepareCall({ ...route }, signal)` 不变，并在 `safeFailureReply` 中显式映射 `ops_context_budget_exceeded` 为面向用户的上下文超限提示。
- **AC81**：在 `pi-ai` 路由且 `o.maxTokens` 为 `undefined` 或非法值（`0` / `-1` / `NaN` / 小数）、`info.defaultMaxTokens` 未声明时，`streamAssistantChat` 正常放行且不改写 `o.maxTokens`（`envelopeProof.maxTokens` 按 `turnBudget` 推算为 `65536`）；有效显式 `o.maxTokens` 保留原值作为预留；超出窗口容量上限时仍抛出 `ops_context_budget_exceeded`，并由 `safeFailureReply` 映射为明确提示。


---

## 附录：V2 正式图集（`00–29`）模块化目录与在线热备份同步规范（2026-12-20 定稿）

1. **4 大 UI Shell 模块化目录（代码与 `docs/UI_V2/00–29` 一一对应）**：
   - **`TaskDetailShell`**（图 `10`/`11`/`12`）：`packages/plugin-ops-ui/client/task-detail/`（`TaskDetailShell.tsx`、`TaskHeaderBar.tsx`、`TaskExecutorCard.tsx`、`TaskFocusSlot.tsx`、`DomainCardFrame.tsx`、`DualPromptCard.tsx`、`TaskAuditDisclosure.tsx`）+ `packages/plugin-ops-ui/client/domain-bodies/`（`DiscoveryBody.tsx`、`ConfigBody.tsx`、`IncidentCausalGraphBody.tsx`、`DeliveryBody.tsx`）。
   - **`A2UI Card Shell`**（图 `06`/`07`/`08`/`09`）：`biz-cards.tsx` / `benchmark-draft.tsx`，内部自适应滚动至 `max-height: 260px`、`[⤢全屏]` 浮窗、底排按钮统一靠右（S1）、4 模式预演与 `--args`/镜像/权重/多基准阈值（`metrics_catalog`）编辑弹窗。
   - **`EntityDetailShell`**（图 `19`/`20`）：`packages/plugin-ops-ui/client/entity-detail/`（节点 / POD / 交换机前瞻统一详情壳层，节点页接入 DSH 原生 SSH 终端入口）。
   - **`SettingsPageShell`**（图 `24–27`）：680px 插件内容区，顶部 `SegmentedTabs` 必须按内容自然宽度左对齐（等字号 `12px`、等内边距，严禁 `flex: 1 1 0%` 强行撑满）。
2. **共享压测可视化与原始日志组件（图 `15–18`）**：
   - **`MatrixHeatmapView`**：统一承载 **HSL 联机（卡对卡 `node:D# × node:D#`：双向 8×8 + 单向 Forward/Reverse 独立热力图 + Anchor 切换 + `D2RD/RD2D/H2RD/RD2H` 汇总）** 与 **ROCm 单机带宽（全 6 矩阵：Uni/Bi × D2D/D2H/H2D）**，消费 `Details["DeviceHeaders"]`、`UnidirectionalMatrix`、`BidirectionalMatrix` 与 `HSLUniData`。
   - **`RawLogViewer`**：挂载于全部压测 / 网络 / `runc` 卡片的 `[原始日志]` 入口，读取 `run.log`，支持节点/轮次/对端/算例切换、搜索、换行、仅看错、复制与下载。
   - **已移除约束**：严格对齐 `Cluskit2-MCP`，不再存在 `MMP`/`group_size` 参数与 `deterministic_only` 模型模式。
3. **在线热备份 `.tar.gz` 双端一键导入/导出与安全观察态（图 `27`）**：
   - 存储层（`packages/plugin-ops-store/src/backup.ts`、`restore.ts`）：基于 `VACUUM INTO` 在线热快照导出，脱敏（不导出明文凭据与易失回执）并打包单文件 `.tar.gz`（含 `manifest.json` v3 与 SHA-256）；提供只读 `inspectArchive` 核验预览（MCP/模板/Skill/台账/任务数量）与 `importAndRestore`（自动生成 `pre-restore-*.tar.gz` 回滚快照 → 原子替换 + `OpsDatabase.reopen()` 重开连接 → 自动进入安全观察态）。
   - 服务层：Web 暴露 `GET /cluskit/backup/export`（流式下载）、`POST /cluskit/backup/inspect`、`POST /cluskit/backup/restore`；Desktop 接通系统原生保存/打开对话框与「在访达中显示」。
   - 前端（`settings-backup.tsx`）：移除主流程手填路径与退出跑 CLI；「2. 定期自动备份」下拉框固定足够宽度完整显示 `每日 03:00 ▾`（零截断）；旧 CLI 收归底部默认折叠 `▸ 高级：离线维护 CLI 命令`；支持 5/5 数据域在线重置回归空态。
