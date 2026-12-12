# 个人运维助手实机接入验收

2026-12-11，首批落地验收。此记录区分真实设备适配器、真实模型链路和助手公共宿主入口，不将连通性等同于完整运维交付。

## 205 MCP 只读接入

已通过项目实际 `Gateway` 和 `ssh_stdio` Transport，经 `10.2.209.202` 双跳连接 `10.2.209.205` 的 `/opt/cluskit/bin/clusmcp`。两个 SSH 端点按用户偏好使用每连接 `hostKeyCheck:false`；密码只从私有 infra 目录读取，保存在验收进程内存和临时 Gateway 的加密凭据槽，结束时删除临时目录。

实际握手协商为 MCP `2026-07-28`。progressive 模式目录有 16 个常驻工具，`clus_domains` 返回 7 个可用域：`clusconf.exec`、`clusconf.config`、`clusconf.oob`、`clusbench.core`、`clusbench.runc`、`clusops`、`clussoft`。

验收只授权 `clus_domains`、`clus_search_tools`、`clus_tool_schema`、`task_list` 四个只读工具；已分别检查 domain、搜索 inventory 能力、获取权威 Schema、读取真实运行中作业。inventory 搜索返回 4 项。实际调用均经过 Schema 核验、项目授权守卫、结果归档和持久 MCP 回执，未授予普通会话。

## 本地 magpie 与真实 DSH 模型链路

网关为 `http://127.0.0.1:3425/v1`。使用网关现有模型，未新建模型、账号或订阅；`group/deekseek-flash` 按网关实际 ID 保留原拼写。调用使用锁定的 DSH `0.2.3-alpha.4`、其实际 `llm.prepareCall/stream` 和发行的 `@deepseek-ai/dsh-llm-pi-ai` 适配器。

每个模型执行两次发送：第一次由模型生成唯一 `task_list({status:"running",limit:5})` 工具调用；运行时只允许该工具与精确参数，经项目 Gateway 到 205 获取真实回执；第二次把真实工具结果交回模型，核对返回 JSON 的 `checked=true`、`writes=false` 及准确的 `total`。超时、非 stop/tool-calls 结束、多余调用、参数偏离或错误答案均判失败。

| 模型 | 实际发送 | 实际 205 只读调用 | 用时 | 结果 |
| --- | ---: | ---: | ---: | --- |
| `group/mxflash` | 2 | 1 | 5,458 ms | 通过，准确核对 `total=2` |
| `group/deekseek-flash` | 2 | 1 | 3,704 ms | 通过，准确核对 `total=2` |
| `workbuddy/deepseek-v4.1-flash` | 2 | 1 | 2,146 ms | 通过，准确核对 `total=2` |

对应实际工具回执：

- `group/mxflash`：`39ca3161-61d5-4272-bbc2-72ef6545acfd`。
- `group/deekseek-flash`：`be3ad9cd-7338-45fe-81d6-d9c40b9a5be1`。
- `workbuddy/deepseek-v4.1-flash`：`80a92b06-c6bb-4ffe-b120-37a454ff275c`。

持久证据文件 [group 实测](evidence/assistant-20261211/mcp-group.json) 和 [flash 实测](evidence/assistant-20261211/mcp-flash.json) 保存了接入配置元数据、逐调用 ID/结果摘要、逐模型发送数、消息字节数/摘要、用量及错误。临时业务库已清理，证据文件不包含密码或账号密钥。

## 可复现命令

验收脚本为 [assistant-live-acceptance.mjs](../../scripts/assistant-live-acceptance.mjs)。这是显式实机命令，不加入默认测试，避免 CI 意外访问现场或消费模型额度。

```sh
NODE24=/Users/iskylite/Library/pnpm/store/v11/links/@/node/24.22.3/cc8b1e426e46b6f6f5c1bf9be23193e72de03e854a513a75a32867167932a39c/node_modules/node/bin/node
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/build-plugins.ts
"$NODE24" scripts/assistant-live-acceptance.mjs \
  --out /tmp/assistant-live-acceptance.json
```

默认验证上述三个模型，也可用 `--models group/mxflash,workbuddy/deepseek-v4.1-flash` 指定现有模型。`--mcp-only` 只验收真实 MCP 接入；`--gateway` 仅允许 loopback HTTP 网关。Node 使用项目锁定的 24 系列；本机默认 `node` 是 26，示例使用 pnpm 已安装的独立 `24.22.3`。ChatGPT 自带的 Node 24 可运行独立模型脚本，但其 hardened runtime 会阻止部分宿主原生扩展加载，不能用于完整构建和 Web 宿主验收。

## 助手公共宿主入口

已另外启动隔离的真实 DSH Web，使用实际 owner token 交换和 HTTP Typert RPC 完成 `openAssistant` → `admitAssistant` → 内部 Router → 校验提交 → 原生 Session 投影的完整公共 API 路径。使用公开 `savePolicySettings` 配置模型，未通过 SQL 安排输入、任务或决定；SQL 仅用于只读核验结果。

`scripts/assistant-live-acceptance-host.mjs` 的 loopback 转发器原样转发请求到真实 magpie，仅记录实际 HTTP 发送次数、模型 ID、字节数、摘要及工具名，不提供模拟回复。每个模型各提交一项独立委托：作业核对、硬件 SN 核对、软件版本盘点。

| 模型 | 真实 Router 发送 | 实际请求字节 | 模型工具 | 持久决定 |
| --- | ---: | ---: | --- | --- |
| `group/mxflash` | 1 | 1,702 | 空 | 创建 1 个待执行任务 |
| `group/deekseek-flash` | 1 | 1,986 | 空 | 创建 1 个待执行任务 |
| `workbuddy/deepseek-v4.1-flash` | 1 | 2,196 | 空 | 创建 1 个待执行任务 |

另外核对了以下行为：

- 无模型模式下原文已持久，公共时间线可查询，同键同内容返回原 admission；显式重试仍为 0 次模型发送。
- 每条无归属输入只产生一个 Task/own 归属，未广播到既有任务。
- 携明确 `taskId` 和当前合同/控制版本的补充直接归属该任务，0 次模型发送、一个 owner。
- 已提交输入再次 `retryAssistant` 时 0 次重发；最终为 3 个 Task、3 个 route batch、0 个 Operation、0 个外部 Wait。
- 原生 Session 持久投影为 7 条、7 个唯一消息 ID；投影 outbox 未投递数为 0；未触发普通会话的 `turn/start`、`user/message` 或 `assistant/message`。

完整证据已保存为 [公开宿主实测](evidence/assistant-20261211/public-host.json)，包含真实原文、输入/任务/批次引用、实际请求摘要和计数。复现使用同一独立 Node 24：

```sh
PATH="$(dirname "$NODE24"):$PATH" "$NODE24" scripts/assistant-live-acceptance-host.mjs \
  --out /tmp/assistant-live-host-acceptance.json
```

该脚本创建临时私有 profile，使用真正的 JSONL 持久后端（配置 `compression:none` 便于核验），结束后删除临时业务目录。模型回复明确区分“已登记任务”与“已执行核查”；本验收没有执行这些新建任务。

## 验收边界

以上通过的是实际适配器、只读工具和真实 DSH 模型工具链。尚不证明 P2 Worker/Wait、P3 Operation、生产写入、故障修复或 T49/T50 完整交付。未执行任何设备写入、重启、负载基准、实际服务上下线或自动维修。

助手公共宿主路径已按上节单独验收。headless 认知宿主、跨进程 writer、后台模型生命周期和恢复故障注入仍需按后续阶段单独验收，不用本次 Web 宿主结果代替。
