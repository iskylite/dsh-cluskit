# 无桌面的运维控制面

未启用时保持原行为：桌面独占 ops.db 并推进任务。要让关掉桌面后仍运行基准、原键对账、收证据与定时发现：

1. 正常退出此资料目录的旧桌面。在**同一个真实 DSH home** 下创建 `cluskit-control-plane.json`，属主为当前用户、权限 0600。仅启用资产发现写 `{"version":1}`；要跑基准，增加 `"benchmark": {...}`，直接复制现有 `cluskit-ops-engine` 配置里的完整 benchmark 对象（已有 cluskit_stdio / fixed_http / mcp_directory 之一及 limits）。不要把密钥写进此文件。若使用 bearerEnv，两端须安全提供相同的凭证来源。MCP 授权、目录与节点拓扑仍来自此 home 的 ops.db。桌面若已有独立 benchmark 配置，必须与此文件一致，否则拒绝启动。改连接配置先停止两端。
2. 用本用户的 Node 24.22.3 运行已构建的工作区或 sealed kit 中的入口：
   ```sh
   node packages/bundle-cluskit/control-plane.mjs --home "/实际/DSH/home"
   ```
   看到 `"state":"ready"` 表示已独占调度权，不代表提供方已连通。启动时不会创建 UI 会话或调用模型。需常驻时，用 launchd LaunchAgent（ProgramArguments 分别为 Node、上述脚本、--home、真实 home 的绝对路径，RunAtLoad 与 KeepAlive 为 true），或 systemd --user（ExecStart 同上、Restart=on-failure）托管。不要以 root 运行，不要清理或复制锁文件。CLI 在前台运行，SIGTERM/SIGINT 等待在途回调结束再交出所有权。退出终端不会自动注册系统服务。
   如果从 macOS 桌面包运行，使用实际 App 的绝对路径；脚本和 Node 均已随包安装，无需另装 Node：
   ```sh
   APP="/Applications/DeepSeek OPS-HARNESS.app"  # 若装在 ~/Applications，改为实际路径
   RES="$APP/Contents/Resources"
   "$RES/runtime/primary-runtime/dependencies/node/bin/node" "$RES/cluskit/packages/bundle-cluskit/control-plane.mjs" --home "/实际/DSH/home"
   ```
3. 重新打开同一资料目录的桌面即可操作。Finder 启动无需 shell 环境开关。预演/审批/入队是前台操作；自动派发、按原请求键核对、收证据、定时发现只在 daemon 推进。UI 掉线不更改物理占用；daemon 停机期间队列保留，不回落到第二套调度。需要离线备份、恢复或切回原模式时，正常停止两端；切回原模式仅移走 opt-in 配置，不移动或删除 ops.db。

两种进程分别持唯一本地 SQLite 内核角色锁，一起持原 owner.sqlite 共享锁；旧客户端、离线备份/恢复需要同一文件的排他锁。锁没有可抢占的 TTL，SIGSTOP 不会失权，进程死亡由内核释放。业务、世代、物理占用、不可变请求键仍只记在 ops.db；锁目录仅含协调锁和配置摘要，不是第二套账本。仅限同一用户、同一主机、本地文件系统，不是跨主机 HA。

分离模式的 Dock 读取 daemon 已提交的状态、已落库的图形观测和最终测量；查看图表本身不会向集群请求新的临时实时采样。用户明确点击“按原请求键查证”则是向同一 outbox 排入查证意图（不是结果回执），后台按原 provider/request_key 办理。桌面仍负责与主人的对话、授权以及即时交互操作，不在无人在线时开启模型会话。
