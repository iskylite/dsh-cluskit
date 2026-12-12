# Source、订阅与输入归还实施验收

日期：2026-12-11。基线为《个人运维助手完整设计》第 5 节；数据库迁移为 018/019。本文记录本轮实现，不代表 P0–P7 全部完成。

## 实际生产与消费路径

已持久领域记录 → 可信 publisher → Source 原件、去重/隔离与 Thread 序列 → own/context 订阅投递 → 冻结 Run 输入 → 原生 Worker Session 实际消息 → 最终发送守卫 → 确认/归还回执。

| 内置 Source | 实际生产者 | 本轮边界 |
| --- | --- | --- |
| operation_receipt | `ops_effect_receipts`，精确绑定本助手 Task 的 Operation | 读取既有可信回执，不发起或重新发送设备动作，不从观测文本推断远端退出 |
| health | `asset_drift_events`，精确绑定 object_ref | 当前消费资产/拓扑漂移，不声称完整健康采样器已接通 |
| internal_result | 已应用、非 stale 的 `run_results`，精确绑定本助手 Run | 较早未应用结果阻止游标越过；已拒绝结果逐项隔离，不复制 Worker 私有历史 |
| schedule | 018/019 未接；032 起接入 `assistant_schedule_occurrences` | 须用专用 owner RPC 发布；普通 Source 配置/订阅不能代替计划授权 |

### 032 增补：通用定时观测（T04–06、T27 的局部证据）

- owner 通过 `publishAssistantSchedule` / `disableAssistantSchedule` 写版本与计划头，缺省不启用；`assistantSources` 可读现状。唯一持锁的内嵌运行时或独立 daemon 启动 `startAssistantSchedules`。这不是 B02 发现调度，也不代表前端已有通用计划编辑器。
- 到期只推进 Source。无任务绑定时，未归属的实际表示为 `disposition=observed`、输入 `handled/readonly`、`task_id=NULL`，不是单独的 `unowned` 枚举。显式绑定无效委托会拒绝发布；已绑定的只读 WorkMandate 失效后，到期不再进入原任务的 context。跳过的时点另记 `skipped`。
- `tests/assistant-schedules.test.ts` 在两个 SQLite 连接上覆盖同一到期点扫描后关闭、无委托重开、daemon 重启和旧请求回放。旧投递失效，旧版本仍可追溯；新版本只观察一次，不创建新任务或动作。此用例不覆盖外部事件源、现场进程故障或保留期清理。

Source 默认 observe，只保存事实与 would-deliver。auto 只投递给 owner 明确订阅的既有 Task；没有 WorkMandate 的未归属事件保留观察，不自行创建新委托。机器 Source 使用真实 kind 和 `actor=internal`，不借用 owner_ui 身份。事件中的“批准”等文本不构成人工授权。

注册、订阅和摄取分别保存不可变幂等回执。摄取游标与覆盖事件同事务提交；坏记录逐项隔离，同 event/revision 异内容留冲突证据；修订通过明确 supersedes 前件关联，不覆盖历史。Source 和订阅支持分页，宿主每轮有界轮转，避免只处理最近页。

## 输入权威与 Worker

own 对应输入经办权；context 使用独立消费记录和 `ownershipRevision=0`，不创建全局 ownership、不修改 Task 合同、不阻塞其他经办者释放。own 与 context 合计最多冻结 16 项。

`run_input_snapshots` 保存模式、版本、原文、材料和 Source 引用；这些字段进入真实原生消息、上下文索引及 ContextManifest 证明。每次物理发送和重试前核对 Assignment/fence、恢复代际、合同/控制版本、来源、订阅和内容哈希。撤销来源或订阅不能通过旧快照继续发送；迟到报告保留证据，不推进旧权威。

Worker 使用 `assistant_worker_ack` 确认已真实送达并纳入上下文的输入。context 确认只推进该消费者；`assistant_worker_handback` 只允许当前 own 输入，要求精确版本和原因。同键同参读原回执，归还后停止本 Run 后续认知。ready、waiting/question 报告继续确认实际 included 输入；输入 handled 不表示 Task 业务完成。

一位经办者归还不会释放另一位；已有经办者处理完成的输入不会重新成为新工作。全部 own 释放后才可重新协调。原建单意图已归还时，旧合同不能空跑复活；仅归还补充输入时，其余原合同仍可明确恢复。只退役实际包含该输入的 Run/Question/Wait，不宣称外部 Operation 或资源占用已经结束。

## owner 公开入口与原生界面

owner RPC 包括 `assistantSources`、`configureAssistantSource`、`subscribeAssistantSource`、`handbackAssistantInput`。不开放上传原始事件或自报 actor/cursor 的 RPC。后端从真实领域记录取材并核精确 scope；分页状态会明确列出可用和未接通的消费者。

事项详情通过已有原生 Button/Tag 和业务卡片呈现未处理输入的“交回协调”。请求绑定 Task、control、ownership 修订与稳定 requestKey。丢回执后读取权威 handback 状态并移除操作，不重复办理；context 不显示归还操作。

实际浏览器首次发现根输入交回后，被 Router 拆为 derived intent 再 attach 旧 Task 的缺口。现 attach/revise 沿完整祖先链核归还历史，停止来源约束也沿祖先继承；新用户消息仍可明确修订，返回输入也可交给其他合法 Task。修复后原浏览器场通过，未放宽验收期待。

schema19 阶段通过最终数据库守卫拒绝会孤立启用 Source 或未结背景的展示换绑。schema20 已接通[稳定逻辑助手与活动展示换绑](assistant-identity-runtime.md)：Source 保留原来源和不可变对象归属，新展示可继续配置与订阅，旧来源合法事件按同一逻辑助手摄取；退役展示不能继续 owner 操作。

## 恢复与验证

恢复同时检查 target 与归档原 schema 的未结义务。开启 Source/订阅及 queued/delivered 背景交付是独立义务；018 Source 全记录、019 冻结输入/操作回执和引用合同双向保留，旧档迁移出的空表不能冒充历史证据。已关闭 ownership 或 Run 不能由旧 active 归档复活。旧 `run_inputs` 升级仅赋原来已成立的 own 模式，不制造 context 或确认记录。

已通过生产 Source 消费者 5 项、Source 及 runtime/guard/恢复专项，以及新的实际 Chrome 输入归还场。浏览器覆盖丢回执、同体 owner RPC 重放、根/派生输入禁止回旧 Task、刷新恢复及不相关旧问题保留；使用明确的回环模型替身，不接触 205。

截图已实际查看：[归还前](evidence/assistant-source-20261211/ownership-before-handback.png)、[旧 Task 重投提案被拒](evidence/assistant-source-20261211/ownership-handback-rejected-old-task.png)。真实 magpie 场见[独立验收记录](assistant-source-live.md)，5 次实际 POST 的业务链路经原件离线复核通过，保留原审计失败及 unknown 预算。最终全量回归为 95 个文件、838 项通过，TypeScript 检查通过。角色锁测试已修正子进程 handle 丢失强引用的问题；增加强制 GC 后 UI/daemon 各自 SIGSTOP 互斥与死亡交接验证，生产锁实现未放宽，对照证据见 [role-lock-gc.json](evidence/assistant-source-20261211/role-lock-gc.json)。
