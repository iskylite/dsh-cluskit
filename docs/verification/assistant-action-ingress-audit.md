# 助手设备动作入口审计与 P3 最小接入方案

日期：2026-12-11。范围：当前 schema20、固定 Harness `0.2.3-alpha.4` 的生产源码；对照[完整设计 §10](../个人运维助手-完整设计.md#10-统一动作适配器与资源守卫)与 T22/T23/T24/T38。本文只记录源码审计和待确认方案，没有实施 P3，没有调用模型、MCP 提供方或现场设备，也不把既有单领域测试视作统一 Action 验收。

**结论：当前 Worker/Router 的设备工具边界已收窄，但设备动作的统一入口尚未建成。** 通用 MCP 的 `confirmed` 调用有真实原生批准和末次版本检查，却仍直接写调用日志后发送，没有 Task/ActionMandate/ActionOccurrenceKey/Operation/physical scope。一般工具的只读判定主要来自提供方 `readOnlyHint`，同样影响 ordinary 与 owner debug。已有 benchmark Operation 是可复用的执行基础，不能据此宣称其他通用写已经受管。

## 1. 实际调用图

```mermaid
flowchart TD
  O[owner 设置 RPC] --> G[Gateway.save / handshake / syncTools / saveToolScope]
  G --> C[目录 Schema / digest / authorization_epoch]
  C --> R[Gateway.tools + agent.ctx.tools.register]
  R --> E[definitionFor.execute]
  E --> X[Gateway.call → execute]
  X --> A[非 read: native approval allowed-once]
  A --> F[guard + fresh catalog + generation]
  F --> L[mcp_connection_calls outcome_unknown=1]
  L --> W[client.request tools/call]
  O --> D[OpsMcpRemote.debug]
  D --> X
  P[已审核 benchmark 草案 / native ActionCard] --> B[BenchmarkRunner → Operations.dispatch]
  B --> H[冻结预检 + Operation + physical holds + Wait]
  H --> Q[CluskitPool.dispatch]
  Q --> K[Gateway.callPlannedBenchmark / 固定 CluskitPool transport]
  K --> Z[beforeSend 最终 fence]
  Z --> W
  N[owner bindNhc/runNhc] --> NC[NhcService.run → Gateway.callNhc]
  NC --> W
  DS[owner 发现计划 / 唯一 discovery consumer] --> DL[DiscoveryService.claim/dispatch]
  DL --> DW[dispatchDiscoveryLease / readPlannedTool]
  DW --> W
  WK[真实 Worker Agent] --> WG[本地 6 工具 + tool guard + RSI wire allowlist]
  RT[真实 Router Agent] --> RG[本地召回/提案 + tool guard + RSI wire allowlist]
  WK -.当前拒绝.-> R
  RT -.当前拒绝.-> R
```

图中 `mcp_connection_calls` 是传输审计，不是统一 Operation。NHC、发现有各自持久 check/lease，但没有写动作的统一 mandate 与资源预约合同。图不表示 debug 可以执行写：其当前 guard 只允许被判为 read 的工具。

## 2. 逐函数入口与末次发送检查

| 入口/函数 | 调用者及已有证据 | 发送前实际检查 | Task / Operation / 物理范围 | P3 判断 |
| --- | --- | --- | --- | --- |
| `OpsMcpRemote.owner/preview/save/handshake/syncTools/saveToolScope/debug`，[`index.ts`](../../packages/plugin-ops-mcp/src/index.ts) | 真实 Typert invocation 的 principal 必须为 owner；请求字段不能声明 owner。RPC 只暴露列出的管理方法，不暴露 `Gateway.call` | 参数严格字段、revision/digest；权限由宿主读 invocation | 管理/调试不带 Task。`debug` 不是写批准 RPC | 保留管理认证；新增语义能力审核与 Action owner RPC，不把 ToolScope 当 mandate |
| `Gateway.save` | owner 审核 connection/config，凭据独立加密；编辑 CAS revision | config/previewDigest；变更重置 grants 并关闭旧 pool | 无 Task/Operation | 连接建立不等于设备动作已授权 |
| `Gateway.openCheck/client/openClient/PipeTransport.start`，[`gateway.ts`](../../packages/plugin-ops-mcp/src/gateway.ts)、[`transport.ts`](../../packages/plugin-ops-mcp/src/transport.ts) | handshake/catalog 前会启动受配置的 stdio 子进程或 SSH exec；stdio `shell:false` 且 env allowlist；SSH 参数逐项引用，无 PTY/agent forwarding；HTTP 固定 origin/禁重定向 | connection revision、enabled、quarantine、secret freshness、transport 生命周期 | 启动提供方进程本身不建 Operation | owner 配置的可执行程序仍是信任边界；不能凭 tool annotations 证明 provider 启动无副作用。P3 adapter 发布须审查启动命令/参数及启动能力 |
| `Gateway.readWireCatalog/catalog/checkedCatalog` | 原始 `tools/list` 分页，定义 SHA（名称/描述/输入输出 Schema/annotations），拒绝秘密入目录；漂移撤销相应 grant | 最终 catalogVersion 对比；真实 Schema/定义变化才撤权；普通网络错误不伪造 Schema 漂移 | 目录不授业务范围 | 可复用 digest/epoch；需要加语义审核版本，不是把摘要重复当审核 |
| `Gateway.saveToolScope` | owner 发布 `read_only/manual_debug_only/confirmed` 和 ordinary 暴露；活跃会话不扩大 | exact revision/digest；authorization_epoch；read/write 模式约束 | 无 Task/对象/ActionMandate | 仅是 catalog 暴露授权，不能迁移成未来所有写动作授权 |
| `Gateway.tools`、插件 `refresh/definitionFor` | 当前 display 可见已授权 read/confirmed；ordinary/退役 display 仅普通暴露 read；publicName 持久编码防冲突。Agent 创建时 attach，变化立即缩权，只有 idle 才新增注册 | 注册 closure 固定 ref/epoch，`execute` 核真实 Agent；变化注销旧 definition | 无 Task | 动态注册也必须经过统一语义与 actor 分类；不能只靠可见工具列表当安全边界 |
| `Gateway.call/guard/execute` | MCP model tool 直接调用；write 必须真实 live Agent、direct toolStep、无 parent、root call、非 fork/seed；真实 `approval.request` 的 allowed-once，破坏性两次 | args Schema/canonical snapshot、connection/ref/grant/epoch、generation、secret snapshot、fresh catalog；所有 async 前置结束后再次 guard；先持久调用记录再 `client.request`；只重试发送前连接，不重试已发送工具 | **无 Task、合同、目标快照、Operation、physical holds 或业务 occurrence** | 通用 confirmed 写必须关闭直发，转 Action/一次人工 Action；现有批准并非 ActionMandate |
| `Gateway.debug` → `execute(manual=true)` | owner RPC，仅 read 且 mode 为 read_only/manual_debug_only，使用 `@owner-debug` 日志主体 | 与 generic 相同 Schema/catalog/ref/epoch；没有模型批准 | 无 Task/Operation；**按提示判 read** | 语义复核前不能凭 readOnlyHint 放行。写调试若将来支持，只能显式单次人工 Action，不扩大现 debug |
| `Gateway.planCatalog/readPlannedTool/plannedTool` | 私有确定性 discovery/NHC transport；无模型/RPC直达；模板变量白名单；`purpose!=benchmark` 要 risk read | 保存模板/Schema、参数编译、fresh catalog、ref、quarantine、pool version、秘密检查，紧邻 send 执行调用方 `claim()` | 继承调用方 check/lease；不自动产生 Operation | 仍受 riskTier 元数据缺口影响；需要已审核 ReadCapability；不可把 `purpose` 字符串当副作用证明 |
| `Gateway.callPlannedBenchmark` → `plannedTool` | 内部 benchmark dispatcher，冻结计划工具及 status/stream；普通 tool grants 不参与该领域绑定 | 同上；紧邻 send 调 `beforeSend` | 调用方已有 benchmark Operation 与 holds | 保留原领域合同，接通 unified ActionRef/occurrence/mandate；不绕开现 final fence |
| `CluskitPool.dispatch/#wire`，[`cluskit-pool.ts`](../../packages/plugin-cluskit-ops/src/cluskit-pool.ts) | directory 路径经上项；固定 stdio/HTTP 路径直接 `openClient`，不是 Gateway generic | 固定安装 pin/catalog/schema、原键与 args 控制字段；directory run 要 beforeSend，固定路径在 send 前调用 fence | 都由 `Operations.dispatch` 持原始发送权 | 审计不能只改 Gateway；固定 transport 也需接同一 Action permit，保留现有可信 adapter |
| `Operations.dispatch/reconcileOperation`，[`operations.ts`](../../packages/plugin-cluskit-ops/src/operations.ts) | `dispatchAccepted` 内部服务，不是模型 Tool/Typert；Runner 消费已接受步骤 | 事务核 Task/contract/control/gen、run/step/dependency、冻结预检；每 Task+step 防重复，即使换 requestKey 也不能再发；commit Operation+bindings+holds+Wait，唯一内存 send right；末次 fence 再核 topology/capacity/quality/Task/control/step | **真实 Task、Operation、物理叶对象与 physical_key 排他持有**。恢复只原键查证，不重建首次发送权；退出证据才结算 holds | 现有最完整路径；但 step 身份继承、通用 ActionOccurrenceKey、跨步骤 reservation/AutoPolicy 尚不能由此推定已完成 |
| `NhcService.bindSource/run` → `Gateway.nhcCatalog/callNhc`，[`nhc.ts`](../../packages/plugin-cluskit-ops/src/nhc.ts) | owner 单独绑定检查源与 run；草案确认本身不运行 | checkId/requestKey、绑定 revision、generation、具体 inbandScope digest/address；send 前与结果后 fence；Schema/catalog/secret；未知健康不当 healthy | nhc_checks/evidence 和具体地址/对象范围；无写 Operation/holds | 保留独立只读 check；必须以审核语义能力而非 annotations 证明只读 |
| `DiscoveryService.claim/dispatch/dispatchGeneric`，[`discovery.ts`](../../packages/plugin-cluster-ledger/src/discovery.ts) | owner 手动/已发布时点；UI role 不 dispatch；唯一 consumer | lease+occurrence 原键，plan revision/启用、gen、submitted_at CAS；generic 有模板/statusTool；未经查证不重发 | lease/计划 scope，候选入库另有 owner review；扫描不持设备写资源 | 作为 Source/只读取证适配器接入，不把扫描 lease 等价于写 Operation |
| `Gateway.dispatchDiscoveryLease/discoveryWire/observeDiscoveryLease` | discover 请求由 immutable lease 建参；status/stream 用原 requestKey/jobId | 每次原始 catalog/精确 digest，固定 native tool Schema/annotations，scope 参数校验，紧邻 send CAS；恢复可使用原 connection 查证 | 同上；恢复查证与新扫描分开 | 已有原件查证基础；加入语义能力审核，不能因 `discover` 名字或 readOnlyHint 自动授低风险 |
| `installMcpPlanning/interactive/benchmarkDefinition/definition`，[`mcp-planning.ts`](../../packages/plugin-ops-ui/src/mcp-planning.ts) | 当前 display 上旧交互式 model 工具，真实 direct live Agent，无 fork；普通/Worker/Router不获该 planning 身份 | directory/精确对象/profile/template/原件草案、native approval；仅落 awaiting_review/confirmed；benchmark 再出原生 preview ActionCard，owner 锁定后才 admit | benchmark 原 Task/冻结 preview；discovery 为持久计划；NHC 草案只 review，需 owner bind+run | 可复用 UI 和原件持久方式；现 active 助手已退役自由 native 认知，**不能把这条旧工具链当 P3 Worker 已接通** |

发送事实与业务成功必须分开：generic 在 `client.request` 前持久 `outcome_unknown=1`，这提供了单次调用留证；它不提供跨模型重算的业务去重，也不提供设备退出证明。`ProtocolError` 被该实现归已知协议失败；统一 Action adapter 还需按具体提供方证据判断“已知未执行/已知执行失败/效果未明”，不能从传输错误类型自动解除物理责任。

## 3. 当前各身份可以做什么

| 身份 | MCP 与本地工具的实际边界 |
| --- | --- |
| 当前 display/root | `Gateway.tools` 可列所有已授权 read 与 confirmed。新自由 native prompt 在 `host.ts` 的 pre-step 因无合法 `task_turn` 被拒；legacy 绑定 turn 仍保留。不能依靠“通常不发模型”作为动作入口永久封口。root 的 native preset 可能带 bash/文件/子智能体；host 当前没有设备 Action 专用 shell guard |
| 独立 Worker | `assistant-workers.ts` 在真实 setup 安装 `tools.restrict({allow:[]})`，再以真实 Agent+RunRef 的 guard 只允许 context/checkpoint/report/question/ack/handback；RSI `worker-manifest.ts` 最终 actual tools 白名单重复拒绝其他工具。当前没有 MCP Action、bash、subagent 能力 |
| 独立 Router | private Session、setup restriction+真实 Agent guard，只有本地 search/read/propose；`router-manifest.ts` 最终 envelope 工具白名单。没有设备取证或写入 |
| ordinary / 退役 display | MCP 仅可得到 `expose_to_normal_session=1` 且 read_only 的工具；原生 coding preset 中合法 bash/文件/子智能体能力保持其 Harness sandbox/approval 策略。退役 display 的历史裁剪、private inheritance 防护不等于禁止全部普通工具 |
| owner debug | 仅真实 owner Typert，当前只允许被风险分类为 read 的已授权 read/manual_debug_only。不能提 owner 字段伪造；也不能以 owner 身份绕过写工具拒绝 |
| 内部 benchmark/NHC/discovery 服务 | 有各自方法/冻结领域绑定，非模型 generic 入口。不能让 Worker传任意 `purpose` 或一个空 fence 直接调用这些宿主方法 |

**动态注册的细节不能遗漏：** Harness `tools.restrict` 仅限制继承贡献，不隐藏同一 scope 新注册工具。Gateway 的 `refresh` 使用 `agent.ctx.tools.register`，因此“Worker restrict[] 会自动隐藏一切后来动态 MCP”不是足够论据。当前 Worker 的执行 guard 与 RSI 最终工具白名单仍会拒绝越界，未发现本链可成功发送；但 dynamic ordinary-read 注册可能污染其实际可见集合并导致整个模型请求被拒。P3 应先识别受管 Router/Worker，完全不为它们注册通用 MCP 工具；只能注册批准的 Action proposal 工具。采用 `runtime.identity/router.identity` 等持久身份与真实 Agent 注册信息，不能按 Session 前缀猜身份。

## 4. 本地 shell 的真实边界

上游 Web bundle 在 host plane 禁用 `tool-bash`，但 standard/cordis/PTC preset 又按 Session 装配 `@deepseek-ai/dsh-tool-bash`；minimal preset 可装 persistent bash。参见[Web 装配](../../third_party/deepseek-harness/packages/bundle/web-app/cordis.patch.yml)、[standard preset](../../third_party/deepseek-harness/packages/bundle/web-app/presets/standard.patch.yml)、[bash 实现](../../third_party/deepseek-harness/packages/shell/tool-bash/src/index.ts)。本项目 overlay 没有把这些 ordinary coding preset 全局删掉。

`bashTool.execute` 检查 sandbox args/standing policy，必要时经真实 sandbox escalation approval，解析当前 workingDirectory，走 `ctx.shell.resolve/execute`；有 job registry 时能登记后台执行，非本地 environment 另走受绑定的 environment runner。这些是进程/沙箱/作业合同，**没有 ActionRef、Task 目标/物理范围、ActionMandate 或设备 Operation**。`jobId` 不是远端设备 Operation，shell 本地退出也不是设备效果退出。

最小 P3 不解析任意 shell 字符串猜“只读”，也不以普通 coding 权限代替设备动作批准：受管助手/Worker/其衍生执行身份禁止 raw bash/persistent shell/terminal/run_code 内嵌调用；已审核 local Action adapter 只接代码定义的可执行程序、参数映射、env/网络/目标范围及证据格式，经同一 Operation permit 启动。普通 coding Session 保持 Harness 原权限；它不获得私有凭据或任务动作 mandate，其人工执行也不能被产品计为已受管的设备动作。owner 若需通过本地命令执行受管设备写，同样使用明确单次人工 Action；无法定位对象/影响范围则不准入。

本审计只确认 ops 身份的注册/继承边界，没有评估普通用户任意命令、OS 沙箱逃逸或提供方二进制内部实现。

## 5. 具体风险与现有证据边界

1. **通用 confirmed write 绕过统一业务约束。** 真实批准绑定调用参数/当前 generation，但没有 task contract/control、对象快照、物理仲裁。模型换 `exec.callId` 或 RPC key 仍可能提出第二次相同业务调用；现有 `native_call_id` 去重只保护一次原生工具调用，不能覆盖 T24 的业务 occurrence。
2. **误标只读会影响三个入口。** `mcp-risk.ts/riskTier` 除 destructiveHint 和 `clus_call*` 特例外，`readOnlyHint=true` 即 read。`tests/m4-gateway.test.ts` 与 `m11-settings-mcp.test.ts` 明确接受提示为只读的 `bench_run`；这是现有分类行为的证据，不是现场写入验收。ordinary、debug、planned NHC/discovery 都不能因此视作经过语义审核。
3. **已有名字特例不应扩展成全局黑名单。** `clus_call*` 目前强制 write；动态代理需要审核“能选择的后端方法、参数及目标映射”，不能只看名称，也不能因另一提供方同名而拒绝真实受审只读能力。可发布精确 provider/schema/参数子集的只读 binding；允许转发任意后端名称的代理仍不可据 hint 放行。
4. **benchmark 已有保护应保留。** Task+step 防第二发、physical_key 锁、冻结预检、唯一次内存 send right、原键查证与强退出证据是真实实现；现有 `physical-holds.ts` 仅接受 benchmark prepared Operation，统一拓展要显式修改类型/DB合同，不能在另表“象征性记锁”绕过旧仲裁。
5. **操作后异常不能推导未执行。** 发送后 Schema/授权变化、结果格式失败、archive 失败、connection drop，都可能在设备已经发生效果之后。保留原 Operation 与未知状态，不自动重发、不以局部 error 自动解锁。旧绑定 lookup 为历史效果收敛保留，不能被撤销新发送权限一起误删。
6. **撤权与动作承诺竞态需事务化。** 当前 generic 已在 all async 后核 grant/epoch 并同步写日志；P3 应将 ActionMandate/AutoPolicy/计划/对象/资源的最终准入与一次 send-right 的消费也放在唯一 authority 事务中。先撤权零新承诺；先承诺则保留原操作责任，不声称撤权能回滚外部效果。
7. **原提供方恢复能力仍有实际限制。** Gateway `values/row` 和 planned transport 会校验当前 connection revision；连接改版/删除后，原绑定查证可能明确不可用，不能假定旧端点快照仍可恢复。P3须保存精确历史 provider/config/credential引用及可用性，无法访问时维持 unknown/人工核对，绝不能切到新端点或重发原动作。
8. **没有统一持久 WorkMandate/ActionMandate/ActionOccurrenceKey/跨步骤 reservation。** schema20 的旧 ToolScope、MCP draft、benchmark acceptance、source auto 配置都不能自动 backfill 成新动作授权或 AutoPolicy。

## 6. 待 root 确认的最小 P3 接口

以下均为**拟定接口**，不是已落盘 API。与[Worker→Action 合同](assistant-action-worker-contract.md)负责人约定：Worker 仅取得有界 capabilities/facts/propose_action，不能取得 approve/dispatch/原始 connection/凭据或任意 `Gateway.call`。

```ts
// 代码注册 adapter，owner 审核发布其精确版本；metadata hint 只作信息。
type ReviewedCapabilityRef = {
  capabilityId: string; revision: number; providerRef: string;
  connectionRevision: number; schemaDigest: string; semanticsDigest: string;
}
// source actor / logical assistant / Task / Run / generation 由宿主闭包绑定。
actions.capabilities(runRef, {cursor?, limit?})
actions.facts(runRef, {capabilityRef, targetRefs})
actions.propose(runRef, {requestKey, action, targets, args, evidence,
  expectedEffect, verify, rollback}) // 持久 proposal，零设备发送
// 下面只允许真实 owner RPC + 当前 display + 精确业务版本。
actions.preview({sessionId, proposalId, expectedTaskRevision, expectedControlRevision})
actions.approve({sessionId, previewId, digest, expectedBindingRevision, requestKey})
actions.executeApproved({sessionId, approvalId, digest, requestKey})
// 内部消费者取得不可由模型制造的 one-shot permit。
actions.claimCommitted(operationId) -> ActionDispatchPermit | undefined
actions.consumeBeforeSend(permit) // all async 前置之后紧邻唯一 adapter send
// 原效果查证独立于新发权限；lookup 不是 claimCommitted 的替代。
actions.lookupOriginal(operationId)
actions.reconcileManual({sessionId, operationId, expectedRevision, evidence, requestKey})
```

建议一期只实现 owner 逐次确认和明确单次人工动作，不抢先开放 AutoPolicy 执行。`ActionDispatchPermit` 必须由运行时持久 authority 及当前真实 consumer mint，至少绑定 assistant/task/contract/control/generation、ActionRef、plan/step_execution、ActionOccurrenceKey、provider/schema/语义审核版本、具体 args hash/target snapshot hash、mandate/expiry、物理预约与执行持有。签名字符串或模型给的 RunRef 不构成发送权。

`ActionOccurrenceKey` 由计划准入冻结，而不是取 `requestKey`/tool call ID；换请求键仍返回同 Operation，occurrence 同键异参拒绝。计划修订未改变步骤继承原 `step_execution_id` 与 Operation，模型无权递增 occurrence。新一次执行必须有显式新委托/周期时点或核验后的补偿/重试决定与因果记录。

提交顺序：持久 proposal → 代码预演精确 ActionRef/对象/参数/影响/能力限制 → owner批准生成有期限的 ActionMandate → authority事务核最终前提并绑定唯一 Operation/occurrence/reservation → 唯一 adapter 临发消费 permit → 先保存原件再应用 evidence。发生未知时只查原键，不重放提交。网络检查之后的最终事务不得再插入会改变权限窗口的 await；不同 consumer 不能拿同一 permit 各发一次。

提供方分层必须是实测能力：

| 审核能力 | 一期允许方式 | 恢复合同 |
| --- | --- | --- |
| 已验证原键幂等 + Lookup/Status/Exit evidence | 逐次 owner Action，保留后续 AutoPolicy 接口但未发布即不生效 | 重启只 lookupOriginal；补偿另建关联 Operation |
| 仅同步写、没有可查证幂等 | 一次人工 Action，明确目标/精确参数/无自动恢复能力 | 预留持久 send-attempt 后只发送一次；断点/失回执均 unknown，UI 人工核对；**换键、重启、重复点击不制造第二发** |
| 没有 Cancel | 可以批准具体工作，但停止只停本地后继 | 原作业继续查证；cancel request 成功不等于退出 |
| 没有可信目标映射/效果边界 | 不发布写 binding | 仅保留说明与待接入，不能用通用 shell 补齐 |
| 同步声称成功但无验证/补偿 | 明示不可逆/人工验证限制，不标自动验真 | receipt 是执行声称，不等于目标已恢复/资源可释放 |

## 7. 最小改动文件与所有权建议

| 工作项 | 拟修改文件 | 依赖/验收 |
| --- | --- | --- |
| 统一授权、Occurrence/Operation/reservation 权威 | 新 `plugin-ops-store/src/actions.ts` 及迁移；复用/显式扩展 Operation 与物理仲裁，更新 backup/restore/inspect 合同 | root/store 确认 DDL、receipt/unknown/senderror语义；禁止迁移自动批准旧 grant |
| MCP 最终发送封口 | `plugin-ops-mcp/src/gateway.ts/index.ts/plan.ts`，`mcp-risk.ts` 的分类接口 | generic 只接已审核 read capability；任何写仅内部 dispatch permit；动态受管 Agent 不注册 generic；debug 无隐式写；目录刷新撤销未承诺预演，旧效果仍查证 |
| legacy benchmark 适配 | `plugin-cluskit-ops/src/operations.ts/cluskit-pool.ts/preflight.ts/physical-holds.ts` | 在既有事务/fence上附 unified binding，保留旧 Operation ID/step 去重/退出证明，不双锁或第二调度器 |
| NHC/discovery 只读语义接入 | `plugin-cluskit-ops/src/nhc.ts`、`plugin-cluster-ledger/src/discovery.ts` | 发布审核后的 read capability，保留 lease/checkId/原键与未知恢复；没有写能力则不能升级为通用写 adapter |
| 本地 shell adapter / ops 身份最终工具守卫 | 新代码注册 local adapter；`assistant-workers.ts`、MCP注册、RSI manifests 按唯一 owner 协调 | scoped raw shell 保持拒绝；普通 coding 不受全局名字过滤；本地作业与设备 Operation 各自结算 |
| native UI 审核/预演/核对 | 复用 `client/settings-mcp.tsx`、`client/settings-mcp-model.ts`、`cards.ts/cards-domains.ts/client/biz-cards.tsx`、owner RPC | 原生 Modal/Button/Tag/DshSelect/SettingsInput/SettingsTextarea/OpsTextArea 与现有 ActionCard；不造审批 carrier、不画第二条消息时间线 |

发布时不能让内置 trusted adapter 或 `purpose='benchmark'` 的调用方自由伪造批准。统一在 store mint、adapter只消费精确 permit；已经受管的 benchmark 私有 transport 也纳入 proof，不对外暴露可传空 fence 的通用写函数。

## 8. 可执行的 UI 审核与旧配置迁移

1. 数据迁移保留旧 connection/tool grants、draft、calls、Operation 及原始证据，并新增 `legacy_unreviewed` 事实；**不生成 WorkMandate/ActionMandate、不自动批准语义能力、不把 source auto 转为设备 AutoPolicy**。新设备写先阻断；历史已发操作仍按原 binding 只读对账。
2. 现有 MCP 设置目录沿用，增加代码审核能力状态与风险/目标映射/原键查证/取消/验证/补偿的实际证明。单独展示提供方 hints，不把其当已审核标签。旧普通只读授权暂存，待选择精确可信 read capability 后明确重新发布；已审核合法普通只读工具保持可用，不因同名全部封禁。
3. owner 使用现有 Modal 与 native controls，审核某个精确 provider/schema 的参数映射及目标边界；“发布只读能力”与“发布可提议 ActionBinding”分开。写能力发布仍不等于批准一次具体执行。
4. Worker 提案后，现有业务卡展示冻结对象、参数差异、影响、前提、期限及恢复限制；owner 的 native Button/ActionCard 只提交 preview/digest/CAS，不直接发网络。预演过期/任务改版/换绑/Schema或能力撤销，旧按钮失效且保留原件，可从新事实重新预演。
5. 无原键查证的 provider 卡片明确“仅执行一次，失联后人工核对”，unknown 只显示原动作与证据核对入口，不显示隐式“重新执行”。人工确认也不能无证据释放远端执行占用；确需新执行先创建有明确因果的新 occurrence 与新批准。
6. 旧 root model planning 工具逐步改接新 Worker proposal入口，现有草案/原生批准历史只作为证据读。新能力发布和执行批准都必须是当前 owner/display 的显式动作；历史 receipt 回放只读返回，不恢复旧授权。

## 9. 确认接口后的验收门禁

- **T22**：真实 native tool/动态新注册/嵌套 PTC/raw shell 路径对受管身份零设备发送；ordinary 合法已审核只读同名工具仍能读；误标 hint 的写工具在 generic、debug、planned-read 全被语义审核拒绝。scope restriction、tool执行守卫、physical sender 三处分别覆盖。
- **T23**：批准后分别改变 Schema、connection/secret版本、capability语义审核版本、对象/拓扑、Task合同/控制、display binding、mandate期限，直到异步握手结束前才变更；最终 send 计数为0。已发 Operation的原键 lookup仍可按原scope收敛。
- **T24**：在持久承诺前后、send-attempt登记后/物理发送前、发送后/保存原件前逐点跨进程 kill；恢复均不重建首次 send right；换模型 toolCallId/RPC键/plan version但未改步骤仍同 Operation。非幂等 provider 人工模式同样仅一次/unknown，不因无回执变新动作。
- **T38**：authority事务竞争撤销 policy/mandate 与消费 permit：撤销先提交则零新承诺；承诺先提交保留原操作并有限收敛；停止不伪造远端退出/Cancel，不按TTL释放物理资源。
- 额外必要边界：物理别名争写统一仲裁；plan reservation跨步骤连续且子Operation不套第二把冲突锁；未知调用、原材料、批准、调用receipt、资源义务纳入备份恢复保护；双consumer只一个send；本地shell作业结束不自动结算设备效果。

本轮没有执行上述新门禁；它们是 P3 交付条件。当前仓库旧 gateway/benchmark/NHC/discovery 专项只能证明各自已有合同。

## 10. 需要 root 锁定的决策

- 批准一期 owner逐次 Action + 单次人工 Action 的范围，AutoPolicy execution留接口但不启用。
- 确认 store 为唯一 Action authority，以及 `ActionDispatchPermit` / `consumeBeforeSend` / `lookupOriginal` 的准确签名、Operation统一扩展与物理预约模型。
- 确认旧未语义审核的 read grants重新发布流程，以及受管身份拒绝generic工具的持久身份分类接口；保留普通已审核只读。
- 确认 legacy benchmark/NHC/discovery 适配及新 Worker proposal/UI分别唯一负责人；在接口冻结前不修改生产代码。
