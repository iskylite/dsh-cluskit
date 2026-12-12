# P3 Worker 动作接入合同

合同已由 root 确认，当前在各模块唯一负责人范围内实施；本文的用例仍是验收要求，不将未执行项计为通过。依据《完整设计》§7–10、T12、T22–24，以 schema20 代码审查为基线，§1 的缺口描述保留该时点含义；schema21 Worker 实施结果与验证范围见末节。

P3 的完整路径是：真实注册 Worker → 本任务能力目录与精确对象事实 → 持久 ActionProposal → owner 预演、冻结并批准 ActionMandate → 后台 Operation → 原键查证和真实 Wait → 新 Worker Run 读取结果并报告。Worker 只提议，不能取得首次发送权。

## 1. 已存在的生产边界与缺口

| 现有代码 | 可复用行为 | P3 需要补齐 |
| --- | --- | --- |
| [assistant-workers.ts](../../packages/plugin-ops-ui/src/assistant-workers.ts#L87) | 真 Agent／RunRef 闭包；`restrict({allow:[]})`；六个 scoped tools；工具逐次检查身份 | 三个动作规划工具；持久提案后停止当前认知段 |
| [worker-manifest.ts](../../packages/plugin-rsi-eval/src/worker-manifest.ts#L78) | 注册身份、合同、own/context 来源、材料 digest；pre-step 与每次物理发送前复核 | WorkMandate、能力、事实、提案／Operation 索引和固定版本证明 |
| [task-runs.ts](../../packages/plugin-ops-store/src/task-runs.ts#L343) | Result 先存后用；旧 assignment 只留 stale 证据；恢复优先 apply | 提案与 approval Wait／waiting Result 的原子交接 |
| [run-waits.ts](../../packages/plugin-ops-store/src/run-waits.ts#L7) | external_operation 精确核 Task、原 `ops_waits.wait_id` 和 version；all-join 唯一后继 | approval 的类型化成员和可信 owner 决定处理器；批准后转后台动作阶段 |
| [operations.ts](../../packages/plugin-cluskit-ops/src/operations.ts#L57) | Benchmark 专用动作承诺、holds、Wait、lookup outbox；仅 fresh 内存 claim 可首次发送；prepared 恢复只查证 | 通用 ActionRef／Mandate／host occurrence；不能把 general Task 塞成 benchmark |
| [gateway.ts](../../packages/plugin-ops-mcp/src/gateway.ts#L261) | `planCatalog` 冻结 connection/schema/template；`callPlannedBenchmark(..., beforeSend)` 在真实 send 前同步 fence | 通用 action adapter 的一次发送权；通用 MCP 写入口也受 Action 合同约束；CluskitPool direct transport 同样覆盖末 wire permit |

当前没有 WorkMandate、ActionProposal、ActionMandate 或 ActionOccurrenceKey 生产 API。`TaskRuntime` 也没有通用 `proposal()`／`wait()` 方法：Wait 通过 `storeResult`／`applyResult` 建立。`WorkerReport.evidenceRefs` 目前仅做基本结构校验，不足以作为写动作证据授权。

`Topology.snapshot()` 是库存投影，不带 Task scope，且会返回汇总、关联边与 holds；不能直接作为 Worker 工具返回全局清单。通用 `Gateway.tools`／`call` 的 read 风险分类和原生 `allowed-once` 确认，也不等于本合同中的能力审查或 ActionMandate。

## 2. 两类 mandate 与真实身份

**WorkMandate** 在 owner 接受／修订工作时冻结，只授予 `read_observe + plan`：Task/ContractRef、原 owner 输入及精确 quote/span、允许对象集合或有界选择规则、可读事实类型、可提议动作类别、证据范围、期限和 mandate revision/hash。Source `context` 是背景，不能生成或扩大它。普通“帮我运维”文本不能生成任意写权限。WorkScope.materialIds 只允许当前 TaskContract.materials 的子集；adopt 不隐式导入同助手其他任务材料。扩大材料范围走已有明确输入／合同修订；RSI 仍精确使用 contract.materials 与 frozenInputs 的原授权，不因动作 scope 删除旧 own 输入材料。

首次 P3 不回填旧 Task 的写授权。旧 Task 需要显式 owner adoption：新增 `adoptActionWork({sessionId,taskId,expectedTaskRevision,expectedControlRevision,expectedBindingRevision,requestKey,ownerInputId,quote,span,scope})`。代码核当前 display、真实 owner 输入、Task immutable owner、合同与控制版本后建立 mandate；保留原 Task 和历史。没有 mandate 的旧只读 Worker 仍可使用原六工具，动作规划工具返回明确 unavailable，不中断原只读能力。

**ActionMandate** 在具体预演获批准后冻结，关联同一 Task、ContractRef、WorkMandate、ActionRef、host plan/step execution、精确对象／physical scope、参数、配置／拓扑／Schema、控制／代际、批准主体、批准摘要与期限。首次 P3 仅逐次人工批准，未发布 AutoPolicy 时明确 unsupported。

每个 Worker 工具先核 `exec.agent === registeredAgent`、实际 Session、完整 RunRef（run、assignment、fence、contract、control、generation、ownerEpoch），再核 Task immutable owner 和 WorkMandate。参数中不接收 Agent、Session、Task、RunRef、provider、业务键、授权主体或 execution occurrence。历史 execution Session 仍保持 private identity；伪造名字、parentSession 或 header 不获权限。

展示换绑后 trusted Worker 可继续引用同一 logical assistant 的原 Task／材料，须经精确 object-owner helper。普通旧 display、无关 Session、加入新 display 前的普通旧对象不因 membership 获提升。预演批准绑定当前 display binding revision，换绑后旧批准不能直接使用。

## 3. Worker 工具与确定的 API

保留现六工具：`assistant_worker_context/checkpoint/report/question/ack/handback`。只新增以下三项，同时更新 host 工具注册、`workerTools`、RSI `tools` 三处 allowlist；仍不开放 shell、subagent、动态 MCP、owner RPC 或确认工具。

| 模型工具及参数 | 宿主调用（新增） | 有界结果 |
| --- | --- | --- |
| `assistant_worker_capabilities({})` | `ActionAuthority.catalog(ref)` | 当前 mandate 内可提议的语义 action、输入 schema、风险、目标类型、Start/Lookup/Status/Evidence/Cancel/Verify/Compensate 的已核验能力及局限；无凭据／连接参数 |
| `assistant_worker_facts({targets:[objectRef]})` | `ActionAuthority.facts(ref,{targetRefs})` | 同 scope 对象快照、physical identity、相关子图、配置/健康/占用和证据 freshness；返回不可变 receipt、digest 与 `evidenceRef=facts:<factsId>` |
| `assistant_worker_propose_action({requestKey,action,targets,args,evidence,expected_effect,verify,rollback})` | `ActionAuthority.propose(ref, trustedProposal)` | proposalId、proposalDigest、reviewId、可选 draftRef、reviewRequired；结束当前认知段 |

模型 proposal 使用 strict 互斥 single/multi schema：single 只接受上表八个字段；multi 只接受 `{requestKey,steps:[{localKey,dependsOn,proposal:{action,targets,args,evidence,expected_effect,verify,rollback}}]}`，最多16步。localKey 只是候选DAG对应键，不能指定宿主步骤/occurrence；一组提案原子保存一个 terminal waiting Result 与审批 Wait，owner 预演与批准整个 DAG，必需依赖全部满足才一次后继。两种格式不能混用，禁止有环、悬空依赖和部分提交。确定性 canonical JSON；拒绝未知字段、undefined、非有限数及类型漂移。`requestKey` 只用于调用防重。`action` 选择已获准的语义 action；`evidence`／verify／rollback 只能引用真实返回的证据或审核过的 verifier／compensator 语义能力。自由文本描述作为意图，不作为成功／回滚证据。

实际 store 公共 Worker port 为 `catalog(ref)`、`facts(ref,{targetRefs})`、`propose(ref,q)` 与 `proposePlan(ref,{requestKey,steps})`。WorkMandate/binding 由 ActionAuthority 根据宿主注入的 registered ref 和获准目录解析，模型不能换成别的权限；单动作签名如下：

```ts
ActionAuthority.propose(ref, {
  requestKey, action, targets, args, expectedEffect, evidenceRefs, verify, rollback
}): {
  proposalId, proposalDigest, reviewId, resultId, groupId,
  reviewRequired: true, terminal: true, duplicate
}
```

同 requestKey 同参数返回原 proposal，异参冲突。新的 requestKey 不能创建新的 execution occurrence：运行时只生成待审核 draft；正式计划步骤、stepExecutionId 与 occurrence 由 owner publishPlan 事务分配。发布 request 重放不多分配，未改步骤继承原 stepExecutionId／originPlanVersion；同一已发布步骤／physical scope／occurrence 的相同意图返回原 Operation，异参拒绝。需要再次实际执行时，owner 明确创建新步骤／新 occurrence 及因果记录。模型自行递增数字、换调用 ID 或重算计划无效。

目录必须来自审核过的 ActionBinding，不能把 MCP 工具名／`readOnlyHint` 直接当 action 分类。第一版 facts 读取本地领域权威和持久原件；需要远端刷新时，仅允许经过语义审核的短只读 adapter，核对象映射、schema、超时、输出上限、原件与脱敏。同名只读工具无需全局封禁，但未经审核、误标只读的写工具不能进入 facts。

建议首版固定容量：catalog ≤32 项；facts 单次 ≤16 个授权对象、总返回 ≤32KiB；proposal canonical body ≤24KiB、targets ≤16、evidence ≤16。对象较多时分页，精确 pin 集合及相关子图版本；不能以截断摘要代替必需目标。材料继续复用原 10MiB 入库合同、8KiB 分页和原件 SHA 校验。

## 4. 事实、模型实际上下文和最终 wire

catalog/facts 的结果先持久后返回，保存其生产者、采样时间、原件位置、SHA、字节数、脱敏版本和精确对象字段；业务哈希只证明内容，外部真实性另由适配器证据证明。对象授权来自 WorkMandate 的固定 scope，不从模型传入的名称/IP 推导。

WorkerContext 新增有界 `actions` 结构。实际 `cluskit-worker-context` index 至少包含：

| 固定依据 | 必存信息 |
| --- | --- |
| 原身份与输入 | 完整 RunRef、ContractRef/hash、inputWatermark、fixed native message IDs/hashes、own revision／context refs、材料 SHA/sourceDigest；原字段不弱化 |
| WorkMandate | ID/revision/hash、ContractRef、origin input/quote digest、scope digest、期限；无凭据 |
| 能力 | catalog snapshot ID/hash；每 action binding ID/version、语义版本、输入／输出 schema digest、目标映射／模板 digest、核验能力版本；provider 具体身份在宿主审计依据中保存 |
| 事实与证据 | facts receipt ID/hash、目标 objectRef/revision/physical identity、相关拓扑子图与配置版本、health/hold watermark、材料／原件 SHA、sampling time/freshness |
| 提案与执行 | 当前有效 proposal ID/hash、ActionRef、审批状态/版本；已承诺 Operation ID、原 Wait ID/version、结果 receipt/verifier IDs；只读展示不构成发送权 |

新增证明与原 `materials/workerInputs` 一起纳入 index digest、`rsi_context_selections.refs_json` 和每个实际物理 attempt 的 `context_manifests`。不另建无法和 `rsi_wire_attempts` 对账的模型调用计数。Pi envelope proof 与 SDK HTTP bytes 维持既有区别，不声称两个哈希相等。

每个 pre-step、异步 resolve／flush／slot 等待之后、每次 physical retry 的实际 wire 前，统一重新核：当前注册 RunRef、policy、WorkMandate、contract/control/generation、catalog/binding/schema、事实引用与目标授权。scope／输入来源失效时零发送、零新 charge；先前未知用量保守保留。同一 Task 预算及 Router+Worker 共享 model slot 不因展示换绑、动作等待或重启重置。

facts 状态漂移时让本次带旧依据的请求失败，保留旧 snapshot 供审计，宿主以新的有效事实或 checkpoint 开新认知段。不能静默删掉失效旧上下文，把其余文字拼成新的获准意图；也不能让一个无效的未冻结新 context 抹掉旧 frozen own 输入。历史 catalog／facts／proposal 保留为过去事实，只有当前有效索引可用于提案与准入。

模型请求守卫不替代设备发送守卫：模型看到的有效事实可能在它推理后变化，Action 最终准入必须再次查当前权威。

## 5. 提案、owner 冻结、后台动作与 Wait

1. `propose` 的同步事务核完整当前 Worker 身份与 read-set，写不可变 proposal／review draft，再写 waiting RunResult、approval Wait、action wait chain 和 output outbox。一组多步共享一个审批和 all-join；各必需步骤原 Operation Wait 全部满足前不建验证 Worker。此时不分配可执行 occurrence。Result 先存后应用，不能先返回提案成功再指望模型另调用 report。跨事务应用失败时恢复只 apply 原结果，禁止重做提案／动作。
2. 宿主在返回后标记本 resident terminal，取消后续模型步，释放 model slot 和无必要 Agent 驻留。审批容量不占模型槽。approval 是类型化 Wait，不能伪装成 Question 答“批准”或让模型提供一个 targetRef 字符串自行满足。
3. owner `publishPlan` 事务分配或继承正式 stepExecutionId／occurrence；任何 plan head 变化都使未承诺旧批准失效，未改步骤仍继承 occurrence。它可与 preview 作为同一公开 owner 动作编排。owner RPC `previewAction({...OwnerActionCAS,proposalId,expectedProposalDigest,expectedPlanRevision})` 核当前 display/object owner、Task/Contract/Control/generation、WorkMandate、当前 capability 与对象事实，生成具体差异、风险、验证／补偿局限和 expiresAt；冻结 previewDigest 与 bindingRevision。原生卡片只展示并调用 owner seam，不在浏览器内执行设备动作。
4. `decideAction({...OwnerActionCAS,reviewId,previewDigest,actionRef,actionRefs,decision:'approve'})` 同事务核原预演仍成立，保存批准及 ActionMandate、准入 outbox。reject／expire／supersede 有各自持久结果和预定后继。旧批准不随 A→B→A 的内容相似性复活。
5. 审批时旧 Worker assignment 正常已经 ended。不能为等待审批而要求它一直 active，也不能重新激活旧 Worker。核持久 proposal 的原 assignment/fence 证明与当前 Task/合同/控制/代际；由当前 runtime owner 创建独立可信 admission ref。旧 Worker 自己再次工具调用仍因失效 RunRef 被拒。
6. 后台 ActionRuntime 在异步准备完成后调用 `ActionAuthority.commitApproved({actionMandateId,stepExecutionId},prepared.validateIn)` 核 mandate/approval、固定 plan/step occurrence、对象/配置/拓扑/窗口、physical 仲裁，原子创建或取回 Operation、immutable binding、原键、发送 attempt、执行 holds、原 `ops_waits` 与 lookup outbox。`UNIQUE(stepExecutionId, physicalScope, executionOccurrence)` 精确关联原 Operation；同 occurrence 异参拒绝。
7. 事务外异步准备连接／catalog 后，在实际网络请求前消费进程内一次性 `ActionDispatchRef` 并做同步 final fence；其中不得夹异步等待。最终核 ActionRef、schema、target/physical/config/topology、Task control/contract、mandate/approval期限及撤销、generation、holds/window/provider。拒绝不发送。恢复 prepared 不重建首次发送权。
8. 承诺后到发送前崩溃、网络断开、接受回执丢失均沿原 provider/key/job 查询。不能换 provider／endpoint／业务键重试写。返回 operationId/current state 表示已承诺异步动作，不表示效果成功。后台 collector 即使 Worker 已结束也持续运行。
9. 可信 receipt 先存原件再按原 binding/version 应用。只有 `ops_waits` 由匹配原 provider/key/job 的可验证效果证据关闭后，才能满足 `external_operation` 成员。当前 `observeWait` 精确要求关闭后的版本为 `targetVersion+1`，使用承诺时的原 wait version，不接受模型自报完成。
10. all-join 满足后直接排唯一后继 Run，cause=原 wait group/version，固定输入包含新增 receipt、verify 结果、checkpoint／必要前报；不经 Router 重新决策、不重投全部旧输入。Worker 再取证并 report，ready 仍仅待 owner 验收。

需要在 proposal/approval → Operation 之间建立持久交接。采用 action_wait_chains 持久绑定 group→review→Operation：propose 原子建 approval member+waiting Result+chain；approval 满足但 chain.operationId 为空时，satisfyGroupIn 禁止 generic enqueue；commit 同事务追加真实 external_operation member、绑定 ops_waits 并封存 chain.operationId；其后 approval+operation+其他成员全满足才建一次后继。不得先把批准当成“动作完成”唤醒 Worker，也不得出现批准已消耗但 Operation 无持久恢复依据的空档。若需要其他 dependency，继续使用同一 all-join 并保持已满足成员的证据。

## 6. Operation 与资源合同

现 `OperationEngine.dispatch` 仅支持 benchmark，不能直接作为通用动作 API：没有单独 public prepare/start，也没有通用 occurrence。P3 可抽取其可靠模式，同时保留已测 benchmark 行为；新的 action adapter 不能绕过已有实际 transport final fence。

资源有两层：计划 reservation 跨步骤持续，Operation hold 对应本次远端执行。不能在同一 physical key 叠加相互冲突的父子独占锁；应引用相同计划 reservation 或事务转交。远端退出仅结算执行 hold，验证／补偿／恢复服务未完成时计划 reservation 保留。现存只有 managed Operation holds，reservation 是待新增能力，不能宣称当前已实现。

accepted、cancel ACK、TTL、Worker 失联、model turn/end、lookup not_found、旧 generation 回执均不释放 managed hold。停止／暂停／handback 只停止本地后续准入，原 Operation 仍查证；不支持 Cancel 时明确原远端可能仍运行。跨恢复代际沿既有 owner review + fresh original-key recovery lookup，不能把旧 receipt 直接提升为当前退出证明。缺可信 Lookup／Cancel／Verify／Compensate 的能力必须显示限制，不默认自动重试或自动回滚。

## 7. 需要修改的文件与唯一职责

| 范围 | 必要变化 |
| --- | --- |
| store 新 migration／ActionAuthority 模块及 `index.ts` | 不可变 mandate/binding/proposal/approval/occurrence/evidence、严格所有权、幂等和备份恢复闭包；旧任务不回填写权 |
| store `task-runs.ts`、`run-waits.ts` | Context action refs；原子 proposal→waiting Result；approval 类型和交接；唯一后继；stale evidence 保留 |
| UI `assistant-workers.ts` | 三工具 strict schema、registered Agent guard、注入 ref/mandate/binding、proposal 后 terminal；无 gateway.call；MCP 不向 managed Agent own scope 注册 generic tools |
| RSI `worker-manifest.ts`（必要类型/装配在 context-manifest） | 三工具 allowlist、固定 action proof、实际 pre-wire recheck、现有 charge/slot 路径不分叉 |
| MCP `gateway.ts`／受控 action adapter | 审核语义 catalog/facts；可信一次性 dispatch ref 与末端 fence；封住通用 confirmed write 的 Task/Action/Operation 旁路 |
| operations／physical-holds／outbox | 通用 occurrence→Operation、可靠原键恢复、计划 reservation 与执行 hold 分层；现 benchmark 回归保持 |
| owner RPC／cards | adoption、preview/approve/reject，当前 display binding 签名、期限；复用原生组件，owner 点击本身不直接送设备 |
| backup/archive/restore | 所有未结 mandate/proposal/approval/occurrence/operation/wait/receipt 及引用原件闭包；旧档无法表示则拒绝，不靠空迁移表抹证据 |

上述范围已由 root 分配给各唯一 owner 实施，本文件不授予额外生产修改权。读事实 API 不复用带 owner 全局投影的 UI RPC；ActionMandate 不复用 MCP `allowed-once` 或自然语言 Question。

## 8. 最小可验收用例

| 验收 | 必须观察的生产结果 |
| --- | --- |
| 真实 DSH Agent 正例 | catalog→scoped facts→proposal 实际进入模型请求；index/manifest/physical wire/charge 可关联；proposal 后无额外模型，审批零模型槽 |
| T12 身份与私有范围 | 伪造 Session、普通 child、其他 Task targets/material/evidence、旧 fence/owner/gen/control、context 自签 mandate：零动作提案提交／零设备发送，旧证据可审计 |
| Work vs Action | 无 adoption 旧任务仍只读；WorkMandate 存在但未批准不执行；模型提供 provider/key/occurrence/approval 字段 strict reject |
| 原子等待 | proposal 存后 apply 故障／重启，只 apply 原结果；approval Wait 持久，Tool retry 不多建 proposal/Run；不需模型重报 waiting |
| T22 旁路 | Worker shell/MCP/owner tool 不可见且实际拒绝；普通通用 confirmed 写也必须进入 Action 或明确人工受限合同，误标 read 写不能绕过 |
| T23 预演漂移 | 准备连接时更改 Schema/target identity/physical/config/topology/approval/control/binding/gen/期限，末 wire 零发送；已承诺旧作业继续按原绑定查证 |
| T24 一次执行 | 承诺前、提交后发送前、网络后回执前、结果后 apply 前故障逐一注入；换 RPC key／模型重算仍同 occurrence→同 Operation；异参冲突；无可信依据不重发 |
| Wait/后台结果 | 长操作释放槽；重复/乱序receipt、单成员满足、暂停后回执不能多建后继；全 join 一次后继；只接受原 Wait version 与可信退出结果 |
| 资源与恢复 | aliases 同 physical key 争用失败；cancel ACK/TTL/not_found/旧代际不解 hold；恢复只 lookup；计划 reservation 在验证前保留 |
| 报告与完成 | 可信事实先存后用；Worker report 不代替 Verify/验收；ready 不改设备健康、服务状态或 Task accepted |
| 预算与 scope 回归 | slot1 Router+Worker peak≤1；等待无占用；unknown 不退款；展示换绑仍同 Task 总预算；A/B 同名不同材料不串读 |
| 备份恢复 | 未结 action evidence 的真实旧档覆盖被拒；一致闭包可恢复隔离，原件 SHA/大小和原绑定一致；恢复不复活授权或 send right |

首轮以本地真实 DSH Agent + 确定性 adapter/fault tests 验收，不调用真实模型或设备。批准实施后再由 root 单独安排有预算的本地 magpie／目标实机验收；本设计审查不构成该发送授权。

接口交叉审查：[入口审计](assistant-action-ingress-audit.md)、[效果与资源审计](assistant-action-effects-audit.md)。Gateway dynamic MCP 注册发生在 Agent own scope，`restrict` 只限制继承工具，因此不能单凭 `restrict({allow:[]})` 宣称工具隐藏；managed identity 应禁止 generic 注册，并保留 Worker 工具执行 guard 与 RSI 实际 allowlist。CluskitPool 另有固定 stdio/HTTP direct transport，不能只覆盖 Gateway.plannedTool。计划 root reservation 复用 physical_holds 唯一 physical_key 仲裁，child execution 通过 typed 关联引用 root；现有 hold_id PK/holder_ref=operation guard 不能直接承担共享 root，必须正式迁移且保留 legacy direct benchmark 语义。


## 9. Worker 实施与本地验收记录

2026-12-11，Worker/RSI 接线已实现于 `assistant-workers.ts` 与 `worker-manifest.ts`。无有效动作范围时仍只注册原六工具；有效范围增加 capabilities/facts/propose_action 三工具。提案支持 strict single/multi union，facts 显式返回 namespaced evidenceRef，原始 provider/key/occurrence 不成为模型参数。完整能力 Schema 由取证工具读取，实际模型索引保存精确 binding ref 与 Schema SHA，避免重复塞入完整 Schema。

同一真实 DSH Run 的历史 runtime-context 索引仅在其完整九字段 RunRef 相等、精确 SHA 对应既有 admitted manifest/selection/wire 时作为过去数据保留；当次实际请求仍必须含当前索引，并在每次物理发送及预算登记事务内复核当前完整 ActionWorkerProof。篡改历史正文、遗漏当前索引均不能发送。

`tests/assistant-action-worker.test.ts` 在 Node24 上18项通过：真实 DSH 单动作全链、两步 mandatory DAG、审批前零 Operation、提交后释放驻留／槽、ACK 不证明退出、独立原键 lookup 后 all-join 一次后继、后继模型从实际当前索引的 Operation state／原键 hash／可信 receipt 读取并引用证据；并覆盖撤销、事实漂移、未知预算、跨目标、伪造权限字段、非法计划及历史索引攻击。效果端为明确标注的本地确定性 typed adapter，没有调用实际设备或证明生产 Cluskit2 能力。

原 Worker guard、Worker host、native guard、逻辑身份与 Router guard 五组回归77项通过，合计本项相关95项。测试过程中抓到 approval Wait 被通用轮询提前满足，由存储 owner 修复；该条件保留在真实 DSH 正例断言中。全项目 Node24 `tsc --noEmit -p tsconfig.json` 最终 exit0，相关文件 diff-check 通过；其余模块整体验收由 root 汇总。本项未执行构建、真实 magpie、205 或 commit。
