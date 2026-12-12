# DeepSeek SuperAgent 原文、Demo 与运维完整设计的源码映射

日期：2026-12-10。用途：为[个人运维助手完整设计](../个人运维助手-完整设计.md)提供可核对依据；本文件不是第二份业务规范。

研究方法：阅读设计文章的可访问全文、官方 Demo 的编号文档、真实实现及相关测试断言，再核对 Clusclaw 和本项目锁定 DSH。未安装或运行 Demo，未访问集群；“存在代码/测试”不表示本轮执行通过或生产能力已经验证。

## 1. 来源、版本和访问说明

| 来源 | 固定入口或版本 | 本轮读取方式及适用范围 |
| --- | --- | --- |
| 中文设计文章 | [公众号原地址](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg) | 原入口访问受限，未把转载站当作官方站点 |
| 英文原文入口 | [DeepSeekHarness 的 X 文章](https://x.com/DeepSeekHarness/status/2116857257245987236) | 原入口访问受限，英文系中文稿的机器翻译 |
| 实际访问全文 | [中文转载](https://chinamodelapi.com/zh/super-agent-design-deepseek/)、[X 文章镜像](https://threadnavigator.com/thread/2116857257245987236/) | 用于研读文章；转载身份和原入口分开保留，不据镜像认证账号身份 |
| 官方 Demo | [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)，提交 8c32a9dc5d72c033816c6a8110b37f40cf94fba4 | 仓库源码与文档，MIT；下面链接均锁定提交 |
| Clusclaw | cdd8f08314738ac5b5872226789bd0dc6567b2c8 | 当前设计/Go 源码，只借鉴已核实的业务和运行时合同 |
| dsh-cluskit | a4fdae159eeffb426eb7f5955197924a49e1e352 | 六业务插件与既有数据库、状态机、Operation/Wait |
| 锁定 Harness | da0d9842537f4ce472691d53ad9467eaa5a0b0a8，0.2.3-alpha.4 | 实际公开 API 适配依据；Demo 的依赖基线为 0.2.1-alpha.2 |

文章要点仅作简述：逻辑 Router 维持全局协调，隔离 Worker 并行工作；通过事件过滤、订阅直通、批处理、按需召回和异步交互降低等待；状态、计算、环境分离及外部监督支持持续运行。文章描述的内部系统、公开原型和未来方向并不完全相同。

官方仓库本身明确标为研究原型，并说明发布版本与内部实现、文章存在差别，见 [README](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/README.md#L1)。以下主要依据 MIT 源码作独立机制分析，不转载文章全文或实验数字。

## 2. 四层材料分别证明什么

| 材料 | 可以据此认定 | 不能据此认定 |
| --- | --- | --- |
| 设计文章 | 作者提出的职责和设计取舍，包括常驻 Router 的实现选择 | 所有机制都是 Harness 现成产品功能 |
| 官方 Demo | 固定版本内对象、接口、队列、会话和测试断言的实际形态 | 生产级运维安全、设备退出证明、任意场景闭环 |
| Clusclaw | 明确任务直达、普通模型队列、领域状态/证据、原作业对账等具体路径 | 通用 work_units 的全部类型已接通；内部自愈原语等于通用产品开放 |
| 本项目完整设计 | 运维目标的统一职责、契约、流程、异常后继和验收 | 当前业务代码已经符合目标，或尚未接通的适配器能由模型补齐 |

## 3. Router：常驻协调不等于无限上下文

Demo 确实保有一个 masterId 对应的持久 DSH Session，ensure 先 resolve、缺失才 create。Worker 使用独立 worker-<ticketId> Session 和工作目录，新的 Assignment 可以复用该会话。依据：[Sessions.ensure](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L138)、[Runtime master](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L104)。

Router 的工具比 Worker 少，前台 shell/job wait 受短时限约束；文章“可以不提供 bash”与 Demo 实际提供受限 bash 是不同层次。依据：[工具/noWait](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L55)、[角色装饰](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L232)。

Router/Worker preset 均启用 compaction 和结果裁剪，压缩后提示重新读取任务目录以防重复工作。依据：[preset](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/cordis.patch.yml#L125)、[dispatch prompt](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/dispatch.md#L44)。

因此，Clusclaw 的每次有界分类是一种移植选择，不能写成 SuperAgent 必须无状态。完整设计选择逻辑常驻协调层、受管的有界 Router epoch 和持久协调摘要；Session 是缓存，任务/决定/授权仍在数据库。

## 4. 对象与最小职责

| Demo 对象 | 实际职责与不变量 | 本项目映射 |
| --- | --- | --- |
| Source | 产生事件，持读游标、bot 自身身份、scope、原件 reader 和回复地址 | 用户入口、scheduler、监控、MCP/HTTP/CLI 适配器 |
| Trigger | 不可变事件；source/actor/threads/human/addressed/at/text/meta | 持久 Inbox/领域事件，增加内容摘要及冲突检测 |
| Thread | 事件流及 pending、当前 Eval、订阅、Decision 历史 | 任务/故障/操作/计划线程；不把个人总时间线作广播线程 |
| Correlation | 同一 Trigger 所在多 Thread 的关系，只加上下文 | 对象关系和跨任务证据关联，不自动扩大路由/权限 |
| Policy | 来源准入、规则、off/observe/auto，独立版本 | 准入策略与执行 AutoPolicy 分开 |
| Eval/Decision | 对线程事件批次的 gate/语义判断及结果 | Router 批次/逐意图决定，固定后继绕过语义判断 |
| Mandate | 接单依据、主体、scope、strength、Policy 版本 | 工作授权与具体动作执行依据分别保存 |
| Ticket | 一项授权工作，状态独立于 DSH Session | 复用 Task/Contract，不新增第二套 Ticket 权威 |
| Assignment | Task 到某次 Executor 的绑定 | Run/attempt/session/fence |
| Subscription | Ticket 与 Thread 多对多，own/bound/context 区分 | 任务输入归属及只读背景订阅 |
| Report/Attention | 结构化结果/状态/问题 | Worker 报告、Question/Approval/Wait |
| Channel/Outbox | 对外写入、目的与投递回执 | 本地投影、文件发布、经授权的外部输出 |

定义和字段见 [domain](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/001-domain.md#L21)、[Trigger/Mandate](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts#L22)、[Ticket](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts#L271)、[ports](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/ports.ts#L16)。

## 5. 入站、过滤、Eval 和 Router 决定

1. Source 按真实平台元数据识别自身消息和 actor；正文/引用不是身份。Feishu 自身消息过滤见 [feishu-trigger](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-trigger.ts#L30)。
2. Engine.receive 的事务内，先存 Trigger/filtered disposition，更新 Thread 相关关系，对订阅 Ticket 去重 fanout，写稳定 Input，再为无 owner 的事件排 Eval。见 [Intake](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/intake.ts#L19)。
3. 原型只按已存在 Trigger ID 返回 duplicate；运维设计补充同键同摘要复用、同键异内容隔离，不能静默吞冲突。
4. Source scope 是接收范围；Policy gate 才判断发起工作资格。listed person 明确请求可 explicit；bot 最多 inferred，未知 bot 拒绝。见 [Policy gate](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts#L167)。
5. inferred 在 off 不准入；observe 只记 would-accept；auto 仍需启用规则匹配。explicit 接单与 inferred 完整研判使用不同工具路径。
6. 每 Thread 至多一个 Eval。进行中到达的 Trigger 留 pending，下一轮合并；清除已经被 Worker 拥有或早已接单的事件，防重复 Ticket。见 [Evals.start](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts#L70)。
7. 候选以持久 assessment effect 送 main Session，成功投递后才开始截止计时。未投递不因 Router 忙而过期；暂停冻结截止，有限超时重排后 unavailable。见 [MasterAssessor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L89)、[Eval timeout](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts#L30)。
8. main 的 route 工具最多 20 项，逐项独立校验/提交；一项拒绝不挡其他项，已决定批次的事件不会再次接单。见 [routeTool](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L84)。
9. accept 在 Engine 事务内冻结 Mandate、Decision、Ticket、首 Assignment、订阅和 ack，并经 Executor port 排启动。见 [accept](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts#L305)、[Tickets.create](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/tickets.ts#L32)。

Engine 是事务性变更入口；Executor 方法只能排工作，实际 I/O 在事务外完成。见 [Engine](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/engine.ts#L19)、[Executor port](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/ports.ts#L55)。Router 的工具提案不是绕过业务提交直接启动远端执行者。

## 6. 订阅直通、处理所有权和归还

| 分支 | 原型真实机制 | 证据 |
| --- | --- | --- |
| 人工跟进已直通 | 不做 Eval；Worker 决定是否属本任务；Router 得摘要，只可处理合法 stop | [followupOwners](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts#L68)、[followup notice](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts#L78) |
| 一 Thread 多 Ticket | 同消息可 fanout 多 owner；不是最新 Ticket 独占 | [Intake](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/intake.ts#L38) |
| 越界/属于另一工作 | 每 owner handback 一次；全部 owner 放手后才新 Eval；保留理由 | [handback](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts#L176) |
| 退订后在途消息 | 退订不夺走已交付消息的 owner；已接手输入仍需处理/归还 | [ownership](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts#L69) |
| context-only | 可读背景，不授予工作权限，不唤醒 ended Ticket，也不可在该 Channel ack | [followForContext](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/tickets.ts#L402)、[ack](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/replies.ts#L53) |
| 人工显式重排 | panel 可将 owned 事件交回 Eval；模型 requeue 工具不能越权抢回 | [requeue tool](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L188) |
| 完成边缘新消息 | 按 delivered/readAt 与 Report/turn end，释放未读、未ack/answer、未handback输入 | [letGo/end](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/tickets.ts#L284) |
| human-stop | 不再收新输入；停止只终结对应 Ticket，不吞整条消息的其他工作 | [stop/end](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/tickets.ts#L345) |

这部分是完整设计新增的关键合同：订阅只是事实分发，写操作仍依 Task/Action mandate、控制版本和物理占用；同节点多 Worker 不能仅靠看到相同消息协调。

## 7. 报告、人工问题和统一输出

Report 区分 progress/waiting/ready/blocked/failed/dropped；attention 为结构化问题，不从文字猜“等人”。更换问题会撤回尚未送出的旧问题；answers 必须对应真正到达该 Ticket 的人工消息。见 [Assignments.report](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/assignments.ts#L99)。

普通 progress 静默；attention、结果、blocked/failed 或回答人工问题才 relay main，超过 600 字符留续读引用。设置/prompt/订阅变化等可 inject 而不唤醒。见 [notices](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts#L107)。

统一输出是 Channel/Outbox 的协调，不要求所有文本经过 Router 模型再生成：Worker 的 orchestrator_ack 也能经 Engine/Outbox 排一次确认。见 [executor tool](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts#L28)。

Reply 按目的验证：ack 固定 Trigger ID、answer 需已有回答事实、result 需 ready/合格终态、attention 需当前问题。回复选择原请求 Channel；Channel 投递与业务完成分开。见 [Replies](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/replies.ts#L36)。

运维版 Worker.ready 只形成交付/待验收。远端退出、指标覆盖、资产验收、健康、实际 serving_state、Incident 关闭、用户验收和通知成功仍各有独立证据。

## 8. 持久 Effects、Session 桥和外发回执

| 机制 | 已有实现 | 运维约束 |
| --- | --- | --- |
| SQLite | WAL、synchronous=FULL，聚合 JSON 与 active 索引 | 保持 ops.db 单一业务权威，复用现有 Task/Operation |
| atomic | 同步 SAVEPOINT，外层提交后 callback，回滚移除 callback | afterCommit 只做可重建通知，可靠 I/O 必须先入队 |
| Effects | kind/key、seq、payload generation、attempt/due；旧消费不能删新 payload | 同类型全部存在真实消费者，不能只建表 |
| Session 防重 | requestId→messageId；flush/读历史+pending+live事件，发送前重核，发送后flush | delivered/included/handled分开，不当设备 exactly-once |
| Outbox | pending receipt+effect同事务，Channel重查，平台幂等键或可查marker | 无可靠查证时保留 delivery_unknown；审批版本不能因乱序外发而失效 |

依据：[Store](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts#L58)、[atomic](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts#L133)、[Effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts#L39)、[generation](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts#L144)、[AgentDelivery](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts#L15)、[Outbox](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/outbox.ts#L22)、[GitHub Channel](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-channel.ts#L17)、[Feishu Channel](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-channel.ts#L18)。

Source cursor 回退重叠窗口并按确定事件 ID 去重；单线程失败有独立重试/游标。原型还存在时间保留/放弃主动重试的策略；关键运维回执和未知占用不能按普通聊天保留期删除。见 [poll](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/poll.ts#L5)、[GitHub source](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github.ts#L297)。

## 9. 执行、槽位、停止与恢复

每 Ticket 固定 Session/目录；Assignment pending/running/ended 与 Ticket 独立。消息送达、真实写入模型输入、业务处置不是同一件事。见 [Assignments 生命周期](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/assignments.ts#L33)。

原型长 shell 约五秒后转后台，job/subagent未完时保持 Worker slot；向人交接释放槽；后台时限和 Assignment 结束会清理本地进程。见 [执行文档](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/003-execution.md#L21)、[background](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/background.ts#L1)、[handoff](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L584)。

运维版分离模型槽、远端 Operation 容量、维护预约和执行占用。长基准、审批或人工换件不占模型槽；本地 kill/进程退出不证明远端退出。不可把原型本地后台 job 时限直接用于远端升级或基准。

重启时已 settled 且 Report 后无新输入，保留状态并补送；否则重建 Assignment，提示先核目录/git/远端。见 [interrupted](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/assignments.ts#L78)、[executor resume](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L519)。该恢复说明是认知提示，不能代替设备 Operation 原键查证。

原型 transient retry 为内存计数，RetryHealth 是重试健康投影，不是持久模型预算。见 [retry](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L548)、[RetryHealth](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/retry-health.ts#L9)。运维版必须持久化实际发送次数、未知用量、输出预留与阶段时限，重启不退款或重置。

## 10. Policy、Prompt、Skill 与终态差异

Policy版本包含准入规则、accept mode和Source policy，不包含模型/并发/暂停。变更使活动Eval失效重排，并向受影响live Ticket发通知；原型不立即撤销live Mandate，ended重开才revalidate。见 [Policy](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts#L111)、[policy effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts#L143)、[wake](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/tickets.ts#L246)。

原型ended且非human-stop Ticket可以被本Thread人工消息复活；context订阅和bot/CI不复活。运维版已验收或停止任务不沿旧授权自动产生新设备动作；新工作/修订必须重新准入。

原型Prompt/Skill可每次请求取最新版本并热更新。见 [promptFor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L328)、[版本文档](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/004-prompts.md#L91)。运维版固定本Run的Skill/计划/验证版本，新版本不暗改在途执行；安全撤回可以阻止后续承诺。Skill正式发布始终人工审核，不授予工具权限。

原型danger-full-access和自然语言scope不是可移植的设备安全边界。运维版统一Action/Operation、类型化前置条件、最终发送门禁、同资产跨策略未明写阻断和实际退出证明。

## 11. Watchdog 与计算、状态、环境分离

Demo实际是一个本地DSH进程、SQLite、Session和工作目录。没有实现文章设想的云端无状态弹性计算、外部Session数据库和跨设备轻量执行协议；不必为个人运维助手照搬分布式部署。

Demo也没有一套完整的独立语义Watchdog控制器。部署文档要求在另一个DSH profile中设外部定时检查：healthy安静、局部/source错误报告、setup问题报告，服务未人为停止且确实不可用时才重启。见 [外部检查指引](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/006-deployment.md#L105)。

完整设计采用常开运维机/服务器承载运行服务，逻辑分离认知、状态和被管环境；OS supervisor监进程，独立有界Watchdog检查队列、有效进展、重复循环和预算。它不能自动解锁未知占用、重放设备写、扩大策略、发布Skill或无审查改提示。主服务恢复与集群故障修复分开，避免递归互相重启。

## 12. Clusclaw 与本项目实际适配

Clusclaw使用有界的一次路由输入和独立runs队列。明确任务、指定目标补充、恢复、子任务及确定性领域循环并不都经过Router；依据见 [已有调用链核对](architecture-flow-audit.md)。这提供移植经验，不将它的六消息分类等同官方文章的常驻Router。

当前项目已经有资产身份/拓扑、基准Operation/Wait、物理占用、双覆盖和独立NHC等实代码。通用MCP确认调用尚不自动获得同样的对象/操作/锁保障；不能只复制Demo会话层替代现有运行时。

| 基线差异 | 实际依据 | 最终设计要求 |
| --- | --- | --- |
| Demo依赖0.2.1-alpha.2；当前0.2.3-alpha.4 | [Demo package](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/package.json#L42)、当前根package与子模块 | 不直接整包复制旧profile和适配方法 |
| 当前Agent请求取Session历史 | [AgentLoop](../../third_party/deepseek-harness/packages/core/agent-loop/src/agent.ts#L708) | 常驻协调采用有限epoch、受控装配与召回，不仅换模型 |
| pre-step之前已检查模型/装配工具 | [AgentLoop前序](../../third_party/deepseek-harness/packages/core/agent-loop/src/agent.ts#L290) | 非模型受理RPC先落库，展示/Router后续独立推进 |
| create/resume/setup是真实公开API | [Agent服务](../../third_party/deepseek-harness/packages/core/agent/src/index.ts#L63) | 持久Run/attempt绑定执行Session，单writer，受控setup |
| 原生Inbox只防pending重复 | [Inbox](../../third_party/deepseek-harness/packages/core/agent-loop/src/inbox.ts#L45) | 持久消息桥核历史/claim/result，不能只followup |
| tools.restrict只约束继承工具 | [Tools](../../third_party/deepseek-harness/packages/core/tools/src/index.ts#L262) | 本地注册的每个工具也检查mandate |
| 子Agent血缘/审批与root不同 | [原生child](../../third_party/deepseek-harness/packages/subagent/subagent/src/child-agent.ts#L220) | 不靠删除ancestry守卫授运维权限，独立Worker协议 |
| 当前daemon无LLM/Agent | [control-plane](../../packages/bundle-cluskit/control-plane.mjs#L1) | headless装配和生命周期须真实宿主验证 |

## 13. 全业务映射和不能省略的分支

| 运维链 | 可采用的SuperAgent机制 | 本项目增加的确定性边界 |
| --- | --- | --- |
| 工具/模型接入 | Source注册、scope、角色工具 | 语义能力、原键/退出/取消合同、可信凭据 |
| 发现→纳管→拓扑 | 稳定Trigger、Thread、事件直通、字段按需读取 | 硬件身份冲突/人工入库、部分覆盖、漂移 |
| 配置检查→部署/更新 | Worker隔离分析、计划和异步回执 | desired/applied/observed、灰度/维护/补偿、未知先查证 |
| 测试→交付→实际上线 | Assignment/报告、固定事件后继 | 原始证据/双覆盖、accept后activate独立NHC、serving验证 |
| 告警→调查→修复 | 两级过滤、episode线程、直通/归还 | 有界AutoPolicy、原作业冲突、人工换件Wait、复检重测 |
| 多任务/跨任务改向 | Router序点、订阅多对多、own/context | 总时间线不广播、逐意图回执、依赖成果版本和互斥 |
| 成果→经验→Skill | Report/Attention、对象召回、版本来源 | 文件发布摘要、人工验收、隔离评测、Skill人工签发/漂移 |
| 停机/恢复 | 持久Effects/输入状态、恢复Assignment | 归档恢复代际隔离、原Operation保留、单主/writer、保留义务 |

这些主线及异常回路已统一写入完整设计。Task完成、资产在役、Incident关闭、服务恢复、用户验收和Channel送达不能互相代签。

## 14. 阅读与验证边界

阅读的测试包括 [followups](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/followups.spec.ts#L14)、[concurrency](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime-concurrency.spec.ts#L31)、[delivery](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/delivery.spec.ts#L36)、[effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/effects.spec.ts#L1)、[policy](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/policy.spec.ts#L53)。它们能证明作者写了对应断言，不代表本次已跑；模拟steer计数也不是真实生产吞吐。

本轮核对固定链接的文件存在及行号范围、本地引用、文档格式；未把文章实验移用为运维性能承诺。最终方案仍要求真实DSH输入/投影和headless验证，以及具体设备能力准入、完整交付/故障恢复演练和崩溃注入。
