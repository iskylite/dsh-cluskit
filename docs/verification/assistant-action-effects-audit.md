# ActionRuntime 与既有 Operation、资源及恢复互操作审查

2026-12-11，先对照[完整设计 §9.2–10](../个人运维助手-完整设计.md)及 T16/T18/T22–26/T38/T48 进行独立审查，随后获得 root 授权，唯一实现 `plugin-cluskit-ops/src/**` 的生产消费者及本文件记录的专属测试。**§1–8 保留 schema 020 审查基线与实施前合同；当前实现、真实测试和限定见 §9。** 未操作生产数据库、模型、205 或设备；本负责人没有构建或提交代码。root 在生产源码冻结后统一构建。

审查结论：沿用已有 Operation/Wait/原键查询/可信退出证据账本，在其上新增 host-owned occurrence 和计划资源层。原 `OperationEngine` 是 benchmark 专用执行器，不能将其更名或套一层通用 MCP 调用就宣称已实现统一 ActionRuntime。可靠提交先于发送、初次发送权不从持久 prepared 状态重建、未知结果只按原绑定查询、远端退出与本地控制分开，这些合同已保留到新实现。

## 1. 当前完整生产链及实际可复用接口

| 函数/入口 | 实际作用与可复用边界 | 当前限制 |
| --- | --- | --- |
| `CluskitOps.dispatchAccepted(request)` → `OperationEngine.dispatch(DispatchRequest)` | 同一 `writeTx` 核版本/控制/依赖/预演，建立 Operation、binding、holds、Wait、lookup outbox，再事务外发送。重复原键先核 input digest；只有本次 fresh 内存 claim 有初次发送权 | `task_kind='benchmark'`、`kind='benchmark_run'`，依赖 benchmark runs/steps/params/parser。没有独立公开 `prepare/start` API，也没有接收通用 ActionProposal 的 API |
| `operationSnapshot` / `OperationEngine.snapshot` / `listActive` | 从持久 Operation/Wait 读取执行状态 | `find` 和 active filter 均限定 benchmark；`bench-wait:<operationId>` 固定命名。不是任意 kind 的通用查询 |
| `OperationEngine.reconcileOperation(taskId,operationId)` | 校验原 provider/catalog，调用原 request key lookup，记录 receipt，按原 Wait version 尝试结算；从不重发 start | 当前 pool 只持有一个启动时配置的 provider。原 provider/catalog 不可用会留 unknown，不会换新连接查旧键 |
| `OperationEngine.settleRestoredOperation(taskId,operationId,currentGeneration)` | owner review 后创建新的 recovery lookup observation，再按旧原键查询，只用本次 fresh proof 结算旧 Wait/旧 holds | 不恢复旧初次发送权，不把 Operation generation 改成当前代际；benchmark 专用 |
| `enqueueLookup` / `scheduleNext` / `settleLookup`、`OperationOutbox` | 持久 due/backoff、恢复 lookup、每轮最多 32 项、最多 4 并行，进程内 single-flight | outbox ID 固定 `bench-lookup:<op>`，recover/tick 限 benchmark/current generation；payload 只存 operationId，不存可重放网络写命令 |
| `acquirePhysicalHolds(tx,q,now)` | 在调用者准入 writeTx 中解析 ledger 物理范围、检查冲突并一次性建立 holds + immutable hold members | 必须 prepared benchmark；默认拒绝维护隔离及未准入对象。不能直接用于维护计划，也不能跳过本计划 root reservation |
| `releasePhysicalHolds(tx,q,now)` | 原 provider/key/job/generation 的 sealed terminal exit receipt，按原 member 集合逐项记 release 后释放 | 只结算 Operation 持有的物理行；不是“解除整个计划”接口。不能以 cancel ACK、本地 failed、deadline 或 stdout 解锁 |
| `beginRecoveryLookup` / `confirmRecoveryLookup` | 原 binding、原 hold set、原 Wait version、当前 owner review 与 fresh receipt 联合核对 | `begin` 目前查 `benchmark_run` 和 `bench-wait:`。不可把旧 receipt 直接包装成新 recovery claim |
| ledger `unlockedPhysicalLeaves` / `physicalLeaves` / `assertNoPhysicalHolds` | 解析 membership 祖先/子对象与稳定 physical key，供同一写事务仲裁 | `unlockedPhysicalLeaves` 没有“忽略某 plan”参数；不可过滤掉所有同 plan/同 Task holds 来绕过冲突 |
| `TaskRuntime` external-operation Wait | `RuntimeWaitSpec {kind:'external_operation',targetRef:opsWaitId,targetVersion}`，挂原 `ops_waits`，不另造远端作业状态 | `observeWait` 重查已关闭的原 Wait（version=原版本+1）及 matching sealed receipt。`resource` Wait 当前显式拒绝 `runtime_resource_checker_unavailable` |

依据：[operations.ts](../../packages/plugin-cluskit-ops/src/operations.ts)、[outbox.ts](../../packages/plugin-cluskit-ops/src/outbox.ts)、[physical-holds.ts](../../packages/plugin-cluskit-ops/src/physical-holds.ts)、[run-waits.ts](../../packages/plugin-ops-store/src/run-waits.ts)、[task-runs.ts](../../packages/plugin-ops-store/src/task-runs.ts)。存储 `writeTx` 使用 `BEGIN IMMEDIATE`，连接为 WAL、`synchronous=FULL`；同步事务 callback 不允许异步工作。网络、模型、长文件 I/O 必须在事务外。

`CluskitPool.start/dispatch/lookup` 可以作为第一个受控 benchmark provider adapter。它固定 provider 身份、安装/目录 digest、参数 schema；dispatch 强制宿主的 `idempotency_key`、`sync:false`，lookup 使用原 `idempotency_key + tool:'bench_run'`，不能用已知 jobId 绕过原键。submit ACK 被强制视为未证明退出；只有 lookup 的可信 terminal + `EXITED` + verified + 32 位 hex exit generation 才能解执行占用。目录 `resultMapping:'model'` 也从提供方直接取得 typed status，模型输出不进入退出证明。

它的实际工具集合是 `bench_run/task_status/task_stream`，没有 Cancel、Verify 或 Compensate API。不能给这些缺失能力填默认成功。连接或能力变更时，旧 Operation 仍需原绑定查证；若无法重建该原 provider，明确留待人工，不使用新目录冒充旧目录。

## 2. schema 004/005 可以保留什么，不能直接扩展什么

[001_init.sql](../../packages/plugin-ops-store/migrations/001_init.sql) 的 `ops_operations` 已有 `UNIQUE(provider_id,request_key)`，但 kind CHECK 仅允许 `discovery_scan/benchmark_run/pod_ticket/nhc_recheck/publication`，effect state 仅为 `prepared/dispatched/completed/failed/unknown`。没有任意 action kind、occurrence、RunRef、ActionMandate 或 host-owned step execution 字段。`ops_waits.kind` 自由文本；outbox kind 是四种固定 wait 调度状态，不能把任意 serialized start 命令塞进 payload 当恢复策略。

[004_operations.sql](../../packages/plugin-ops-store/migrations/004_operations.sql) 已提供不可变 binding/key/receipt/member/recovery lookup 与防 INSERT OR REPLACE 的约束。原 hold set 在 Wait 建立后不可增加；原 remote job anchor 取得后不可改绑。应继续使用这些证据行，迁移不得重建表时丢弃这些 trigger，也不得为旧无 binding 的 Operation 补造可信绑定。

物理层的两项结构约束决定不能直接“加一条 plan hold”解决计划预约：

- `physical_holds` 对所有未释放行的 `physical_key` 有唯一索引；holder kind 只允许 benchmark/maintenance/group_debug。同一个键再插每步独占行会与自己的预约冲突。
- `ops_hold_members` 以 `hold_id` 为主键，另有 `UNIQUE(operation_id,physical_key)`；`ops_hold_releases` 也以 `hold_id` 为主键。trigger 要求物理行 `holder_ref=operation_id`、generation/对象/键一致。一个 hold 不能成为多步骤可反复释放的共享行，也不能改 holder_ref 转让给下一步。

[005_benchmark_delivery.sql](../../packages/plugin-ops-store/migrations/005_benchmark_delivery.sql) 保留 benchmark 特有的 admission、profile、plan cells、result source 和 progress queue：已承诺步骤禁止修改；未承诺步骤修订；质量依赖要求当前真实指标，执行完成不等于验证通过或验收。应保留这些业务 producer/验证器，不拿统一 Operation 的 completed 替代 benchmark coverage。Workspace publication 也已经生成 `kind='publication'` 的 Operation/Wait，但它依赖 `publications/rsi_publication_bindings/rsi_output_claims` 和文件原子发布证据，不具备 benchmark binding/remote-exit receipt；不能强塞进 benchmark lookup/hold-release helper。

## 3. 发送唯一性与旧 benchmark 消费者的交接

当前 `BenchmarkRevisions.getDispatchRequest` 用宿主确定的 `digestId('dispatch',generation,taskId,stepId)` 生成原键。`OperationEngine` 以 provider+key 检查原 input digest，并额外拒绝已经有 Operation 的同 Task/step。现有重复同键会返回/核对原 Operation；换 RPC key 的同一步会拒绝 `benchmark_step_not_dispatchable`，**没有**设计要求的“换 RPC key 仍稳定返回原 Operation”通用合同。全仓未发现 `ActionOccurrenceKey`、`step_execution_id` 或计划 reservation 表。

新增 ActionRuntime 应冻结如下两层身份：

```ts
type ActionOccurrenceRef = {
  occurrenceId: string; stepExecutionId: string;
  planId: string; originalPlanVersion: number; stepId: string;
  targetPhysicalScopeHash: string; executionOccurrence: string;
};
type OperationOriginalKey = {
  operationId: string; providerId: string; providerRevision: string;
  businessRequestKey: string; paramsHash: string;
};
```

这些是拟新增类型。occurrence 和业务键由宿主发行，不接受模型自增 occurrence，也不把 caller `requestKey` 当业务身份。原 plan/version/step/physical-scope/occurrence 元组在准入时唯一关联一个 Operation；同 occurrence 同参数换 RPC key 只增幂等调用回执并返回原 Operation，异参拒绝。计划修订未改变步骤时，新版本引用原 `stepExecutionId/occurrenceId/OperationOriginalKey`，不按新 plan version 再生成执行。补偿或确需再执行必须有明确新授权和与原动作的因果关系。

原 start right 只由成功准入事务的 fresh claim 持有；事务成功后到 socket 前崩溃，即使实际上零发送，恢复也只能 lookup。`not_found` 不能重新制造 start right；它只能形成可信负面观察并转人工/经过审核的新执行决定。

现 `CluskitOps.start()` 同时启动 `BenchmarkRunner` 和 `OperationOutbox`。`BenchmarkRunner` 自动扫描 queued 步骤，通过 `dispatchAccepted` 派发；`OperationOutbox` 只查询未结 Operation。接入时只能有一个 start owner：

1. 第一版 benchmark 可保留原 Runner 作为唯一 producer，由它调用共享 admission/adapter seam；Worker 的统一 action 入口引用已有 benchmark occurrence/Operation，不能另启动第二条 run。
2. 如果改由 ActionRuntime 消费 benchmark 步骤，必须先在持久记录中声明该步唯一 executor/consumer，并使旧 Runner 的 due 条件明确排除它。新 owner 启动前重核 executor，旧 owner 迟到不能发送；不可仅凭两边内存 single-flight 或默认两边“会生成同键”保证。
3. 恢复消费可以共享同一 Operation 原键；不要另起一个 generic poller 对相同 op 与原 outbox 竞速，尤其 owner-reviewed recovery 不应合并到普通在途 lookup。保留单一调度入口/持久 consumer 映射。

## 4. 计划预约与远端执行占用必须分别结算

沿用单一 `physical_holds` 根仲裁，让旧 benchmark 与新计划在同一个 `writeTx`、同一个 physical-key 唯一边界竞争。新 reservation 必须先通过相同 ledger 物理范围解析和 ancestor/leaf 冲突规则，不能另建一个互相看不到的 reservation 唯一索引。

建议最小迁移方向是增加明确的 **root reservation → Operation execution claim/member** 关系：root 的物理独占覆盖跨步骤计划；子 claim 保存原 Operation、冻结的 root/member 集合、执行开始/退出与可信 receipt。子 claim 引用已持有范围，不再插入同键第二条 physical 独占。已有 benchmark 保持 direct-operation root 的旧语义和旧 release 证据；不要修改历史 member/release 行来模拟共享。

现有 `ops_hold_members/releases` 的主键与 holder trigger 不支持这一双层关系。实现者需选择有迁移保护的 typed 扩展/关联表，而非直接复用不兼容行。可保留原表给 legacy direct holds，并新增 reservation-child membership/release 关系引用同一 `ops_operations/ops_effect_receipts`；也可重建为显式区分 root 与 execution 的结构，但必须保持全部旧约束。**不需要第二套远端 Operation 或 receipt 权威。**

关键结算条件：

- 远端 terminal exit proof 只关闭本次 execution claim/原 Operation Wait；root reservation 继续保护后续验证、回滚、服务恢复步骤。
- root release 需要计划最终核验或明确 owner handoff/接任记录，且全部子执行无未证明退出，未结补偿/验证责任已处理。cancel ACK、TTL、Worker 无主或模型 Run ended 均不能释放 root 或 child。
- handoff 是同事务的受控根持有转交/接任，不能“先 release 再 acquire”留下步骤空档；原 child exit proof 不能释放新 owner 的 root。
- 下一步只可使用被冻结 reservation 内的成员。范围扩大、physical identity/拓扑变化重新准入；不可在 Wait 建立后修改原子执行 member set。自身预约豁免须精确核 reservation ID、owner/代际、范围与子 claim，禁止按 Task ID blanket-ignore。
- 旧 benchmark direct hold、维护 root、node/card/POD 及同 physical alias 都参与同一仲裁。`maintenance` 台账状态本身不是 drain/摘流量证明；当前 `acquirePhysicalHolds` 还主动拒绝维护隔离，未来维护 adapter 必须通过专门授权模式，不应删除这条旧安全检查。

## 5. 最小 typed adapter 与事务 seam

以下是实施合同，不是现有公开 API。Worker 只提交 action proposal/引用，不能选择 provider 身份、原键、occurrence 或可释放的 hold；宿主从已审核 binding 和 mandate 推导。

```ts
interface ActionAdapter {
  readonly binding: { providerId:string; revision:string; schemaHash:string };
  readonly capability: {
    originalLookup:boolean; idempotentStart:boolean; sealedExit:boolean;
    cancel:boolean; verify:boolean; compensate:boolean;
  };
  start(input:FrozenAction, permit:InitialSendPermit,
        beforeSend:()=>void):Promise<ProviderObservation>;
  lookup(key:OperationOriginalKey):Promise<ProviderObservation>;
  // 仅有已验证能力时提供；cancel 的返回值仍只是观察/ACK。
  cancel?(key:OperationOriginalKey):Promise<ProviderObservation>;
}
// 宿主内部；不把 Tx、permit、provider/key 字段暴露给 Worker/RPC。
admitActionIn(tx, proposalRef, currentRunRef, mandateRef): ActionCommit;
recordObservationIn(tx, originalKey, expectedWaitRef, observation): Settlement;
beginReviewedLookupIn(tx, operationId, reviewedGeneration): RecoveryLookup;
```

`FrozenAction` 至少绑定 Task/Contract/RunRef、occurrence、ActionBinding/args hash、目标/配置/拓扑快照、ActionMandate/当前撤销版本、预约/子占用、期限与验证需求。`ActionCommit` 同事务持久化 occurrence→Operation、不可变 binding、Wait、资源成员、lookup outbox 和调用回执，并只向本次可信进程返回一次性初发 permit；数据库的 prepared 行本身不是 permit。`ProviderObservation` 来自 adapter 的原始 typed 结果，带关联身份、来源/原件引用及 exit proof，不能从 Worker 自由文本或模型 JSON 构造。

所有异步 provider/schema/环境准备之后执行同步 final pre-send guard；它重核 RunRef、合同/控制、当前策略/mandate、binding、目标与资源。撤回策略和动作承诺在同一数据库串行次序内决定：先撤回应零新承诺；已承诺的只允许原键查证/有限收敛。仅复用现有 task/control pre-send 检查不足以实现新的 ActionMandate/策略撤销检查。

`recordObservationIn` 应复用现有 sealed receipt + 原 Wait version CAS + 原 member 集合结算协议；新增来源 event ID/receipt fingerprint 的唯一性和冲突隔离，重复/早到/乱序不重复推进。当前 `ops_effect_receipts` 每次观察生成随机 receiptId，只有 recovery_attempt_id 唯一；它是保留观察事实的账本，尚不是通用 provider event 去重/冲突协议。终态执行也不直接等于期望效果验证、Task ready 或 owner 验收。

## 6. 恢复与旧版互操作闭包

[restore.ts](../../packages/plugin-ops-store/src/restore.ts) 当前保留 target 上 prepared/dispatched/unknown、未释放 hold 或未关闭 Wait 关联的 Operation，比较 binding/member/recovery lookup/effect receipt 及未结 outbox。恢复代际递增、quarantine，原 Operation/Wait/hold 代际不改；暂停 benchmark dispatch、跳过未承诺 queued step，撤回 MCP 授权与实例秘密。`releaseQuarantine` 只保存人工 review，不证明任何远端退出。

当前 live Operation 比较主要是 **target→candidate** 的逐行保留；认知闭包另有双向精确比较。它不是新 occurrence/reservation 表的自动保护，也不能证明旧 archive 中已结算前的动作不会被重新带回。因此 P3 必须明确：只要任一侧仍有 action、reservation、child claim 或尚未应用 receipt 义务，按原 archive schema 确认其能表示这些事实，再双向比较完整闭包，防旧候选档复活旧 occurrence/授权/ownership。迁移出的空表不能充当“已结清”。同 binding 且两边全结清的 reviewed rollback 可保留，不能永久禁止所有旧档。

新增闭包至少包含 occurrence/step execution 与 OperationOriginalKey、ActionBinding/mandate/revocation、root reservation/子成员/移交、所有相关 Wait、outbox、effect receipts、release/settlement receipts、reviewed lookup，以及桥接 Run Wait 的引用。现列表没有单独比较 `ops_hold_releases`；新双层关系不能靠“目前物理行相同”忽略已经释放的子执行凭据。adapter/Schema 升级后原 binding 不可改写，旧 consumer 只读历史、不能消费新 kind。新旧并存必须有 durable executor/version fence；旧安装遇未知 schema 应按现有 inspect 约束拒绝启动，而非静默忽略新动作后继续旧派发。

fresh owner-reviewed lookup 仍需核当前 review generation、原 provider/key/job、原 Wait version、原 immutable member set与本次 receipt。迟到旧 claimant、SIGSTOP 恢复、旧 review 后新恢复等只可追加历史事实，不覆盖当前控制、不解新 hold、不创建 start permit。远端 lookup 不可用、返回 not_found、只有取消确认、缺少退出证明都维持未结责任。

### 6.1 扩充 Operation kind 的外键迁移路线与实证

当前 `db.ts` 在 FK=ON 的 `BEGIN IMMEDIATE` 内执行迁移。schema 018 对 Source 的 `defer_foreign_keys=ON` 加重建方式不能直接照搬到 Operation：延迟 FK 错误不会阻止 CASCADE。逐表 `foreign_key_list` 核对真实 schema 020 的入边如下：

| 父表 | 子表/列 | ON DELETE |
| --- | --- | --- |
| ops_operations | ops_waits.operation_id、benchmark_chart_cursors.operation_id | CASCADE |
| ops_operations | benchmark_steps.operation_id、benchmark_results.operation_id、ops_operation_bindings.operation_id、ops_effect_receipts.operation_id、incident_qualification.original_operation_id | NO ACTION |
| ops_operations | benchmark_chart_samples.operation_id | RESTRICT |
| ops_waits | ops_recovery_lookups.wait_id | NO ACTION |

`benchmark_steps.operation_id` 实际是 NO ACTION，不是 SET NULL；`ops_operations.task_id → tasks.id` 才是 SET NULL，不能把两个方向混淆。还需保留经 binding/receipt/hold/result 等关联的全部下游外键和 trigger；不能只保父表的行。

在 Node 24.22.3 的 SQLite 上，真实 001–020 DDL 的纯内存实验得到：仅复制/重建 Operation，Wait 与 chart cursor 均从 1 行变成 0 行，即使 parent Operation 已原值回填；ROLLBACK 后恢复原行。有 managed binding 的 Wait 时，DROP 则被 `retained_managed_wait` 阻止。同一运行库的 `defer_foreign_keys=ON` 也实际延迟了 chart sample 的 RESTRICT，不能单凭对默认 RESTRICT 的记忆断言 DROP 会安全失败。

可行的最小 FK=ON 路线已与 root/store 负责人确认：

1. 仅在内部静态 migration 的同一事务中，TEMP 快照完整 Operation、所有 Wait（包含 closed）、所有 chart cursor；显式保存 `rowid AS saved_rowid`，原 JSON/packet 字节和全部 nullable 字段保持不变。
2. 临时撤下明确的 `retained_managed_wait` guard，原名 DROP/重建 parent，完整保留原 DDL 约束且只增加允许的 action kind；不能 rename 旧 parent 让所有引用改指向临时旧表，也不能用 `writable_schema` 修改 schema。
3. 以显式列清单恢复 parent 和 CASCADE 子行，`saved_rowid → rowid`；其他 NO ACTION/RESTRICT 关联行原样留在事务内。完整恢复 parent index/trigger 与原 Wait guard 后才允许提交。保留 rowid 避免历史水位或顺序隐式重号。
4. 任一 DDL/回填/延迟 FK 提交失败，整个事务 ROLLBACK。COMMIT 核 deferred FK；迁移内可用定向关系 SQL 检验闭包，测试独立连接再执行 `foreign_key_check`。不为迁移或测试放宽普通 authorizer；现普通/迁移 facade 并未开放任意 `foreign_key_check` PRAGMA。

路线实验的非空 fixture 包含 9 表：Operation、open/closed Wait、chart cursor/sample、binding、recovery lookup、effect receipt、physical hold/member；使用非连续 rowid、中文/换行原 JSON 字节。显式 saved-rowid 路线结果如下：

| 分支 | 结果 | 回滚/提交后的验证 |
| --- | --- | --- |
| 正常重建/回填/提交 | 成功，action kind 出现 | 9 表全字段与 rowid 相同，FK violations=0，原 guard 恢复 |
| DROP parent 后抛异常 | `injected_after_drop` | 9 表与 rowid 相同，FK=0、guard 恢复；action kind 未留下 |
| parent 回填重复 rowid | UNIQUE 失败 | 同上，完整回滚 |
| 提交前插入缺失 parent 的 Wait | COMMIT 时 FOREIGN KEY 失败 | 同上，完整回滚 |

这是审查阶段对最小路线的实验，不是通过修改业务事实制造成功。当时 021 尚未落盘，不能据此声称生产迁移兼容。随后 store 负责人实现真实 021，本负责人已用生产 `OpsDatabase(..., migrateExisting=true)` 增加完整非空迁移和三处故障回滚测试，4/4 通过，详见 §9；没有把上述算法实验替代真实迁移验收。

## 7. 下一实现的五个依赖缺口

1. **稳定动作身份与授权 producer。** 新 schema 保存 host-owned occurrence/step execution、Operation 关联、RPC receipts、冻结 ActionBinding/ActionMandate 和撤销版本。先确定同 occurrence 异参、计划修订继承与新执行发行规则；不能先接写工具再补唯一性。
2. **单根资源仲裁与双层结算。** 扩展现有 physical 根与旧 benchmark 互操作，建立 reservation/child/release/handoff 的明确关系及 trigger；补 resource Wait checker。此项先于任何跨步骤自动写入。
3. **单一 admission/start/lookup consumer。** 抽取现有 benchmark 事务 seam，CluskitPool 作首个 typed adapter，明确旧 Runner 的唯一派发所有权。不要另建可重放 start outbox。
4. **可信 observation 和后继 producer。** 事件去重/冲突隔离、原 Wait CAS、execution/root 分别结算，桥接既有 external_operation Wait；效果 Verify 与 owner 验收保留独立。
5. **恢复与版本切换。** 扩展 backup/restore 闭包和版本门槛，完整保留原始 binding/未结资源/未知效果，先执行下面的跨崩溃与双 producer 故障矩阵，再开放设备写入口。

审查给出的最小文件边界：store 新迁移与 typed action/resource 持久 API、现 `operations.ts/physical-holds.ts/outbox.ts` 的通用 seam、`cluskit-pool.ts` adapter 包装、`benchmark-runner.ts/index.ts` 唯一 consumer 接线、`restore.ts` 闭包，以及既有 Run Wait 桥接。publication/benchmark 的业务验证器保留原文件和原证据，不复制第二套 Task/设备状态。后续按 root 划定的唯一负责人范围实施，实际落点见 §9。

## 8. 必须兑现的故障验收矩阵

| 设计项 | 注入边界 | 必须观测的权威结果 |
| --- | --- | --- |
| T16 | start 接受后 owner stop；Cancel 有 ACK、无接口、取消跟踪成功但未 EXITED | 控制停止后继；原 Operation/Wait/child/root 均保留应有责任，只在独立退出证明后关闭 child；根预约仍待计划核验 |
| T18 | owner SIGSTOP/失联；新进程竞争；旧 claimant 迟到 | 不用 TTL 夺初发权；内核/持久 consumer fence 防双主；迟到只留原件，不释放新 owner holds |
| T22 | 通用 confirmed MCP、代理、shell 写、误标只读写工具 | 全部要求同一 typed ActionMandate/occurrence/Operation/资源准入；普通只读工具仍可正常工作；无注册能力拒绝或明确一次人工路径 |
| T23/T38 | 预演后 schema、provider principal、目标地址/physical、配置、审批、策略或控制改变；握手期间撤销 | final guard 零新发送；已承诺但未发送时保持未明并按原键查证；不得把新 schema 绑定到旧 Operation |
| T24 | 事务前/后、socket 前/后、远端接受后失回执各 SIGKILL；Worker 换 RPC key/重算 | 同 occurrence 最多一个 Operation、一次初发权；reopen 只 lookup；not_found 不重发；同参换键返回原 op、异参冲突 |
| T24 | 计划修订只改另一未承诺步骤，或 Worker 自行递增 occurrence | 原步骤沿用 step execution/op，不因 plan revision 重发；未获宿主发行的新 occurrence 拒绝 |
| T25 | 同 event 重复、乱序、早到、job/key/provider 冲突、旧 Wait version、重复 terminal | 原件保留且冲突隔离；Wait CAS 最多一次；child release/root release 各一次；后继 Run 唯一；不能重开终态 |
| T26 | 两 Task 经两个别名/IP同 physical key争写；POD/node/card交叉竞争 | 同一 writeTx 原子一胜一拒，无部分成员提交；不能只按 objectRef/IP 或两个独立表锁仲裁 |
| T26 | 计划步骤1 EXITED，步骤2尚未开始；另一Task争写；本计划下一步准入 | child1结清但 root 持续；他任务不能抢；本计划通过精确root/member关系准入，不自锁、不blanket豁免 |
| T16/T26 | root移交、child1旧退出证据重放、新owner加入/范围扩大 | 移交原子且有明确接任；旧证据不能释放新root；范围变化重新准入并冻结新关系 |
| T48 | 旧 archive 无新表；target/candidate 任一侧有未结 action；已释放子占用/新撤销版本被旧档覆盖 | 恢复拒绝遗漏/复活；真旧已结清升级不伪造 mandate；合法双结清reviewedrollback有单独正例 |
| T48 | 旧 Runner+新 consumer 同时扫描、升级后rollback、旧 provider/catalog不可重建 | durable唯一consumer/occurrence约束保证不双派、不双持有；不改原key/catalog，无法查证留人工 |
| 恢复组合 | review→fresh lookup在途→generation再升；旧成功receipt复用 | 只能当前review的新观察结算原Wait/原成员；旧generation追加证据、不解锁、不恢复Task active |

现有 [g4-operations.test.ts](../../tests/g4-operations.test.ts) 已有真实 SIGKILL before-wire/lost-reply、lookup-only 恢复、not_found/未证明 terminal/身份冲突不解锁、final-send pause、Wait version 竞态、跨恢复历史 receipt 和 fresh reviewed settlement；[g4-holds.test.ts](../../tests/g4-holds.test.ts) 覆盖 POD/子卡冲突、不可变成员/receipt、原 hold 释放不误解后来持有、真实旧 schema 升级及恢复证据保护；[g4-pool.test.ts](../../tests/g4-pool.test.ts) 覆盖真实本地协议进程的原键/退出/目录漂移。审查阶段只读查验；实现后的适配与实际回归结果如下。

## 9. 已实施的生产消费者与验收结果

### 9.1 实际代码与权限边界

- [action-runtime.ts](../../packages/plugin-cluskit-ops/src/action-runtime.ts)：唯一 `kind='action'` 消费者。`dispatch(mandateId)` 先返回已承诺原 Operation；新动作完成全部 `prepare` 的异步工作后，`commitApproved` 与非 async `PreparedAction.start(permit)` 紧邻，无中间 await。重开没有 permit，prepared/unknown 只按原键查证。持久远端状态、attempt 数和退避仍在既有表，没有内存第二权威。
- [action-adapter.ts](../../packages/plugin-cluskit-ops/src/action-adapter.ts)：宿主注册的 typed adapter/registry；实际权限由同一 `store.actionAuthority` 的 private WeakMap permit 与 sealed observation 保护。无法反序列化一个 exit JSON 来关闭 Wait 或解用量。首批 capability 的 `verified` 保持 false；单次经过原连接、Schema、credential、原 key/job 与退出字段验证并封存的事实可结本 Operation，与现场业务预认证分开。
- [mcp-benchmark-action-adapter.ts](../../packages/plugin-cluskit-ops/src/mcp-benchmark-action-adapter.ts)：接真实 `clusmcp` progressive route。child metadata、wrapper、metadata/status/cancel 工具、server version、credential identity 均冻结；内层 `args/businessArgsHash` 与实际 `wireArgs/wireArgsHash` 分开。代理固定 `{tool:'bench_run',arguments:宿主渲染后的内层参数}`，Worker 不能选 child、节点地址或覆盖业务键。无法识别的新 wrapper ACK 保留 unknown 原件，再查 resident `task_status`；不凭外层 shape 猜成功。
- [cluskit-pool.ts](../../packages/plugin-cluskit-ops/src/cluskit-pool.ts)、[benchmark-action-adapter.ts](../../packages/plugin-cluskit-ops/src/benchmark-action-adapter.ts)、[pool-installation.ts](../../packages/plugin-cluskit-ops/src/pool-installation.ts)：固定 stdio/HTTP 的正式新审批发送也必须持 opaque permit。stdio 在准备阶段保存文件 hash/identity，最后同步核 inode/权限/缓存身份；HTTP 固定 endpoint/credential principal。旧 `dispatch` 不接受一个普通 `beforeSend` callback 冒充权限。
- [action-targets.ts](../../packages/plugin-cluskit-ops/src/action-targets.ts)：正式 Ledger physical leaves、稳定键、正相关身份与新鲜端点；空 key 不用 objectRef/IP 补造。原键字符串等于 canonical objectRef 本身不构成拒绝理由。预约 guard 检查全部相关祖先、后代及 physical alias，仅折扣同 reservation 的精确已核原成员；root reservation 与逐 Operation usage 分别结算。
- [action-verification.ts](../../packages/plugin-cluskit-ops/src/action-verification.ts)：首批 native checker 仅支持 `expectedEffect={kind:'execution_completed'}`、`verify={kind:'remote_exit'}`，核匹配不可变 receipt。它不证明 benchmark 质量、配置正确、drain、healthy 或 serving 恢复。首批 write adapter 只准入调试/验收节点（debugging/pending_delivery），未实现的服务变更前置不能默认通过。
- [index.ts](../../packages/plugin-cluskit-ops/src/index.ts)、[operations.ts](../../packages/plugin-cluskit-ops/src/operations.ts)、[benchmark-runner.ts](../../packages/plugin-cluskit-ops/src/benchmark-runner.ts)：生产装配、唯一消费者和旧发送封口。未明确新 adoption 的 legacy queued benchmark 进入 `waiting_user/needs_action_adoption`，不补旧 mandate、不占新 Operation/hold；已在途旧 binding 仍由旧域按原键查证。legacy benchmark 新授权向原步骤/Operation 的完整领域移交仍需后续工作，不能把新 general Action 路径宣称为已完成该移交。

Cancel 已接受控 native 路径，并非“提供方不支持”：provider 的 `task_cancel` 真实存在，当前 adapter 只允许原 Job ID 的固定 `{task_id,all:false,no_launch:false}`。必须先 pause/stop，再经当前 owner 两阶段确认；独立 cancel command/attempt/WeakMap permit 不借 Start 权限，也不新建 occurrence。UI 无 OS owner 的 runtime 只保存决定、返回排队；owned daemon 有界消费后才发送。cancel ACK 只追加审计、促原键查询，不改变远端 observed state、Wait 或 usage。全部已承诺 usage 退出以后，owner 可明确 handoff 未完成步骤/验证/恢复服务责任，释放 root；该回执不伪造计划成功或任务验收。

存储 021/权限、Run Wait/all-required DAG、Source 与恢复闭包由 store 负责人实现；Gateway 的真实异步准备、raw request 邻接 guard、metadata/HMAC 和 owner UI 由 host 负责人实现；Worker 三工具与真实 DSH 模型夹具由 Worker 负责人实现。本项只在获授权的 `plugin-cluskit-ops`、两个新测试、两个旧 g4 测试及本文件内修改，未接管其他负责人源码。

### 9.2 已通过的针对性验证

| 文件/组 | 实际结果与关键证据 |
| --- | --- |
| [assistant-action-engine.test.ts](../../tests/assistant-action-engine.test.ts) | 13/13。真实本地 lazy stdio + 有界子进程；child/wire 双 hash、两确认、原键 Lookup、usage 与 root 分离、独立 Verify release、两步 all-required/竞争 Task/唯一后继、Cancel ACK/真正退出/handoff、UI 排队与 daemon 单发、原件 seal、承诺前与承诺后发送前故障、新 authority/runtime 重开、网络后 ACK 丢失 effect=1 且未知保占用、真实 backup/restore 后 fresh reviewed lookup。另有 direct stdio/loopback HTTP 的完整新审批 permit 正例；没有证明退出时不结用量 |
| [assistant-action-migration.test.ts](../../tests/assistant-action-migration.test.ts) | 4/4。真实 001–020 非空历史图，经生产 `OpsDatabase`/真实 021 升级；prepared/unknown/completed、open/closed Wait、hold/member/release、recovery/effect receipt、benchmark result/source BLOB/chart/cursor、incident、Run 外部 Wait 全行及稀疏 rowid 保全。真实 021 在 DROP 后、回填 UNIQUE、COMMIT deferred FK 三处注入失败，完整 schema20 catalog/guard/行/rowid 回滚，FK=0，旧批准不回填新 mandate |
| [g4-pool.test.ts](../../tests/g4-pool.test.ts)、[g4-bench-native.test.ts](../../tests/g4-bench-native.test.ts) | 13/13。旧裸 Start 明确拒绝且零 wire；保留固定/目录/外部 provider 的历史原键、job anchor、未证退出、漂移和真实 stdio/HTTP 只读回归。历史 provider job 与本地旧承诺是明确的既有权威 fixture，不当作当前 Action 成功。新审批真实发送由上述新 engine 测试承担，没有 skip 或权限 bypass |
| g4 operations/holds/preflight/bench-host | 52/52。复验本项修改所涉及的旧事务、物理守卫、预演及宿主入口 |
| 全仓 TypeScript | 独立非 hardened Node 24.22.3，`tsc --noEmit -p tsconfig.json` exit 0 |

共 8 个定向文件、82 项通过；未运行全量 Vitest、浏览器或真实模型，本负责人未构建。最终四文件主组合的 HTTP 测试曾有 fixture 对空 GET/DELETE 请求的 JSON 解析错误，已加正确的方法检查；最终记录为 **30/30 且无 unhandled errors**，没有把带 error 的先前一轮算作通过。

stdio 受管连接设置 `CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING=no`。已对照本机 Cluskit2-MCP 的 `internal/transport/ssh/mcp_host_policy.go`，该值会逐调用使用 `StrictHostKeyChecking=no` 与 devnull known-hosts 等价参数；不改系统 SSH 或既有 known_hosts。仅此固定受管提供方按用户偏好设置，未给任意第三方工具增加默认信任。

### 9.3 可复现证据与限定

本次 opt-in 导出了 11 份 fixture wire/实际请求或本地效果记录/持久账本快照及 SHA manifest，位于 `/tmp/assistant-action-effects-20261211/`。关键快照：

| 快照 | 可核结果 |
| --- | --- |
| wrapper-exit-verify-release | 1 Start、1 usage/settlement；独立 checker/owner release 后 root=0；Task acceptance=0 |
| all-required-two-step-reservation | 2 Operation/Start/usage/settlement；步骤之间同 root 一直为 1，竞争 Task 零 Operation |
| committed-no-wire-no-retry / restarted-committed-before-wire | Start attempt=1、wire_at=null、实际效果=0；新 authority/runtime 只原键查证，usage/root 保留 |
| restarted-lost-ack-effect-once | 实际 local effect=1、Start attempt=1；新实例原键查询不可用时 settlement=0、root=1，不补发 |
| original-job-cancel-ack-exit-handoff | 独立 Cancel attempt=1；ACK不结算，原键退出后只结 usage，再由显式 owner handoff 释放 root |
| ui-cancel-approved-no-wire / daemon-consumed-ui-cancel-once | UI 保存 command 时 cancel attempt=0；daemon 只发一次 exact 原 Job ID，Start 仍为 1 |
| restored-reviewed-original-lookup | 原 Operation generation=1、Start=1；恢复到 generation=2 后普通查询不结旧 Wait，fresh owner review 后 settlement=1，Task 仍 restored/interrupted、root=1 |
| direct-stdio-approved-permit / direct-http-approved-permit | 每种真实传输均经新的 adoption/双确认/opaque permit，真实 Start 请求=1；只见运行/未证退出时 settlement=0、root=1 |

导出默认关闭；以下命令可在独立 Node 24 环境复现，不调用会构建的 `pnpm test`：

```sh
CLUSKIT_NODE24_BIN=/Users/iskylite/Library/pnpm/store/v11/links/@/node/24.22.3/cc8b1e426e46b6f6f5c1bf9be23193e72de03e854a513a75a32867167932a39c/node_modules/node/bin
PATH="$CLUSKIT_NODE24_BIN:$PATH" CLUSKIT_ACTION_EVIDENCE_DIR=/tmp/assistant-action-effects-repro pnpm exec vitest run tests/assistant-action-engine.test.ts tests/assistant-action-migration.test.ts tests/g4-pool.test.ts tests/g4-bench-native.test.ts
PATH="$CLUSKIT_NODE24_BIN:$PATH" pnpm exec vitest run tests/g4-operations.test.ts tests/g4-holds.test.ts tests/g4-preflight.test.ts tests/g4-bench-host.test.ts
PATH="$CLUSKIT_NODE24_BIN:$PATH" pnpm exec tsc --noEmit -p tsconfig.json
```

测试清理了自己创建的 host/client/本地子进程、临时数据库与 HTTP listener；保留的只是显式导出证据。没有设备写、负载、205 或 Magpie 调用。上述证明本地协议和权限/恢复互操作，**不证明 205 现场动作、设备修复、benchmark 指标、健康或服务验收成功**。正式 205 能力仍须按同一精确 binding/schema/credential 和人工批准流程现场另验，不能把夹具证据变成生产 `verified` 或自动运维授权。
