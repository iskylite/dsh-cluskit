# P3 动作授权与存储合同（schema21 提案，待确认）

2026-12-11。本文是实现接口和迁移评审稿；本轮仅新增本文，不修改生产。依据《个人运维助手完整设计》§9.2–10.4、T22–T26/T38/T48；基线是 schema20 的逻辑助手、真实 Source 原件、Task/Contract、Run/Assignment 和现有 Operation 账本。

## 1. 首批交付和唯一权威

首批采用逐次人工批准：Worker 能查获准能力、取事实、提具体计划/动作，不能批准、选任意 provider、造业务键或发设备请求。当前 readonly Worker purpose 保留，新增的是可信宿主执行的确定性动作段。没有已发布 AutoPolicy 时 `authority='auto'` 明确拒绝；不从“自动运维”原话、Source `auto`、Skill 或 MCP confirmed 标志推导动作权。

| 责任 | 权威与实际复用点 | schema21 的增量 |
|---|---|---|
| Task 来源与所有者 | `tasks.session_id`、`assistant_task_owners`、`assistant_input_owners`；当前 display 用 `assertAssistantDisplayIn` | WorkMandate 引用上述原件，不搬历史来源 |
| 认知身份/预算 | `TaskRuntime.assertCurrentIn`、`run_assignments`、`run_model_charges`/`rsi_wire_attempts` | proposal 记录已登记 RunRef；动作不另算模型调用 |
| 远端效果 | **仅** `ops_operations.effect_state`、原 provider/key/job | occurrence 与授权旁表关联这一行；不建第二套 action effect state |
| 冻结原始调用 | `ops_operation_bindings`，当前字段为 provider_revision/input_digest/target_snapshot_json | 精确 ActionBinding/ActionMandate/StepExecution 关联表补齐缺项 |
| 原键轮询/超时 | `ops_waits`、`ops_outbox`、`ops_effect_receipts`、`ops_recovery_lookups` | kind-aware handler 注册；不复制 Operation/Wait/轮询 attempts |
| 物理互斥 | `physical_holds` 的未释放 physical_key 唯一索引，`unlockedPhysicalLeaves` 的父子/别名解析 | 计划预约使用同一 hold；每步只引用/占用它，不叠第二个同键排他 hold |
| 认知等待 | `run_wait_groups/members/receipts`、固定成功/失败/超时后继 | 增加独立 `approval` kind；不能冒用 `user_input` Question 代签批准 |
| 展示与恢复 | schema20 identity/per-display projection ledger、现有恢复闭包 | 新授权/occurrence/预约证据纳入同一双向保护 |

现 `OperationEngine`、`OperationOutbox`、`acquirePhysicalHolds` 是 benchmark 专用（包括 kind 过滤、preflight 与退出证明），不能直接改名后宣称通用。保留其原消费权；新 Action handler 只能消费确切 `kind='action'`，不接管 benchmark/pod/incident 的业务完成或发布门禁。

## 2. 身份、原话与四种不可混用的引用

```ts
type ContractRef = {taskId:string; revision:number; canonicalHash:string}
type WorkMandateRef = {workMandateId:string; revision:number; sha256:string}
type ActionBindingRef = {bindingId:string; version:number; sha256:string}
type ActionRef = {
  actionId:string; binding:ActionBindingRef;
  argsHash:string; targetSnapshotHash:string; stepExecutionId:string
}
type ActionExecutionRef = {
  operationId:string; stepExecutionId:string; actionMandateId:string;
  ownerEpoch:string; recoveryGeneration:number
}
```

`RunRef` 继续使用现有九字段，不重命名、不接受 Worker 自报扩展身份。`ActionExecutionRef` 是宿主提交动作后持有的执行身份，**不是**已结束 Worker 的旧 RunRef。

* 新 accept/revise 的 WorkMandate 由存储事务从真实 `owner_ui/owner` Trigger、精确 intent/span、当前 Contract 建立；所有祖先必须通过 `source_input_origins` 检查。许可仅限 `read_observe` 与 `plan`，带明确对象/材料边界；不授设备写或 shell。
* `work_mandates` 的原 `control_revision/generation/binding_revision` 是签发审计。继续读/规划仍须当前 RunRef、未撤销 mandate、同一当前合同。新的 ActionMandate 则必须绑定当前 control/generation/display binding revision以及当前plan version/hash。
* 已有 Task 没有 WorkMandate：显示 `legacy_readonly/needs_adoption`。不因迁移、合同文本/hash 相同、旧 task_acceptance、旧 MCP confirmed 或旧 benchmark approval 自动补授权。
* owner adoption 使用当前 display、Task/Contract/control CAS 和一条新的明确 owner 原话；把既有 Task 的工作范围明确接入。旧 Operation 只可另行 adoption 为 **lookup/reconcile-only**，保留原 binding/provider/key/job/generation，不签第二次 Start。
* 同一逻辑助手换 display 不重派已承诺 Operation；未承诺审批含 `assistant_id + binding_revision`，故旧 display 及任何 A→B→A 样式的版本回转都不能复活旧批准。

## 3. 主机拥有的业务发生身份

一个 Task/Contract 首批只设一个正式 `plan_id`，多个 Worker proposal 是候选，不是多个执行计划。正式逻辑 step ID、`step_execution_id` 和 occurrence 由宿主在 owner 发布计划时分配。模型输出的行名只作候选对应提示，不可作执行唯一键。

首次执行键的规范内容为：

```text
ActionOccurrenceKey = hash({
  plan_id,
  origin_plan_version,       // 首次冻结本 execution 的版本，不是后来随 head 改变
  host_step_id,
  canonical_physical_scope, // 可信账本解析的排序 physical_key 集合
  execution_occurrence_id   // 宿主创建并绑定明确授权原因，不接受 Worker 计数
})
```

`action_step_executions.occurrence_key UNIQUE`；`action_operation_links.step_execution_id UNIQUE` 和 `operation_id UNIQUE`。同 execution 换 RPC key、重算、重启或换 Worker 都返回同一 Operation；同 execution 异参报 `action_occurrence_conflict`，不创建第二次调用。

计划 v2 修改其他步骤时，未改步骤沿用 v1 的 host_step_id、step_execution_id、origin_plan_version、occurrence key 与 Operation；v2 的成员表只引用旧 execution。planhead任何修订都使尚未承诺的旧approval失效，必须对当前plan version重新预演/批准；这不改变旧execution或为它再建Operation。已commit的execution继续原Operation查证。不把当前 plan_version 拼进新键后重跑旧步骤。已承诺步骤不能原地改 args/目标/binding；修改必须在旧效果已收敛后，由明确 owner 委托、已发布周期时点或经核验的重试/补偿决定建立新 execution，保存 `supersedes_execution_id + cause_kind/ref`。首次 P3 没有周期/自动策略生产者，相关 cause 明确 unsupported。

新 RPC key 不足以授权新 occurrence。`createExecutionOccurrence` 是 owner/可信已发布策略入口，Worker 无此工具。传输补偿也属于独立 action/Operation，不能复用 Cancel 或失败回执暗中重跑 Start。

## 4. 最小 schema21 表与约束

以下表名冻结为接口提案；实现时共用确定性 JSON/hash、不可变/retain/no-replace 触发器。所有 actor、assistant_id、版本、physical_key、provider key、发生身份由可信入口计算；不接受请求里自称 `actor:'owner'`。

| 表 | 必需列/键和权威 |
|---|---|
| `work_mandates` | PK mandate_id；assistant_id/task_id；contract_revision/hash；issuer_input_id/intent_id + quote/span/original_trigger_digest；scope_json/hash；issued_control/generation/binding_revision；created_at。`UNIQUE(task_id,contract_revision,issuer_intent_id)`；只保存 read/plan 边界 |
| `work_mandate_revocations` | mandate_id PK FK；当前 owner 的 immutable reason/input/ref/request receipt；撤回本身不能删历史证据或解外部占用 |
| `action_bindings` | PK(binding_id,version)；semantic_kind/risk；connection/provider exact revisions；工具名与完整 input/output schema/digest；固定 args template、target mapping、effect/receipt mapping及 checker/version；Start/Lookup/Status/Evidence/Cancel/Verify/Compensate 每项 capability + 真实验证证据 ref；调用/响应大小、超时、幂等及原键保留窗口；body_hash |
| `action_binding_heads` | binding_id PK；当前 version/enabled/authorization_epoch/revision。只管理能力准入，不记录动作效果；停用/漂移递增 epoch |
| `action_proposals` | proposal_id PK；origin完整 RunRef；work_mandate/contract；不可变 Worker 原提案+标准化提案及 hash；scope/evidence ref；review_id。`UNIQUE(origin_assignment_id,request_key)`；新 key重提可留新原件但不生成新正式execution |
| `action_plans` / `action_plan_versions` | plan_id PK；task/contract/assistant；head_revision CAS；版本 PK(plan_id,version)，不可变 body/hash、发布 owner InputRef/receipt、scope及 dependency DAG。正式唯一 `(task_id,contract_revision)` |
| `action_plan_steps` | PK(plan_id,version,host_step_id)；FK step_execution_id；依赖 execution refs 和 mandatory 标识。引用共享旧 execution 实现未改步骤继承；图有界、事务校环；首版只支持 all-required，optional/partial 明确拒绝 |
| `action_step_executions` | step_execution_id PK；plan_id/origin_version/host_step_id；execution_occurrence_id；occurrence_key UNIQUE；cause/ref、supersedes；ActionRef/args_json/hash/target snapshot+physical scope；verify/rollback refs；不可变 |
| `action_wait_chains` | group_id PK FK run_wait_groups；review_id UNIQUE FK；operation_id NULL→exact FK最多一次；关联可信handoff记录。approval满足而operation尚未承诺时，generic all-join必须返回等待；commit同事务追加exact external_operation member并封存operation链接；不另立effect state或队列 |
| `action_reviews` / `action_review_decisions` | review_id PK 对应一个精确 proposal/ActionRef；一个已决定 review 仅一个 immutable decision；owner currentdisplay/binding_revision、contract/control/gen、expires_at、approve/reject/撤销原因与 request receipt；是否有效由当前事实计算，不复制 Operation 状态 |
| `action_mandates` | mandate_id PK；work_mandate、step_execution、ActionRef/hash、approval decision；exact assistant/contract/control/gen/display binding revision、approved_plan_version/hash、binding auth epoch、目标/配置/拓扑/窗口checker快照、expires_at。human-only；未满足批准不得插入；`UNIQUE(step_execution_id,decision_id)` |
| `action_operation_links` | operation_id PK FK ops_operation_bindings；step_execution_id UNIQUE FK；action_mandate_id UNIQUE；frozen binding ref、proposal/input digest、派发器版本、occurrence_key UNIQUE。不设第二套 effect_state/job/call counter |
| `action_transport_attempts` | attempt_id PK；operation_id FK；phase(start/lookup/status/cancel/evidence/verify)；精确 capability ref、请求摘要、claimed_at、wire_call_id FK既有 MCP审计；`UNIQUE(operation_id) WHERE phase='start'`。这是物理调用证据/防重，不是远端状态 |
| `action_reservations` / `action_reservation_members` | reservation_id PK；plan_id UNIQUE；冻结 scope/checker/topology refs；members PK hold_id FK physical_holds、reservation_id、object_ref、physical_key；一个未释放 physical_key 仍由现有唯一索引裁决 |
| `action_hold_usages` / `action_hold_usage_settlements` | usage PK(operation_id,hold_id)；冻结 reservation/原Operation binding；同 hold 同时仅一个未结 usage（见下）；只有现Operation effect/原Wait+可信receipt决定远端状态；settlement immutable且引用可信 ops_effect_receipt/明确 no-send 证据，不复制 remote_state |
| `action_reservation_releases` | reservation_id PK；核验全部 usage 已收敛、计划 Verify/恢复 serving 的正式证据、当前 owner/明确接任责任；immutable。到期、模型结束、cancel ack不能插入 |
| `action_owner_receipts` | request_key PK；kind/params_digest/result_json；同 key异参拒绝。只做命令防重，不能替代 occurrence唯一性 |

最小的活动 usage 互斥可用 `action_active_hold_usages(hold_id PK,operation_id FK)` 作为**本地执行使用权**索引，在同事务写 usage/结算时建立/移除；其状态完全由 usage/settlement 派生并以 trigger 约束，恢复重算核对，不存第二套远端效果。若避免派生索引，则以 indexed `NOT EXISTS unsettled usage` 加 `BEGIN IMMEDIATE` 串行短事务和 BEFORE INSERT trigger 达到同一约束；首版选择后者，减少表。

`action_review_decisions` 不复用 `run_questions.answer`；Question 只能收补充事实。`task_acceptances` 仍是业务成果验收权威，不因批准动作或远端 completed 自动插 accepted。

## 5. 对既有表的必要迁移与旧实例限制

1. `ops_operations.kind` 当前 CHECK 只有 discovery_scan/benchmark_run/pod_ticket/nhc_recheck/publication，新增 `action` 必须在迁移21持锁安全重建。**单独复制父表再DROP不安全**：defer FK不阻止 `ops_waits`、`benchmark_chart_cursors` 的 ON DELETE CASCADE，managed Wait还会被 `retained_managed_wait` 拦截。选择保持 `foreign_keys=ON` 的单个静态迁移事务，不用 writable_schema、不重命名旧父表、不放宽普通authorizer：
   * 先按实际 `PRAGMA foreign_key_list` 枚举完整反向图，与冻结schema manifest比对。除上面两张CASCADE子表，必须覆盖 bindings、effect_receipts、recovery_lookups、hold_members/releases、benchmark_steps/results、chart_samples、incident_qualification；`run_wait_members.target_ref` 虽非FK也须保留原Wait ID/version。不要误把 `ops_operations.task_id → tasks` 的 SET NULL当成反向关系；当前benchmark_steps.operation_id是NO ACTION。
   * migration-only defer FK；TEMP快照 **ops_operations + ops_waits + benchmark_chart_cursors** 的所有列和显式 `saved_rowid`。暂撤唯一已知阻断CASCADE的 `retained_managed_wait`；父表自身index/trigger SQL从可信静态目录完整保存，不取用户提供SQL。
   * DROP原父表，按**原名**重建带新增action kind的父表；用显式列和 `rowid=saved_rowid` 原值回填父及被CASCADE移除的Wait/cursor。保存和恢复 closed_at/close_reason/version、轮询时间、remote_job_id以及任意原件JSON/BLOB字节；不能只回填open Wait。
   * 原样恢复父表全部index/trigger及 `retained_managed_wait`。事务提交前做完整逐表双向行/rowid/摘要比较、FK检查、schema contract检查；不产生任何授权或新Operation。打开独立连接再次 foreign_key_check，并验证旧guard仍生效。
   * 非空验收必须同时含prepared/unknown/completed Operation、open/closed Wait、managed binding/hold/member/release、recovery lookup、effect receipt、chart samples/cursor和Run外部Wait引用。分别在DROP后、回填中、校验/COMMIT前注入失败：回滚后所有行/rowid/catalog/guard与schema20逐字相同。任一目标Node24环境未通过该路线就停止升级，不降级禁用FK。
   * 此路线已有独立只读审查的Node24内存实证：单copy父会使两CASCADE子表消失；完整op/wait/cursor快照及guard恢复后9表原值与FK检查通过，DROP后异常可完全回滚。正式021仍须跑上述更全夹具，实验结果不能替代生产迁移验收。所有 schema1–20 历史 DDL不改。
2. `run_wait_members.kind` 新增 `approval`，同样安全重建被引用表，保留旧 Wait、Question、receipt 和版本；新增类型只能由对应确定性 consumer 消费。
3. 不重建/重置 `ops_waits`、`ops_outbox`、remote_job_id、现有 lookup attempts。新 Action outbox 仍仅安排查询/超时核对，**不序列化可重发 Start 命令**。当前 benchmark kind consumer照旧，新 generic handler按kind唯一分派。
4. 给新预约 hold 增加类似现 `guard_managed_hold` 的 retain/no-replace/release proof guard。旧 `ops_hold_members` 保留 `hold_id PK` 和 `holder_ref=operation_id` 合同，不为复用计划预约而放松旧 benchmark 退出证明。
5. schema21 升级不产生任何 WorkMandate、ActionMandate、approval 或新 Operation。旧 Task 缺授权显示 needs_adoption；旧 Operation保留原领域消费者/原键核对。没有原 binding 的未知操作显示 original_binding_unavailable，不以当前 provider补造旧binding。
6. 旧版回退必须在 `verifySchema` 因新 version/catalog明确拒绝启动。包含未结 action/审批/预约的目标恢复要求原 archive>=21并双向精确比较新表、支撑Task/原件/MCP证据与字节闭包；不能靠空迁移表掩盖遗漏。恢复代际变化使新承诺授权失效，旧原键 lookup走已有 `ops_recovery_lookups` 的 owner-reviewed 流程。

## 6. 外部与事务内 API

下列 `In` 接口接受现 `Sql`，绝不嵌套 writeTx。真正网络、secret、可信 checker/证明持有在 MCP/领域宿主，SQLite事务内只做有界校验和写入。

```ts
class ActionAuthority {
  // 实际 Worker registered ref由host注入；模型只提交语义字段。
  catalog(ref: RunRef): ActionCatalogPage
  facts(ref: RunRef, q: {targetRefs:string[]}): ScopedActionFacts
  propose(ref: RunRef, q: {
    requestKey:string; action:string; targets:string[]; args:Json;
    evidenceRefs:string[]; expectedEffect:Json; verify:Json; rollback:Json
  }): {
    proposalId:string; proposalDigest:string; reviewId:string;
    draftRef?:{planId:string; draftRevision:number}; reviewRequired:true
  }
  // host按action目录精确注入WorkMandate/binding，不让模型随意选择权限。
}
class OwnerActions {
  adoptWork(q: OwnerCAS & {
    ownerInputId:string; quote:string; span:{start:number,end:number}; scope:WorkScope
  }): WorkMandateRef
  preview(q: OwnerCAS & {proposalId:string; expectedProposalDigest:string; expectedPlanRevision:number}): ActionPreview
  publishPlan(q: OwnerCAS & {
    proposalId:string; expectedProposalDigest:string; expectedPlanRevision:number
  }): PublishedPlanRef
  decide(q: OwnerCAS & {
    reviewId:string; previewDigest:string; actionRef:ActionRef;
    decision:'approve'|'reject'; expectedBindingRevision:number
  }): ReviewDecisionReceipt
  revokeWork(q: OwnerCAS & {workMandateId:string; reason:string}): Receipt
  withdrawApproval(q: OwnerCAS & {reviewId:string; reason:string}): Receipt
  createExecutionOccurrence(q: OwnerCAS & {
    planId:string; stepExecutionId:string; ownerInputId:string;
    cause:'new_delegation'|'verified_retry'|'verified_compensation'; evidenceRefs:string[]
  }): StepExecutionRef
  adoptOperationLookup(q: OwnerCAS & {
    operationId:string; reason:string; originalBindingDigest:string
  }): OriginalOperationRef // 只有原键查证权，无Start/旧授权回填
}
type OwnerCAS = {
  sessionId:string; taskId:string; expectedTaskRevision:number;
  expectedControlRevision:number; requestKey:string
}
```

`preview` 与 `publishPlan` 由同一 owner RPC 编排：用expectedProposalDigest校验原提案并发布计划，先分配/继承正式execution，再生成最终ActionRef与previewDigest；publish不接收尚不存在的final previewDigest，避免循环依赖。`decide`随后才批准该精确版本。存储保持两个确定提交事实。首个正式 step_execution 由发布事务分配；`ActionPreview` 必须明确展示分配后精确 ActionRef，故 approve 不能沿用分配前proposal-only摘要。相同 publish请求先返回已有plan/step identity，不再分配。

```ts
// 只供可信本机consumer，不能注册为Worker工具/一般RPC：
registerActionAdapter(bindingKind, adapter): Dispose
freezeActionBindingIn(tx, ownerCAS, trustedReviewedBinding): ActionBindingRef
proposeActionIn(tx, ref, normalizedProposal, trustedCatalog): {proposalId,proposalDigest,reviewId,reviewRequired:true}
commitActionIn(tx, {
  actionMandateId, stepExecutionId, expectedPlanVersion, expectedCurrentFences
}, trustedPreparedAdmission): {
  operationId:string; waitId:string; duplicate:boolean;
  initialSendRight?: EphemeralStartRight
}
assertActionPreSendIn(tx, executionRef, preparedWireProof): void
recordActionReceiptIn(tx, trustedSealedReceipt): ReceiptResult
beginActionLookupIn(tx, operationId, expectedWaitVersion): OriginalLookupRef
cancelActionIn(tx, ownerOrRuntimeAuthority, operationId): CancelAttemptRef
settleActionUsageIn(tx, operationId, receiptId): void
releaseReservationIn(tx, ownerCAS, reservationId, verificationRefs): void
```

`trustedPreparedAdmission` 不是可JSON序列化的 caller token：由注册适配器完成所有异步准备后，在进程闭包中绑定确切 catalog/identity/targets/credentials引用/请求bytes/expiry；最终在事务内复核对应DB事实。Worker不能通过原样回传JSON伪造此证明。

`proposeActionIn` 必须同事务落不可变 proposal、一个 `approval` review Wait 和 terminal waiting RunResult的固定关联（不提前分配可执行occurrence），或使用同等持久的待应用结果协议；不要求模型随后再成功调用 report 才产生待批入口。批准发生时旧 Worker通常已 ended，核原 proposal/原件/current Task/mandate，不要求旧Assignment仍active。未端到端接通该consumer前工具标 unavailable，不能留下无人推进的approval。

### 6.1 approval → Operation 的实际无空档交接

现 `satisfyGroupIn` 在全部成员满足后直接 `enqueueRunIn`，不能仅新增一个approval字符串就复用：那会在批准后、Operation承诺前错误唤醒Worker。新增 `action_wait_chains` 是明确的业务关联，不是第二套Wait状态：

1. propose事务创建原 `run_wait_groups`、唯一 `approval` member、action_wait_chain以及waiting RunResult。Task为 waiting_user/approval_required，认知Run为waiting，原Assignment可真实dispose/ended。
2. owner决定只按精确review版本写decision与对应 `run_wait_receipts`；approve可满足该approval member。`satisfyGroupIn` 对含action_wait_chain且operation_id仍NULL的组即使其余依赖全满足也不关闭、不enqueue；可信action consumer可选这个已批准/未承诺候选。
3. `commitActionIn` 允许Task为该精确review对应的waiting_user/approval_required或受控动作等待状态，仍要求control=run及全部current fences；不借用要求active Assignment的Worker守卫。它在同一事务创建Operation/ops_wait，追加 `external_operation` member，targetRef=真实ops_wait.wait_id且targetVersion=承诺时版本，并把chain.operation_id从NULL封存为本Operation。重复提交只读取原链接，不能再append第二个member。
4. generic Wait consumer在Operation member尚open时保持等待；只有可信原binding回执关闭ops_wait后才满足它。approval+operation+其他all-required成员全部满足，才沿原固定stage产生一个验证/报告Worker Run。此时没有中间空Run，也没有第二个Task调度器。
5. reject/expiry/supersede进入固定blocked/复核路径；未承诺时零Operation。若已经承诺，不能以失败/关闭本地group推导远端退出；原Operation/ops_wait/预约继续由旧binding collector负责。

action chain的成员追加是仅此handoff事务可用的受控路径，Worker不能随意追加Wait。迁移和恢复比较group/链/decision/Operation/member完整关联；无消费器时不开放propose。

## 7. 承诺、最终临发和恢复

顺序固定：

1. Worker提出只读提案；宿主校验目录、精确 WorkMandate/Contract、目标范围、参数 Schema/大小和证据引用，再进入待审 Wait，释放认知驻留。
2. owner publish/preview/decide 校验当前display及binding revision、Task合同/control/gen、ActionBinding/currentepoch、完整目标/参数/差异、恢复限制和期限。人工批准不是批准模型未来任意参数。
3. 可信宿主挑选尚无 `action_operation_links` 的已批准 execution，先异步准备catalog、凭据引用、checker观测/窗口，随后在**一个短事务**承诺 Operation + binding + link +唯一Start attempt + ops_wait + ops_outbox +物理hold/usage。唯一 occurrence冲突时只返回原Operation；不再获取第二次Start权。
4. Commit只把一次初始发送权交给本进程闭包。**所有 await 之后、真正 `client.request` /受控进程启动前**再次核 current Task/control/gen/plan version/mandate revocation/binding authorization epoch/Schema/目标配置拓扑/窗口/预约、秘密引用有效性；原生取消信号也要核。握手/目录准备不能排在这一步之后。
5. 首次发送请求使用host冻结的provider business key，例如 `action:<instance_namespace>:<step_execution_id>`；模型无权覆盖。MCP审计与attempt原键精确关联。任何不确定结果保留 prepared/unknown、Wait、原key/job与占用；重启仅 Lookup，绝不由“prepared”重造Start闭包。
6. 先持久可信原件，再根据原binding/Wait version/generation应用。早到、重复、乱序、冲突回执沿Source稳定事件键去重或隔离；raw MCP isError/ACK/model报告不是效果完成或远端退出。
7. 远端确证退出只结算operation usage；计划验证/恢复 serving/人工责任移交未完成则reservation hold保留。取消不支持则停后续并继续原键查证。取消ACK、超时、Worker失联或占用到期均不释放。

撤回与承诺竞争在同一SQLite writer线性化：撤回先提交则零新Operation/Start；承诺先提交则既有Operation继续有限查证/必要收敛，不换provider/key、不改旧 mandate、不派下一步。承诺后 final guard若阻止网络请求，保留明确本地证据并按原键核对；不能仅凭没有收到回包就认定远端未执行或解占用。

每个已批准execution的恢复候选由 `action_mandates LEFT JOIN action_operation_links` 推导，不增第二套发送队列；已有Operation由ops_outbox查证。它们共享现内核cognition owner与短事务fence，不引入另一个可抢占的Task调度器。任务恢复连点只能驱动同一固定execution/Operation。

## 8. 预约与旧 benchmark 的兼容做法

* 正式计划第一次承诺前，在同一事务用 `unlockedPhysicalLeaves` 冻结 physical scope，`physical_holds(holder_kind='maintenance',holder_ref=plan_id)` 一次取得全组；任一成员冲突整组回滚。保留 object/physical/topology/identity快照，IP或别名变化不造新锁。
* 同计划子Operation调用前只取得 `action_hold_usages(operation_id,hold_id)`，不能为每步再插 physical_holds；不同计划、旧 benchmark、父节点或其卡上的任意现存hold都阻止准入。可信 capacity/checker只可折扣本plan已核验reservation的同范围hold，不能通用ignoreBusy。
* 一个 hold 同时一个未结usage；远端unknown和恢复代际未知usage保留。step退出后追加settlement，下一步骤复用同一预约，物理锁没有步骤空档。
* 原 benchmark 路径仍使用其 `ops_hold_members` 和可信退出释放guard，不把现有held benchmark自动“改成plan预约”。通用Action对benchmark重用其领域producer/唯一step key；未接通adoption前拒绝通用路径对同已承诺业务创建第二次Operation。
* 不支持多步骤预约的adapter不能标automatic-ready；初版可以只批准单步骤、把reservation持到Verify完成。不能临时放松唯一物理索引来通过演示。

## 9. 首批实现文件及端到端验收门槛

| 范围 | 预计文件 | 验收责任 |
|---|---|---|
| 存储/迁移 | `plugin-ops-store/migrations/021_action_authority.sql`；`src/action-authority.ts`、`action-reservations.ts`；必要 `assistant-inbox.ts/task-runs.ts/run-waits.ts/restore.ts/index.ts/migrations.ts` | SQLite唯一键、CAS、原件/授权身份、all Wait、恢复闭包；不做网络 |
| 能力与实际发送 | `plugin-ops-mcp/src` 新Action adapter/受控gateway seam | 精确provider/schema/capability审核、握手后finalguard、凭据、原键Lookup、封存receipt；堵通用confirmed/shell旁路 |
| 原领域引擎与物理仲裁 | `plugin-cluskit-ops/src/operations.ts/physical-holds.ts/outbox.ts/preflight.ts` 的受控接口扩展 | benchmark消费者不双派，通用Action与现物理hold互斥、取消与退出区别 |
| 宿主/Worker/owner UI | `plugin-ops-ui`、RSI工具约束/已登记ref | catalog/facts/propose；approval专用owner入口；固定Operation Wait消费者；Worker无approve/start工具 |
| 独立验收 | store/guard/真实DSH/现场证据各一组 | mock不能冒充真实设备动作或修复成功 |

必需故障案例：

1. **T22**：普通Session、伪Worker/旧fence、Source context/原话中的“同意”、已结束Worker自批、confirmed MCP换入口、shell/dynamic proxy都零非受控设备发送。
2. **T23/T38**：preview后分别改binding Schema/auth epoch、physical成员/配置/拓扑、Task contract/control/generation、display binding、批准有效期或撤回；最后await边缘注入竞争，零新不合法承诺/发送，已承诺原Operation仍可原键查证。
3. **T24**：承诺前/后、MCP wire前/后分别崩溃；Worker换RPCkey/重复proposal、计划仅改另一step、owner连点恢复；核Operation=1、Start attempt=1、原provider/key/job不变。A→B→A合同/绑定版本不能复活旧批准；新execution无明确owner cause必须拒绝。
4. **T25**：ACK不当完成、错provider/key/job、早到/重复/乱序、同revision异内容、旧Wait version和旧generation回执：原件留存，Wait最多结算一次，不能提前释放usage/预约。
5. **T26**：两个Task用不同IP/alias指同physical_key、父节点与卡、全组一成员冲突；整组承诺回滚，无步骤间预约空档。第一次远端退出后下步开始前，其他计划仍拿不到物理锁。
6. **T48**：非空20→21保留所有旧Operation/binding/Wait/holds，mandate/approval零回填；未知旧绑定不补造；旧consumer唯一；schema20进程拒绝schema21；旧archive不能抹21未结授权/occurrence/占用。
7. 新逻辑display能查看/决定本assistant的精确待批项，旧display失权；其他会话原Task/材料不提升；已承诺Operation的收敛不依赖旧display或旧Worker存活。
8. 无Lookup或只同步写adapter：逐次人工确认、唯一Start、未知转人工且锁/证据保留；不声称自动恢复。未提供真实Cancel/Verify/Compensate证明的能力显示unsupported。

**批准实施前需root确认的最小边界**：逐次human-only；首批真实受控能力及其Lookup/退出/Cancel证明；是否首批只支持单步骤预约；通用confirmed MCP写和shell必须同批接到上述Operation准入或明确禁用，不能先交付可旁路的“部分P3”。

## 11. 本批实际 ABI 与验收边界（schema21）

真实导出以 `packages/plugin-ops-store/src/action-authority.ts` 为准，`OpsStore.actionAuthority` 是共享实例。当前正式计划对每个 Task 唯一，跨合同修订继续同一 plan；`state().plans[].revision` 为权威 head CAS。旧合同与 Task.session_id、已承诺 Operation 原件均保留。步骤继承只查当前 head，显式 hostStep 映射或唯一当前语义候选；语义包含精确 binding、业务参数、稳定 physicalKey/objectRef 集合与 Verify/rollback。配置/观测版本由各次批准完整快照继续冻结；它们的刷新不改变旧发生身份，也不把旧批准变成新发送权。

* `adoptWork` 只接受可信 owner_ui 原文精确 quote/span、当前 display/Task/control CAS、已正规化 typed targets；相同 issuer+scope 换 key复用原 WorkMandate/合同。范围变化推进合同/control，旧本地 Run退役，驻留需真实 dispose后才释放，原Operation/hold不动。scope.materialIds必须是原合同材料子集。空 read_plan 不开放动作工具。
* `propose`/`proposePlan` 在当前注册 Worker 事务内写完整提案、一个waiting Result和一个approval Wait。最多16步，all-required DAG。`preview` 封存整组 `steps/actions/executions`；`decide` 是owner专属，destructive需要持久phase1/2。已结束的原Worker不再签发批准；新批准只核其持久来源与当前合同/WorkMandate。
* `prepareApproved` 完成冻结读取；全部异步adapter准备结束后 `commitApproved` 才建立唯一Operation/Wait/outbox/usage，并产生私有WeakMap StartPermit。`consumeStartPermit` 在同步末事务重查全部fence、原冻结值与真实adapter回调；旧Operation由 `committed`/`original` 返回，不重造Permit。原件查询不因新计划/Task终态失效。
* Cancel采用owner与daemon拆分：`queueCancel(OwnerActionCAS + operationId + confirmationPhase)` 不要求RuntimeOwner，只持久精确原job/provider/key及当前fences的两确认命令。Task必须pause/stop。唯一认知owner执行 `readyCancels` → 异步prepareCancel → `commitQueuedCancel(commandId, validator)` → 同步 `consumeCancelPermit`，沿 `action_transport_attempts` 的每Operation唯一cancel约束。命令/attempt跨重启保留；prepared未知不重发Cancel，只原key查证。Cancel ACK只留下回执并促进Lookup，不能关闭Wait、结算usage或释放hold。`commitCancel` 是embedded兼容包装，不是UI派发入口。
* `sealObservation` 要求已注册adapter实例与私有token；`recordObservation`不接模型/普通RPC raw exit。只有原provider/revision/key/job精确匹配的typed Lookup EXITED事实可结本Operation/usage/Wait。预认证capability.verified=false保持原值；单次可信退出事实不授予自动Start或计划Verify资质。
* `releaseReservation` 要求全部必需步骤完成、usage退出结算以及独立registered Verify证据；缺checker明确unavailable。失败/取消计划由 `handoffReservation` 供当前owner在pause/stop或terminal时明确接任剩余Verify/恢复责任，仍需全部已承诺usage均有退出证明。handoff保留失败事实；不生成成功、远端退出或新Start权。Task.accept不能绕过未结mandatory步骤或root预约。
* Restore对21动作授权、review/发生身份、Cancel命令、原Operation/Wait/outbox/holds进行双向闭包比较；旧归档不能抹撤销或发生证据。精确prepared归档可恢复但处于新generation quarantine，不能恢复旧私有Permit。

本批没有 `createExecutionOccurrence` 重复执行入口，也没有旧benchmark/pod/incident的写授权adoption producer；这些入口不导出，旧queued动作显示 `needs_action_adoption`并停止新发送，既有Operation继续原key查证。周期/自动策略/补偿、未核验Cancel或Verify均为unsupported。普通 general Task的新明确typed scope、当前head计划修订和首次发生有完整实际consumer；不会用新RPC key或相同scope adoption代替明确重复执行授权。
