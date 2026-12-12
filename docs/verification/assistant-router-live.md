# P1 Router 与 205 MCP 刷新实机验收

2026-12-11（上海时间）。本记录分别保存真实 205 只读目录检查，以及真实 DSH Router 的模型链路验收；连接和 Schema 成功不等同于运维作业成功。

## 205 版本与 Schema

已读取私有连接规范，并经 `10.2.209.202` 跳转连接 `10.2.209.205`。实际 `/opt/cluskit/bin/clusmcp --version` 返回：

```text
clusmcp 0.1.1-acceptance-25.20261211+workspace0ccd6fea17e4 (built 2026-12-10T18:22:50Z)
```

随后使用项目实际 Gateway 和 `ssh_stdio` Transport 重新握手、同步 16 个 resident 工具，只授权并调用了两项只读能力：

- `clus_domains({})`：成功，调用回执 `c237adb5-7d73-42b2-bda0-5156bf55ee60`。
- `clus_tool_schema({names:["runc_exec"]})`：成功，调用回执 `ed535bb2-b6b6-47a4-9aab-30f66b8c09ed`。

权威输入 Schema 确认 `runc_exec.auto_import.type` 为 `boolean`，描述为 `Explicitly import additional HPC container defaults and host dependencies`。没有调用 `runc_exec`，没有启动 case/job，没有安装、更新或修改现场设备。

SSH 两端逐连接使用 `hostKeyCheck:false`；CLI 私有 helper 使用用户指定的不校验指纹选项。密码由私有文件在进程内读取，不进入 argv、项目或日志；Gateway 临时加密凭据与业务目录已在检查后删除。

完整证据：[mcp-refreshed-schema.json](evidence/assistant-router-20261211/mcp-refreshed-schema.json)。

## 真实 Router 模型场次

按放行窗口分轮执行：首轮 `group/mxflash` 通过，`group/deekseek-flash` 原话 span 错误后停止；原生 Harness UI 和 propose preflight 完成集成后，只继续剩下两个模型，没有重复消费已成功的 mxflash 场。第二轮 deek 通过，workbuddy 默认配置在输出额度内未产出最终提案，安全中断。随后明确放行一个**全新独立配置场**：通过原生 Policy 选择 `off`，映射实际 HTTP `reasoning_effort:none`，workbuddy 在相同预算下通过。现有三个模型均取得本项成功场，workbuddy 的成功条件是显式无推理配置；默认配置的失败仍保留，不能概括为默认配置全部通过。

每个场次在隔离的真实 DSH Web 中，通过公开 owner RPC 配置 Router 与 Worker 为同一实际模型，共享模型槽为 1。先接收一个离线样本任务，让 Worker 到达明确的有界状态，再向同一 Router epoch 提交混合输入：真实 search/read 查询原任务、暂停精确任务与控制版本、新建另一项任务。

通过场覆盖三个实际 Router 工具、原话片段和稳定 Intent、真实 QuerySnapshot 与代码事实回复、重复受理/判断不重复业务决定、独立 Router Session 与实际 HTTP 内的私有 manifest，以及 Router/Worker 各自的物理发送和持久 wire/charge 对账。Worker 使用只读工具并保留真实状态，本项不声称任务或现场业务验收成功。

| 模型与场次 | 结果 | 实际 Router / Worker 发送 | 业务与审计事实 |
| --- | --- | --- | --- |
| `group/mxflash` | 通过 | 4 / 4 | 同一独立 Router epoch 应用两批；首个 accept 加混合 query/control/accept，共四个 Intent、两个 Task；4 个 QuerySnapshot；实际三工具均成功，无工具拒绝；槽峰值 1 |
| `group/deekseek-flash` 首场 | 失败并停止 | 1 / 0 | 模型给出 113 字符完整 quote，却附 `span:{start:0,end:92}`；持久拒绝为 `proposal_validation_failed`，未创建 Task；未重发 |
| `group/deekseek-flash` preflight 集成后 | 通过 | 4 / 4 | 同一 epoch 两批、4 Intent、2 Task、4 QuerySnapshot；三工具真实成功、0 工具拒绝；Router/Worker 的 wire、charge、armed proof 均各 4，槽峰值 1 |
| `workbuddy/deepseek-v4.1-flash` | 输出额度耗尽，安全中断 | 4 / 2 | 样本已创建且 Worker 产生 Question；混合批的 search/read 成功，但最终请求 `finish_reason:length`，未产生 propose；保留 4 Snapshot 和待核对批次，不应用暂停或新建决定；槽峰值 1 |
| `workbuddy/deepseek-v4.1-flash` 显式无推理新场 | 通过 | 4 / 4 | 新 Session、新消息键；同一 epoch 两批、4 Intent、2 Task、4 Snapshot；8 个 HTTP 请求均带 `reasoning_effort:none`、`max_completion_tokens:4096`，响应 reasoning token 均为 0；全部 wire/charge/armed proof 对账，槽峰值 1 |

通过场中，查询回复逐字等于真实保存的 `router_query_snapshots.result_json`，不是模型生成的回复；精确暂停只增加一次控制版本，重复受理与显式重试没有重复 Task、Intent、控制记录或新 Router 发送。首个 Task 最终为 `interrupted/pause`，新 Task 为 `waiting_user/run`，未调用业务验收。Router 的 4 次真实 HTTP 转发与 4 条 wire、4 条 charge、4 条 armed transport proof 一致；Worker 的 4 次转发与 4 条 charge 一致。

`group/mxflash` 的 Router charge 为 1 条 known、3 条 unknown，Worker 为 2 条 known、2 条 unknown。缓存 usage 字段组合不能精确结算的请求仍保留完整 reservation；未知 usage 不视为免费，也不重置额度。Worker 额度配置为**每个 Task 跨 Run 累计**最多 8 次发送、131072 token。

第二轮 deek 的 Router/Worker 分别为 4/4 条 unknown charge，reservation 分别保留 71166/47322 token；workbuddy 默认失败场分别为 4/2 条 unknown，保留 72299/23870 token。显式无推理成功场，Router/Worker 各为 1 known、3 unknown，原预留记录分别为 67400/47361 token。各场没有 `reserved` 状态悬挂。包括全部成功和失败场，P1 实际共发送 **31 次：Router 17、Worker 14；known 6、unknown 25**。所有发送都保留在证据中，没有将失败发送排除计数。

首轮失败场保留了原始 HTTP、模型 tool arguments、真实 JSONL 与只读 SQL 审计。`assistant_router_propose` 当次先返回 `stored:true`，随后 commit 的原话校验拒绝非法 span；模型当时没有获得纠正该语义错误的机会。第二轮使用 preflight 集成后的正常生产工具，但该场没有再次提交错误 span，因此不将它表述为“已实测模型 span 自纠正”。没有修改模型输出、放宽校验或安排 SQL 业务成功。

workbuddy 的具体失败在第二批第三步，即该场第 4 个 Router POST。实际请求为 `max_completion_tokens:4096`，没有 `max_tokens`，也没有显式 `reasoning`/`reasoning_effort` 参数。HTTP 为 200，响应 `finish_reason:length`，报告 `completion_tokens:4096`、`reasoning_tokens:4096`；原生 JSONL seq 44 仅有 reasoning 块，并带 pi-ai `thinkingSignature:reasoning_content`，没有最终文本或工具调用。代理记录为 `consumer_finished`，没有观察到独立 `[DONE]` 标记；原生 turn 明确以 `max-tokens` 结束，没有 Guard 拒绝或未解释的传输异常。

本地网关该模型目录声明 `context_window:1000000`、`max_output_tokens:128000`，支持 reasoning levels `none/low/high/max`；隔离 provider 使用显式 65536 的上下文窗口。本次实际请求触及的是配置的 4096 输出上限，且全部被报告为推理 token，并未触及网关目录的最大输出或上下文上限。系统保留 `router_no_valid_proposal` 待核对记录、将 epoch 标记为 `interrupted`，混合批仍为 `prepared`，没有自动重发。唯一 Task 仍为 `waiting_user/run`，没有暂停它、创建第二项任务或验收业务。

后续新场使用 SDK 的正式能力映射：临时 provider 如实声明 `reasoningEfforts:{off:"none",low:"low",high:"high",max:"max"}` 和公开 OpenAI compat；公开 `savePolicySettings` 为 Router/Worker 都选择 canonical `reasoningEffort:"off"`。CLI `--reasoning-effort none` 表示目标网关语义，SDK 的名称为 `off`。代理在实际向 magpie 转发前检查 HTTP 确有 `reasoning_effort:"none"` 且 `max_completion_tokens:4096`；若未应用就拒绝转发，不绕过能力校验。8 次真实请求全部符合该条件，全部 HTTP 200/tool_calls，provider 报告 reasoning token 均为 0。新场两个 Task 最终分别为 `interrupted/pause` 与 `waiting_user/run`，没有业务验收。

该新场没有更改原先未明批次、没有释放旧 unknown reservation，也没有提高任何预算：模型槽仍为 1，输出仍为 4096，Worker 每 Task 跨 Run 仍为 8 次/131072 token。它使用新的隔离源 Session、Task 和消息键，不是原批次的自动重发。

全部场次的独占 DSH host、HTTP 转发器和临时 profile 均已关闭/删除，第二轮证据包含 `cleanup` 三项确认；已只读核对无遗留验收进程。本轮后续验证没有访问 205。

场次证据：[group-mxflash.json](evidence/assistant-router-20261211/group-mxflash.json)、[group-deekseek-flash-initial-failed.json](evidence/assistant-router-20261211/group-deekseek-flash-initial-failed.json)、[group-deekseek-flash-after-preflight.json](evidence/assistant-router-20261211/group-deekseek-flash-after-preflight.json)、[workbuddy-deepseek-v4.1-flash-length-failed.json](evidence/assistant-router-20261211/workbuddy-deepseek-v4.1-flash-length-failed.json)、[workbuddy-deepseek-v4.1-flash-explicit-none.json](evidence/assistant-router-20261211/workbuddy-deepseek-v4.1-flash-explicit-none.json)。请求参数、实际目录和原生响应证明另见 [workbuddy-length-diagnostics.json](evidence/assistant-router-20261211/workbuddy-length-diagnostics.json)。

## 可复现脚本

[assistant-router-live.mjs](../../scripts/assistant-router-live.mjs) 不执行构建，默认无动作；必须明确选择 `--mcp-only` 或 `--run-models`，两者互斥。模型默认只跑 `group/mxflash`，首场失败停止后续模型，避免盲目消耗额度。

本机已有的独立非 hardened Node 24：

```sh
NODE24=/Users/iskylite/Library/pnpm/store/v11/links/@/node/24.22.3/cc8b1e426e46b6f6f5c1bf9be23193e72de03e854a513a75a32867167932a39c/node_modules/node/bin/node
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-router-live.mjs \
  --mcp-only --out /tmp/assistant-router-mcp.json
```

实际模型路径只允许 loopback HTTP magpie 网关；需要先完成项目正常构建，再显式执行：

```sh
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-router-live.mjs \
  --run-models \
  --models group/deekseek-flash,workbuddy/deepseek-v4.1-flash \
  --out /tmp/assistant-router-live-flash-final.json
```

`group/deekseek-flash` 保留网关实际 ID 的原拼写。模型验收不访问 205；205 模式不发送模型请求。

显式无推理独立场的实际命令为：

```sh
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-router-live.mjs \
  --run-models --models workbuddy/deepseek-v4.1-flash \
  --reasoning-effort none --out /tmp/assistant-router-workbuddy-none.json
```

该参数只允许单独的 workbuddy 场，明确区分 CLI `none`、SDK Policy `off` 和 HTTP `reasoning_effort:none`。此命令会产生新的真实模型消费，现有证据已经归档，本次验收结束后未继续发送。
