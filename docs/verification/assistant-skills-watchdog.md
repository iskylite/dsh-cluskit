# Skill 消费与确定性监督收口

日期：2026-12-11，schema23，Node24.22.3，Harness0.2.3-alpha.4。本轮没有真实模型请求、205连接或设备作业；未执行 git commit。

## Skill 的实际消费

签发、启用、root 上下文及 Worker 采用同一 **32 KiB UTF-8 正文**合同。原先超过8KiB便从SQL加载条件中消失的问题已移除。超出正文或整体上下文预算明确拒绝；设置界面给出正文大小提示，不显示为已正常使用。

Worker 首次选择人工签发且已启用、范围适用的版本，在既有 `rsi_context_selections.refs_json` 固定 ID/version/revision/hash/字节数，在 `context_manifests.skills_refs_json` 记录实际发送依据。索引只带有限摘要和读取提示；`assistant_worker_skill` 使用宿主绑定的 Assignment/RunRef，逐段最多8192字节，保留offset/nextOffset、完整hash和完成标志。不能传入别的 Session 或借 Skill 获得设备权限。

同 Run 继续读取原 v1，正常启用 v2 不替换在途引用；新 Run 使用 v2。显式关闭/撤回、stale 或原文漂移会阻止下一次请求。Action 的实际 commit 和最终 Permit consume 也复核来源 Skill：首选记录声明必需的可信 validator，缺注册即拒绝发送；daemon 单独安装同步 guard，不启动模型服务。已承诺的未知作业仍按原键收敛，校验失败不伪造退出或释放占用。

1/8/9/32KiB、Unicode边界、固定版本、换绑隔离、撤回与漂移已有真实 DSH 离线协议测试。32KiB中文通过同一step的多个有界只读tool call完整读出，没有提高默认8 calls/131072预算。逐轮读取导致累计预算耗尽的初次场保留为明确负例：报告 `runtime_budget_exhausted`，不冒充全文已读。

Skill 人工审核与签发守卫保留；本轮没有自动签发、启用、执行脚本或新增权限。经验 Worker 的自动编排、可执行 Skill 的隔离环境验证及完整现场复盘仍未签收。详细证据见 [Skill 验收](evidence/assistant-p6-20261211/worker-skills/action-review.json)。

## 独立确定性监督

实际 embedded/daemon OS owner 发布私有 `runtime-health.json`；只含队列年龄、提交/报告/可信退出/释放的最后进展、未知预算、未结责任和有限重复摘要，不含任务正文、工具参数/结果正文或凭据。UI peer 不发布该文件。

独立 `watchdog.mjs` 使用另一诊断目录，只读健康投影和现有内核锁，不打开主 `ops.db`，不建立业务 Session、模型或 MCP。持续异常以稳定键和5分钟冷却去重；恢复单独关联，复发另建episode。它不按旧心跳抢锁，不删除占用、不重发或取消作业、不改策略/提示，也不签发 Skill。原运行者被SIGSTOP时仍识别其真实内核锁。

4项本地检查通过：实际元数据与分离目录/主库不变、重启去重与恢复、独立进程SIGSTOP不接管、打包CLI无模型运行。连同真实daemon检查为3文件7项通过。[运行说明](../../packages/bundle-cluskit/WATCHDOG.md)描述命令和部署边界。

Linux 主服务与诊断 unit 已加入300秒内最多3次失败启动限制，诊断 unit 将业务目录挂只读并遮蔽主库/密钥及常见凭据目录。本轮未安装或启动生产unit；两台本地Linux虚拟机SSH均连接超时，因此 **systemd现场验证未完成**。独立DSH诊断模型profile/语义偏离判断仍显示 `modelDiagnosis=not_configured`；不把当前确定性组件算作完整P7。

## 集成检查

最终构建、项目TypeScript和diff-check通过。全量121文件1000项首次999通过，唯一失败为旧只读Worker工具列表尚未包含新只读Skill工具；修正该预期后18项原Worker回归全部通过。当前1000个不同测试均通过，没有把重叠分片相加或伪称一次全量全绿。

日志保留在 [watchdog证据目录](evidence/assistant-p7-20261211/watchdog/full-first.log) 和 [修正分片](evidence/assistant-p7-20261211/watchdog/worker-final.log)。此前场景中的实际Magpie和205只读验证仍保留其原版本/范围；不将本轮离线协议测试替代新的现场效果验证。
