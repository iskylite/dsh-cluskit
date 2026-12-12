# 无界面认知宿主验收入口

`assistant-headless.mjs` 是独立的真实 DSH 宿主验证程序。它使用协议替身模型，只验证模型、只读工具、Session writer、退出和恢复的生命周期。它不代表常驻个人助手或 P2 调度器已经交付，不执行已有 Task、Inbox、Operation、发现计划或 MCP，不连接现场集群。

模型是明确命名的 `cluskit-headless-proof/offline-v1`，不会连接任何模型网关。工具仅有本地只读 `assistant_proof_health`，返回运行代际和任务数量。真实 DSH AgentLoop 执行“模型请求工具 → 工具执行 → 模型输出”，不使用伪造 Session 事件代替调用。

入口复用现有 split control-plane 的 `daemon` 角色锁，所以不能与同目录的 `control-plane.mjs` 同时运行。同目录 UI 角色可读取业务库，但同一个 Session 仍只有一个原生 JSONL writer。锁由内核释放，没有 TTL 抢占。不要在正在运行正式服务的数据目录做本验收；为证明生命周期创建独立目录即可。

使用锁定的 Node 24.22.3，先正常构建插件。在一个新建的私有绝对目录中创建权限 0600 的 `cluskit-control-plane.json`，内容为 `{"version":1}`，然后运行：

```sh
node packages/bundle-cluskit/assistant-headless.mjs \
  --home /绝对路径/独立验收目录 --proof offline
```

标准输出为 JSON Lines。出现 `ready` 只代表宿主和 writer 已就绪，此时模型发送数为零。标准输入提交以下命令才开始有限验收：

```json
{"op":"run"}
{"op":"state"}
{"op":"close"}
```

`run` 最多三个模型步骤，单次输出上限 256 tokens，最长 30 秒；正常结果为两次模型发送、一次工具执行及原生 `turn/end: completed`。启动和恢复均不自动运行旧工作。`--session-id session-headless-proof-案例名` 可指定独立 Session，`--resume` 只恢复它并等待新命令。

`--hold` 将协议替身挂起在真实模型发送阶段，用于测试 SIGTERM 或 SIGKILL。SIGTERM/SIGINT 先取消并等待原生回合终止、flush 日志，再 `AgentHandle.dispose()` 和释放运行角色锁。SIGKILL 的旧事实由 DSH 恢复为 interrupted，不将缺失回执当成功，也不自动重发模型。

另一个终端可用同一 `--home` 加 `--peer-read` 打开独立 UI 角色读者；此读者也必须显式传 `--proof offline`。收到 ready 后发送 `{"op":"try-writer"}`。原宿主存活或 SIGSTOP 时返回 `SessionAlreadyOwnedError`；原宿主正常退出或进程死亡后才可取得 writer。读者不是桌面 UI 替身验收，只验证同角色共享业务库与真实持久化层的 writer 互斥合同。

自动验证命令：

```sh
node node_modules/vitest/vitest.mjs run tests/assistant-headless.test.ts
```

本程序随 bundle 的 `files` 清单发行，直接运行已发布文件，不依赖上游源码。它没有生产模型配置、凭据接入、开机服务注册、Worker Run 调度或运维动作能力。正式 headless 助手须在后续 P2/P7 中接入这些合同，并分别完成真实模型和现场验收。
