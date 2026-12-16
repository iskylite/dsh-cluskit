# 个人运维助手实施进度

基线：[个人运维助手完整设计](../个人运维助手-完整设计.md)。首批落地日期：2026-12-11。以下记录实际实现和验收边界，不能据此认定完整设计已经完成。

历史全量集成基线：schema24，构建/TypeScript/diff-check通过；全量128文件1029项一次全部通过（67.83秒）。[健康观察](assistant-health-episodes-contract.md)和[生产daemon认知](assistant-daemon-cognition-contract.md)已接通，后者包括UI离线执行、唯一内部writer、原键人工核销/重判及原生时间线补投。[主线程集成证据](evidence/assistant-p7-20261211/integration-final/root-review.json)保留首轮1027/1028、修正定向回归和最终全绿原件，不重叠累加。完整设计仍未完成。

当前工作区为 schema 36（原生单目标发现回执），schema 35 的人工维修工单和 schema 31 是先前阶段；schema 25 的 B06 证据仍单列。最新源清单和验收层级见 [T01–T50 验收索引](assistant-acceptance-matrix.md)。最近一次本地全量为 schema 36，609 件清单 ac7a0bbb0329 于 12 月 13 日 01:57（UTC+8）一次通过，190 文件、2064/2064，退出 0。schema 35 曾有 12 项超时，历史退出 1 和复验记录保留。后续独立场景和改动另列于验收索引，不在该 2064 项内。上述结果不叠加，不继承 schema 24 全量结论，也不代表正式打包或现场验收通过。

> **2026-12-16 架构收敛与缺陷修复（工作区 schema 45，完整设计升版至 v1.1）**：
> - **纯 Embedded 拓扑收口**：放弃 Split Daemon，以单进程 embedded 为唯一标准运行时拓扑，修复并恢复了此前因 `controlPlane.role === 'daemon'` 守卫在 embedded 模式下静默失效的全部控制面 owner 能力（`OperationOutbox.runOwnerLookups`、`config-audit-admission` 消费循环、`incident-review-source` / `incident-retrospective` / `replay-host` 复盘与经验消费、`discovery` 发现调度、`assistant-router` 的 `owner_plain` 与保底时钟），并清理悬空 `role === 'ui'`/`'daemon'` 死分支。
> - **认知层收敛与 J2/F3 悬挂修复**：移除 `offerIntakeCards` / `scheduleIntakeOffer` 中 `setInterval(..., 500)` × 200 的内存盲轮询，改为基于持久化事件与投递完成/空闲信号的确定性投递与启动恢复；删除生产无调用方的旧版 `runAssistantRouter` 与已置空的 `attachFollowups`，并将旧库非托管任务的 `wakeFollowup` 显式隔离至 `legacy-followups.ts`；修复部分发现回执（如 1/2 成功）追问时 Router 只做 `search`/`read` 未调提案工具导致悬挂的 J2/F3 缺陷，补齐离线回归测试。
> - **B04 / B02 / B11 现状边界明确化**：因现场 Cluskit2-MCP 暂未提供受审的配置写入/重启工具 Schema，`ActionAuthority.hasLocalConfigurationDomain()` 保持 `false`，`config_update_gates` 在代码、RPC（`executionMode: 'manual_external_recheck_only'`, `dispatchedToDevice: false`）、UI 文案与单测中显式界定为「只读预演 + 人工外部执行后复核门禁」（零自动设备写入）；B02 `DiscoveryService` 仍使用 `packages/plugin-cluster-ledger/src/index.ts` 独立定时器；B11 `experience-worker.ts` 仍为结构化模板拼接，可执行 Skill 隔离验证与自动编排待后续补齐。
> - **文档单一事实源同步**：`docs/个人运维助手-完整设计.md` 升版至 v1.1（吸收 Patch 10 schema 44–45、DSH `0.3.0-rc.2` 独立插件 `plugin.patch.yml` + 3 项上游契约边界、`relay/` 本地 AI 转发边界），修复 `README.md` 坏链与过时基线描述。历史 schema 24/36/43 记录保留原口径不变；本轮本地协议/单元测试通过不替代 205 实机 T49/T50 验收。

> **2026-12-15 增量进展（工作区 schema 43，历史记录保留）**：提交 `2232e91` 已落地迁移 `042_router_lanes.sql`（按任务/线程的 `lane_key` 并发 Router 泳道与按任务/线程并发流式输出，含右栏活跃任务实时输出卡 `cluskit-task-live-stream`）；随后按方案 3 落地迁移 `043_chat_workers.sql`（`assistant_intents.kind` 新增 `'chat'`、`assistant_chat_jobs` 队列、`rsiEval.manifest.streamAssistantChat` 与独立 `chatSlots` 并发槽、快速分拣 Router 派发无工具 Chat Worker 池），并移除输入区手动「并行对话」按钮，同时同步了模型策略页与设计文档/原型文案。历史 schema 24/36 全量记录保留原口径不变。

## 首批可调用路径

助手输入框 → owner `cluskit.ui/admitAssistant` → SQLite Source / Trigger / Thread / input / ownership / outbox → 有界内部 Router → 严格决定校验 → 原话 Task 合同 → Session 固定 ID 插件记录与持久时间线。

`admitAssistant` 不调用原生 `session.prompt`。普通会话保留原生输入，助手的旧无绑定模型入口拒绝执行。新受理的通用任务已接入独立 Worker；旧领域流程继续保留原守卫，尚未移交到新运行时。

当前可用闭环：受理 → Router 建单 → Run/Assignment → 独立只读 Worker → 问题/等待 → owner 答复 → 后继执行 → ready 报告 → owner 明确验收。问答和验收已接入实际右侧事项详情，不仅是内部 RPC。

| 阶段 | 当前实现 | 剩余工作 / 进入下阶段条件 |
| --- | --- | --- |
| P0 | owner UI 与三类可信内置 Source；原件/冲突/修订留证、游标原子提交、own/context 多对多订阅与独立水位；Assignment 认证的 ack/handback 和 owner 明确交回；真实背景进入原生消息与最终发送守卫；终态、派生意图及恢复保护；稳定逻辑助手身份、活动任务展示换绑、原来源冻结与逐展示固定投影；health另有明确发布的NHC规则/采样/episode与人工调查入口 | 通用schedule无生产者；无 WorkMandate 的 unowned auto 保持观察候选，不自建委托；独立新信道未默认连接 |
| P1 | 独立原生 Router Session、固定 epoch/fence/代际/策略与批次；有限 search/read/overview 与 QuerySnapshot；精确原话片段和混合 query/control/revise/accept；原结果先存、原子提交；共享发送槽与持久预算；原生压缩/checkpoint/轮换和未明发送人工核对 | 新链 mxflash、deekseek-flash 和 workbuddy 显式关闭推理配置均通过；workbuddy 默认场输出预算耗尽的失败、未明与预留用量保留。同一活动 Router 可跨展示继续，不重派旧批；机器观测不能借 Router 转为新授权 |
| P2 | 独立 Run/Assignment/Worker、固定输入、报告/问题、all 等待、时间/依赖/原 Operation 退出消费者、共享模型槽、跨 Run 预算、暂停/恢复/旧 owner 核对；三种实际模型已通过三任务链。上个已签收全量基线为 schema20，旧 P2 证据为 schema14，Source 真实模型证据为 schema19 | 当前仅 embedded 启动 Worker 消费者；资源等待无检查器时明确拒绝；子任务编排和生产认知 daemon 仍未迁移，不能据此签收完整设计 |
| P3 | schema21 的 Work/ActionMandate、稳定发生身份、typed adapter、唯一 Action 消费者、原键恢复、根预约/执行用量、owner 审批/取消/接任、Worker 提案及真实原生审批链已接通；非空迁移与故障回滚通过。真实 205 公共入口只读审核通过；group/deekseek-flash 与 workbuddy flash 提案通过，mxflash Router 截断失败保留 | 历史首轮全量为 922/928；修复与 P4 producer 迁移后当时 schema22 全量为 974/974，最新基线见文首。旧裸 Start 没有恢复。现场设备动作、质量/serving 语义仍不以本地夹具替代 |
| P4 | schema23 已补单节点/POD 共用明确 scope 的交付合同，保留原步骤唯一 Operation、原件/质量检查和根预约；原生单节点签署与刷新通过，不创建虚构 POD。单节点集成基线 118 文件 982 个不同测试通过，后续统一基线见文首；真实模型与 schema22 历史记录见[分层验收](assistant-p4-local-acceptance.md)，新增合同见[单节点交付](assistant-scoped-delivery-contract.md) | P4 整体尚未签收：发现仍为原专用只读 lease producer；实际服务准入尚未接入。台账 accept 保留，serving 明确 unknown；205 CPU 实机验收仍待统一硬件窗口，不以本地协议夹具替代 |
| P5–P6 | schema24健康观察已接审核NHC、默认停用/明确预演启用、异常阈值/归并/迟滞/复发、真实人工调查Task和原Incident；原生Chrome完整场已验收。原在线节点NHC通过不再自动关单回in_service。RSI验收候选接逻辑身份，32KiB正文/Worker固定版本/分段读取/manifest与危险撤回最终发送守卫已接通 | 配置变更/灰度/补偿、自动修复/实际恢复与完整故障闭环、经验Worker自动编排、可执行Skill隔离验证及T49/T50仍未签收 |
| P7 | 生产daemon已用原DSH/RSI/静态pi-ai profile复用同一Router/Worker，UI离线继续；根时间线只由UI writer补投。人工retry/核销通过持久精确命令交唯一daemon，queued/settled及unknown不混淆；SIGSTOP/SIGTERM/SIGKILL、模型预算和writer检查通过。健康投影、独立确定性Watchdog、冷却恢复及限量OS失败重启保持 | 独立DSH诊断模型profile、完整发行和现场备份恢复演练未完成；当前认知仅支持已有静态pi-ai profile，不含官方账号组合/动态provider/热重载。本地LinuxVM连接超时，systemd unit未现场验证 |

## 恢复和可见状态

- 消息先持久，模型配置失败不遮盖受理回执。丢回执的同内容重试复用 admission，重复受理只补投展示，不重发认知。
- 无模型或非法/截断输出保留待判断原文。`retryAssistant` 是明确的重判入口。
- 模型结果已存后应用失败，恢复应用原结果，不再次请求模型。
- 已准备但没有结果的历史批次显示 `dispatch_unknown`，原输入保留，自动重发被冻结。owner 可通过精确 attempt/batch/requestKey 明确结束未明判断；该核对保留未知用量，不自动重发，继续判断仍需显式操作。
- Session 输出按固定消息 ID 查重，先 flush，再确认 outbox；投影失败不影响输入受理。
- 助手消息已转为原生会话插件记录渲染；旧专用时间线及其分页展示已移除。沿用 Harness 的聊天历史与滚动，原生重开验收按本轮实际结果独立记录，不能复用旧分页截图作为新版通过证据。
- 显式 task 输入不路由、不广播；新运行时按 Assignment 固定消息编号投递，持久 flush 后确认 delivered，实际请求前核对并记录 included，报告应用后才标 handled。旧领域任务仍保留原入口。
- 任务停止结清原始建单意图，释放的旧补充携停止来源；旧输入不能重新建单或 attach，须由新的明确用户消息重新委托。
- schema20 将逻辑助手与展示会话分离，允许保留活动任务换绑。原 Task/Source/Thread/材料来源不改，当前 display 才能调用 owner 入口；原 Worker 和 Router 继续按原 Assignment/epoch 运行，不重派。换绑 CAS、cutoff 与幂等回执原子提交，退役旧 Session 不作为新 target。
- 原文超出实际序列化预算时给出持久拆分提示，保留原件并继续后续输入；实际模型发送前同时核冻结代际与策略修订。
- 暂停前已绑定但未 handled 的补充及附件随显式恢复承接；已 included 的内容标为恢复背景，不伪装成新事件。暂停中答案只落库，不触发新 Run 或模型发送。
- 新 cognition owner 取得内核锁后退役旧本地 Assignment，保留未知用量与投递事实；无终结结果的任务显示待核对，用户明确“恢复推进”才创建新执行，不据此宣称远端作业退出。
- 模型用量按同一 Task 跨全部 Run 累计，unknown 保留预留；等待扫描每轮 50 项并轮转，用户问题不会长期阻塞后面的时间或外部事件。

## 验证记录

- Source/context/ack/handback 实现和消费者边界见[输入归属实施记录](assistant-source-runtime.md)。新的原生浏览器场已覆盖归还丢回执、同键回放、完整祖先链禁止派回旧 Task、刷新及不相关问题保持；角色锁回归已通过，真实 Source 模型审计保留原件并完成离线纠正，边界见独立记录。

- 本轮原生 UI 接回、组件来源及当前限制见[原生 UI 记录](assistant-native-ui.md)。旧自绘输入/时间线截图保留为历史失败路线证据，不代表当前界面；新版原生浏览器证据已单独保存；旧自由认知的标题专项尚未迁移，未列为新版全套通过。
- 原生 UI 接回阶段的全量构建、91 个文件 / 774 项 Vitest 与全项目 TypeScript 检查通过。原生 UI 六项浏览器验收通过，最后的状态区对齐另重跑一项通过；组件、原生 API、材料与恢复的专项证据见上述记录及对应测试。
- P1 Router 实机首轮的通过和失败均见[Router 实机记录](assistant-router-live.md)。后续 205 升级窗口已交由其他会话，本轮 UI 修正不占用 205/POD2。

- Node 24.22.3、pnpm 11.28.5、锁定 DSH 0.2.3-alpha.4；P2 集成后的全量构建和 Vitest：79 个文件、651 项通过，全项目 TypeScript 检查通过。SQLite WAL 使用 synchronous=FULL。
- 存储专项 20 项：非空 schema 12→13、不可变守卫、同键冲突、定向归属、终态释放、冻结批次、结果恢复、投影重启、停止不复活与换绑最终守卫。
- 宿主专项 6 项：真实 DSH / owner Typert / SQLite / JSONL、无模型先落库、非法结果不提交、显式重试、原结果重放、并发投影、旧入口拒绝、序列化超限、停止来源和发送前代际核对。
- [headless 验收](assistant-headless.md) 3 项：真实跨进程 writer 竞争、SIGSTOP 不抢占、SIGTERM 在途取消与释放、SIGKILL 保留事实/恢复零自动发送。
- 205 MCP、三个 magpie 模型的实际工具调用及公开宿主路径，详见[实机验收记录](assistant-live-acceptance.md)。仅只读，无负载基准或设备变更。
- 新 P2 真实模型链见[运行时实机验收](assistant-runtime-live.md)：三场共 9 Task、18 Run/独立执行 Session、9 Question、9 ready、9 owner 验收；真实发送 54 次（Router 6、Worker 48），48 条 Worker wire/charge/proof 对齐，实际总并发峰值为 1。41 条用量 unknown 保守保留，不能称为零消耗或精确费用。
- 新 P2 Web 验收通过实际右侧详情提交问题答案并明确验收报告；模型为显式本地协议替身，DSH、RPC、SQLite、独立 Session 和界面点击均真实。已查看并保存[问题面板](evidence/assistant-20261211/worker-question-desktop.png)与[待验收报告](evidence/assistant-20261211/worker-ready-desktop.png)。
- P2 专项为存储 20 项、发送/材料 guard 12 项、真实宿主 9 项（含 SIGKILL 重启）和旧归档覆盖保护 14 项；新 owner RPC 另在宿主测试覆盖。相关浏览器回归共 4 项通过；未把整套历史 E2E 算作通过。实现、恢复和消费者边界见[运行时验收](assistant-runtime.md)。
- 浏览器验收 3 项通过：真实 Web 助手输入、中文 IME、丢回执同键重试、刷新后保留、普通会话隔离/草稿保持，以及 150→152→252 条记录的分页与轮询。分页项使用显式 reader 协议替身，其余受理、数据库和导航均为真实宿主。1280×820 [界面截图](evidence/assistant-20261211/assistant-input-desktop.png) 已保存并人工查看。

Source/context 集成最终回归：95 个文件、838 项通过，TypeScript 通过；真实 `group/mxflash` Source 场发送 5 次（Router 1、Worker 4），保留两条实际 Worker unknown 及单独 bootstrap unknown。原始审计误判和离线纠正范围见 [Source 实机验收](assistant-source-live.md)。角色锁门禁改正测试进程的 handle 生命周期后，通过强制 GC、SIGSTOP 及死亡交接测试，未更改生产互斥实现。

逻辑身份与活动展示换绑已接通，详见[身份实施与验收](assistant-identity-runtime.md)和[独立边界审查](assistant-identity-review.md)。schema20 最终全量 100 个文件、866 项通过，构建及 TypeScript 通过；原生浏览器完整场业务、字节隔离与稳定布局断言通过；7份回环HTTP正文/哈希和四阶段布局均已显式落盘并由主线程复核。原生根容器横移以固定conversation补丁中的一条clip规则修复，InputHub/JSX保持。不把旧标题E2E或整套历史E2E算作新版通过。

P3只读现场复核已完成：正式205仍为`workspace568b7c3f8ef3`，16个resident工具，业务动作通过`clus_call_action`及精确child Schema；`bench_run`真实Schema为destructive，`task_status`原键直连。仅读取版本/目录/Schema、零Job，stdio已关闭。首批误带不存在`task_log`的失败及更正后两次metadata调用成功原件均保留在[evidence](evidence/assistant-action-20261211/catalog-205.json)。这不是Action设备执行验收。

P3 随后完成真实 owner HTTP/Typert 到 205 的完整受审 Binding 接入，仍为只读元数据、零批准/Start，连接与临时凭据 profile 已清理。真实模型共 13 次 POST：mxflash 首场 Router length 失败 1 次；另两路线各 Router 1、Worker 5 次、各一份待审提案。Worker unknown 8 条、Router unknown 1 条全部保留预留。实际默认预算、HTTP 字节与当前 index/selection/manifest 关联已由 root 离线复核。详见 [P3 运行时与分层验收](assistant-action-runtime.md)。

P3 原生 Chrome 最终完整场 1 passed（41.4 秒/总 46.6 秒），同一 native composer、Modal/Menu/Checkbox 与 ActionCard 完成双确认、丢回执重放、原键退出、预约保留/释放和明确验收；两个未批准任务的暂停/撤销负例零发送。17 份本地模型协议 HTTP 与 147 份原生 UI RPC 字节/SHA 均一致，唯一 Operation/Start/usage/预约各一。四图已由 root 实际查看，几何稳定；普通原生会话启动隔离另 1 passed。旧自绘输入和时间线没有恢复。该场明确使用本地协议替身，实际 205 元数据和真实模型结果分开保存。

## 下一项完整交付

新Task的受限Worker、Router、可信Source/context、稳定逻辑助手身份、P3统一动作、P4基准producer、健康episode和生产split认知已有分层验证；完整设计仍未完成。下一项推进配置变更/灰度/补偿和实际服务/故障恢复。[实际服务准入差距](assistant-serving-gap.md)新增正式205 acceptance-27的精确metadata：install、check_node、clusops_online/offline/state等存在；只取得Schema，没有调用设备动作或认定业务恢复能力已接通。check_node有写回/同步参数，不能仅因readOnlyHint将任意调用当只读。

原统一硬件调度owner会话已归档，不能把旧排队请求当成已获放行。已向最近相关Cluskit会话核对当前占用/交接；当前仍零硬件负载，CPU助手授权链未获现场通过，不以本地协议替身替代。独立诊断模型、经验Worker/可执行Skill隔离验证及完整发行/备份恢复演练亦继续保留未交付状态。

B03 已新增 owner 配置核对入口、按角色分离的 outbox 消费和原键回执；窗口/制品/排空/补偿仍须进入独立 B04 授权机制。见 [配置验收](assistant-config-change-core.md)。
