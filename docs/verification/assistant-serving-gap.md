# P4 发现、交付与实际 serving 差距审计

日期：2026-12-11。§1–5 记录 schema22 的修复前审计基线，§6 给出最小实施合同，§8 记录随后由主负责人明确移交的防伪成功修复。审计没有构建、模型调用、远端连接或硬件作业。私有 205 连接指南仅用于核对是否声明服务准入能力，未读取密码文件；本文不复制私有连接、凭据或部署细节。

## 1. 结论

**新 benchmark Start 已移交唯一 ActionRuntime；发现仍由原 DiscoveryService 的持久 lease/定时器推进；POD accept/activate 仍由原 PodDelivery 直接处理。单节点交付和实际服务准入尚未实现。**

`PodDelivery.activate` 确实会重新取得独立 NHC，并重核接受依据、成员、TTL、恢复代际和物理占用。其成功分支随后直接把资产台账改为 `in_service`、把 `pod_deliveries.stage` 改为 `activated`；中间没有调度准入、挂流量、业务探针或稳定窗口。现有成功只能证明“覆盖证据满足且独立健康复检通过，台账已更新”，不能证明实际服务上线。设计 B06 要求的逐成员 `applied/observed/verified/unknown` 目前无持久模型和验证器。

因此 P4 不能因 schema22 benchmark 回归、POD accept 或现有 NHC activation 测试通过而标为完整完成。`health=healthy`、`lifecycle=in_service`、`stage=activated` 三项当前事实均不能补足缺失的 serving 证据。

## 2. 路径、公开入口与唯一执行权

| 流程 | 当前公开入口与实际调用 | 数据/执行证据 | 是否已经唯一 Action |
| --- | --- | --- | --- |
| 发现计划与立即扫描 | `cluskit.ledger/saveDiscoveryPlan`、`saveDiscoveryToolPlan`、`scanNow` → `DiscoveryService` | `discovery_plans`、`discovery_occurrences`、`discovery_scan_leases`，保存原 provider/revision/key/job 与 submitted/settled 状态 | **否。** 原 lease producer；UI 角色只落盘，daemon/embedded 执行。已有最终 CAS 和只读语义审核，不能说它是无约束裸调用 |
| 发现定时推进与恢复 | `Ledger` 插件或真实 daemon 启动 `discovery.start()` → `tick/dispatch/reconcilePending` → Gateway 发现专用路径 | 同 plan+时点防重、提交前 CAS；提交不明只按原 lease 查证。没有发现到 `action_step_executions/action_operation_links` 的关联 | **否。** 仍由原专用循环推进；未接 ActionOccurrence/mandate/private Permit |
| 候选纳管、拓扑、一般生命周期 | `cluskit.ledger/admitDiscoveryBatch`、`commitTopologyEdit`、`applyLifecycle`，或原生发现卡 | identity/topology/lifecycle 本地事务与回执。`Lifecycle.apply` 明确拒绝直接进入 `pending_delivery/in_service` | 本地领域决定，不应伪称设备 Action；现有 owner/CAS 仍须保留 |
| 新 benchmark 执行 | `cluskit.ui/prepareBenchmarkDraft` → `previewBenchmarkWork` → `approveBenchmarkWork` → daemon ActionRuntime | `benchmark_action_adoptions/steps` 把真实 Run/Step 与唯一 StepExecution/Operation 同事务关联；新 Operation 为 `kind='action'` | **是。** 新 Start 只消费 Action 私有 Permit。原 BenchmarkRunner 排除已采用步骤的 legacy dispatch/状态推进，仍负责取证 |
| 旧 benchmark 入队/在途 | `cluskit.bench/admit` 仍可建旧领域规划；旧 engine 对新 Start 返回 `needs_action_adoption` | `CluskitPool.requiresActionPermit=true`；旧已存在 Operation 继续原 key 取证，不获新 Start 权 | 新旧边界已保留，旧 receipt 不会升级成 Action 批准 |
| POD accept | `cluskit.pod/accept`，或 `cluskit.ui/actCard` 的 `cluskit.pod.delivery_gate/accept_only` → `PodDelivery.accept` | 检查精确 benchmark scope、双覆盖、原件/TTL、成员快照、无占用；写 acceptance basis/action receipt；台账进入 `pending_delivery` | **否。** 原领域签署事务，不创建 Action Plan/Operation。签署本身是 owner 决定，不应制造一次设备 Start |
| POD activate | `cluskit.pod/activate`，或同原生卡 `activate_in_service` → `PodDelivery.activate` | 直接调用 NhcService；NHC 后事务重核，再写 `in_service/activated`。只有内存 `#active` 防并发，不是持久 serving 执行合同 | **否。** 现有 activation producer，没有 serving Action/逐成员效果账本 |
| 单节点 accept/activate | 无 `cluskit.node` delivery RPC；`cluskit.pod` 要求 `podRef` | `PodDelivery.snapshot` 的 root 查询限定 `kind='pod'`；单节点 NHC 虽已支持，交付 handler 未支持 | **缺失。** 不能建立空 POD 或临时 POD 冒充单节点 DeliveryPlan |

代码定位：

- [Ledger 的公开 owner RPC 与插件启动](../../packages/plugin-cluster-ledger/src/index.ts#L29)，[发现 claim/dispatch](../../packages/plugin-cluster-ledger/src/discovery.ts#L162)，[daemon queued 消费与旧扫描查证](../../packages/plugin-cluster-ledger/src/discovery.ts#L430)。
- [Gateway 专用 discovery/NHC 路径](../../packages/plugin-ops-mcp/src/gateway.ts#L661)。发现要求已审核的 `read` 语义、固定 Schema/身份、最终 lease CAS；不能把只读审核等同于设备写批准。
- [CluskitOps 的同一 Authority/ActionRuntime 装配](../../packages/plugin-cluskit-ops/src/index.ts#L124)，[legacy Start 门禁](../../packages/plugin-cluskit-ops/src/operations.ts#L70)，[新 benchmark domain port](../../packages/plugin-cluskit-ops/src/benchmark-domain.ts#L37)。
- [POD 公开 RPC](../../packages/plugin-cluskit-ops/src/qualification-remote.ts#L55)，[accept/activate 实现](../../packages/plugin-cluskit-ops/src/pod-delivery.ts#L69)，[原生卡分发](../../packages/plugin-ops-ui/src/cards-domains.ts#L308)。

这里的“唯一 Action”指从批准、业务 occurrence、承诺到最后发送都属于已有 ActionRuntime；不因同一进程持有 OS owner、使用原键或做过一次审核，就把旧 producer 记作已迁移。

## 3. 当前 activate 成功分支实际证明了什么

`pod-delivery.ts:97–143` 的顺序为：

1. 先查 immutable `pod_delivery_actions`，相同请求重放返回原 receipt；检查内存中的同 POD in-flight。
2. 事务核当前 accepted revision、acceptance basis、generation、成员 digest、coverage digest/TTL，以及无 physical hold。
3. 异步 `nhc.run`，固定本次 query key 和 `notBefore`。
4. 事务再次核 acceptance revision、成员/coverage/TTL/holds；`verifyNhcEvidence` 核本次原 NHC、健康结果、时点、scope 和来源。
5. **直接** `setLifecycle(...,'in_service')`，随后 `stage='activated'`，保存 activate receipt。

第 4 到第 5 步之间没有任何外部服务适配器。`setLifecycle` 只更新 `ops_assets`、`asset_transitions`、`asset_lifecycle_receipts`，其“完成独立复检并上线”reason 是本地文字，不是服务准入回执。

已实现的 NHC 是真实独立健康证据路径，而非模型自报；但 [verifyNhcEvidence](../../packages/plugin-cluskit-ops/src/nhc.ts#L87) 不读取调度器成员状态、入口流量、业务探针或稳定窗口。通用 [verifyNativeExecution](../../packages/plugin-cluskit-ops/src/action-verification.ts#L4) 也明确只证明远端执行退出，不能充当 serving checker。

UI 还会放大这项语义差距：原生卡按钮显示“确认上线”，Dock 确认框显示“确认整组上线/确认复检并上线”，`activated` 映射为“在役”。相关位置是 [biz-cards](../../packages/plugin-ops-ui/client/biz-cards.tsx#L29)、[Dock 交付操作](../../packages/plugin-ops-ui/client/dock-pages.tsx#L347)。应继续复用这些 Harness 原生组件，修正状态和文案；无需新画一套页面。

## 4. schema22 的数据库核查

本审计用当前 `openStore` 创建临时空 home，再通过独立 `DatabaseSync({readOnly:true})` 读取实际数据库 catalog；随后关闭并删除临时 home。结果是 migration 最大版本 **22**。首次尝试经 Store `readTx` 执行 `PRAGMA table_info` 被其 authorizer 拒绝；没有调整或绕开产品运行时授权，后续只对该临时库使用独立只读审计连接。

实际结构为：

- `ops_assets`：`object_ref/kind/display_name/physical_key/lifecycle_state/health_state/health_sampled_at/source_mode/revision/created_at/updated_at`。**没有 serving_state 或服务观测来源字段。**
- `pod_deliveries`：`delivery_id/pod_ref/task_id/stage/acceptance_evidence_ttl_ms/nhc_evidence_id/member_snapshot_sha256/accepted_at/activated_at/revision`。stage 仍是 `debugging/accepted/activated/review_required`。
- 领域表存在 `pod_acceptance_bases`、`pod_delivery_actions`、`pod_delivery_invalidations` 和 `nhc_checks/nhc_evidences/nhc_evidence_bindings`；没有 `delivery_plans`、逐成员 serving 执行/观测表或 traffic 表。
- `ops_operations.kind` 允许 `discovery_scan/benchmark_run/pod_ticket/nhc_recheck/publication/action`。允许一个 kind 不代表已注册对应 producer；当前 POD activation 没有插入这些 Operation 的代码。
- schema22 `action_plans` 的 continuation 仍严格二选一：真实 `primary_group_id` 或真实 `benchmark_run_id`；`FrozenAction.domain` 当前只有 `BenchmarkActionRef`，`ActionTransportKind` 只有 `cluskit2_benchmark/manual_sync_mcp`。**不能把 POD/单节点交付塞进 benchmark_run_id，或虚构 Worker WaitGroup 来复用批准。**

静态来源：[资产/交付原表](../../packages/plugin-ops-store/migrations/001_init.sql#L347)、[NHC 与签署回执](../../packages/plugin-ops-store/migrations/005_benchmark_delivery.sql#L113)、[schema22 严格 continuation](../../packages/plugin-ops-store/migrations/022_benchmark_action_domain.sql#L58)、[Action 类型和 domain port](../../packages/plugin-ops-store/src/action-authority.ts#L10)。

## 5. 已知现场能力与准确的缺失接口

私有 205 指南声明连接、安装、基准验证和归档取证方式，**没有声明调度器/业务服务准入、挂流量、排空、业务探针或稳定窗口接口**。这只说明本次已有现场资料未提供合同，不能据此断言 Cluskit 或现场不存在这些能力。

保存的正式 205 metadata 证据中，resident write wrapper 的说明举过 `clusops_offline` 等工具名称；这种目录提示没有证明它具备期望的服务语义、逐成员回执、原键查证、补偿或独立探针。本审计未联网刷新 Schema，也未检查或调用这些工具；不能把名称当已准入流量能力。

实际接入前缺少下列**已审核且固定到 provider/version/credential/schema 的合同**：

| 能力 | 必须提供的事实 | 当前本仓状态 |
| --- | --- | --- |
| 服务计划与目标映射 | 服务/调度域标识、明确 node physical scope、配置版本、准入目标和 allowed compensation | 无 typed ServingPlan/绑定入口，不能由模型临时选 endpoint 或命令 |
| 逐成员准入 Start | 原 request key、唯一外部 job、成员级 applied/拒绝/不明，以及确定未发送的判定 | 无 serving typed adapter/Action domain |
| 原作业 Lookup | 同 provider/pin/key/job 查询全部成员；丢 ACK/重启不换键重发 | 通用 Action 基础已存在，但没有 serving 原件 parser/checker |
| 独立 observed read | 调度器/流量系统重读对象与实际准入状态，含采样时点和原件 digest | 无接入；NHC 不能替代 |
| 业务验证与稳定窗口 | 已批准的探针、对象/版本对应、窗口长度/连续性及可信原始结果 | 无接入；benchmark Rmax 与健康均不能替代 |
| drain/摘流量补偿 | 原补偿授权范围、独立 Operation、原键查询、逐成员实际效果和退出/验证 | 无 serving 补偿 handler，不允许临时 shell 拼接 |

## 6. 最小生产修复合同

### 6.1 先阻止错误的端到端成功

这是本轮可独立落地的最小行为修复，不依赖猜测现场接口。经主负责人选择，沿用原 NHC 和最终重核顺序，以明确错误保留 accepted，不在此批增加接口或 Schema：

1. 保留 `accept` 的当前签署和 `pending_delivery`，明确它是“资产台账交付验收”；无服务适配器时 UI 继续展示实际服务 `unknown`。
2. 保留本次独立 NHC 以及随后 generation/acceptance/coverage/成员/TTL/hold 的最终事务重核。全部通过后，由于尚无实际 serving adapter，抛稳定错误码 `delivery_serving_adapter_unavailable`；保持 delivery `accepted`、台账 `pending_delivery`，不写 `in_service/activated`、不保存新的 activation 成功 receipt。NHC 失败和等待期间漂移仍按原 gate 拒绝，不能被提前统一报错遮盖。
3. 原历史请求 receipt 按原键原样返回，不重跑 NHC/Start。历史 `activated` receipt 保留为历史台账事实；投影必须明确实际服务未核验，不追溯伪造 verified、不重发准入。新失败请求没有成功 receipt；其重试仍受原 NHC/依据时效校验，不能获得新的准入权。
4. 修改原卡/Dock 的投影与文案，仍用现有 Harness 卡片、Tag、Disclosure、ConfirmAction；显示“台账验收”“实际服务待核验”和缺失能力，不新增另一套 UI。

这只能修正失败闭合与报告真实性，**不能作为完整 serving 实现验收**。缺少服务接口是能力接入缺口，不能降格成“仅验收台账即可完成 B06”。

### 6.2 统一单节点/POD 的最小 DeliveryPlan

沿用现有 PodDelivery 的 coverage/NHC/签署逻辑，新增窄的共享 DeliveryPlan，而非复制另一套引擎：

- `scopeKind:'node'|'pod'`，固定 `targetRef/member_snapshot/physical_keys`、Task/Contract/控制版本、generation、coverage basis/TTL、配置/身份依据和明确 ServingPlan 引用。node 精确为一个真实物理节点及其设备；pod 展开真实全部成员。复用现有 topology/identity checker。
- `accept` 仍是 owner 的版本化本地签署；它冻结 DeliveryPlan 和接受依据，不授予任意写权。旧 `cluskit.pod/accept` 可作为 POD facade，新增 node 入口或统一 delivery RPC，参数不能接受 caller 自造健康/verified/provider hash。
- activate 只提交真实 owner typed-command、冻结完整 preview 并双确认。Store continuation 以新的真实 DeliveryPlan FK 分支扩展严格互斥，保留 Worker/benchmark 的现有语义和迁移数据；不借用 benchmark Run 或伪 Session/Assignment。
- 复用已有 ActionOccurrence、Operation/Wait/outbox、物理 reservation/usage、private Permit 和最终发送 fence。每成员每次明确准入步骤关联唯一 StepExecution/Operation；换 RPC key 或重开界面都不能重发成功成员。
- 交付维护 reservation 在准入开始前取得，贯穿准入、独立验证、稳定窗及必要补偿。已有 benchmark root 可通过明确领域 handoff 交接，或在 benchmark Verify 后为 delivery 原子取得新预约；不得通过“忽略同 Task 所有 hold”绕过仲裁。accept/NHC 的无占用检查只允许扣除本 DeliveryPlan 精确 reservation IDs。
- 最小 public owner seam 可为 `prepareDelivery/previewDeliveryActivation/approveDeliveryActivation/deliveryStatus`；实际命名由现有服务注册风格确定。Worker 只能提案，UI 只落命令，唯一 daemon consumer 执行。

### 6.3 唯一执行器与逐成员事实

首个服务 adapter 只在现场合同明确后注册。至少提供 Start、原键 Lookup、独立 observed read、typed verify 和明确补偿能力。所有异步握手/准备完成后，紧邻发送再核 owner mandate、Task/plan/control/generation、精确目标、NHC 时点/TTL、coverage/配置资格和当前 reservation；NHC 等待期间换件或成员变化必须零新 wire、review_required。

最小持久增量是：一个真实 DeliveryPlan 与不可变版本/成员快照；按成员关联现有 Action StepExecution/Operation 的 serving action 记录；带 provider/job/key、来源、时点、digest 的 observation/verification 记录。不要再建一套 Operation 或物理锁。`applied`、`observed`、`verified` 分别保存独立事实和证据引用；`unknown` 及失败原因单列，不能压成 POD 布尔值，也不让后一次未知覆盖已有真实 serving 观测。

只有所有原计划必需成员准入效果已 applied、独立观测一致、业务验证与完整稳定窗口通过，并在最终事务核当前资格，才允许投影 `serving`、更新该范围的 `in_service` 和完成 activation。部分成功保持成员真实状态，整组 review_required；部分交付须新明确 scope，不能缩分母。

丢回执、进程重启或外部成功后本地投影写失败，一律查原 job/key，补记投影；不重复挂流量。原准入 unknown 先查证，不创建替代 Start。探针/稳定窗失败若有适用补偿授权，创建新 drain Operation；补偿失败/未知或无授权则保留真实服务观测、reservation 和未结责任，要求明确人工接任，不能靠改 `maintenance` 隐藏仍有流量。

### 6.4 发现迁移保持为独立的小项

发现是已审核只读动作，不能为“统一”而将其升级为设备写能力。最低迁移是把新立即扫描/已发布周期时点注册为运行时的真实 discovery producer：原 plan+revision+时点/owner command 为不可伪造业务 occurrence，明确 read scope/语义/原键合同，再交唯一运行时消费。沿用现有候选/拓扑/身份入库与 read checker，不能另开一个并行扫描循环。

若采用 ActionRuntime，需要与真实 discovery occurrence 建唯一 StepExecution/Operation 联接，并为 continuation 增加真实窄分支；不可制造 benchmark Run、Worker Assignment 或重复原 lease 的外部任务。新 occurrence 在同事务标记采用，旧 DiscoveryService 不再 dispatch 这类行；旧已提交/不明 lease 原样查证，不回填 mandate、不重发。没有经过授权的周期范围不能自动签发新写批准。此迁移的完成证据应分别写“统一 read 推进”和“设备写 Action”，不混算。

### 6.5 正式205新增metadata核实（2026-12-11）

正式`/opt/cluskit/bin/clusmcp`实际版本已为`0.1.1-acceptance-27.20261211+workspacef621a44829d0`。通过既有私有ssh205 wrapper的stdio，完成两次限量search/schema检查；两个连接均关闭，合计10次metadata tools/call，零业务tool调用、Job、模型或硬件负载。直接ssh_stdio初次在202返回ECONNRESET、零metadata，其失败原件保留；不能把失败连接当作现场业务能力不可用。

[上下线Schema](evidence/assistant-p5-20261211/formal205-business-capabilities.json)和[部署/状态Schema](evidence/assistant-p5-20261211/formal205-deployment-serving-schema.json)的全部返回正文长度/SHA已由root独立重算。它们更新了第5节“尚未检查”的历史状态，但没有完成任何binding审核或效果验收。

| 已核实工具 | 精确Schema事实 | 接入仍须证明的边界 |
| --- | --- | --- |
| `install` | destructive；明确package_file/variant/prefix/no_system_integration、异步task_id、idempotency_key | 制品原件/摘要与旧版本、逐节点applied/observed、canary和补偿；禁止仅凭路径或COMPLETE报告部署成功 |
| `check` | 连接性/节点基本事实；异步或sync | 不证明安装版本/服务准入/业务健康 |
| `check_node` | baseline；另有ub/update_baseline/config_sync等写回/依赖分发选项 | 只读用途必须可信固定关闭写选项；不能只信readOnlyHint，baseline原件和版本须固定审核 |
| `clusops_offline` | drain Slurm节点或隔离GRES；destructive；原幂等键与异步任务 | 目标scheduler映射、排空观测/在途作业及原job查证，不能以命令完成代替排空 |
| `clusops_online` | 恢复Slurm节点或GRES；destructive；原幂等键与异步任务 | 实际逐成员准入与原job查证、独立状态重读、业务探针/稳定窗，不能只将NHC映射成上线 |
| `clusops_state` | 独立读取Slurm node状态；nodes/hostfile可省略从而查询全体 | 接入时必须固定精确成员而非省略范围；尚未核原始结果parser、状态语义/新鲜度及身份映射 |
| `check_fw`、`clusops_fault_check` | 已取得本版本输入Schema | 尚未接入可信检查器；不据名字授予资格或修复权限 |

后续可基于这些真实接口实现首个Slurm适配器，仍需固定provider/schema/credential、真实来源回执、独立验证及稳定窗。当前`delivery_serving_adapter_unavailable`/`incident_serving_adapter_unavailable`门禁继续生效。

## 7. 必须调整与新增的定向验收

2026-12-11补充：故障关单原路径同样存在“healthy NHC → 原in_service”的错误推断，已增加`incident_serving_adapter_unavailable`门禁。原在线节点保持maintenance和未闭Incident，不提前写closed/in_service；重复原键或新键不能绕过，NHC原证据保留。原非在线对象或换件后的pending_review签收保持可用，仍要求原独立复检与身份守卫。`m7-incidents`、`m7-full-flow`、`health-episodes`定向24项通过；原请求回放及异参冲突检查保留在合法pending_review签收用例。实际serving adapter尚未接通，这项修正没有完成故障业务恢复。

| 测试面 | 既有文件 | 必须保留或增加的断言 |
| --- | --- | --- |
| NHC/POD 原 gate | `tests/m7-delivery-nhc.test.ts` | 保留独立来源、时点、成员、TTL、负 NHC、并发漂移和原请求重放；原“健康→in_service”正例改为无 adapter 时 review_required，再增加真实协议 fixture 的 serving 正例，不能删掉 gate |
| 原全流程 | `tests/m7-full-flow.test.ts` | 保留发现、丢 ACK/原键、真实原件、换件失效；最后 activation 成功必须增加 serving 效果/独立验证证据，不能继续只看 healthy NHC |
| 公共 RPC/身份 | `tests/m7-host.test.ts`、`tests/g3-ledger-host.test.ts`、`tests/assistant-benchmark-host.test.ts` | owner/Worker 能力隔离、禁止伪 provider/health/verified，node 与 pod 参数及 scope 不混淆；旧 RPC 不成为裸 Start 旁路 |
| 原生卡/Dock | `tests/m10-card-domains.test.ts`、`tests/m10-card-lifetime.test.ts`、`tests/m10-dock-data.test.ts` | 能力缺失/实际unknown显示准确；旧 activated receipt 不获新授权，过期 preview/CAS 拒绝；继续用原生组件 |
| 浏览器 | `tests/e2e/assistant-benchmark-domain.spec.ts`，后续独立 serving spec | 当前 spec 只签署 accepted，不能改称实际上线；新增 node/POD 的原生 preview→双确认→逐成员观察→稳定窗→完成，并留截图与原始RPC/效果证据 |
| 统一 Action/占用 | 现有 Action engine/authority、`tests/assistant-benchmark-action-authority.test.ts`、`tests/benchmark-domain-engine.test.ts` 的相同机制 | serving 步骤独占单次 Start，成功成员不重发；部分准入、probe失败、补偿拒绝/未知均保留正确预约和成员事实；远端 EXITED 不自动证明 serving |
| 发现唯一消费 | `tests/g3-discovery.test.ts`、`tests/control-plane-execution.test.ts`、`tests/control-plane-ownership.test.ts` | UI零wire；新 adopted occurrence 原循环零dispatch；SIGKILL后原键只读查证；老 lease 不获新执行权；双循环争抢仍一次实际扫描 |
| 新迁移/恢复 | `tests/m2-store.test.ts`、`tests/m4-schema.test.ts`、`tests/m7-migration.test.ts` 及 Action restore 测试 | 非空schema22保全、严格FK分支、部分applied/unknown和reservation双向归档闭包；旧档不能抹新服务义务，历史activated不能反向制造verified |

最少故障矩阵还必须覆盖：NHC成功但准入全部失败；两成员一成功一未知；准入成功但probe失败；稳定窗口重启恢复；外部已成功而本地写失败；原键not_found且不能证明未执行；补偿无授权/失败/未知；NHC后TTL/身份/成员变化；单节点scope与POD缺成员。每项检查 Operation/外部Start计数、原件、成员状态、预约及整体交付结论。

## 8. 本审计交付边界

本文件已给出修复前源码/公开RPC/实际schema22 catalog 的定位与最小修复合同。现有跨进程分片 2 文件 3 测试通过，只证明 benchmark Action consumer、唯一owner、原键恢复与质量释放；不是 serving 验收。

随后主负责人正式移交 `pod-delivery.ts`、`m7-delivery-nhc.test.ts`、`m7-full-flow.test.ts` 的最小修复。本次只删除最终健康校验后的 `in_service/activated` 成功写入，改为 `delivery_serving_adapter_unavailable`；未加入假 adapter、新服务 API 或新 Schema。两测试文件原成功场改为“独立 NHC 健康，但仍 accepted/pending_delivery”，保留缺覆盖、占用、NHC 负例、TTL、等待期间换件/配置漂移、原键取证。另加历史 activated receipt 原样重放且零新增 NHC 的兼容测试，明确它是历史投影夹具，不是当前服务能力证据。

首次定向运行 2 文件 27 项中 26 通过、1 失败，原因是新增测试把真实列 `kind` 写成 `action_kind`；已修正该断言。`m7-full-flow.test.ts` 的 3 项首跑全部通过且之后未修改；修正后重跑 `m7-delivery-nhc.test.ts` 为 24/24 通过（5.01 秒）。合计 27 个不同测试当前均已通过，不把两次重叠执行相加。上述四文件 `git diff --check` 通过；本 agent 没有构建。永久日志位于 `docs/verification/evidence/assistant-p4-20261211/serving-guard/`，首轮失败原样保留。

接下来按 6.2–6.3 接入被明确审核的实际服务能力；现场接口尚未声明时保留 accepted/实际服务 unknown 与明确的能力错误，并如实列为 P4 未完成项。未来服务计划可能进入 review_required，不能把它与本批没有新增的持久状态混称。发现 read producer 的迁移按 6.4 单独验收。本合同不扩展到 P5 的配置、部署或受控修复工作。

## 2026-12-11 20:12（UTC+8）只读复核

205 安装版本仍为 `0.1.1-acceptance-27.20261211+workspacef621a44829d0`。仅列 16 个 resident 工具、调用 `clus_domains`、`clus_tool_schema` 和三次限定只读的 `clus_search_tools`，连接均已关闭。确认 `clusops_state` 存在但输出 Schema 为空；`clusops_online`、`clusops_offline` 和 `check_node` 亦未给出 B06 观测合同。只读检索 `probe` 只找到 Tree 通道探测，`serving` 无结果，不能作为独立业务 probe。没有发送 online/offline、运行探针或压测，也没有修改 205。这里仍是能力缺口，不是现场设备通过。

业务 Schema 回执 SHA-256：`013a1e76fdefcd0b0c139f9d46d761d5a4605ef1eee515e3824692492e6c8dec`。

## 2026-12-11 22:58（UTC+8）现场复核边界

使用已登记的只读 SSH wrapper 尝试 `/opt/cluskit/bin/clusmcp --version`，退出非零，探测脚本退出 1。未能刷新安装版本、有效离线频道、绑定凭据身份或精确 Schema；0 个 MCP 调用、0 个设备任务。20:12 记录仍是最近成功结果，不能标为本轮验证。已知缺口由现场调度/业务服务维护方提供并审核独立的 drained 和业务 probe 合同；当前没有确认具名负责人，也没有真正的服务变更窗口。不使用 POD2/POD6 补这个现场门禁。

同一版本命令的单次诊断重试：SSH 退出 255，原始 stderr 为 `kex_exchange_identification: read: Connection reset by peer`，发生于握手阶段。没有重试现场业务或改变主机配置；没有把网络失败误认为探针已核验。

## B06 205 只读复核

**2026-12-12 13:48–13:51（UTC+8）**。已重新核实安装、离线频道及 MCP 目录；**尚不能从 DSH 对真实节点执行服务准入或释放预约**。本节更新上一节的安装与目录时点，不改变历史失败记录，也不把本地 `serving-domain` 或 Chrome #10 算作现场证明。

### 本次现场读到的内容

- 205 的 `/opt/cluskit/bin/clusmcp` 为 `0.1.1-acceptance-35.20261212+workspacef19a8321e0c5`，SHA-256 `e6a9197f1f226cc32c4c5f5971991431c524b055ad06f58c46d86b702b273442`。有效配置 `/opt/cluskit/etc/clussoft.yaml` 的顺序为 internal → external；按 `/root/ck-pod2-f19a8321e0c5/channels.sha256` 校验的 16 个离线包全部匹配。同目录 `smoke.log` 是上一轮部署初始化的佐证，不是本次 MCP 交互记录。
- 两次真实 stdio 会话均以协议 `2025-06-18` 完成 `initialize` 与 `tools/list`，各退出 0。默认 progressive 列出 16 个常驻工具；`--mode=full` 列出 117 项，未列出 `clus_tool_schema`，117 项均无非空 `outputSchema`。这是工具描述符核实，不是逐个工具实调。DSH 的 `packages/plugin-ops-mcp/src/gateway.ts:189–192` 在预演时同时要 `clus_tool_schema` 和 `task_status`，因此应保留默认 progressive；full 目录较大并不能替代该入口。
- 旧[公开 owner 审核记录](evidence/assistant-action-20261211/formal205-public-owner.json)对应版本 25 的临时 profile 已删除。当前 SSH 登录身份不等于 DSH 实例的凭据 HMAC；没有此版本已审核的凭据绑定及可查原 Operation，**未发送原键查询**。本次零业务调用、未接触 POD、未做上线或摘流量；临时隔离环境已清理。本次目录读数来自现场交接，未新增持久化 JSON-RPC 原件。

### 原键可路由，不等于能证明退出

以下为源码对照，不是本轮服务器返回值。Cluskit2-MCP 的 `internal/mcp/gateway/task_router.go:180–196` 能按公开工具名将无 task ID 的原键 `task_status` 路由至 clusops，并在转发时去掉 `clusops_` 前缀。`internal/mcp/lifecycle/lifecycle_submit.go:302–320` 与 `internal/mcp/tools/tools_task.go:184–224` 并不保证 Start 和 Lookup 都回显原 `idempotency_key` 与公开 `tool` 名；`internal/mcp/tools/tools_cli_bridge.go:273` 创建的 ops 任务未接入 benchmark 使用的 `AssessRemoteExit`。

DSH 的 `packages/plugin-cluskit-ops/src/serving-adapter.ts:106–113` 先核对原键、公开工具名及对应任务身份；只有独立 Lookup 的终态同时带 `remote_execution_state=EXITED`、`remote_exit_verified=true` 和有效 `remote_exit_generation` 才构成退出证明。单独的 `COMPLETE` 不能释放物理预约。即使退出已证实，也不能代替稳定窗内的实际服务验证。

### 需要补齐的职责与证据

1. **Cluskit 维护方**：保证 Start/Lookup 原键与公开名关联、提供服务动作独立退出证据。DSH 侧重新审核新版凭据与绑定后，只对获准的原 provider/key/job 核实，未明不换键重发。
2. **站点调度维护方**：提供受审的 `cluskit_serving_scheduler_v1`，明确 `serving`、`drained` 与 `state`；不得从 IDLE/DRAIN 字符串推断排空。
3. **业务所有者**：提供独立审核的 `cluskit_serving_probe_v1`，明确业务健康。两路观测均须匹配同一 `objectRef/physicalKey` 和各自新鲜的 `observedAt`，NHC 不能替代。

本次未取得上述受审观测合同；具名接入人和真实变更窗口仍未确认。保留台账签署与实际服务状态的区分，T35 现场、T49、T50 继续未签收。
