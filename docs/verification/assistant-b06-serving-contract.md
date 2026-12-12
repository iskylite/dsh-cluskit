# B06 单节点/POD 实际服务准入合同

2026-12-11，schema 25。此实现是可运行的本地领域内核，复用现有 ActionAuthority、ActionRuntime、Occurrence、Operation、原键查证、私有 Permit 和维护根预约。真实协议验收与现场能力分开：正式 205 的 metadata 已声明 online/offline，但没有声明本合同要求的业务 probe v1 与明确 drained 输出，当前不能据此宣称生产实际上线可用。

## 正式接入与来源

`Config.serving.profiles` 是由宿主维护的固定方案。embedded 放在已有 ops-engine 插件配置；split 放在同一真实 home 的 0600 `cluskit-control-plane.json.serving`，UI/daemon 使用同一配置摘要。先通过原 MCP 设置公开保存、同步和审核来源，再审核固定 native online/offline binding；正常停止两端，写入固定方案后重启。UI 只选择宿主列出的 profileId，不提交“可信”“健康”“verified”、任意 parser 函数或秘密。

每项固定配置为 `ServingProfileInput`：

```ts
{
 profileId, name, revision,
 onlineBinding: { bindingId, version, sha256 },
 offlineBinding?: { bindingId, version, sha256 },
 scheduler: { selection: McpPlan, revision, parser: 'cluskit_serving_scheduler_v1' },
 probe: { selection: McpPlan, revision, parser: 'cluskit_serving_probe_v1' },
 stabilityWindowMs, sampleIntervalMs, maxSampleAgeMs,
 compensation: 'none' | 'explicit_offline'
}
```

bindingRef 必须引用实际 owner 审核结果。只读 selection 必须是原 MCP 语义审核通过的精确 tool/schema/connection revision，固定 `nodes: {$cluskit:'targetsCsv'}`、`sync:true`；来源还冻结 semantic/catalog digest 与 credential identity，异步连接/握手后紧邻 raw-send 重新检查。

代码注册的业务 probe v1 要求严格输出 Schema：`contract` 固定 `cluskit_serving_probe_v1`、`objectRef/physicalKey/observedAt/healthy`。scheduler v1 则要求 `contract=cluskit_serving_scheduler_v1`、相同身份/时点和 `serving/drained/state`。`drained` 必须来自明确审核的排空语义，不从 IDLE/DRAIN 字符串推断。一般 readOnlyHint、NHC healthy、Slurm IDLE 或 null outputSchema 均不满足这些条件。缺失/撤回/Schema 或凭据变化明确阻断；不为正式 205 虚构默认 probe。

`bindingPreview` / `bindingReview` 只允许固定 `serving.online/serving.offline`，复用原 native metadata 和 owner binding 审核。该显式 metadata 审核可以连接已选 MCP，不执行业务动作。online/offline 只允许单个已核身份 node，宿主生成原幂等键与 `sync:false`，固定 `bypart/force/override:false`，拒绝 hostfile、exclude、GRES 或任意扩大目标。

## 公共 owner API

namespace 为 `cluskit.serving`，全部由真实 owner principal 校验；模型/Worker 没有这些入口。

| 方法 | 输入和事实 |
| --- | --- |
| `options({})` | 固定 profiles 的 id/name/revision/digest、ready/missingReasons；无网络 |
| `prepare` | `sessionId/scopeKind/targetRef/benchmarkTaskId/deliveryId/deliveryRevision/profileId/expectedBindingRevision/expectedGeneration/requestKey`；只保存真实领域 Task 与 awaiting_nhc 计划 |
| `lookup` | `sessionId/deliveryId/targetRef/scopeKind/benchmarkTaskId`，精确逻辑助手范围找回原计划，无重建 |
| `status` | `sessionId/servingPlanId`；控制、成员分层事实、原 WorkPreview、根预约与完成 CAS |
| `preview` | Plan revision/control/generation/binding CAS、requestKey、`kind:online/compensate`；本次 NHC 未完成则 `serving_nhc_pending`，纯 DB |
| `approve` | 原 domainPreviewId、requestKey、confirmationPhase 1/2、decision；与统一 ActionCard 的 `decide` 同一门禁，无额外推进副作用 |
| `control` | 精确 Plan revision/control/generation、requestKey、run/pause/stop；停止不删除原作业责任 |
| `finalize` | 冻结 completion 的 Task/Control/Binding CAS、generation、ServingPlan revision、Action head revision 和原 requestKey；纯 DB |
| `recoveryReference` | 精确 Incident 与已 activated Plan 的历史恢复证据 typed reference；不关闭 Incident、不自动修复 |

status 提供真实 `controlIntent`。每成员 `applied` 为 pending/unknown/failed/applied，`observed` 为 unknown/serving/offline，`verified`、`verifiedHistorical`、`unknown` 与 observedAt 分开；后一次 unknown 不抹掉已经保存的真实 serving 观测。各步骤保留自己的 Operation。

status 的 `actionPreview/workPreview` 是完整 ServingWorkPreview，`actionReviewId` 可交现有 `cluskit.action.review` 原生卡。该卡直接双确认会调用完整 serving domain 守卫，daemon 不依赖额外 facade 状态写入。

全成员门禁通过时投影 `ready_to_finalize`，completion 提供 `ownerCAS`、`expectedGeneration/expectedRevision/expectedPlanRevision`、reservationId/evidenceRefs/ready。finalize 必须传原冻结 body；不能在丢 ACK 重试时重读新 CAS 或换请求键。

## 执行和事实边界

prepare 引用已签署的真实 node/POD delivery。真实 Task 使用历史内部枚举 `pod_delivery`，计划的 scope_kind/target_ref/acceptance FK 明确实际 node 或 POD；没有伪 POD、Worker、Input 或 BenchmarkRun。每个 acceptance 只有一个关联计划，新 RPC key 不创建替代计划或重发成功成员。

UI 的 options/prepare/preview/approve/status/lookup/control/finalize 均不启动 NHC、probe 或业务网络请求。既有 CluskitOps 后台有界 tick 推进本次独立 NHC，再由 ActionRuntime 唯一消费已批准的成员步骤。NHC occurrence 按 plan/control revision 唯一，保留 submitted/unknown/原件，不退回 queued；显式新控制段才能申请新的独立复检。

资格校验复用现有覆盖、设备证据、身份/成员/配置、接受依据与 TTL。只有经过真实 Action reservation 逐 hold ID 校验才能折抵本根占用，没有按同 Task 忽略所有 hold。Scope/CAS/Skill 原守卫和最终发送 Permit 保留；新 serving transport 还要求真实 serving continuation，普通 Worker binding 不得裸 Start。

Start ACK 不是 applied。原键独立查证证明 EXITED 后才结算执行事实；已知 FAILED 与 unknown 分开，FAILED 仍可能有部分服务效果，因此也独立观测。未知动作只查原 provider/job/key，不换键重发。

独立 scheduler 与业务 probe 逐成员采样，保存原返回、来源 pin、时点与摘要。连续稳定窗使用持久样本；坏样本或超过新鲜度的断档后从新连续 suffix 起窗，重启不直接视为通过，也不永久卡死。等待最终签收期间继续观察，历史 verification 不覆盖新失败。

只有真实 owner finalize 在同一事务最终重核全部资格、业务验证与原 Operation、写入 in_service/activated、释放原根预约。台账尾回执写失败沿原键收敛，不再次挂流量。历史 activated receipt 保留原样；旧 PodDelivery.activate 缺能力路径仍明确报错，不成为新服务旁路。

## 失败和人工补偿

部分成功保留每成员事实及整组原分母，整体 review_required。没有原明确 offline 范围授权时不会生成补偿。已有冻结授权也不代表自动策略：本期必须 owner 对新补偿步骤再次双确认，在同根维护责任下建立新的 offline Operation；原 online 未知先原键查证，不能以补偿掩盖未知。

offline 未明时保留原 serving 观察与预约；独立 EXITED 及显式 drained 观察通过后，可正式核实并释放根，但 delivery 仍 accepted/pending_delivery、需要新资格，绝不报告 activated。无授权、失败、未知或当前条件不适用时保留责任；可沿原 Action 人工接任路径收敛，不以修改 maintenance 隐藏流量。

B08 当前只获得精确的历史 `serving_recovery_v1` 引用，原 Incident 的 NHC-only 关单守卫不放宽，没有宣称自动诊断/修复或自动关单已完成。

## 验证与剩余生产前提

[领域验收](assistant-b06-serving-domain-acceptance.md)包含 14 个唯一实际 SQLite/公开 typed-owner/原 MCP 协议场景；[adapter 合同](assistant-serving-adapter-contract.md)覆盖最终 wire/source 门禁；Store 分片覆盖非空 24→25 保全、回滚、严格三分支 continuation、原键及同根补偿。全部是隔离本地协议证明，无真实模型、205、站点 Slurm 或硬件调用。

正式投产仍须实际部署并审核可信业务 probe 与排空观察能力，证明 scheduler 身份映射和原件 parser 与正式版本兼容，再做现场门禁和效果验收。本期没有以 metadata、协议 fixture 或 NHC 冒充这些前提。
