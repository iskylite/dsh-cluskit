# B06 trusted serving adapter contract

2026-12-11。生产接入点为 `mcpServingActionAdapter` 与 `ServingReadSources`。未访问 205、真实 Slurm、外网或模型；协议测试仅使用临时本地 stdio MCP。

`Gateway.previewServingAction` 从既有连接的真实 `clus_tool_schema` 和目录构造 online/offline binding；owner 再走原 ActionAuthority review。`prepareServingAction` / `lookupServingAction` 与既有 benchmark 使用同一 native 传输实现；没有第二消费者。异步 metadata、连接、目录准备完成后，commit 与原一次性 Permit 校验紧邻 raw `client.request`，未知结果沿原 provider/key 查询。

Serving binding 只允许 `clusops_online` / `clusops_offline`、单真实 node 和精确地址。参数只允许 nodes/idempotency_key/sync/bypart/force/override，其中 sync/bypart/force/override 固定 false；不允许 hostfile/exclude、设备局部选择或扩范围。offline 是新授权 Operation，TaskCancel 不等价于补偿，adapter 不签发取消/补偿能力。

`nativeServingObservation` 保留 raw、原键、原 job 和时点。只有独立 Lookup 的显式 EXITED/verified/generation 才证明退出；Start 的 COMPLETE 仍不证明独立退出。退出只证明执行，不证明调度状态、业务健康或排空。not_found 不发第二 Start；原连接/credential/catalog 无法满足旧 pin 时失败闭合，不改用新连接。

`ServingReadSources.preview` 只接受 owner 已审核 read semantics 的真实工具和严格输出 Schema，冻结 credential/semantic/input/output/catalog digest。`assertIn` 可供领域最终事务复核；`read` 在异步准备后的最终发送点再次核 pin 与领域 fence。模板精确为单节点 nodes 绑定与 sync:true，可选原请求键；不接收 caller healthy/serving/hash。

业务输出合同 `cluskit_serving_probe_v1` 必须声明 contract.const、objectRef、physicalKey、observedAt、healthy。调度合同 `cluskit_serving_scheduler_v1` 必须另声明 serving、drained、state；drained 是已审工具明确证明“范围无在途负载且已排空”的语义，不从 IDLE/DRAIN 字符串推定。两类输出分别检查精确物理身份、开始时点、未来/陈旧时点和最大新鲜度，保留原正文及摘要。调度观察不能用作业务探针。

正式 205 metadata 的 clusops_state 输出 Schema 为 null，且没有声明上述业务 probe v1。因此当前生产业务验证仍为能力阻塞；本地 fixture 声明的 v1 合同只证明可配置内核，不证明现场已有该能力。task_stream/artifacts 未在本次 metadata 中声明可用原件合同，不宣称采到日志或业务质量。

验收：新增 serving adapter 5 项与原 Action engine 13 项共 18/18 通过；原 MCP 安全门禁另 2 项通过。包括真实 metadata→binding review、精确 member/force/hostfile 负例、真实 stdio read、source digest、准备后最终 fence 零发送、Schema 漂移零发送、错误身份/未来时点拒绝和调度/业务分离。首次测试受并行 Store 编辑中的暂态语法错误阻断，随后已修；新增 binding 测试误读返回 `.bindingRef`（实际直接 ActionBindingRef）已更正，没有修改业务 guard。完整 B06 owner/Operation/多成员收敛由上级领域验收负责，本分片不单独宣称端到端上线。
