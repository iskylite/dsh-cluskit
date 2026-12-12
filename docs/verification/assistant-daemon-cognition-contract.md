# P7 split daemon 认知运行合同

2026-12-11。复用锁定 DSH 0.2.3-alpha.4、现有 `installAssistantRouter` / `installAssistantWorkers`、原 RSI final-wire/Skill/预算/模型槽，未增加调度器、Schema、模型预算或设备授权。

## 配置与受支持范围

同一真实绝对 DSH home 的 `cluskit-control-plane.json`（当前用户、0600）可增加：

```json
{"version":1,"cognition":{"profile":"cluskit-web"}}
```

启动入口仍为 `node packages/bundle-cluskit/control-plane.mjs --home /实际/home`，并要求该进程 `DSH_HOME` 正好等于真实 home。benchmark 原配置可同时保留。未配置 cognition 时仍为零模型发送，ready 显示 `cognitionEnabled:false/cognition_not_configured`。

只读取该 home 已有 `profiles/<profile>/cordis.patch.yml` 中的原 `llm-pi-ai` / `@deepseek-ai/dsh-llm-pi-ai/provider` 配置行，由真实 DSH Loader 和原 provider 解释；不另造模型或端点。profile 名称只允许单个安全目录名；目录不能是符号链接、须当前用户所有且不可被组/其他用户写；配置须单链接普通文件、当前用户所有、0600、至多 1 MiB。拒绝可执行 YAML 标签、别名和不支持的 provider 组合。配置缺失/不安全/初始化失败仅报告稳定 disabled code，不输出配置或凭据。原 DSH credentials-local 按原引用在请求时解析私有凭据，不复制或打印密钥。

本轮明确支持已有 profile 的静态 pi-ai 字典/独立 provider 行。DeepSeek account/official 的完整认证组合、动态 JS 配置、跨 bundle 自定义 provider 和运行中热重载未交付；不可将上述 disabled 状态描述为已接通。修改 profile 后应协调停止两端并重启，持久模型策略仍由原 owner 设置入口管理。模块加载或 `--help` 不启动模型。

## 所有权与生命周期

- daemon 在同一个内核 RuntimeOwner 下装配共享 `createAssistantRuntime`、ActionAuthority、Gateway/Ledger/Ops 和受限 DSH 核心。Router/Worker 自身领取、checkpoint、恢复、预算及 guard 直接复用 embedded 执行器。
- 只创建/恢复已登记的内部 Router epoch / Worker assignment 固定 Session；不装 `sessionController`，不 resolve 显示 root，不装桌面 UI。额外 pre-step 拒绝非内部身份。
- UI role 只受理原话和展示投影，不领取认知段。daemon 定时唤醒原 Router/Worker 的持久队列，UI 退出不停止处理；输出保留在原业务 outbox，显示 JSONL 由 UI 重开后按 projection ID 补投。
- 正常退出先停止认知新领取、取消本地模型、等待两个执行器并 flush/dispose 原生 Session，再等待发现/操作/Gateway 清理，最后销毁 RSI context、释放 RuntimeOwner/角色/store。任何关闭错误仍尝试其余清理，并以 `control_plane_shutdown_failed` 失败退出；不把远端作业标记取消或已退出。
- Skill Action validator 只有一个负责人：启用认知由原 RSI plugin 注册，未启用由 daemon 原同步注册负责。清理时该 validator 保留至 Ops/Gateway drain 后，避免批准动作失去 final guard。
- SIGSTOP 不转移内核锁；SIGKILL 后原 wire/预算保留 unknown/indeterminate，本地 Run 转 interrupted/reconciliation_required，不自动重放已纳入的输入。后续人工核对通过下述持久 owner 命令沿用既有原键协议。

## 定向验证

主线程最终集成：schema24、Node24.22.3，构建、TypeScript、diff-check通过；128文件1029项全量一次全部通过（67.83秒）。[集成证据](evidence/assistant-p7-20261211/integration-final/root-review.json)另保存首轮1027/1028及修正过程：旧桌面测试原先只计一个followup订阅，现实际有followup与原生timeline投影两个独立订阅，精确注册/释放均核为2，原冷root/普通会话/重复投递隔离断言保留。最终客户端区别queued、明确settled/rejected和丢回执；确定拒绝才释放旧请求slot，下次明确点击重新预演，传输未明仍复用原body/key；相关8项回归通过。发布payload检查已将cognition.mjs列为必需文件。

`tests/assistant-daemon-cognition.test.ts` 使用真实 daemon CLI、独立真实 DSH UI-role/公开 Admission 进程、真实 SQLite 与原 pi-ai HTTP/SSE 适配器；只连接临时 loopback 协议替身，无 fixtureRoutes、真实 Magpie、205 或设备调用。

验证：UI 退出后 Router 接受原话、独立 Worker 读取并提交 waiting_user/acceptance_required 报告；显示 root 原生日志 event 数不增加且 writer 可由 UI 接管；daemon 的 Router/活跃 Worker 原生 writer 拒绝第二 writer；SIGSTOP 不抢锁；SIGTERM 后 writer/owner 可重新取得；强杀后未知 wire 不自动重发；无 cognition 配置零 POST。另以关闭故障注入确认各清理阶段均尝试、owner 最后释放。

初次正例使用了不存在的测试状态名 ready_for_acceptance，按现有真实 waiting_user/acceptance_required 修正后通过，未改生产状态或跳过门禁。失败日志保留。真实硬件和真实模型效果不属于本轮证明。

## split UI 人工重判与未知请求核销

新增 owner 只读 RPC `routerControlPreview` / `routerControlReceipt`，原 `retryAssistant` / `resolveRouterAttempt` 在 split 下提交持久命令。预览返回 `previewDigest`、`expectedGeneration`、`expectedBindingRevision`、`expectedPolicyRevision` 和精确 `inputIds`；核销还固定 `batchId/attemptId/note`。预览冻结稳定输入/批次和相关 Task 的 revision/control/ownership，不含每次调用的当前时间。UI 明确点击仍是唯一重判意图；预览不发模型也不另问一次授权。

命令使用既有 `router_owner_actions` 的独立 `kind='cognition_command_v1'`，存储键为 `router-command:<原请求键>`，完整原请求、摘要和 queued/settled 状态与旧 `abandon_unknown` receipt 分开。queued 只表示持久受理；唯一 daemon 在原 Router pump 先读取至多 16 项，重新检查 binding/generation/policy/输入及相关 Task 暂停/版本，再执行精确旧流程。精确释放 deferred 输入或通过绑定当前事务的 Store 调用原 `abandonUnknown`，与命令完成回执在同一事务提交；embedded 旧 API 和原多阶段恢复路径保持。

核销只结束原未明判断、保留原文及 unknown 用量，不自动释放 deferred 输入或重新调用模型。只有随后明确提交 retry 才释放原预览中的精确输入；原 unknown charge 不退款，旧 receipt 不重写。换绑、代际、暂停或预览漂移在提交前拒绝、在消费前记 settled/rejected。原键异参冲突；丢 ACK 时客户端保留同一 preview/body/key，先读原 receipt，再允许原键原体重放，不刷新预览或偷换新命令。queued 时界面明确等待后台，不把入队说成已结束。恢复闭包已把仅有 queued 命令也计入 pending cognition，旧归档不得抹掉它。

split UI 订阅原 peer commit，使用合并微任务和只读 dirty 检查，仅对已加载的当前 display 调用原幂等 project。未打开 display 时不 resolve 根会话，输出仍保留 outbox；daemon 不写显示日志。原 Harness 组件、按钮与布局保持，没有新增 CSS。


本轮控制 seam 最终证据见同目录 evidence/assistant-p7-20261211/daemon-cognition/controls-review.json。当前控制分片 22 项通过加唯一修正后的公共流程 1 项通过，共 23 项唯一项；旧流程/客户端源码分片另 4 文件 23 项通过，queued-only 旧档保护 6/6，最终类型检查通过。公共流程初次只因 guest 已在更早的原生 ACL 拒绝而未匹配预期错误文本；已接受真实前置拒绝，未放宽权限。此前归档测试路径误嵌套触发原有安全拒绝，改为合法非嵌套路径后验证真实保护，失败日志均保留。
