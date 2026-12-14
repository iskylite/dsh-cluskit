# 无桌面的运维控制面

未启用时保持原行为：桌面独占 ops.db 并推进任务。要让关掉桌面后仍运行基准、原键对账、收证据与定时发现：

1. 正常退出此资料目录的旧桌面。在**同一个真实 DSH home** 下创建 `cluskit-control-plane.json`，属主为当前用户、权限 0600。仅启用资产发现写 `{"version":1}`；要跑基准，增加 `"benchmark": {...}`，直接复制现有 `cluskit-ops-engine` 配置里的完整 benchmark 对象（已有 cluskit_stdio / fixed_http / mcp_directory 之一及 limits）。不要把密钥写进此文件。若使用 bearerEnv，两端须安全提供相同的凭证来源。MCP 授权、目录与节点拓扑仍来自此 home 的 ops.db。桌面若已有独立 benchmark 配置，必须与此文件一致，否则拒绝启动。改连接配置先停止两端。
2. 用本用户的 Node 24.22.3 运行已构建的工作区或 sealed kit 中的入口：
   ```sh
   node packages/bundle-cluskit/control-plane.mjs --home "/实际/DSH/home"
   ```
   看到 `"state":"ready"` 表示已独占调度权，不代表提供方已连通。未配置 cognition 时不会创建 UI 会话或调用模型。显式启用 cognition 后只运行已登记内部 Router/Worker，仍不创建显示 root 会话。需常驻时，用 launchd LaunchAgent（ProgramArguments 分别为 Node、上述脚本、--home、真实 home 的绝对路径，RunAtLoad 与 KeepAlive 为 true），或 systemd --user（ExecStart 同上、Restart=on-failure）托管。不要以 root 运行，不要清理或复制锁文件。CLI 在前台运行，SIGTERM/SIGINT 等待在途回调结束再交出所有权。退出终端不会自动注册系统服务。
   如果从 macOS 桌面包运行，使用实际 App 的绝对路径；脚本和 Node 均已随包安装，无需另装 Node：
   ```sh
   APP="/Applications/DeepSeek OPS-HARNESS.app"  # 若装在 ~/Applications，改为实际路径
   RES="$APP/Contents/Resources"
   "$RES/runtime/primary-runtime/dependencies/node/bin/node" "$RES/cluskit/packages/bundle-cluskit/control-plane.mjs" --home "/实际/DSH/home"
   ```
3. 重新打开同一资料目录的桌面即可操作。Finder 启动无需 shell 环境开关。预演/审批/入队是前台操作；自动派发、按原请求键核对、收证据、定时发现只在 daemon 推进。UI 掉线不更改物理占用；daemon 停机期间队列保留，不回落到第二套调度。需要离线备份、恢复或切回原模式时，正常停止两端；切回原模式仅移走 opt-in 配置，不移动或删除 ops.db。

两种进程分别持唯一本地 SQLite 内核角色锁，一起持原 owner.sqlite 共享锁；旧客户端、离线备份/恢复需要同一文件的排他锁。锁没有可抢占的 TTL，SIGSTOP 不会失权，进程死亡由内核释放。业务、世代、物理占用、不可变请求键仍只记在 ops.db；锁目录仅含协调锁和配置摘要，不是第二套账本。仅限同一用户、同一主机、本地文件系统，不是跨主机 HA。

分离模式的 Dock 读取 daemon 已提交的状态、已落库的图形观测和最终测量；查看图表本身不会向集群请求新的临时实时采样。用户明确点击“按原请求键查证”则是向同一 outbox 排入查证意图（不是结果回执），后台按原 provider/request_key 办理。桌面负责原话受理、授权和显示投影；未配置 cognition 时无人在线不会开启模型会话。显式启用 cognition 后，daemon 可在 UI 离线时运行受限内部 Router/Worker，原生 root 时间线待 UI 重开再补投。


## 可选后台认知

要继续使用已有 profile 的 pi-ai 模型，在同一文件增加 `"cognition":{"profile":"cluskit-web"}`，并使进程的 `DSH_HOME` 与 `--home` 指向同一个真实绝对目录。daemon 只读取该 home 已有 `profiles/cluskit-web/cordis.patch.yml` 中受支持的静态 pi-ai provider 行；目录当前用户所有且不可被他人写，配置文件为单链接普通文件、0600。凭据仍由原 DSH credentials-local 按引用请求时解析，不在此文件另填密钥。配置缺失或不支持时 ready 明确显示 `cognitionEnabled:false` 与稳定 reason，不猜模型。

启用后复用 embedded 同一 Router/Worker、RSI 最终发送守卫、Skill、模型槽和 Task 预算。UI 只提交与投影；daemon 不装 sessionController，也不 resolve 显示 root。SIGTERM 先停新领取并取消本地模型、flush/关闭内部 Session，再排空操作、关闭 Gateway，最后交出锁。SIGKILL 后未知 wire 保留 unknown/indeterminate，输入不会自动重发。当前只支持同用户、同机、静态 pi-ai profile；账号认证组合、动态 JS provider、热重载未交付，profile 更新需协调停两端重启。详见项目 `docs/verification/assistant-daemon-cognition-contract.md`。

**Web 分离模式的会话格式**：双方须用同一个真实 DSH_HOME，沿用原生 sessions 目录。rc.1 默认 zstd；原来是明文的部署要保留原有显式 none。session-persistence-jsonl 的静态 config 须包含该目录的完整绝对 root，home 的 cordis.patch.yml 比 profile 优先，整段替换而非合并。独立 daemon 看不到界面临时 --patch；启用 split cognition 时如遇 split_cognition_overlay_unsupported，请移除 --patch，在双方都能读取的静态配置中核实设置，再协调重启两端。cognition_session_layout_unsupported 表示配置不是可核的单一原生布局；cognition_session_layout_mismatch 表示原生存储预检未通过。先停止两端，核对原有配置、目录权限及历史文件格式；不要改后缀、删除或混写已有会话。此路径不迁移或转码，Desktop 的固定独立通道不变。

仅在启用 `cluskit-web` 分离认知时，新消息受理前还要核对同代后台心跳里的 Web 就绪位与运行锁。后台离线、认知启动失败或旧后台未提供就绪信息时保留输入草稿；先按上述方法核对后台状态和版本，恢复后由本人提交。此检查不等于模型已响应。已有消息仍按原键取回执，已保存的排队内容不因后台短暂中断变成新请求。
