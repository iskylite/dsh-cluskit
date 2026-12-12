# B06 服务领域后端：本地协议验收

2026-12-11。`tests/serving-domain.test.ts` 共 14 项通过，完整分片用时 8.63 秒；随后仅增强原有补偿场的 offline unknown → 原键查证收敛，单项通过，测试总数仍为 14。最终全仓类型检查与本测试范围 diff check 通过。没有修改生产源码、构建、真实模型、205 或真实 Slurm 调用。

资格基线没有手写 approved/healthy 或基准结果：使用公开身份/拓扑/生命周期 API，执行真实 typed-owner benchmark Action，取得独立 EXITED、HPL 原始日志和可信覆盖校验，Verify 释放后再签署 Delivery。服务阶段继续使用同一 owner、ActionAuthority 和 ActionRuntime，配置通过真实 Gateway metadata/native binding review 和只读语义审核注册。单节点是实际 node；POD 包含完整两个 node，未造空 POD、Worker、Input 或替代 BenchmarkRun。

覆盖结果：

- node/POD：本次独立 NHC、纯本地双确认、每成员唯一 online Operation、独立 scheduler/probe、连续稳定窗、最终原子激活及预约释放；原冻结 finalize 请求同键回放。
- 部分成功/原键未知：先保留一成员真实成功、一成员未知；再以原 job/key 查证收敛，online Start 数不增加。
- 业务 probe 失败：保留真实 serving 观察和根预约；没有原补偿授权则不产生 offline。
- 有原授权的补偿：再次明确双确认产生新的 offline Operation。offline 未明时保留先前 serving 观察及预约，随后只查原键，取得独立 EXITED 和明确 drained 观察后释放预约；Delivery 仍 accepted/pending_delivery，不冒充激活。
- NHC 等待期间配置漂移、批准后 TTL/stop/probe Schema 漂移：零新增 serving Start；真实 read-only MCP 工具缺少严格业务 probe 合同时阻断。
- 重启后的稳定窗口和过期采样间隔：保留原件，断档后重新计算连续窗口，不瞬时验证，也不永久卡死。
- native admission 已独立 EXITED=FAILED 时仍保存可能存在的真实 serving 观察，区分 failed 与 unknown，不产生成功 verification。
- 本地 finalize 尾部回执写失败：领域效果和预约释放已经提交后，原请求键收敛，不重发 online，也不重复释放。

最终选定的 14 场证据逐字节复算：11 次实际 serving Start（10 online、1 offline）对应 11 个唯一原键；这些计数不含资格基准 Start。101 份工具请求及 101 份原始 JSON-RPC 响应、16 份 HPL 原始日志、39 条 scheduler/probe raw digest、8 份 verification evidence digest 均已保留或复核。每场有一个真实资格 BenchmarkRun，服务阶段没有追加虚假 BenchmarkRun/TaskRun/Assignment/Input。本夹具的基准也采用合法 typed-owner 命令，因此零 Input 不是对普通基准工作流来源形状的泛化结论。

[完整 manifest 与分场证据](evidence/assistant-b06-20261211/serving-domain/review.json)保留首轮失败及修正记录；新补偿未知分片独立保存，未覆盖首个 14 场原件。早期夹具遗漏 native direct 路由声明、错误假设身份准入返回顺序，均修正夹具；实际发现的补偿采样饥饿、稳定窗断档永久阻塞、等待批准阶段漂移投影和补偿完成后的 ready 标签问题，均回报父负责人修复，测试未放宽门禁。

边界：本分片调用真实后端公开 typed-owner API和 MCP stdio 协议，不证明浏览器/DSH Peer 认证或站点实际上线；UI 角色零业务 wire 是后端角色合同检查。稳定时间使用一致的注入时钟，证明确定性窗口算法，不声称真实业务 uptime。现场尚未声明严格的业务/scheduler probe v1 输出合同，生产接入继续明确阻断，不能把本地协议 fixture 当作 205 的服务质量证据。
