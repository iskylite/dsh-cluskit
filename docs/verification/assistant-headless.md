# 个人助手第二宿主验证：headless 生命周期

状态：真实 DSH 宿主验证通过；协议替身模型，不代表生产常驻助手或现场运维能力通过。验收日期：2026-12-11（Asia/Shanghai）。

入口与复现操作见 [bundle 使用说明](../../packages/bundle-cluskit/assistant-headless.md)，实现为 [assistant-headless.mjs](../../packages/bundle-cluskit/assistant-headless.mjs)，自动验收为 [assistant-headless.test.ts](../../tests/assistant-headless.test.ts)。未访问 205，未接入现场 MCP，未修改上游内核或现有发现 daemon。

## 实际装配

Node 24.22.3 / DSH 0.2.3-alpha.4；实际 Cordis Context、LlmRuntime、AgentRegistry/AgentLoop、SessionStore、JSONL Persistence、Persisted Session Data、Session Projection、SystemPrompt、Tools、Native Tool Registry 和 Checkpoint Policy。使用 `agents.create/resume` 的 `setup` 在发布前注册限制与 prompt，并由最终 commit 重新核对代际和恢复隔离。

模型适配器为显式协议替身，工具是真实注册、真实调度和 Schema 校验的本地只读 health 查询。所有测试使用新建私有目录和独立子进程。业务库仍为原 ops.db，不新增第二业务账本或 Schema。

## 已验证结果

| 场景 | 可核对证据 |
| --- | --- |
| 无 UI 的认知回合 | 启动零模型发送；显式 run 后两次模型发送、一次只读工具执行，原生 tool/call、tool/result、assistant/message 与 completed turn/end |
| 受限工具装配 | 每次实际模型请求的工具集合精确为 assistant_proof_health；setup commit 在 Agent 发布前执行 |
| UI 角色共存 | 独立 UI-role 进程可打开同 home 业务库并读取真实 Session 历史 |
| 活跃 writer 竞争 | UI-role 对同 Session 的 write open 返回原生 SessionAlreadyOwnedError |
| SIGSTOP | 被挂起进程仍持 daemon 角色锁和 Session writer；第二宿主无法启动，也不能抢 writer |
| 正常 SIGTERM | 等待模型取消与 aborted turn/end 落盘，先 dispose scoped world，再发布 writerReleased；随后独立进程取得 writer |
| SIGKILL 与重启 | 内核释放原所有权，旧 user/message、request/header 和 turn/start 保留；resume 产生 interrupted 终态，零新增模型发送与工具执行 |
| 发行输入 | bundle package.files 包含入口和使用说明；运行依赖通过实际已安装包解析，不读取 third_party 源码 |

验收命令：`node node_modules/vitest/vitest.mjs run tests/assistant-headless.test.ts`。三项跨进程测试通过，包含正常回合/交接、挂起/崩溃、在途优雅退出；失败时不删除日志或锁文件。

## 尚未签收的能力

本次证明设计第 24 节要求的第二宿主适配可行性：真实无界面 Agent/工具生命周期与跨进程 writer 合同可运行。没有启用既有助手队列、认知所有权迁移、P2 的 Run/Assignment/Wait、P7 的生产配置与凭据、OS 常驻服务、真实模型网关或现场运维动作。UI-role 读者验证了角色共存和持久化合同；完整桌面 UI 与生产 headless 分工仍需后续联合验收。

与旧 `control-plane.mjs` 共用 daemon 角色锁，因此两个入口不会同时取得同目录调度角色。本 proof 不能接替或伪装已有发现/基准 daemon；正式迁移必须按完整设计中单一推进权、停新派发、恢复对账和 Session writer 交接合同实施。
