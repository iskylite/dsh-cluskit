# P4：旧 Benchmark producer 的最小迁移合同

日期：2026-12-11。§1–7 为 schema 21 基线下审定的迁移合同；经主负责人批准后已进入实施，实际落地与验证见 §8。没有为本项连接模型、205 或启动现场作业。四个现有正例保留真实执行、取证与恢复要求。

## 1. 结论与当前断点

保留 `benchmark_runs/steps/plan_cells/baselines/results` 的领域事实；将新基准写入交给唯一的 `ActionRuntime`。每个原 `benchmark_steps.step_id` 只对应一个 Action StepExecution 和一个 Operation，后者使用 `kind='action'`。旧 `benchmark_run` Operation 原样保留，只按原键查证。不能让两个 engine 各建一个 Operation，再靠 requestKey 碰巧去重。

当前链路的实际位置如下。

| 环节 | 当前实现与可复用部分 | P4 必须补的边界 |
| --- | --- | --- |
| Owner 预演/按钮 | `plugin-ops-ui/src/cards-domains.ts` 的 `cluskit.benchmark.preview`，draft 重读、digest、当前 Task scope；`lock_and_start` 调 `cluskitOps.admit` | 当前按钮没有生成 Work/Action 授权；历史 card receipt 不能自动升级成新批准 |
| Domain admit | `plugin-cluskit-ops/src/revisions.ts` 的 `previewAdmission/admit`；同事务冻结 profile/version/defaultEpoch、拓扑/physical members、步骤、coverage baselines；请求回执幂等 | 只产生 benchmark Run/Step，没有 Action Plan/StepExecution/Mandate；不调用 Worker proposal 来假造这些记录 |
| 候选步骤 | `BenchmarkRunner.tick` → `getDispatchRequest`，队列有退避，暂停时仍可取证 | 当前调用 `dispatchAccepted` → `OperationEngine.dispatch`；真实 pool 的 `requiresActionPermit` 在新 Operation/hold 前拒绝 `needs_action_adoption`，这是正确门禁 |
| 旧 Operation | `operations.ts` 冻结 provider/key/binding，写 Operation/Wait/outbox/hold，再以原键查证 | 只继续处理已有 `kind='benchmark_run'`；不恢复新 Start 能力，不把旧批准变成 mandate |
| 新 Operation | `ActionAuthority.commitApproved` + private permit + `ActionRuntime` + typed adapter | 作为新 domain 步骤唯一承诺与发送者，原步骤关联必须和承诺同事务落盘 |
| 质量与取证 | `assertQualityDependencies`、`BenchmarkEvidence.collect`、Coverage、PodDelivery/NHC、result source/original bytes | Action 的“前序退出”不能替代指标通过/TTL；取证 loader 与 005 trigger 当前只接受 `benchmark_run` |
| Headless 消费 | `bundle-cluskit/control-plane.mjs` 建 Gateway/Ledger/CluskitOps，store facade 没有 `actionAuthority` | 当前 `CluskitOps.actions=null`，单改 runner 也不能执行。须在既有 OS owner 生命周期内装配同一 Runtime/Authority，不加载模型、不伪造 Session/Worker |

额外两个直接的 schema 约束：021 的 `work_mandates.issuer_input_id` 非空且引用真实 Input；`action_proposals.assignment_id` 非空且引用真实 Worker Assignment，`action_plans.primary_group_id` 非空且引用 Worker WaitGroup。现有 benchmark Task/admit 没有这些事实。仅删除 `adoptWork` 的 `task_kind` 拒绝条件仍然不成立。

## 2. 新 owner 授权入口：真实输入与显式 domain 分支

采用两种可追溯 issuer，不能互相冒充。

1. **真实 owner 原文**：沿用已持久化、同逻辑助手、同 Task 的 owner Input 和精确 quote/span；scope 必须明确 target、benchmark/profile 与允许的领域动作。原文不足以确定这些字段时先展示补全后的预演，等待 owner 确认。
2. **明确 typed UI 命令**：owner 点击展示完整内容的“授权本次基准执行”按钮时，生产一条不可变 typed-command 事实，记录命令正文/结构、当前 principal、display binding revision、Task contract/control、generation、domain run revision/control、完整 profile 与目标快照、预演 hash。它是这次真实点击的事实；不能写成 owner 曾说过的自然语言，不能对模型生成说明伪造 quote/span。

建议 Store 增加 `OwnerWorkIssuer = {kind:'input',inputId,quote,span} | {kind:'typed_command',commandId}`；新命令的 digest 与 nonce 由宿主生成，owner 只提交公开 CAS/receipt 请求。typed-command API 不接受模型指定的 principal/issuer/hash。UI 原有 `lock_and_start` 必须升级到新预演/批准步骤；destructive binding 保留两阶段确认及精确 actionRefs。旧按钮 receipt 重放只返回旧 receipt，旧待批准卡片显示需要重新授权。

旧普通 Task 不因 session membership 自动成为助手工作。显式 domain adoption 必须校验当前 owner 对这一个 benchmark Task 的权限，并固定本次工作合同与对象归属；不能同时提升原会话其他 Task、材料或 history。若当前 Task 不满足可采用条件，返回明确 `domain_task_adoption_required`，不能后台复制 Task 或借一个无关 Worker Task 运行。已有助手 Task 的历史 session_id 不改。

**最小公开 API（拟议，实施前由 Store 定最终类型）：**

```ts
previewBenchmarkWork(ownerCAS, {
  taskId, runId?, admission?: AdmissionInput, revision?: RevisionInput,
  issuer: OwnerWorkIssuer, expectedDomainRevision, expectedDomainControlRevision
}) -> { domainPreviewId, domainDigest, actionPreview, unsupportedSteps }

approveBenchmarkWork(ownerCAS, {
  domainPreviewId, domainDigest, actionRefs, confirmationPhase: 1 | 2
}) -> { runId, planId, steps, decision, duplicate }
```

preview 必须使用当前 typed binding/schema/provider/credential pin，展示实际 inner/wire args 和全部目标；nodes/key/sync 仍由宿主渲染。最终批准事务重读 domain 与 Action 两组 fence；新 run/admit、domain→execution 关联和批准统一提交，失败不得留下半份可执行计划。不得先调用旧 `admit` 使 runner 可派发，再异步补授权。

## 3. 唯一 Operation、producer/consumer 与等待合同

Store 为 Action 增加明确的 domain proposal/continuation 分支，复用现有 Action review、preview、mandate、plan、step、reservation、usage、attempt 和 receipt。其 producer 是已授权的 Benchmark owner-command handler，既不需要也不生成 Worker Assignment。Worker 分支原有严格 RunRef 校验保持。

新 issuer/discriminant 需要真实迁移：Work issuer 二选一；proposal 的 Worker assignment 与 domain command 二选一；plan continuation 的 Worker WaitGroup 与 benchmark run 二选一。不要只把现有非空列改成可空却没有 CHECK/可信生产者。benchmark continuation 不调用 `TaskRuntime.finish/advanceWaits` 去生成虚假后继 Worker；所有步骤完成后唤醒领域取证/质量判定，Task 仍等真实 owner 验收。

新增不可变 `benchmark_action_steps` 关联，至少固定 `step_id UNIQUE`、`step_execution_id UNIQUE`、domain run ID、原冻结 preflight/coverage binding hash。为新批次记录采用的 domain revision/control，approve/commit/consume 均复核。关联由 Store 的 domain seam 写入，不能让 UI、runner 或 MCP 任意插入。

`host_step_id` 取稳定 domain stepId；occurrence 由宿主首次采用该步骤时冻结。相同步骤未变语义的新 RPC key、计划 revision 或合同更新，复用同一个 execution/Operation；已执行步骤不能用重新预演取得第二次执行。需要重跑时建立明确的新 domain step/occurrence，并让 owner 看到“再次执行”。已有旧 Operation 的步骤只能查证，不能转成新的 Action execution。

承诺事务必须同时：复核 domain queued/uncommitted + revision/control + quality；写唯一 `kind='action'` Operation/binding/Wait/outbox；写 action links/usage；以 CAS 将原 `benchmark_steps.operation_id` 指向该 Operation 并推进 domain 状态。任一步冲突整笔回滚。唯一约束须覆盖旧 `benchmark_run` 与新 `action` 对同 domain step 的竞争，不能只查当前 kind。

建议 Effects 注册的同步 port：

```ts
interface BenchmarkActionDomain {
  validateCommitIn(tx, frozen): void; // domain/run/control、质量、容量、当前对象事实
  linkCommittedIn(tx, frozen, operationId): void; // 同事务设置原 step 的唯一 op
  recordExitIn(tx, original, sealedReceipt): void; // 只写领域执行状态，不制造指标
  verifyPlanIn(tx, planId, evidenceRefs): void; // Coverage/NHC 等实际领域事实
}
```

`validateCommitIn` 必须在 commit 与 permit consume 均调用。尤其 `BenchmarkRevisions.dispatchControl` 的暂停/恢复会增加 **benchmark run 自己的 revision/control**，并非只看 Task control。暂停→恢复 ABA、新 profile/default/拓扑变化、证据 TTL 过期均使旧批准或发送失效。恢复后剩余动作须重新预演确认，仍复用既有 execution/原 Operation；不能用旧批准自动续发。

唯一职责：BenchmarkRunner 生产候选/取证调度；ActionRuntime 消费新 action；legacy OperationOutbox 只消费 benchmark_run。所有后台启动处明确 kind/domain 过滤。不得两个 timer 同时调用 Start。prepared/unknown 重启只 original-key lookup，不能重新 prepare→Start。新 Start 的全部异步工作之后，仍由同步最终 domain+Action guard→consume permit→raw send 紧邻执行。

## 4. 资源与证据的兼容边界

新 Action Plan 的 root reservation 持有整个采用范围，各 Operation usage 引用它；远端可信 EXITED 只结本 usage/Wait。旧直接 `holder_ref=operationId` 的 holds 继续由旧原键恢复路径结算，不转成新 root，也不同时申请第二套 hold。

`makeAdmission/nodesFor` 的 `unlockedPhysicalLeaves`、legacy preflight 的 hold/capacity 判定需要受控的 self-reservation discount：只扣除同 plan、同冻结 physical scope 的精确 hold IDs。不能忽略同 Task 的所有 hold。继续复用 `validateActionReservation` 的祖先/叶/alias 仲裁；queued→step2 之间 root 不释放。并发容量统计也须纳入 domain-linked action usage，不能只计 `benchmark_run`，不能把 root 与 usage 当两份运行量。

最低取证迁移包含以下三处，缺一都不能恢复 M7 的真质量正例：

- `result-evidence.ts:load`：legacy kind 继续旧路径；action 仅接受存在精确 domain step/execution/op 关联及冻结 preflight 的记录。不能把所有 action 当 benchmark。005 `benchmark_already_committed` 与 `benchmark_result_source_is_bound` 等 kind-specific guard 同步扩为这条精确关联。
- typed `BenchmarkEvidenceProvider`：按原 provider/revision/credential/key/job/route 查询结果分页，重用现有 `evidenceEvents` 校验和 original parser。direct pool 的 `originalLogs` 目前仅 stdio 可读可信 task dir；HTTP 没有原字节时保持 review_required。MCP wrapper 的 P3 lookup 仅退出查证，不等于已提供结果流/原件能力；必须额外核验并 pin 真实结果/原件 read 能力，未接入则明确缺证据。
- `assertQualityDependencies`：前序 Operation 已退出仍不足以推进后序；所有必需 cell 必须通过且当前。该检查进入最终 consume fence，保留“异步准备期间 TTL 刚过期→零新 wire”的测试。collect 的原 key/job、native result、原字节 hash/parser binding 与冲突回执检查保留。

Plan Verify 应使用 domain 当前必需 coverage/原件/NHC 的固定 checker；P3 的 `remote_exit` checker 不能作为 benchmark 质量 checker。所有执行退出但质量不足时 root 仍 held；owner 可在明确接任未完成责任的 handoff 通道收敛，不能把 `skipStep` 当必需覆盖通过。PodDelivery.accept/activate 继续独立复核；root 是否释放与交付激活次序应由该 typed domain checker 明确，不能在两个步骤之间放开资源。

第一批自动执行限定现有 typed adapter 能证明的 CPU/node 动作、≤16 叶、≤16 action steps。manual/group/card 等已存在的 profile cell 仍保留领域原件和必需基线；不支持的步骤明确 manual/unavailable，不能计入自动成功或悄悄丢弃。M7 的“组测缺失不能验收、显式 skip 仍不满足 required”须继续成立；不能因为暂不支持组测而删除这个负面保障。

## 5. 最小文件与迁移分工

| 负责人 | 最小修改面 | 交付门槛 |
| --- | --- | --- |
| Store | 新迁移 022；`action-authority.ts` 的 owner issuer/domain proposal/continuation、domain port、同事务 op link；必要独立 benchmark-domain helper；migration registry/restore 闭包 | 既有 021 Worker 路径不放宽；命令/采用/关联/批准/usage 必须进双向 restore protection，旧 archive 不能抹未结新义务 |
| Effects | `revisions.ts` 新 domain preview/adoption；`benchmark-runner.ts` 改候选 seam；`index.ts` 装配；`result-evidence.ts` 及 typed evidence provider；必要 preflight/capacity guard | 新写只走 ActionRuntime；旧 Operation/holds/outbox 恢复原样；原证据与 quality TTL 可复核 |
| UI/MCP | benchmark card prepare/apply＋owner RPC，明确 domain issuer/双确认/过期反馈；wrapper 原件 read 能力另核 | 原 native 卡片/入口复用；按钮真实授权而非后台把旧 receipt 转批准 |
| Bundle | `control-plane.mjs` 装配同一 OS owner 下的 TaskRuntime/ActionAuthority 及所需 facade；对接 Actions/targets/registry | daemon 唯一 consumer；UI 只能落批准命令；无需模型或虚假 Worker |
| Tests | `m7-full-flow.test.ts` 三项、`control-plane-execution.test.ts` 主场及新增 domain migration/authority tests | 保留真实 peer/效果/原件/恢复断言，不 skip、不 early-return、不 SQL 制造批准/成功 |

022 不回填旧历史授权或新 execution。新增表/列只记录后续真实 adoption。若为 issuer/continuation 的严格二选一重建现有 Action 表，先列出完整 FK graph，保留 rowid、原字节和全 catalog guards；不能直接 DROP parent 触发 CASCADE/SET NULL。必须非空 21→22 数据保全、故障回滚、旧/新 restore 双向义务测试。原 Operation parent 无需再次为 kind 改表。

## 6. 四个失败正例如何恢复

| 现有场景 | 合法 fixture/调用改造 | 保留的实际验收 |
| --- | --- | --- |
| M7 persisted discovery/lost ACK/original evidence/replacement | 通过新公开 owner command→预演→两阶段批准采用原 benchmark Task；打开真实 ActionRuntime；重开同 home 后恢复原 op | 实际 Start 一次、丢 ACK 不重发、同 key lookup、实际原件/指标/NHC、换件后覆盖失效与重新测量；mixed profile 的缺组测/skip 仍拒绝交付。hold 断言改为 usage 已结而 root 保留，质量 checker/显式 owner 收敛后才释放 |
| M7 runner evidence dependency | 两步 domain 链同 root；暂停/恢复使用实际公开 control，并重新批准未执行部分，复用原 stepExecution | 前序 exit 后缺一份原件仍不发后序；补回真实原件并越过调度退避后才允许第二次实际 Start；最终四个 cell 真实通过；重复 tick 无新增 Operation/效果 |
| M7 final-send TTL | 在新 typed adapter 的真实 async prepare 末尾推进测试时钟，接着实际 consume guard，不使用旧 raw beforeSend 替代 permit | TTL 失效零第二次 wire；承诺若已发生保留同 Operation/usage/root，重开仍只 original lookup，not_found 不释放；不得补造退出证明 |
| control-plane execution SIGKILL | seed 先完成真实受限 read 语义审核（现首先缺此项），再经新公开 owner domain 命令持久批准；daemon 装配实际 Authority/Runtime | 真实 discovery 与 bench 各 Start 一次；kill 后另一进程按原 provider/key 查证；实际 stream/original parser 落 coverage；root 在 Verify 前保持，正确 Verify/owner 通道后释放；不以历史 SQL 行冒充新批准 |

现有 M7 fixture 直接 `TaskControl.createTask + BenchmarkRevisions.admit` 只足以测试领域规划，不再拥有 Start 授权。新的正例必须显式生产合法 owner command，不能在 test helper 注入 mandate 行或伪造 RunRef。

## 7. 本批故障签收矩阵

| 触发 | 必须结果 |
| --- | --- |
| 相同 owner command 重放；不同 RPC key 重复采用同一步；合同/计划 revision 改变 | 原 receipt/execution/occurrence/op 不变；已有执行不重发，变更语义明确需新 step |
| commit 前冲突；commit 后 permit 丢失；raw send 后 ACK 丢失 | 分别为零 op/零 wire；原 op＋零 wire仍只查证；实际效果一次＋原 key 查证。每支包含新实例重开 |
| pause→resume ABA；binding/credential/schema 撤回；prepare 期间 TTL 失效 | 最终 send fence 拒绝新写；已承诺原件可按原 pin 有限查证；pin 不可证明则 unknown |
| 同物理 alias/父节点争用；第一步退出后竞争者抢占 | 与旧 benchmark holds 原子互斥；root 跨步骤持有，无资源空档；不把本 root 当别人的冲突 |
| 前序 exit 但缺原件/阈值失败/TTL 过期 | 后序不执行，root 不自动释放；执行完成不等于质量验收/健康/serving |
| 21 旧 queued/已有 inflight 升级；新未结 domain plan restore/旧档回退 | queued needs_action_adoption；旧 inflight 仅原 key；新命令/关联/usage 不能消失或复活旧 ownership/Operation |

以上合同已获主负责人审定。P3 拒绝旧裸 Start 的行为保持；实际实施采用明确 domain issuer/continuation 分支，不将历史批准升级为新 mandate。

## 8. 实施与定向验证记录

生产实现位于 `benchmark-domain.ts`、`revisions.ts`、`preflight.ts`、`benchmark-runner.ts` 和 `index.ts`：

- Store 的 `registerBenchmarkDomain` 注册真实同步 port；公开 `previewBenchmarkWork/approveBenchmarkWork` 使用真实 owner typed-command/Input issuer，schema 22 的 proposal/plan 不需要虚构 Worker Assignment/WaitGroup。
- 预演事务仅 materialize 真实 Run/Step，零 Operation/hold/permit；相同方案复用 Run/Step。`benchmark_action_adoptions` 让旧 runner 排除已采用步骤的 dispatch 和 Task 状态推进，仍负责实际取证。新 Start 唯一交给 ActionRuntime。
- 同事务把唯一 `kind='action'` Operation 关联到原 benchmark step。commit 与最终 consume 都复核 domain Task/Run/Step revision/control、物理事实、容量和质量 TTL；精确 root hold IDs 可扣除自身预约，不能忽略同 Task 的其他锁。已执行步骤不能编辑或重跑；未承诺步骤修改只刷新当前批准/plan payload，保留同一 execution/occurrence。
- CPU/node 独立测量允许相同精确 endpoints 的 canonical 顺序差异，同时核对全部其他 business args。Operation 的实际 wire hash 保持原值；coverage 的业务参数 digest 单独验证，不能拿包含 host key/sync 的 wire hash 冒充质量参数。
- `result-evidence.ts` 和 `coverage-history.ts` 对 action 都要求精确 step/execution/op/run、冻结 preflight、原 provider/key、inner/wire hash 关联；实际 readOriginal 保留 UTF8 原字节及 SHA，历史比较仍核完整可比维度。`Incidents` 对新 action 使用真实 usage/settlement/root release 证据关联换件前作业。
- 本 domain 的 root Verify 核实际原件/阈值/当前必需 coverage。它不声明设备健康或 serving：PodDelivery 的交付/NHC/激活仍为独立 gate。指标不足时保留 root；显式 owner handoff 只接任未完成责任。

正式 progressive wrapper 通过最小显式配置接入：

```json
{
  "benchmark": {
    "clusmcp": {"connectionId": "<已保存的连接ID>", "revision": 1},
    "limits": {"revision": 1, "maxNodes": 1, "maxDevices": 0, "maxConcurrentOperations": 1, "maxParallelism": 1}
  }
}
```

该配置固定 native `bench_run`，providerId=`mcp:<connectionId>`，复用 Gateway 的 progressive metadata/child+wrapper/schema/server/credential pins、typed Start/private permit、原键 Lookup 和有限结果分页。它不把旧 `mcp_directory` 的动态模板当 wrapper，不改旧 Operation 身份。direct stdio/HTTP 也保留正式 Action 门禁。

`previewConfiguredBenchmarkAction(action)` 从真实执行端产生 definition/digest；`reviewConfiguredBenchmarkAction` 要求该 digest。已成功但丢回执时，先精确读取原 immutable Binding review receipt，不受之后的安装/Schema 变化遮盖；异 action/异参同 key 拒绝。没有回执才重新握手审核，UI 不提交自造 provider/hash/Schema。

原件能力必须准确区分：正式 `task_stream` 结果分页可接入；`task_artifacts` 的 node_log **lines projection 丢失 EOF/尾空行，不能拼成声称原文件字节的 Buffer/SHA**。未得到可信完整字节合同前，wrapper 原件 Map 保持空，质量仍为 unavailable/review_required，capability 不升为 verified。不是宣称提供方没有 artifacts 能力，也不以 live telemetry 的 chunk 替换终态原件。

| 定向场 | 当前已执行结果与范围 |
| --- | --- |
| `m7-full-flow.test.ts` | 3/3 通过：丢 ACK+新实例原键恢复+实际 stdio 原件/NHC/换件交付；缺原件阻止后继；最终 TTL fence 零新 wire，重开仍不重发。缺组测/skip 仍拒交付，root 退出后保留，质量/owner 收敛后释放 |
| `benchmark-domain-engine.test.ts` | 5/5 通过：预演重复及 legacy producer 排除、真实两步 A→B→A 未承诺修改、原件读取/定量比较、阈值失败与 handoff、配置审核丢回执；另有 configured clusmcp wrapper 的实际本地子进程/Start/原键 Lookup/summary 分页及 HPL 原生指标读取（Rmax=0.005961 TFLOPS），originalSha=null 时明确 review_required/root held |
| `m7-coverage/m7-incidents/m7-profiles-revisions/g4-bench-host` 与上两文件合跑 | 6 文件 45/45 通过，保留原领域回归 |
| `control-plane-execution.test.ts` | 已改真实受限 read review 和 typed 双确认，seed 阶段零 Operation；跨进程 SIGKILL/重启/取证/root保留/owner Verify 代码已接好，需主负责人构建新 bundle 后执行，不以旧 dist 的启动成功签收新消费者 |
| 既有 provider/恢复兼容 | `g4-pool/g4-bench-native/assistant-action-engine/assistant-action-migration` 4 文件 30/30 通过；没有恢复旧裸 Start，已有 key/lookup/proof 回归保留 |
| 静态检查 | 当前全仓 Node24 `tsc --noEmit -p tsconfig.json` exit 0；本项文件 `git diff --check` exit 0；本 agent 没有构建 dist |

测试 `tests/fixtures/benchmark-domain-owner.ts` 明确模拟公开 API 上的真实 owner typed 命令；它不宣称模拟浏览器点击，不直接 SQL 生成 mandate/成功。所有上述 native/stdio/HTTP 验收均是隔离本地协议夹具，不能称为 205 现场设备、性能负载或生产能力验收。

## 8. schema22 实际交付 ABI

`ActionAuthority.registerBenchmarkDomain` 注册 code-owned 同步 `BenchmarkActionDomainPort`。所有 `In` 回调只使用传入的 Sql；不嵌套事务、不做网络。`materializeIn` 接收完整 owner request 和宿主 commandId，返回真实 run/step、当前领域版本、完整 command/profile/targets、自动步骤和明确 unsupported steps；`validateApprovalIn`、`validateCommitIn`、`committedIn`、`observedIn`、`verifyPlanIn` 分别承担待批准领域核验、承诺/末发送质量核验、原 step CAS、可信退出状态归档及真实质量验证。可选 `verificationIn` 仅给 UI 提供当前可信质量证据引用，不能签发批准。

Owner API：

- `prepareBenchmarkDraft({sessionId,expectedBindingRevision,requestKey,name,targetRef,profileId?,version?})` 调用注册的 `BenchmarkDraftFactory`，在一个事务内创建真实待审 Task/draft 和 `action_owner_receipts(kind='benchmark_draft')`。完整原参数先做规范 hash；相同 key 先读原解析结果，默认 profile 变化或 provider 离线不会重解析。`benchmarkDraftReceipt` 接收完整原 request，保留异参冲突检查。此阶段没有 Work、Operation、hold 或私有 Permit。
- `previewBenchmarkWork(BenchmarkWorkRequest)` 在一个事务中 materialize **仅待批准**的真实领域 Run/Step、owner issuer、WorkMandate、domain proposal、正式计划版本与 Action 预演。请求 issuer 严格区分 `{kind:'typed_command'}` 与真实 Input/quote/span。结构命令正文由 trusted port 生成；不接 client principal/hash/command ID。返回 `domainPreviewId/domainDigest`、整组 ActionPreview、unsupportedSteps 和 materialize 后精确 owner/domain CAS。失败整图回滚；旧 runner 以 `benchmark_action_adoptions` marker 排除 legacy 派发与状态推进。
- `approveBenchmarkWork` 精确绑定 domainPreviewId/digest、全部 actionRefs、owner CAS 和两阶段确认；UI 不需本地 Action consumer。真实 domain 核验在批准事务中执行。approve 仅恢复领域 Task 为 active/queued；唯一 daemon 才能 `commitApproved` 和消费私有 Permit。
- `benchmarkWorkView` 返回 `{preview,snapshot,review,current}`，保留完整 profile/manual cells 和当前有效性；`benchmarkWorkReceipt` 供丢回执重放。typed WorkMandate 的 ownerInputId/quote/span 为 null、ownerCommandId 为真实结构命令，不冒充自然原文。

22 将 Work issuer、proposal producer、plan continuation、projection origin 分别改为严格二选一。Work 是 input 或 command；proposal 是 Worker Assignment 或 domain command；plan 是 Worker WaitGroup 或真实 benchmark Run；projection 是 Input 或 owner command。原 Worker 入口的 RunRef/Assignment 校验保留。重建采用 FK ON、静态 defer、原名重建和显式 rowid/原列回填；全部历史表数据、catalog guards 和非空关联保持，零 mandate/command 回填。

`benchmark_action_steps` 保存原 step 到唯一 StepExecution 的关联及首次 adoption preflight。未承诺的同 step 修订保留 execution/occurrence；origin body 仅供审计。**实际 frozen args、ActionRef、domainPreflight、质量版本以及根预约目标全部来自当前不可变 plan-version / approval execution payload**。旧批准因 plan/control/domain 代际失效，A→B→A 也不会复活。已承诺步骤不得修改语义；需要明确新 step 的 retest，本批未提供自动 retest producer。已有 root 时扩大物理集合仍明确拒绝，不能静默扩锁。

承诺 Operation 的 `step_id` 是原 benchmark stepId；`action_operation_links` 仍以 StepExecution 连接。trusted port 在同事务 CAS 原 step.operation_id，Store 再核对精确链接。SQLite guard 跨 `benchmark_run/action` 阻止同 step 第二 Operation，并禁止迁移已承诺 Operation 的 task/step 身份。005 result source guard 仅为精确 domain step/execution/op 联接开放 action，旧 kind 路径保留。每个新承诺必须具有与 Frozen target 数量相等且非零的 usage。

Restore 纳入 draft 原请求回执与 Task/draft、typed commands、domain preview/adoption/step links、原领域 Run/Step/profile/cells/results/sources，以及 Action/Operation/Wait/usage/hold 的双向闭包。精确 prepared domain 归档可恢复但进入新 generation quarantine；旧归档不能抹掉新 draft、授权或发生身份。未核验的 wrapper 原字节/质量、manual/group 自动写、旧 Operation 重发、自动 retest/代签均不据此获得能力。
