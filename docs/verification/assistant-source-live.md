# P0 Source / context 真实模型验收

本项使用隔离的 DSH Web、公开 owner RPC、本地 magpie 及已有 `group/mxflash` 模型。验收仅处理本地资产台账和拓扑产生的内部观测，不连接 205、不访问设备，不执行 MCP、SSH、shell 或子智能体。

## 当前状态

2026-12-11（上海时间），本地预检查和唯一 `group/mxflash` 实际模型场已完成。真实场的业务链路及离线审计结果为 **accepted-with-audit-correction**：原始脚本在业务完成后误把两种不同边界的哈希要求相等；原失败文件完整保留，使用同一批记录离线纠正审计，**没有重发模型请求或修改模型输出**。

真实场通过公开 owner RPC 完成一项 Task、两次 Run / 独立 Worker Session、一个 Question、暂停期间的正式答案和明确恢复，最后产生一份引用真实漂移事件的 ready 报告。Task 最终为 `waiting_user/run`，合同 revision 仍为 1，control revision 经暂停/恢复变为 3；没有调用报告验收、没有创建第二项任务。

| 项目 | 真实结果 |
| --- | --- |
| 实际 magpie POST | 5：Router 1、Worker 4 |
| 真实领域事件 / SourceEvent / context delivery | 2 / 1 / 1 |
| 包含真实只读背景的 Worker HTTP 请求 / ContextManifest | 2 / 2 |
| 背景的输入模式 / ownership revision / InputOwnership | `context` / `0` / 无 |
| Router charge | 1 known、0 unknown；保留 11631 token 预留 |
| Worker charge | 2 known、2 unknown；保留 68692 token 预留 |
| HTTP / wire / charge / armed envelope proof | Router 各 1、Worker 各 4，逐项关联 |
| 实际模型并发峰值 | 1 |
| Source quarantine / 模型工具错误 / 自动验收 | 0 / 0 / 无 |

背景原文、SourceInputRef、来源与订阅版本确实进入两个真实 Worker HTTP 请求；实际 HTTP 中的 Worker 索引摘要和 `frozenInputs` 逐项等于相应 ContextManifest 证明。ready 报告引用了实际 domain drift eventId、node objectRef、`topology_changed` 和公开拓扑预览摘要。context delivery 最终为 `acknowledged`，仅推进该消费者的 delivered/ack 水位，不产生经办权或修改合同。这里通过的是终态报告对已读背景的确认路径；本场没有模型显式调用 ack 或 handback，不将它表述为这两个工具的真实模型验收。

预检查使用公开 `cluskit.ledger/manualRegister` 注册两项离线资产，经过 `previewTopologyEdit/commitTopologyEdit` 提交本地拓扑关系，产生两条真实 `asset_drift_events`。公开 `configureAssistantSource` 为其中的 node 注册 health / auto 来源，实际 consumer 保存一条对应 SourceEvent。Task 为零、模型发送为零、quarantine 为零；host、转发器及临时 profile 均已清理。

第一次预检查误将 SQLite `user_version` 当作项目 schema 版本，脚本随即停止，没有发送模型请求。已改为读取项目真实的 `schema_migrations`，原失败记录单独保留，没有改写失败证据。

首个模型场的 bootstrap 在本地转发器预检处遇到脚本的 `undefined.slice()` 错误，实际 magpie POST 为零、Task 为零。原生 Router 已记录一条 failed wire 和 unknown charge，保留 11631 token 预留，未退款或改写。该场已停止并清理；主线程明确放行修正后的全新隔离场，未重发原批次。

包括 bootstrap 在内，本项实际 magpie POST 仍为 5；持久尝试为 6，其中一条因本地转发预检失败而没有上游 POST。该条 unknown 与真实场的两条 Worker unknown 均保留，不能因没有成功结果而将 reservation 视为零。真实场的 Task 跨 Run 4 次发送、68692 token 预留，没有提高 8 次/131072 的上限。

schema20 兼容修改后已再跑一次[零模型生产者预检查](evidence/assistant-identity-20261211/source-prepare-schema20.json)：真实公开资产与拓扑 API 产生 2 个领域漂移事件，由正式 consumer 持久 1 个 SourceEvent，quarantine 为 0，物理模型发送为 0，全部临时资源已清理。这次预检查不增加上述 5 次真实 magpie POST，也不作为 schema20 的真实模型发送证明。

## 审计边界与离线纠正

锁定版本的 pi-ai 适配器公开的是准备 headers 时的请求守卫接口。`rsi_transport_proofs.payload_sha/body_bytes` 表示**已准入的 DSH envelope**，包含原生消息身份、来源等宿主字段；它不是 SDK 随后序列化的 OpenAI HTTP JSON。该区别已写在生产 `NativeWireProof` 合同中。因此不能要求它与透明转发器观察到的实际 HTTP 字节哈希相等，也不能把它称为直接的 HTTP 字节证明。

原脚本在五次模型请求及 ready 报告完成后错误地加入了这一等值断言，故原始场记录为 failed。主线程确认后，仅用已保存的 HTTP、SQLite 和原生 Session 记录离线复核：

- 每条实际 HTTP 的保存正文均能重建其原始字节数和 SHA-256。
- 根据同一 Session、模型路由、槽为 1 时的请求顺序，以及 native admission 与 HTTP 开始相差不足五秒，将每条 HTTP 关联到唯一 wire、selection、manifest 和 charge；本场五条实际相差均不足 100 ms。
- DSH envelope proof 的哈希等于对应 `wire.envelope_sha256`，记录的 envelope 大小覆盖实际 HTTP 大小；它们不是相同序列化边界。
- Worker 实际 HTTP 内的完整上下文索引哈希等于 manifest / selection digest，`frozenInputs` 的模式、版本、内容哈希和 SourceInputRef 与 manifest 逐项一致。
- 根据透明转发器保存的请求起止时间重新计算 Router 与 Worker 合计峰值，为 1。

此关联依赖本场真实 Session、顺序和时间证据，**不声称 pi-ai 守卫直接认证了 SDK 最终 HTTP 全部字节**。复核文件保存原始证据文件的 SHA-256 和原错误；原始 failed JSON 没有改写。没有启动新的 host、访问网关或重发任何模型请求。独占 host、转发器及临时 profile 均已清理。

## 场景及通过条件

1. 通过公开 owner RPC 设置共享模型槽为 1，每 Task 跨全部 Run 最多 8 次发送、131072 token 保守预留；Router 与 Worker 使用同一已有模型。
2. 正式委托一项只读任务，Worker 读取自己的真实上下文并提出 Question。owner 暂停任务后配置 health Source 和 `context` 订阅。
3. 通过公开资产与拓扑 API 产生真实漂移事件，等待正式 Source consumer 入库并形成 context delivery。事件正文、位置和版本不由 SQL 安排。
4. owner 在暂停期间正式回答 Question，再明确恢复任务。后台消息以 `readonly_background` 进入后继 Worker 的原生模型请求，并形成引用真实 eventId、objectRef、cause、evidenceRef 的 ready 报告。报告不自动验收。
5. 分别核对实际 HTTP 原文的字节数与 SHA-256、原生 DSH envelope proof，以及 ContextManifest 的实际索引摘要和 frozen input proof；按 Session、顺序与时间关联，确认 `inputMode=context`、`ownershipRevision=0`、来源事件及订阅引用一致，不混淆两种序列化边界。
6. 原合同与 contract digest 不变，背景无 InputOwnership；实际 HTTP、wire attempt、charge、armed proof 逐项对账，未知用量保留预留，模型并发峰值不超过 1。

首个失败停止本场，不手工修正模型输出、不重放未明批次、不扩大预算。所有原生记录和失败结果均保存；场次结束清理其独占 host、转发器与临时 profile。

## 证据与复现

- [零模型预检查通过](evidence/assistant-source-20261211/prepare.json)
- [首次 schema 检查脚本错误，零模型且已清理](evidence/assistant-source-20261211/prepare-schema-check-failed.json)
- [首次 bootstrap 预检脚本错误，零 magpie POST，保留 unknown](evidence/assistant-source-20261211/group-mxflash-bootstrap-preflight-failed.json)
- [唯一真实模型场原始证据，保留末尾审计错误](evidence/assistant-source-20261211/group-mxflash.json)
- [同一真实场的离线复核及原始文件 SHA-256](evidence/assistant-source-20261211/group-mxflash-review.json)

脚本 [assistant-source-live.mjs](../../scripts/assistant-source-live.mjs) 不构建项目，默认没有动作；预检查、真实模型场和离线重核互斥。它显式支持 schema19 与 schema20，并保存现场实际版本；本页已有模型证据产生于 schema19，不将后来的版本兼容修改表述为一次新的模型验收。使用本机已有的非 hardened Node 24：

```sh
NODE24=/Users/iskylite/Library/pnpm/store/v11/links/@/node/24.22.3/cc8b1e426e46b6f6f5c1bf9be23193e72de03e854a513a75a32867167932a39c/node_modules/node/bin/node
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-source-live.mjs \
  --prepare-only --out /tmp/assistant-source-prepare.json
```

下列命令会产生真实模型消费，只允许 loopback magpie，模型固定为 `group/mxflash`：

```sh
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-source-live.mjs \
  --run-models --out /tmp/assistant-source-live.json
```

本次已经完成实机验证；现有证据可以离线重核，不必再次消费模型：

```sh
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-source-live.mjs \
  --verify-evidence docs/verification/evidence/assistant-source-20261211/group-mxflash.json \
  --out /tmp/assistant-source-review.json
```
