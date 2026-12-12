# 独立确定性监督

业务运行者发布私有 `cluskit/runtime-health.json`：只含角色/代际、队列数量和年龄、提交/报告/可信退出/资源释放的最后进展、未知预算、未结操作/占用数量及最近64条调用的重复摘要。不会包含任务正文、参数、结果正文、连接秘密或可执行命令。UI peer 不发布该文件。

观察器使用独立诊断目录，仅读取该摘要和现有 cognition 内核锁，不打开主 `ops.db`，不加载第二个调度器、Agent、模型或 MCP。快照是诊断投影，不是锁、作业退出或授权依据。`SIGSTOP`、旧心跳、重复工具和保留占用不会触发抢锁、解锁、取消、重发、改策略或 Skill 签发。

```sh
node watchdog.mjs --home /absolute/business-home --state-dir /absolute/separate-diagnostics --once
node watchdog.mjs --home /absolute/business-home --state-dir /absolute/separate-diagnostics
```

默认每30秒观察；持续异常5分钟冷却，同一事件键持久到观察器重启后。恢复另发一次关联回执，复发产生新 episode。诊断目录不能在业务目录内、包含业务目录或经 symlink 落到业务目录。长作业/占用只报告数量，不因时长推定失败或退出。

当前实现提供确定性健康、队列积压与有限重复摘要候选。`modelDiagnosis=not_configured` 明确表示未配置独立 DSH 诊断模型 profile；没有将语义“偏离目标”诊断或自动管理命令伪称已接通。模型不可用仍可观察告警。完整生产认知 split/DSH Watchdog 模型 profile 仍需后续接入。

Linux 的 `deploy/linux/cluskit-watchdog.service` 将业务目录挂为只读，并遮蔽主库、实例密钥和常见凭据目录，只允许写独立 StateDirectory。它不启动或停止业务服务。主服务与观察器均配置300秒内最多3次失败启动，避免无限重启抖动。unit 文件是待安装制品，本轮未在生产安装或启动。

本地检查覆盖真实内核 owner、独立进程 SIGSTOP、主库未修改、冷却/恢复与分离目录；打包 CLI 在统一构建后验证。Linux systemd 的现场验证结果以 verification 记录为准，不能由文件存在推定通过。
