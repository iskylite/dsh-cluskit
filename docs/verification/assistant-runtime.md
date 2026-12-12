# P2 只读任务运行时验收

2026-12-11。基线为[个人运维助手完整设计](../个人运维助手-完整设计.md)的 Run / Assignment / Worker / Wait / 依赖 / 预算合同。此记录签收当前 embedded 只读链，不代表完整设计或生产 daemon 已完成。

## 可调用闭环

公开 owner `admitAssistant` → 原文与输入持久 → 有界 Router `accept` → 同事务 Task 合同与首个 Run → 唯一 cognition owner 领取 Assignment → 独立 DSH 执行 Session / 工作目录 → 固定 MessageId 投递与持久 flush → 实际 RSI wire gate → scoped 工具 → 原报告先保存再应用 → 问题/等待/ready → owner 答复或明确验收。

新通用任务采用 schema 14，不回填或重新解释历史领域任务。`Task.session_id` 始终是来源时间线；执行会话通过 Assignment 关联。只读 Worker 仅有四个工具：读取自身上下文/材料、保存检查点、提交结构化报告、提出信息问题。继承的 shell、通用 MCP 和子智能体不开放。Question 不构造设备批准或人工验收。

右侧「事项详情」提供真实问题表单和报告验收按钮。报告 ready 时保持 `waiting_user`；owner 对精确报告、合同和控制版本提交后才完成任务。普通对话不会隐式回答其他任务，也不能用一句“已完成”代替验收。

## 调度与恢复依据

- cognition 的 SQLite 内核锁决定唯一 owner；不按 heartbeat/TTL 抢占。split UI 不装配消费者、时钟或第二观察者。
- 模型槽与 Worker 驻留分别计数。Router、Worker 和私有辅助发送共享槽；等待中的 Worker 释放模型槽及无必要驻留。实际模型策略在最终发送前核对。
- Run 冻结合同、控制、恢复代际、策略与精确输入。投递使用固定消息 ID，按真实原生历史核对 delivered / included；报告应用后才结清 handled。
- 暂停中补充及问题答案只落库。恢复 CAS 连点只晋升一次；旧中断 Run 的未处理输入及附件继续可达。已读内容标记 `included_context`，不冒充新输入。
- 报告先落库再应用。重启应用已存原结果，旧 fence 迟到结果只留证。新内核 owner 可退役已退出旧本地消费者的 Assignment，保留投递、Session 和未知扣费；任务待核对，用户明确「恢复推进」才建立新 Run。此依据不能证明远端 Operation 已退出。
- 等待默认 all-join。时间、期限、依赖与原 Operation 可信退出有实际消费者，重复事件不多建后继；每轮最多扫描 50 项并轮转。未接通检查器的 resource Wait 明确拒绝。
- 计费复用真实 `rsi_wire_attempts`，每个物理重试单独计入。同一 Task 跨所有 Run 累计预算，unknown 不退款、重启和后继不清零。
- 未结 Task、Assignment、结果阻止助手换绑。恢复旧归档时，未结输入/执行/等待/问题/结果/未知用量及其合同、材料、RSI 和原生文件证据必须在归档中精确表示；拒绝发生在覆盖之前。全结清、用量已知的历史不会单独永久锁住人工恢复。

## 验收层次

Node 24.22.3 下，集成构建和完整 Vitest 为 **79 文件、651 项通过**；全项目 `pnpm typecheck` 通过，`git diff --check` 通过。P2 新专项包含存储 20、发送/材料 guard 12、宿主 9、恢复 14 项。相关浏览器回归 **4 项通过**；没有以此宣称整套历史 E2E 已通过。

存储专项覆盖非空 13→14 迁移、固定消息、结果重放、合同与归属、暂停补充/答案、queued 和 included 恢复、材料范围、all-join、公平扫描、预算和换绑。恢复专项使用实际归档，验证缺失活证据的旧备份被拒绝，精确快照可恢复并进入隔离。

宿主专项在真实 Cordis 插件 scope、DSH Agent/Session 与 RSI 下运行，显式声明生产依赖。崩溃项使用真实子进程：三项在途执行占满驻留后 SIGKILL，重启零自动模型发送、零旧 Agent 恢复，保留三个固定投递和 unknown charge，随后用户明确继续仅建立一个后继。

浏览器专项通过真实 Web 和公开 owner RPC 完成问答与验收，模型使用明确的 loopback 协议替身。实际侧栏截图已保存并查看：[问题](evidence/assistant-20261211/worker-question-desktop.png)、[待验收报告](evidence/assistant-20261211/worker-ready-desktop.png)。另回归无模型受理、丢回执同键重试、刷新、分页/轮询和普通会话隔离。

真实 magpie 的三个已有模型分别完成三任务场次，输入、HTTP 发送、Task/Run/Assignment/问题/报告/验收及用量逐项留证，详见[三模型实机验收](assistant-runtime-live.md)。此层没有使用模拟模型回复；54 次实际发送中 Worker 48 次，与 wire/charge/proof 一致。41 条 usage 未可靠确认，保守保留，不能据此报告精确 token 或费用。

## 继续实施的边界

本轮未使用 205 的升级窗口，也没有执行设备变更或负载基准。前轮 205 MCP 只读接入记录仍在[原实机验收](assistant-live-acceptance.md)，升级后的 Schema 需要放行后重新核对。

P0/P1 尚缺通用 Source/订阅与 handback 实际消费者、逻辑助手和展示绑定分离、稳定多 Intent、真实 Router epoch/checkpoint、有限检索/QuerySnapshot、混合 query/委托/control/revise。当前独立 `prepareCall` 不能冒充常驻 Router epoch。生产 headless、Watchdog、统一动作批准/Operation/预约、领域迁移与 T49/T50 现场完整业务仍未完成。
