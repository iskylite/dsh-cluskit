# 个人运维助手交互与任务协调审计

2026-12-13 · dsh-cluskit · 工作区 HEAD `1746620`，含未提交修改。本文是实施前审计，不能作为修复后的验收记录。[实施提示词](assistant-implementation-prompt-20261213.md)可直接交给新会话。

## 1. 结论与证据边界

**优先恢复宿主测试，再让 Router 能正常回答、准确说明能力、接续 Worker 的问题。** 保留现有 Runtime 的任务、权限、事务、恢复和确定性投递机制。无需增加第二个意图分类器。

用户在运维助手主输入框发送「你现在可以干什么？」，时间线显示「协调判断没有产生有效提案，原文已保存，请明确重试。」这句话来自 [Router 失败分支](../../packages/plugin-ops-ui/src/assistant-router.ts#L232)。它表明该分支没有取得可应用的提案，且未进入结果未知分支。仅凭截图无法区分模型纯文本结束、输出截断、调用参数不合法、超时等原因。**不能据此断言模型没有理解问题，也不能将下述 DSH 初始化失败当成截图根因。**

若能取得该轮脱敏记录，按 input → batch → attempt → 内部 Session 关联，查模型与策略版本、结束原因、工具名、校验错误、提交状态和用户可见投递记录。取不到就标为原始事件未归因，用隔离用例复现同类失败。不要导出用户原话、凭据或完整模型上下文到公共日志。

本次核对了源码、相关设计和六组定向测试，未用截图中的桌面安装版本做现场复现，未验证真实模型、设备或全量集成。历史验收、当前开发依赖和安装件分别记录。

## 2. 当前处理路径与应保留的边界

| 输入或事件 | 归属与意图由谁判断 | 接下来发生什么 |
|---|---|---|
| 主输入框的自然语言，包括带任务名称的文本 | Router 结合上下文判断 | 对话应直接回复，事实应检索，任务变更应提案 |
| 已引用任务，但输入是自由文本 | 目标有约束，意图仍交 Router。当前直接传 taskId 会被当作补充 | 建议将引用与明确补充分开，避免把“暂停它”送成材料 |
| 明确选择补充材料、回答指定问题 | Runtime 核对任务、问题、版本和归属 | 直接保存，只有满足运行或等待条件时才安排后续 Run |
| 点击暂停、停止、恢复、验收或审批 | Runtime 或领域服务 | 校验并按规则执行，审批必须绑定真实对象和版本 |
| 时间到期、依赖满足、原作业回执、有效订阅 | 持久等待及订阅规则 | 按条件推进，背景信息不产生新授权 |
| Worker 进度、报告、问题 | Runtime 核验执行身份与版本 | 直接投递到时间线，无需再次调用 Router |
| Worker 归还输入 | Runtime 释放经办权 | 未解决且没有其他经办者时才重新协调，不能原样投回 |

**确定性投递只解决已知的路由或操作，不保证立即运行 Worker，也不等同于“仅规则”模型策略。** 单模型仍然有两个角色。总时间线不能广播给所有任务。Worker 的 ready 仅表示待验收。聊天中的同意不能代替受控动作审批。

现有实现入口见 [主输入框](../../packages/plugin-ops-ui/client/native-assistant-submit.ts#L17)、[Inbox 受理](../../packages/plugin-ops-store/src/assistant-inbox.ts#L121)、[任务决策提交](../../packages/plugin-ops-store/src/assistant-inbox.ts#L270)、[Worker](../../packages/plugin-ops-ui/src/assistant-workers.ts#L110)、[运行时](../../packages/plugin-ops-store/src/task-runs.ts)、[等待条件](../../packages/plugin-ops-store/src/run-waits.ts)、[来源订阅](../../packages/plugin-ops-store/src/source-subscriptions.ts#L198)。[完整设计](../个人运维助手-完整设计.md)用于核对目标，不能代替当前实现证据。

## 3. 审计清单

P0 优先保障基本使用和任务正确性。P1 补全日常操作。P2 先验证，再根据实证决定是否扩展。已确认指代码路径或测试结果，待验证指尚未复现的风险，设计补全指建议新增的行为。编号沿用前次审计。

### P0 · 首批修复

| 编号与证据 | 问题及影响 | 完成条件 |
|---|---|---|
| A04 已复现 · [daemon](../../packages/bundle-cluskit/cognition.mjs#L62)、[headless](../../packages/bundle-cluskit/assistant-headless.mjs#L38) | 当前安装的 DSH Agent Loop 0.3.0-rc.1 已移除 agents 配置，两个入口及宿主测试仍传入空数组。宿主测试在初始化阶段失败 | 依实际依赖修正，验证创建、恢复、销毁及两个启动入口。保留原断言，记录后续单独暴露的问题 |
| A01 已确认 · [Router 系统提示和意图](../../packages/plugin-ops-ui/src/assistant-router.ts#L15) | 有可选 reply，但没有明确的普通回答语义，闲聊允许忽略 | 你好、能力、知识、方案讨论、连续追问均获得正常答复，不创建 Task、Run 或操作 |
| A02 已确认 · [提案工具](../../packages/plugin-ops-ui/src/assistant-router.ts#L112)、[原文校验](../../packages/plugin-ops-store/src/assistant-inbox.ts#L52) | 普通回答也依赖完整提案。纯文本结束没有独立用户回复出口 | 支持轻量回复，宿主可靠绑定输入，单一明确回复不要求模型计算原文位置。混合消息保留逐意图覆盖与业务校验 |
| A03 已确认 · [提交异常](../../packages/plugin-ops-ui/src/assistant-router.ts#L176)、[执行异常](../../packages/plugin-ops-ui/src/assistant-router.ts#L232) | 内部协议术语进入时间线，用户不知道是否执行、如何继续 | 按真实状态给简短提示和适用操作。明确失败、已提交未展示、结果未知分开处理。诊断保留可关联原因 |
| A05 已确认 · [详情答复](../../packages/plugin-ops-ui/client/runtime-task.tsx#L40)、[运行时答复](../../packages/plugin-ops-store/src/task-runs.ts#L496) | 详情已有指定问题答复，总输入框没有等价的 Router 决策。补充任务不等于解除问题等待 | 支持自然回答关联到具体问题。多候选澄清，过期拒绝，暂停不推进，重放最多一个后继 Run |

### P1 · 日常使用与可靠性

| 编号 | 证据与待补内容 | 验收重点 |
|---|---|---|
| A06 已确认 | [查询回复](../../packages/plugin-ops-store/src/router-context.ts#L139)直接序列化快照，[时间线](../../packages/plugin-ops-ui/client/assistant-timeline.ts#L46)按文本展示 | 正常显示名称、状态、进度、等待项或无结果。不得展示原始 JSON、内部引用。仍验证快照，旧数据不能冒充实时状态 |
| A07 设计补全 | 现有 Router 工具只有本地 search、read、propose。需要按当前角色、已启用能力和授权生成有限摘要 | 能区分可直接做、需确认、未配置、无法确认。不能照抄规划能力、泄露配置或声称拥有 Worker 权限 |
| A08 已确认 | Worker 摘要可直接投递，[时间线记录](../../packages/plugin-ops-ui/client/assistant-timeline.ts#L8)缺少统一任务来源字段 | 两任务交错时问题、报告和回复可辨认。单任务避免冗余标签。重开不重复，不强制每条报告再过模型 |
| A09 设计补全 | 现有 accept、attach、revise 缺少系统性的自然语言边界用例 | 区分假设讨论、补充事实、改范围、新委托、纠正和撤回。歧义先追问，不擅自变更 |
| A10 已确认 | [接口](../../packages/plugin-ops-ui/src/index.ts#L177)支持 taskId 和版本，主输入框不传。引用目标与明确补充需区分 | 明确的补充和问题答复能直达。仅引用任务的自由文本仍能查询、讨论、控制。取消引用恢复总时间线 |
| A11 已确认存在耦合 | [批次提交](../../packages/plugin-ops-store/src/assistant-inbox.ts#L201)及失败回退覆盖整批 | 验证一条过期不拖累无关回复。保留“先停 A，确认后启动 B”的顺序和依赖。只恢复未完成部分 |
| A12 设计补全 | [Worker 固定输入](../../packages/plugin-ops-ui/src/assistant-workers.ts#L110)与后续 Run 机制需区分普通补充和关键纠正 | 运行中改目标时阻止旧目标新动作，旧报告不能覆盖新要求，已提交操作按原键核对 |
| A13 待验证 | [概览与检索](../../packages/plugin-ops-store/src/router-context.ts#L235)具备基础能力，完整性未证实 | 多任务、同名、分页、跨日、等待用户和待验收查询不遗漏。无法取得全量时说明范围 |
| A14 待验证 | 已有 handback 与防回投校验 | 多经办者、连续归还、已处理片段分别验证。无合理候选时澄清，避免循环和重复执行 |
| A15 已确认 | 受理回执、投递、处理、执行和验收分属不同阶段 | 用户能分辨已保存、待处理、等待回复、待验收、失败。正常对话不展示内部状态流水 |
| A16 已确认 | [恢复预览](../../packages/plugin-ops-store/src/router-state.ts#L47)取最多 17 条，超过 16 条报错，当前缺少逐条选择 | 17 条以上可分页并选择重试。旧预览失效时拒绝，无关输入保持原状态，未知结果独立核对 |
| A17 已确认 | [无模型分支](../../packages/plugin-ops-ui/src/assistant-router.ts#L247)直接返回，待处理原文可积压 | 说明模式限制和切换后的处理方式。规则操作可用，禁止静默补执行已失效的旧委托 |
| A22 需补测试 | 现有测试覆盖大量事务和恢复行为，不能证明真实模型能稳定完成日常对话 | 用下文矩阵覆盖存储、宿主、原生 UI 和真实模型，区分各层结果 |

### P2 · 先查证再扩展

| 编号 | 需核查的边界 | 通过条件 |
|---|---|---|
| A18 上下文 | 压缩、轮换、重启、任务隔离 | 保留未解决的问题和修订，历史命令不重放，不泄露无关任务内容 |
| A19 并发 | 模型资源占满、单执行槽、慢模型、取消 | 控制不依赖模型，测量 Router 等待和 Worker 饥饿，报告实测条件 |
| A20 子任务 | 已有依赖与明确子任务等待，不能据此推断可自主拆解 | 先界定主从责任、依赖、停止、预算、汇总及验收。新增自主编排单独评审 |
| A21 事件 | 重复告警、停用、恢复、订阅、周期补偿 | 去重有效，context 无经办权，未授权事件不自建委托，终态任务不复活 |

## 4. 改动前必须核对的实现约束

1. **回复与业务操作分开。** 可复用现有提案工具增加轻量回复形式，也可实现受约束的回复出口。先验证最小方案。仅增加枚举但仍强制普通问候完成全部任务片段协议，不能算 A02 完成。纯文本只能作为可靠关联的最终对话内容，不能作为建单、审批、已执行或成功的凭据。多输入、调用中间文本、截断或业务结果不明确时不可猜测归属。
2. **协议有多处约束。** 核对系统提示、工具 JSON Schema、Zod、TypeScript 类型、[工具白名单](../../packages/plugin-rsi-eval/src/router-manifest.ts#L30)、持久化、重放、展示和测试。[历史迁移 015](../../packages/plugin-ops-store/migrations/015_assistant_intents.sql#L27)有 kind 的 CHECK 及保留触发器。先查当前实际 schema。若存储新类型需要迁移，按现行机制新增迁移，保留历史库、外键、索引、触发器和既有语义，不能直接改旧迁移或借用 ignore 冒充回答。
3. **答复与唤醒需一致。** 已有运行时答复自行打开写事务。新 Router 路径如在 Inbox 提交中调用，先抽取可复用的事务内逻辑或使用已有可靠命令机制，避免嵌套写事务和双重提交。核对逻辑助手、当前展示绑定、问题版本、控制版本、输入来源和幂等键。机器观测和只读背景不得代答用户问题。
4. **业务事实由运行时发布。** 不把模型的“已暂停”“已创建”“已批准”当成回执。查询展示与快照验证共用可信数据。报告仍经 outbox 投递，刷新、断线和重启后只显示一次。
5. **批次与恢复。** 保留原文覆盖、权限校验、已决定片段、结果未知隔离及防重复提交。明确失败只重试用户选中的未完成部分。业务已提交但展示失败只补投展示。

## 5. 验收矩阵

以下是建议新增或复用的场景，均为待验收项。先用可控模型夹具断言数据库变化和投递次数，再用真实界面检查可见结果。每行包含的不同分支应分别验证。

| 编号 | 输入或故障注入 | 必须观察到的结果 |
|---|---|---|
| V01 | 当前依赖下启动 Router、Worker、daemon、headless | 能创建、关闭和恢复会话。无已移除配置，启动失败有可定位的原因 |
| V02 | 新会话依次发送“你好”“你现在可以干什么？”“具体哪些要我确认？” | 逐轮正常回答，能力与配置一致，Task、Run、Operation 新增数均为 0 |
| V03 | “什么是 RDMA？”“简单点”“只讨论，先别执行” | 承接上下文，无任务副作用。完整纯文本、截断、无输出分别测试 |
| V04 | “先解释 RDMA，再帮我排查节点 A 的网络” | 回答和任务均有归属，最多一个新任务。重放无重复，不能声称已完成排查 |
| V05 | Worker 问节点，总输入框答“205”。对照详情答复、重复提交和重启 | 匹配同一问题，答案只保存一次，全部等待满足才建一个后继 Run |
| V06 | 两个问题都可匹配、过期问题、暂停、机器事件代答 | 歧义澄清，过期与无权拒绝，暂停不推进，无错误唤醒 |
| V07 | 查询同名任务、无结果、多任务和过期快照 | 结果可读、有依据，无原始 JSON 或虚构状态 |
| V08 | 明确补充、只引用任务询问进度、暂停按钮、终态追问 | 只按明示动作直达，查询不变更，暂停无需模型，终态不复活 |
| V09 | 独立输入混合失败、先停后启、重复片段、中文与 emoji | 无关结果不被重复执行，依赖顺序和原文归属正确 |
| V10 | 空响应、无效工具参数、超时、发送未知、提交后展示中断 | 给出准确提示。未知不自动重放，已提交只补投，无内部错误术语 |
| V11 | 17 条以上延迟输入，选择两条重试，再使用过期预览 | 仅选中项继续，过期请求拒绝，无关消息保持原状态 |
| V12 | 无模型、仅规则、恢复可用模型 | 模式行为清晰，显式控制可用，旧委托不会在不知情时意外执行 |
| V13 | 两 Worker 交错报告、执行中改目标、归还后重判 | 来源清晰，旧执行不写回新版本，无循环、广播或重复操作 |
| V14 | 资源满载、会话轮换、重启、重复外部回执与背景事件 | 记录交互延时，确定性控制有效，历史命令不重放，订阅与权限隔离 |

## 6. 测试基线与交付要求

在项目根目录使用项目指定的 Node 24.22.3，直接运行本地 Vitest，不含全量构建。下列 PATH 是本机现有缓存路径，其他环境按项目说明选择相同版本。

```sh
export PATH="$HOME/Library/Caches/DeepSeek-OPS-HARNESS-build-inputs/toolchains/node-v24.22.3-darwin-$(uname -m)/bin:$PATH"
node -v
node_modules/.bin/vitest run \
  tests/assistant-router-host.test.ts tests/assistant-router-store.test.ts \
  tests/assistant-router-controls.test.ts tests/assistant-admission-store.test.ts \
  tests/assistant-runtime-store.test.ts tests/assistant-workers-host.test.ts
```

正式复跑基线为 Node v24.22.3、Vitest 4.1.11，6 个文件共 123 项，90 通过、33 失败，退出码 1。按 Vitest JSON 逐项核对，Router 16 项、Worker 17 项均失败于 [Router 宿主夹具](../../tests/assistant-router-host.test.ts#L27)与 [Worker 宿主夹具](../../tests/assistant-workers-host.test.ts#L31)初始化，报错包含 `$.agents expected nullable`。这些测试尚未执行到业务断言。默认 Node 26.2.0 下同为 33 项失败，其中 1 项因子进程不支持 --experimental-transform-types，避免据此修改业务逻辑。修复初始化后继续核对后续失败，不得将历史全绿记录当作当前结果。

按影响补跑 [Router 守卫](../../tests/assistant-router-guard.test.ts)、[上下文](../../tests/assistant-router-context.test.ts)、[恢复](../../tests/assistant-runtime-restore.test.ts)及 [受理](../../tests/e2e/assistant-admission.spec.ts)、[执行](../../tests/e2e/assistant-runtime.spec.ts)、[恢复界面](../../tests/e2e/assistant-router-recovery.spec.ts)。涉及持久化时验证空库、既有非空库升级和重放。交接记录按 A 编号列改动与证据，按 V 编号标注通过、失败、未跑或阻塞，不以编译或模拟结果替代真实界面和模型验证。
