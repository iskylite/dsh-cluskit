# 架构深读：Clusclaw、DSH 与当前项目的流程核对

日期：2026-12-10。方法：设计文档与真实调用链的只读审查。没有运行集群操作、VM 验证或新实现测试。本文中的“目标设计”不代表已有能力；静态矛盾不冒充已复现的生产故障。

核对基线：dsh-cluskit a4fdae159eeffb426eb7f5955197924a49e1e352，Clusclaw cdd8f08314738ac5b5872226789bd0dc6567b2c8，DSH da0d9842537f4ce472691d53ad9467eaa5a0b0a8。本轮设计见 [SPEC09](../SPEC/09-双层认知与持久运行时全流程设计.md)。

## 1. Router 上下文的真实实现

下列 Clusclaw 链接指向同级仓库；行号是上述基线的定位。

| 问题 | 源码事实 | 定位 |
| --- | --- | --- |
| 是否持续带全部历史 | 每次从数据库重建最近六条可见消息，每条最多 1,200 字符 | [conversations.go](../../../Clusclaw/internal/work/conversations.go#L67) |
| 当前消息是否另传 | current 单独传入，历史/候选/澄清/目录编码为一次 JSON user payload | [intent.go](../../../Clusclaw/internal/model/intent.go#L93) |
| 候选任务是否无界 | 最多 16 项，要求摘要 180 字符，按显式提及、当前会话和更新时间排序 | [router.go](../../../Clusclaw/internal/work/router.go#L305) |
| 澄清如何进入输入 | 当前来源会话最近八个未解决澄清项 | [router_intents.go](../../../Clusclaw/internal/work/router_intents.go#L59) |
| 超预算怎么办 | 发送前删较老历史；必需 current 仍不适配则失败；已经发送的 context 拒绝不偷偷重发 | [intent.go](../../../Clusclaw/internal/model/intent.go#L127) |
| 已分类如何恢复 | 已完成决定同键复用；发送结果不明不自动重新分类，显式重判有独立代次 | [admission.go](../../../Clusclaw/internal/work/admission.go#L153) |
| Worker 是否也按任务取材 | 任务/Run 边界内最多 50 条消息，触发消息 seq 有上界，原文预算 256 KiB；另加明确输入 | [material.go](../../../Clusclaw/internal/work/material.go#L228) |

结论：Clusclaw 的持续助手时间线与 Router 模型上下文分开。限量历史不等于完备记忆，旧任务、重名和附件归属仍需明确引用、检索和澄清。

当前 dsh-cluskit 不同：

- [policy.ts](../../packages/plugin-ops-ui/src/policy.ts#L87) 按 turn 是否绑定 task 选择模型；[host.ts](../../packages/plugin-ops-ui/src/host.ts#L174) 在同一 Agent 选择模型。
- 锁定 DSH 的 [agent.ts](../../third_party/deepseek-harness/packages/core/agent-loop/src/agent.ts#L708) 最终以 session.deriveMessages()/toolHistory 构造模型请求。pre-step 输入是增量，不是全部历史的替换接口。
- [IMPL02](../IMPL/02-DSH宿主精确挂载与RPC契约.md#L101) 明确声明这是回合选路，不是独立子智能体。

因此现有裁剪/compaction 可以控制请求大小，但不能说明已经实现了 Router 的独立上下文边界。

另一个实际前提是 AgentLoop 在 agent/pre-step 之前已经 claim 输入、要求 model.current 并装配提示与工具，见 [agent.ts](../../third_party/deepseek-harness/packages/core/agent-loop/src/agent.ts#L290)。因此不能仅靠该 hook 保证无模型/装配失败时仍可受理。SPEC09 选择先进入无模型依赖的业务受理 RPC，再独立投影原生时间线；具体输入适配与投影次序仍须宿主专项。

## 2. Router、普通 Worker 与确定性执行器的实际派发

| 入口或后继 | 是否经过 Router | 实际交接 | 定位 |
| --- | --- | --- | --- |
| 新自然语言 | 是 | 持久收件→分类→运行时核验→Task/Run | [runtime_admission.go](../../../Clusclaw/internal/work/runtime_admission.go#L918) |
| 明确任务/指定目标补充/专用任务答复 | 不需要 | ChatAdmissionRole 分支及明确受理，直接 TaskWorker role | [runtime_admission.go](../../../Clusclaw/internal/work/runtime_admission.go#L710) |
| input.Task | 否 | SubmitWithDelivery；其余才 SubmitRoutedChat | [runtime_admission.go](../../../Clusclaw/internal/work/runtime_admission.go#L951) |
| Router 新任务/续办决定 | 分类已结束 | 宿主事务 submitWorkTx，不是 Router 直接发 Worker | [router_intents.go](../../../Clusclaw/internal/work/router_intents.go#L387) |
| 模型 Worker 领取 | 否 | StartWithModelRoles→模型槽→claimAvailable→execute | [runner.go](../../../Clusclaw/internal/work/runner.go#L422) |
| 执行中补充 | 目标确定后不再分类 | finishContext 同事务 promoteTaskFollowup 建 queued Run | [task_followups.go](../../../Clusclaw/internal/work/task_followups.go#L44) |
| 显式恢复 | 否 | 核未知读/发布/控制/checkpoint，再恢复或建立 Run | [control.go](../../../Clusclaw/internal/work/control.go#L356) |
| Worker 提出子任务计划 | 否 | 宿主提交子任务和父汇总 Run | [worker_plan.go](../../../Clusclaw/internal/work/worker_plan.go#L98) |
| 子依赖满足 | 否 | queued Run 获得领取资格，冻结验收成果引用 | [workflow.go](../../../Clusclaw/internal/work/workflow.go#L247) |
| 周期发现 | 否 | claimDueDiscovery 提交 occurrence/专用 task，领域循环直接执行 | [discovery.go](../../../Clusclaw/internal/work/discovery.go#L231) |
| 基准就绪/对账 | 否 | 专用基准执行器派发或按原 job 查证 | [benchmark_executor.go](../../../Clusclaw/internal/work/benchmark_executor.go#L543) |
| 外部等待超时 | 否 | 提前原 job 查询，不 Start 新作业 | [benchmark_wait_timeout.go](../../../Clusclaw/internal/work/benchmark_wait_timeout.go#L10) |
| 自愈内部执行原语 | 否 | 受控策略执行→Operation→独立效果检查 | [runtime_self_heal.go](../../../Clusclaw/internal/work/runtime_self_heal.go#L178) |

实际启动不是一个通用 Router 总循环：[account_runtime.go](../../../Clusclaw/cmd/clusclaw/account_runtime.go#L438) 分别启动受理、普通模型、RuntimeLoop、内嵌查询、发现、基准及工单循环。普通模型执行使用 runs；worker_instances/work_leases/work_units 当前生产消费者主要是确定性只读资产查询。[runtime_recovery.go](../../../Clusclaw/internal/work/runtime_recovery.go#L550) 明确诊断未接通的 model/action units。

等待解除只改变执行资格。是否创建下一 model Run 必须由实际消费者决定，不能把 wakeWait 当作“已经派 Worker”。本文修订设计把该后继类型和唯一创建结果列入验收。

## 3. 不能直接当作完整实现移植的 Clusclaw 边界

1. 通用 RuntimeLoop 虽有计划相关注释，实际周期发现由专用 occurrence/循环推进；不能据通用表名声称已有全场景 Schedule 消费。
2. [runtime_approvals.go](../../../Clusclaw/internal/work/runtime_approvals.go#L221) 的通用 DecideApproval 明示缺少类型化 Operation/合同/策略关联；只有具体业务接通后才有批准后的执行。
3. [runtime_operation_dispatch.go](../../../Clusclaw/internal/work/runtime_operation_dispatch.go#L76) 的 checkFinalAdmission 部分合同/预算/确认判断仍是骨架。外围领域检查不能替代所有未来通用路径的最终准入。
4. 混合查询和委托批次存在静态可见的合同矛盾：[router.go](../../../Clusclaw/internal/work/router.go#L250) 对 batch 要求非空 fragment，而 read 校验要求 fragment 为空；[router_intents.go](../../../Clusclaw/internal/work/router_intents.go#L352) 的 apply 分支也无 read。未经专项验证，不宣称所有混合批次已闭合。新方案把查询作为独立意图和 QuerySnapshot。
5. Router 与 Worker 共享模型槽。分角色不自然保证前台响应或公平性；需要明确有界排队、交互优先和长执行让出机制。
6. 多账号、跨库、远端 worker 和部署见证属于原项目的其他责任，不能将 deployment_authority 误读为配置部署引擎。

以上为读源码发现的实现边界，没有执行专项复现，不把它们算作已经验证的生产缺陷。

## 4. 运维闭环的实际边界

| 业务 | 当前 dsh 实现 | 修订设计补齐 |
| --- | --- | --- |
| 发现/纳管 | 计划/原键查证、身份候选、冲突和人工入库 | 事件直派检查/模型字段映射、后台认知宿主 |
| 配置检查/部署/更新 | 通用 MCP 读取和确认后写入 | 期望/现场/生效配置、计划/批次/灰度、验证、未知结果和回滚 |
| 基准测试 | 已发布方案、预演、依赖、Operation/占用/证据和双覆盖 | 注册进统一 Run/事件调度，不保留双派发权 |
| POD 交付 | accept 验覆盖→pending_delivery；activate 取独立 NHC→复核→in_service | 分开健康、验收、台账在役与真实 serving_state |
| 故障 | 人工五步、换件记录、独立复检；detail 为 observeOnly | 可信告警归并、调查 Run、策略/确认后的动作、实际恢复 |
| Skill | 候选/评测/签发/回滚/漂移 | 真实轨迹提炼、隔离执行验证、长 Skill 使用一致性 |

主要源码：[gateway.ts](../../packages/plugin-ops-mcp/src/gateway.ts#L529)、[benchmark-runner.ts](../../packages/plugin-cluskit-ops/src/benchmark-runner.ts#L31)、[pod-delivery.ts](../../packages/plugin-cluskit-ops/src/pod-delivery.ts#L69)、[incidents.ts](../../packages/plugin-cluskit-ops/src/incidents.ts#L175)、[replay-eval.ts](../../packages/plugin-rsi-eval/src/replay-eval.ts#L119)。

原规范需同步的矛盾：

- SPEC03 的示意把独立 NHC 放在 accept 前；当前代码和 SPEC04 的实际顺序是 accept 后，在 activate 现场复检。修订方案统一为代码的双阶段顺序。
- SPEC04 当前禁止模型自动维修/重启，并要求人工确认恢复。要支持无人值守修复，必须增加人工发布的有界自动化策略；Skill 不能代替授权。
- SPEC08 的通用工具可用性改进不能推导为所有写操作已经具备对象/物理占用/Operation/Wait 保障。

### Clusclaw 自愈原语的精确能力

[runtime_self_heal.go](../../../Clusclaw/internal/work/runtime_self_heal.go#L14) 已有版本化策略、作用范围、有效期、动作能力、独立检查标准、每节点次数和集群并发；同事务创建 Task/占用/Operation/attempt，发送前重核，动作与独立验证分别留证，未知保留占用。

但其 Execute 入口注释禁止 generic HTTP/model/fault observation/timer 直接调用。现有资产准入只支持空 preconditions、空或 independent_health 标准、nodes 范围及单节点 Incident，动作返回还要求同步成功终态。见 [资产准入](../../../Clusclaw/internal/work/runtime_self_heal.go#L411)。节点修复独立验证也不等于整个 Incident 人工验收。

因此可以借鉴策略和效果验证合同，不能宣称原项目已经提供通用异步自动修复产品闭环。

## 5. DSH 公开能力与不能省略的适配

| 能力 | 锁定宿主的真实接口 | 适配边界 |
| --- | --- | --- |
| 单次 Router | [PreparedLlmCall](../../third_party/deepseek-harness/packages/llm/llm/src/index.ts#L151)、prepareCall，显式消息数组 | 需独立 admission/manifest/预算和主时间线投影 |
| 独立 Worker | [agents.create/setup](../../third_party/deepseek-harness/packages/core/agent/src/index.ts#L63)、resume/setup、AgentHandle.dispose | 需持久 Run/attempt/session 绑定及最终准入 |
| 工具限制 | [tools.restrict](../../third_party/deepseek-harness/packages/core/tools/src/index.ts#L262) | 只约束继承工具，scope 自有工具仍需 mandate 检查 |
| 子智能体 | spawn 零父历史；fork 继承父完成前缀；均有 parentSession | 原生子树有生命周期/approval 限制，不是通用业务 Worker |
| 定时唤醒 | [schedule runtime](../../third_party/deepseek-harness/packages/schedule/schedule/src/runtime.ts#L342) 目标 Agent followup+flush | 只证明消息交付，不证明业务完成，不新增第二调度权威 |
| 原生 Inbox 防重 | [inbox.ts](../../third_party/deepseek-harness/packages/core/agent-loop/src/inbox.ts#L45) 防 pending 重复 ID | 不防历史已消费重投，跨库需要业务 outbox 和精确日志对账 |

当前限制的具体位置：

- [MCP 写确认](../../packages/plugin-ops-mcp/src/index.ts#L205) 和 [业务提案](../../packages/plugin-ops-ui/src/mcp-planning.ts#L40) 拒绝非 root/有 ancestry 的 Agent。
- [ContextManifest](../../packages/plugin-rsi-eval/src/context-manifest.ts#L130) 检查私有祖先；spawn 零历史仍有 parentSession，因此不能原封不动作为助手 Worker。
- [context-selection](../../packages/plugin-rsi-eval/src/context-selection.ts#L136) 只认当前助手，且 Task 所属 Session 与执行 Session 相同；新设计需要将归属和执行分开。
- [child-agent.ts](../../third_party/deepseek-harness/packages/subagent/subagent/src/child-agent.ts#L220) 将委派 approval policy 固定为 never。
- [host.ts](../../packages/plugin-ops-ui/src/host.ts#L194) 的 child→task 展示依赖内存 Map，不能提供跨重启任务身份。
- [control-plane.mjs](../../packages/bundle-cluskit/control-plane.mjs#L1) 不加载 DSH/模型/Agent。后台自主诊断需 headless 装配与生命周期验收。

## 6. 本轮交付与验证口径

完成的是源码核对、场景推演、修订设计和文档检查。没有修改业务实现、数据、运行环境或已有两份未跟踪方案，也没有 git commit。

SPEC09 包含 Router/Worker 上下文、二级派发判断、持久对象/提交点、各类等待、并行/控制/预算/恢复、统一动作入口、自动化策略、九类业务主线与异常回路，以及后续实现验收矩阵。场景演算不能代替真实 DSH 宿主和真实集群验收；各能力必须按生产者、消费者、故障恢复和证据同时闭合后分别签收。

## 7. 独立设计复核及收敛

流程复核覆盖上下文、直接派发、Run/Wait/followup、控制、依赖、故障/实际上线及人工 Skill 签发，未发现可确认的剩余实质设计阻塞。

实现复核确认单次 LLM 调用、Agent 创建/恢复/setup、工具限制和 Inbox 的描述有锁定源码依据，并指出两项必须明确的实施门槛。已在 SPEC09 修订：

1. 受理前移到无模型依赖的 RPC，在原生 session.prompt 之前持久保存；展示失败不撤销业务。增加空模型、装配失败、多输入 claim、next-step 和空回合的专项要求。
2. split 下 daemon 独占 Worker writer，UI 独占 root 时间线 writer；daemon 只写业务投影 outbox，UI 离线不追加 root JSONL，重开核对后补投。明确 Session writer 不能由业务单主锁代替。

结论是设计覆盖与公开 API 静态核对完成。输入适配、跨存储投递、headless 装配和真实业务演练仍是实施验证前置项，不宣称纯插件方案已经通过真实宿主或生产集群验收。
