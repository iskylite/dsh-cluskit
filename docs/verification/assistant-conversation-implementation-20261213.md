# 个人运维助手对话与任务协调实施验收

2026-12-13，基于工作区 HEAD `1746620`。依据[审计](assistant-conversation-audit-20261213.md)和[实施指令](assistant-implementation-prompt-20261213.md)。开始时工作区已有未提交的依赖、037 迁移、宿主及助手面板等改动。项目根目录未找到单独的 AGENTS.md，按会话提供的项目规则执行。保留原报告及工作区变更，未提交 Git。

**结果**　自然语言仍由同一个 Router 理解。消息进度只出现在相应用户气泡下，完成后隐藏。输入框上方仅保留任务清单，没有“待判断”栏，没有为消息进度添加 A2UI 卡片。正常对话无需人工选择。无模型或失败时保留原消息，结果未知时不自动重发。明确补充、详情答复、任务控制和审批继续使用各自的确定性入口。

**证据边界**　没有可唯一关联到原截图的 input、attempt 或脱敏 Session 记录，原事件未归因。基线中的 DSH 初始化失败是独立问题。受控夹具复现了纯文本正常结束没有答复、截断、空输出、无效参数、超时与断流。原生界面为当前工作区构建的 DSH Web 客户端和系统 Chrome，模型为进程内适配器或 127.0.0.1 SSE 服务。未取得可用于本次验证的已授权真实模型配置，未验证真实模型的分类准确率、线上时延或截图所用安装件。未连接运维设备，未提交真实作业，未升级用户运行库。

## 分阶段复核

| 阶段 | 修改与验证 | 结果 |
|---|---|---|
| 0 | 按审计命令复跑六组。核对已安装 dsh-agent-loop 的 `agents?: never`。调整 bundle 的 cognition.mjs、assistant-headless.mjs 及仍传旧参数的同类夹具。daemon 和守卫加载与 RSI 身份核验一致的 pi-ai 导出，保留原校验。同步 headless、watchdog 的实际版本断言。 | 初始 90 通过、33 失败，Router 16 与 Worker 17 均在初始化失败。去掉旧参数后原六组全过，加 daemon 与 headless 共 128 通过、7 失败。修正实例与版本后四组启动测试 17/17，守卫与 daemon 联测 54/54。 |
| 1 | 修改 assistant-router.ts、router-manifest.ts、assistant-inbox.ts、router-context.ts、migrations.ts，新建 [038](../../packages/plugin-ops-store/migrations/038_assistant_conversation.sql)。复用原三工具和 outbox。 | 普通回复新增用例修复前 4 败，修复后问候、知识、追问、混合委托和异常文本均通过。存储及迁移 149/149，查询初测 38 过 3 败，修复后 41/41。 |
| 2 | task-runs.ts 抽出事务内答复，Inbox 和详情共享。store/index.ts 验证快照归属。UI 入口、native-assistant-submit、assistant-composer、assistant-panel、dock 和相关样式实现实际面板操作。 | 自然答复与交错来源先复现 2 败，修复后 2/2。答复与引用相关存储 138/138。输入与宿主 22/22。Chrome 复现并修复中文输入法 229 误发送、切换草稿、冷启动目录未就绪和全局面板无会话侧栏等问题。 |
| 3 | router-state、assistant-admission、policy、assistant-recovery、assistant-timeline、错误文案及对应测试。未更换依赖。 | 跨日查询 19 过 1 败，修复后与意图联测 42/42。归还 64 过 1 败，修复后 65/65。恢复 35/35。扩大回归首轮 693 过 8 败，修复守卫实例、旧版本、来源回放夹具和导航断言，验证引用版本保护。最后按气泡进度要求重新构建和回归，汇总见下。 |

各次定向运行有重叠，不能相加。新增的部分测试检查既有保护，未据此推断线上模型表现。旧测试中原来作为错误输入的完整纯文本现为合法回答，改为显式截断以保留重试断言。历史只读检查仍拒绝未经审计的 37、38 版运行库。

## 审计逐项验收

下表的测试名均相对 `tests/`，省略 `.test.ts` 后缀。界面场景另见下表。

| 编号 | 状态 | 实现及可复查证据 |
|---|---|---|
| A01 | 已实现 | Router 提示覆盖问候、知识、讨论、连续追问。assistant-router-host 核对六轮回复和三张业务表零新增。 |
| A02 | 已实现 | 同一工具的单一 reply 由宿主绑定原文。纯文本要求显式 stop、当前已落盘的单条输入、唯一无工具最终输出和完整回合。混合意图仍逐段验证。038 保留既有 ID、唯一约束、触发器和外键，验证空库、非空 37、旧回执重放和 foreign_key_check。见 assistant-admission-store、m2-store。 |
| A03 | 已实现 | 确定失败可重试，未明发送单独核对，已提交展示失败仅补投。保留批次与内部失败码，用户不看协调协议。assistant-router-host、assistant-durable-projection。 |
| A04 | 已修复 | 两宿主、daemon、headless、子进程及守卫均走实际 Agent API。assistant-daemon-cognition、assistant-headless、assistant-worker-guard。 |
| A05 | 已实现 | answer 的答案来自合法 owner 原文。冻结当前问题、绑定修订、版本和目标，提交时再检查权限、代次和等待。多候选澄清，暂停不推进。assistant-runtime-store、assistant-workers-host。 |
| A06 | 已实现 | 以可信快照渲染名称、状态、等待项或无结果，历史记录有标注。拒绝篡改、成员与进度漂移。assistant-router-context、assistant-intents-store。 |
| A07 | 已实现，真模未测 | 当前角色、执行模型配置、启用且授权的自动只读工具是否存在，均以有限摘要提供。不传配置明细，不授予 Router 执行权。 |
| A08 | 已实现 | 多任务投递时固化任务名，同名增加序号。单任务不加来源。数据库与原生展示内容一致，刷新不重复。assistant-workers-host、assistant-projection-sources。 |
| A09 | 受控验证通过 | 区分假设、事实、替换目标、独立委托、纠正与撤回。assistant-intents-store 的引用与条件操作用例及 assistant-router-host。语义选择由模型作出。 |
| A10 | 已实现 | referenceTaskId 只约束目标，明确补充用 taskId 和版本。草稿键含动作与引用，取消或成功后清除。终态不复活。native-assistant-composer、assistant-host。 |
| A11 | 已实现 | 默认保留业务组顺序和原子性。失败整笔回滚，独立回复、查询和明确标注 independentInputs 且目标不重复的独立输入可保留。单条混合输入不会拆开执行部分变更。未完成项与决定同事务延期。assistant-router-host 验证实时和重启应用。 |
| A12 | 原保护通过 | 修订后旧许可不能发送，原操作键保留，旧报告不能覆盖新要求。assistant-action-authority 新增目标纠正测试，复用 assistant-intents-store 的 A→B→A 测试。 |
| A13 | 复现并修复 | 新增全部、等待用户、待验收筛选，游标绑定查询条件。22 条同名跨日和其他助手隔离测试。单次展示所引用页，明确还有后页。 |
| A14 | 复现并修复 | 两名经办者连续退回同一片段时，禁止再次自动建单，要求重新指定。已处理共享片段不回流。assistant-handback-ancestry。 |
| A15 | 已实现 | 正常进度跟随原消息，外部显示“已发送”或“正在回复…”。区分补充已保存、任务排队、问题、失败与待验收。无额外判断栏。 |
| A16 | 已实现 | 每页最多 16 条，跨页选择至多 16 条。预览绑定所选消息、任务、显示会话、策略和恢复代次，消费前重查。旧无预览接口不能清空多条积压。assistant-router-controls、assistant-recovery。 |
| A17 | 已实现 | 无可用角色或仅规则时在受理事务保留原文并冻结。更换模型不会触发旧委托。明确控制仍可用。assistant-router-host、assistant-workers-host。 |
| A18 | 范围内回归通过 | 压缩、轮换、重启、输入隔离和修订均有覆盖。assistant-router-host、assistant-router-store、assistant-runtime-restore、assistant-identity-boundary。 |
| A19 | 隔离实测通过 | 单槽模拟慢 Worker，占用 164.29 ms，暂停事务 0.59 ms，暂停至 Router 首发 27.30 ms，受理至 Router 首发 132.07 ms，另一 Worker 排队至发送 220.52 ms。峰值 1，未出现饥饿。为单次本机样本。 |
| A20 | 按范围保留 | 只回归明确的父子等待、依赖、暂停、预算与报告验收。父任务释放槽位，依赖验收后才继续。未新增自主拆解或编排。assistant-workers-host、assistant-daemon-cognition。 |
| A21 | 范围内回归通过 | 重复回执、观察来源、停用、订阅和周期补偿。背景无经办权，历史事件不升级授权。assistant-sources-host、assistant-source-restore、assistant-schedules、assistant-action-authority。 |
| A22 | 分层完成 | 存储、宿主、真实 Web 界面和可控模型均有结果。真实模型未跑，见证据边界。 |

## V01–V14 验收矩阵

“通过”仅指所列环境中的行为。真实模型一列统一为未跑。截图来自本次独立测试数据，不含原用户对话。

| 编号 | 结果与层级 | 观察及证据 |
|---|---|---|
| V01 | 通过 · 宿主 | Router、Worker、daemon、headless 创建、恢复、关闭。启动阶段失败码可区分，未放宽身份校验。 |
| V02 | 通过 · 宿主、Chrome | “你好 → 你现在能干什么？ → 哪些需要确认？”逐轮回应，Task、Run、Operation 均为 0。[发送进度](evidence/assistant-conversation-20261213/reply-pending.png) · [连续对话](evidence/assistant-conversation-20261213/conversation.png) |
| V03 | 通过 · 宿主 | RDMA、简单点、只讨论连续承接。完整纯文本可答，空、截断、多输入无归属、检索后纯文本不冒充有效结果。 |
| V04 | 通过 · 宿主、存储 | 混合原文分别归入 reply、accept，仅排查部分成为任务，重复受理后仍只有一个。伪造执行回执被拒或替换。 |
| V05 | 通过 · Chrome、宿主、存储 | [Worker 提问](evidence/assistant-conversation-20261213/pending-question.png)后总框回答 205。仅一份答案，原任务两个 Run，分别由 admission 和 wait_group 引起。[后继报告待验收](evidence/assistant-conversation-20261213/continued.png)，无验收、设备操作。详情答复、刷新、重启和重放另测。 |
| V06 | 通过 · 存储 | 两个候选先澄清，指定引用后再校验。过期版本、截止时间、错任务、伪造引文、机器观测均被拒，暂停只保存。 |
| V07 | 通过 · Chrome、存储 | [引用后查询](evidence/assistant-conversation-20261213/query.png)显示“「节点编号示例」待验收”。同名、无结果、过期、分页在存储测试覆盖。 |
| V08 | 通过 · Chrome、宿主、存储 | 取消引用恢复主框。引用查询保留任务版本，明确补充不增加模型请求，等待中不额外启动。暂停不争抢模型，终态不复活。 |
| V09 | 通过 · 宿主、存储 | 过期控制不拖累独立对话和明确独立委托。条件变更保留顺序，停止后待确认项没有启动。重复中文片段与 emoji 按 UTF-16 精确校验。 |
| V10 | 通过 · Chrome、宿主 | 无效参数、空输出、超时、[发送中断](evidence/assistant-conversation-20261213/interrupted.png)、[原请求核对与显式重试](evidence/assistant-conversation-20261213/router-reconciled.png)。超时通过缩短夹具计时触发真实取消。模拟展示写入中断，两次补投仍为一条回执、一个任务、一次模型请求。 |
| V11 | 通过 · Chrome、存储 | 17 条积压，[跨页选中第 2、17 条](evidence/assistant-conversation-20261213/selected.png)，仅一次模型请求和两条回复，余下 15 条原样保留。旧预览换新键被拒。 |
| V12 | 通过 · Chrome、宿主 | [未配置模型](evidence/assistant-conversation-20261213/assistant-native-no-model.png)按原消息显示已保存。仅规则、配置撤销与重新可用、人工明确重试均有测试。 |
| V13 | 通过 · 宿主、存储 | 多 Worker 同时提问有来源，目标修订使旧结果和未消费发送许可失效，归还不广播、不循环建单。另测[移动端返工与验收](evidence/assistant-conversation-20261213/rework-review-mobile.png)。 |
| V14 | 通过 · 限定回归 | 单槽、慢调用与取消见 A19。压缩轮换、崩溃恢复、重复回执和背景事件见 A18、A21。没有新增自主编排或扩大订阅授权。 |

## 可重复执行的命令

在仓库根目录、独立测试数据下运行。使用工作区实际的 Node v24.22.3、Vitest 4.1.11、DSH 0.3.0-rc.1 及 Playwright 1.59.1。

```sh
export PATH="$HOME/Library/Caches/DeepSeek-OPS-HARNESS-build-inputs/toolchains/node-v24.22.3-darwin-$(uname -m)/bin:$PATH"
node -v
node_modules/.bin/vitest run tests/assistant-{router-host,router-store,router-controls,admission-store,runtime-store,workers-host}.test.ts
node scripts/build-plugins.ts
node scripts/build-plugins.ts --check-only
node_modules/.bin/tsc --noEmit -p tsconfig.json
node_modules/.bin/vitest run tests/assistant- tests/native-assistant tests/m2-store.test.ts tests/usability-error-catalog.test.ts --reporter=verbose
export CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node_modules/.bin/playwright test tests/e2e/assistant-{admission,conversation,retry-selection,router-recovery}.spec.ts --reporter=line
node_modules/.bin/playwright test tests/e2e/assistant-{panel,runtime}.spec.ts --reporter=line
git diff --check
```

构建、产物哈希与迁移注册检查、项目类型检查通过。最终 Vitest 63 文件 743/743 通过，含审计指定六组 146 项。证据目录另附[逐文件统计](evidence/assistant-conversation-20261213/results.txt)。浏览器首轮故障注入的 HTTP 503 来自受理回执丢失用例。无模型存储与消息状态使用同一数据库事实，客户端每个面板共享状态读取，不为每条气泡单独请求。界面针对消息行位置做几何断言，检查状态在原气泡下、输入框外，回复后消失。

## 限制和后续验证

- 真实模型未跑。具备已授权的隔离模型后，应重测 V02–V06、V09 的自然语言选择，尤其应检查是否识别讨论、改目标与条件关系。输出保护拒绝协议文本及常见冒充回执的措辞，不能证明对所有自然语言变体都能识别。业务状态始终只由正式事务改变。
- 一次问题索引至多提供 8 项并标记截断，提交时查数据库复核歧义。消息气泡状态查询限制最近 100 条待处理输入，更多积压可从重试列表分页查看。只展示当前可信查询页。
- 当前 DSH 全局助手面板没有普通会话的文件页签。任务和恢复详情使用绑定同一会话的侧栏，隐藏两处不可用的文件页签跳转，保留原交付路径和回执。
- 本轮只做相关回归，未测试全仓所有产品、重新打包桌面安装件或替换在用数据库。历史审计及先前验收记录保持原样。

### 浏览器复跑记录

最终气泡版分组跑完 9 个场景。受理、对话、跨页重试、断流共 6/6 通过，面板、详情答复及返工共 3/3 通过。最初进度排在时间戳之后，位置断言失败。修正显示顺序后保留原来的 48px 上限和同一消息行断言，截图确认进度紧贴气泡。

额外重复后一组时出现 1 次间歇性失败（2/3）。返工场景等待任务清单超时，失败时浏览器快照显示普通会话和重连状态，尚未进入返工。未放宽断言，单独以 `-g 'returns a report' --repeat-each=2` 再跑 2/2 通过。工作区同时出现其他会话对助手框架、布局和界面测试的变更及客户端重新构建。已保留这些改动，未将超时归因于并发修改。新框架上的对话、宽度调整、Worker 接续及引用查询另跑 1/1 通过，报告的对话截图取自此次复跑。若再次发生超时，应在固定构建上记录面板切换和连接事件，区分会话重连与面板导航。
