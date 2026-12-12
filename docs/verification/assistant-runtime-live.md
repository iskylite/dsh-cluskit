# P2 Task/Run/Worker 真实模型链路验收

2026-12-11（上海时间）。本次通过隔离的真实 DSH Web、公开 owner Typert RPC、本地 magpie 和现有模型，完成 Task → Run → Assignment → 独立 Worker → Question/Wait → owner 答案 → 后继 Run → ready → owner 验收。没有通过 SQL 安排业务成功。

本轮只访问本地 magpie `http://127.0.0.1:3425/v1`，没有连接 205，没有配置 MCP、SSH、shell 或子智能体。任务处理的是委托中明确提供的离线温度样本；报告不代表现场设备状态。

## 实际结果

每个模型单独启动一个临时 DSH profile，执行三项独立任务。模型槽设置为 1、最大 Worker 驻留为 2、每 Task 跨全部 Run 累计最多 8 次模型发送、累计保守 token 预留上限 131,072；进入后继 Run 不重置预算。设置由公开 `runtimeSettings/configureRuntime` 提交，模型由公开 `savePolicySettings` 配置。

| 模型 | Task | Run / Assignment | Question / ready / owner 验收 | Router 发送 | Worker 实际发送 | wire attempt / charge / armed proof | 实际总模型峰值 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `group/mxflash` | 3 | 6 / 6 | 3 / 3 / 3 | 2 | 12 | 12 / 12 / 12 | 1 |
| `group/deekseek-flash` | 3 | 6 / 6 | 3 / 3 / 3 | 2 | 18 | 18 / 18 / 18 | 1 |
| `workbuddy/deepseek-v4.1-flash` | 3 | 6 / 6 | 3 / 3 / 3 | 2 | 18 | 18 / 18 / 18 | 1 |

`group/deekseek-flash` 为网关实际 ID，保留原拼写。三个成功场次共 9 个 Task、18 个 Run、18 个独立执行 Session、9 个问题、9 份 ready 报告和 9 次 owner 验收。真实 HTTP 发送共 54 次，其中 Router 6 次、Worker 48 次；Worker 的 48 次发送与持久 `rsi_wire_attempts`、`run_model_charges` 和 `rsi_transport_proofs` 逐项对应。

发送计数来自原样转发到实际 magpie 的 loopback HTTP 转发器。转发器只观察请求、SSE tool calls、finish 和 usage，不提供模拟模型回复。并发按实际 HTTP 开始/结束记录，Router 与 Worker 合计峰值为 1。

## 已核对的产品行为

1. **三任务等待不会占住模型槽。** 三个独立 Worker 都真实调用 `assistant_worker_context`，随后用 `assistant_worker_question` 提出本任务的问题。三个任务均到达自己的 user Wait；在 owner 答案到达前，所有 Assignment 已结束驻留，后面的任务仍能得到模型槽。
2. **个人时间线输入不广播。** 一条明确的普通闲聊由 Router 判断，未产生任何 task ownership，没有替三个任务回答问题，也没有新建它们的 Run。这里允许必要的 Router 请求，不把“未广播”等同于“不调用 Router”。
3. **暂停仍能收件和保存答案。** 暂停任务 A 后，用 `submitFollowup` 提交指定任务补充，再经 `answerRuntimeQuestion` 回答原问题。两者都落库，重复答案复用原回执；暂停期间新增 Run 为 0，新增模型发送为 0。
4. **恢复连点只产生一个后继。** 三次携同一旧 control revision 的恢复请求中，合法 CAS 生效，其余请求得到旧版本回执。每个任务最终只有两个 Run。暂停中补充只冻结到一个后继 `run_inputs`，且它的唯一标记真实出现在模型 ready 报告里。
5. **问题答案不重新经过 Router。** 三个原问题各由正式 owner RPC 回答，Wait group 关闭后直接建立唯一后继；后继真实读取任务上下文，再用 `assistant_worker_report(kind=ready)` 提交报告。问题数量始终为每任务一个，没有重复询问。
6. **ready 不自动验收。** 三个任务均先保持 `waiting_user`，此时 `task_acceptances` 为 0。只有公开 `acceptRuntimeReport` 的精确报告/合同/控制版本提交后，任务才变为 completed；同键重试返回原验收回执。
7. **执行历史和计费可对账。** Task 保留原个人时间线 Session；所有 Assignment 使用不同的独立 Worker Session。实际发送、wire attempt、charge 和 transport proof 数量相同，失败的模型工具尝试也计入，没有退款或归零。

每个场次都保存了真实原文、公开 RPC 入参/回执、任务/Run/Assignment/fence/Wait/报告/验收引用、最终业务表快照、实际模型请求摘要和工具调用。SQL 只用于读取和核验这些事实。

## 模型错误与预算未知

`group/deekseek-flash` 和 `workbuddy/deepseek-v4.1-flash` 在每个 Run 的首次 context 调用中多传了 `requestKey`。严格 Schema 正确拒绝；模型看到错误后去掉该字段，成功读取上下文并继续完成任务。每个场次有 6 次这样的拒绝，额外 6 次模型发送全部进入 wire 和 charge 记录。验收要求每个 Run 至少有一次成功的实际 context 读取，不要求模型的每一次尝试都正确。

三场中 usage 不能可靠结算的 charge 分别为 6、17、18 条，合计 41 条。它们保留为 `unknown` 并维持保守预留，没有被当成零消耗或退款；实际发送数已由 HTTP 和持久记录准确对齐。本记录不声称精确 token 用量或费用，也不从这些小样本推导吞吐/SLA。

第二模型初次验证的最后一个检查误要求“所有 context 调用都成功”，因此验收脚本先标记失败。随后使用已经保存的真实 HTTP、SQLite 和原生 Session 记录离线复核：六个 Run 均有成功读取，全部结构化报告和正式验收已经发生，错误尝试仍完整保留并计费。没有重发该模型请求，也没有改写业务状态。复核证据保存原文件摘要、原错误和复核方式；原始文件同时保留。

## 现场发现并修正的问题

首次两次真实 Web 验收均在 Worker 第一条模型请求之前失败：Router 已创建三个任务，Worker 的 `session_lookup` 返回泛化 Error，wire/charge 为 0。最终定位到 ops-ui Cordis 插件没有声明 `sessionPersistence` 注入；直接使用 root Context 的协议 fixture 没有暴露该限制。实现负责人补充真实 plugin/bundle 依赖，并完善跨 realm 错误识别与安全阶段诊断后，第三次同模型通过。

此外，实施期间核对并纠正了暂停答案被拒绝、等待后继漏冻结暂停补充的边界。真实模型场次验证了修正后的公开路径；相关状态机与恢复细节仍由专项测试分别验收。

## 证据文件

- [group/mxflash 成功场次](evidence/assistant-runtime-20261211/group-mxflash.json)：2026-12-11 02:07:03–02:08:40，上海时间。
- [group/deekseek-flash 复核结果](evidence/assistant-runtime-20261211/group-deekseek-flash.json) 与 [未经改写的原始记录](evidence/assistant-runtime-20261211/group-deekseek-flash-original.json)：实际业务场次为 02:09:25–02:10:01；复核不发送模型请求。
- [workbuddy/deepseek-v4.1-flash 成功场次](evidence/assistant-runtime-20261211/workbuddy-deepseek-flash.json)：02:12:05–02:13:16。
- [首次宿主失败](evidence/assistant-runtime-20261211/bootstrap-before-inject-fix.json) 与 [明确 session_lookup 阶段的失败](evidence/assistant-runtime-20261211/bootstrap-session-lookup-failure.json)：这两次纠错场次各有 1 次 Router 发送、0 次 Worker 发送，未混入成功场次统计。

证据内的 `at/startedAt/finishedAt` 使用带 `Z` 的 UTC 时间；上面的人读时间已换算为上海时区。临时业务目录在场次结束后删除。证据不含 owner token、密码、API 密钥或可复用认证材料。

## 复现

使用项目锁定的非 hardened Node 24。下列路径是本机已有的独立 `24.22.3`；不要用本机默认 Node 26 或带原生扩展加载限制的应用内 Node 启动完整宿主。

```sh
NODE24=/Users/iskylite/Library/pnpm/store/v11/links/@/node/24.22.3/cc8b1e426e46b6f6f5c1bf9be23193e72de03e854a513a75a32867167932a39c/node_modules/node/bin/node
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/build-plugins.ts
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-runtime-live.mjs \
  --models group/mxflash,group/deekseek-flash,workbuddy/deepseek-v4.1-flash \
  --out /tmp/assistant-runtime-live.json
```

[assistant-runtime-live.mjs](../../scripts/assistant-runtime-live.mjs) 默认只运行 `group/mxflash` 三任务场次，首场失败后停止后续模型，避免无效消耗额度。`--gateway` 只允许 loopback HTTP 地址。

已保存原生 Session 原件的证据可完全离线重核，不启动 DSH、不访问网关：

```sh
"$NODE24" scripts/assistant-runtime-live.mjs \
  --verify-evidence docs/verification/evidence/assistant-runtime-20261211/group-deekseek-flash-original.json \
  --out /tmp/assistant-runtime-rechecked.json
```

## 边界

这份记录签收的是 P2 本地只读认知运行时的真实模型公共 API 路径和上述控制/等待/验收场景。Web 控件点击、崩溃/重启、旧 fence 迟到、依赖 join、超时及 headless 跨进程生命周期需看各自专项验收，不能用本次结果替代。

本轮没有执行现场运维任务，没有验证 P3 通用设备写 Operation、远端取消/退出、实际业务上线或 T49/T50 完整交付。
