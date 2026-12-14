# 个人运维助手 · 2026-12-13 独立联验记录

本轮核验 [完整设计 §23](../个人运维助手-完整设计.md#23-完整验收矩阵) 的增量证据。入口、消费者、持久点与前置依赖沿用[逐编号续跑定位表](assistant-acceptance-matrix.md#逐编号续跑定位表)。不替换历史签收。时间为 UTC+8。

**结论：可确认在开发宿主使用真实 205 进行受限发现、重开并检测连接修订，以及通过已安装的传输层按原键读回一份真实 CPU 样本。没有完成 T49 新节点全交付或 T50 故障全恢复。** 两个现场只读节点均未合并入库、未上线。下表的「现场」仅指对应步骤，不是整行通过。

## 边界与复核依据

- 基线：已安装 DeepSeek Harness Next 的 release.sourceBase 为 `ddf0c1158b12a73c32b443c0fa31624e7ae200ea`，基于 Harness 0.2.3-alpha.4、私有 0.0.6。安装件、开发工作区修订及新构建分别取证。原生 Harness 上游不修改。
- 现场发现：使用独立开发宿主、私有配置与无模型的助手入口，Chrome 原生界面添加并握手 205 的 Cluskit #46，限定测试策略只审核 discover、task_status、task_stream（定义摘要 `7764aa1a1858`、`c66eb6f37cc7`、`e38b14c5ab32`）。不向普通会话或助手开放其他能力。通过公开 owner RPC 保存定时关闭的单地址计划，人工触发 scanNow，一次性读取预览，未伪装为模型自主操作。
- 两次在开始前、过程中、结束后分别确认 DCU 无外部作业；各一次扫描，单节点覆盖率均为 100%，原始流与镜像各 1，unknown=0。未写现场配置，未触发设备 Operation 或占用。第二次重启非空开发宿主后，预览摘要和助手输入保持不变；修改隔离连接为无操作目标，revision 1→2，握手状态恢复 pending，没有第二次派发。
- 从安装版传输模块独立读回现场任务，不等同启动安装版桌面走完整对话。原键核 SSH、Tree 两个 run 各成功 2/2；CPU 的前两次状态失败，退出未证实。第三次同键同名查证成功，结果与 DSH 计划绑定是两道不同判断。不能把由另一控制端启动的测试冒充 DSH 下发。
- 真实目录 lazy 16、full 117，目录快照 SHA-256 前缀分别为 `1d5247ea129f`、`157c13457316`。现有运行状态或 NHC 无法证明调度器已排空，也不能替代同一 objectRef/physicalKey 的独立、新鲜业务探针。未进行现场上下线、维修或自动关单。

**04:36 · 205 升级后只读复核**。已安装 Next 的 `plugin-ops-mcp/dist/transport.js#openClient` 经现有 SSH 路由独立读取两次。CLI 版本与两种握手均为 `0.1.1-ll-acceptance-46.20261212+workspace4f6d5a03488d`。两次 `tools/list` 工具数组的 JSON.stringify 摘要均与升级前记录一致：progressive 16 项 `1d5247ea129f9da3d041f6f3459969aa0b3710ac9079892e282dbaccf1a00531`，full 117 项 `157c134573162790cb14817710f68f7b7019e7afaa4f560a4c19785d58d44782`。另与升级前 full 原件按工具名逐项比较，无增删，无定义或 schema 变化。

| 工具名 | progressive 直列 | full 直列 | 定义摘要 | 输入 schema 摘要 |
|---|---|---|---|---|
| discover | 否 | 是 | `7764aa1a1858` | `bbd5b63a683f` |
| task_status | 是 | 是 | `c66eb6f37cc7` | `3abffb46d569` |
| task_stream | 是 | 是 | `e38b14c5ab32` | `b4cf35ec3460` |
| task_artifacts | 是 | 是 | `e0543cf8d33a` | `eb5d3345560d` |

`benchmark_original` 是 `task_artifacts` 的 kind，不是单列工具。本次只查版本、握手、读目录，没有调用工具、访问计算节点、修改连接或启动桌面；临时日志目录已清理。服务构建身份已变，更换版本后的实际业务复验与审核绑定不能用目录一致替代。下列现场任务均为此次升级前的证据。

| 现场对象 | 原始键及结果 | 核验摘要（SHA-256） |
|---|---|---|
| p4c2 · 04:02 | `dsh-205-read-20261213-0402-c2` → `discover-20261212T200157-595164-1`，7.318 s，预览 ready | 回执 `8bd273f151683a5e1a57b2866f28f81e7674f4d28c780c3c15a28adb224d6055` |
| p4c3 · 04:06 | `dsh-205-read-20261213-0406-c3` → `discover-20261212T200548-596533-1`，6.800 s，预览 ready | 回执 `a674e2794a6b5c06580d00175b295ac3991d9571197658f34faf20531e678617`，重开记录摘要前缀 `45ed79a938e0` |
| p4c1 · CPU HPL | `ck46-cpuhpl3`，COMPLETE / EXITED / verified，代际 `46c544cd3397694bad962037a4d0b98e`，原件 7,113 字节，Rmax 1.6659 TFLOPS | `7ccf23c5497d0160620ea2a04dadfd13bcc6e9fd3754dd4dee6b5e82572cf93e` |

对照验证：原件返回主机名，基线 gateway 要求锁定的单个 IP 地址（本轮使用 IPv4），主机名与对应地址不能直接相等。没有修改原件或用 DNS 猜测资产身份。下次使用预先核准并绑定的单地址任务，必须有合法授权及空闲窗口。发现结果只读核对，不授予执行权限。

## 本轮可核结果

各组有交集、部分在修订前运行，**禁止累加或作为新包全量结果**。Node 24.22.3、Vitest 4.1.11，开发宿主使用独立 Chrome、隔离 HOME；日志指纹为临时执行记录 SHA-256 前 12 位，仅便于检查留存副本，不代表仓库提供完整日志。执行路径见末尾。

| 编号 | 场景 | 退出码与数量 | 记录指纹 |
|---|---|---|---|
| A | 安装包内含空格的 Node 实际路径，包含命令接入、Action、权限和只读 schema | 0，13 文件 185/185，41.53 s | `468871ff9a91` |
| B | 恢复、依赖、健康、服务、报告、Skill | 0，31 文件 449/449，69.20 s | `682af97dfa22` |
| C | 模型槽、守卫、计划、配置、NHC、交付、原生控件 | 0，30 文件 306/306，70.76 s | `b1dbaa3c5be4` |
| D | B03 只读内核观测与上游发现守卫 | 0，10 文件 107/107，18.12 s | `e36ec203837f` |
| E | 首组开发宿主：助手接入、Action、基准、健康、交付和问答 | 1，9/11，6.1 分钟；Router 重判和任务清单点击失败 | `f2ba9b5b7507` |
| F | 开发宿主：显示重绑、收件归还、方案、复核、停止、下载 | 0，6/6，2.4 分钟 | `b49ebc467876` |
| G | 修订后构建可复现性、Router 重判和 Worker 验收/返工 | 0，1/1，0.513 s；0，3/3，1 分钟 | `e5c76ee4fd77`、`c9476d1c2ffa` |
| H | 合成 MCP 回放，隔离开发宿主，只有假资产走准入及待调试状态 | 单独 3 次退出 0，每次 1/1，26.8 / 11.7 / 12.7 s | `dd0034d43d37`、`9bbc217dbcb1`、`ad2b7224d285` |
| I | 基准准入、原始日志、覆盖率、提案和卡片 | 0，9 文件 116/116，28.90 s | `539462687f85` |
| J | 收件订阅、停止竞态、进程中断、物理预约、成果对账、迁移、Linux 单元静态核查 | 0，29 文件 282/282，67.57 s | `d50cd2a73666` |
| K | 冻结后增量：关单提示、任务回放、发现、原生控件和展示范围 | 0，1 文件 13/13，0.546 s；0，7 文件 91/91，7.29 s（含前一组） | `8e143388a536`、`72ec46b37f2b` |

A 初次失败与夹具解释器路径空格有关，修订后使用原安装路径复验；C 初次因临时目录的 ESM 包语义干扰无扩展名脚本，换用独立无包祖先目录复验。G 的构建脚本摘要 `99d4ec33b395`，可复现性测试 `f81d96fe5510`，运行场景 `26306e35678e`。合格的定向重试不表示偶发问题永远消失。H 一次等侧栏 5 秒未呈现，尚未触发扫描；适当等待后通过。H 在修正前复现「关闭定时后手动完整扫描仍不显示新鲜内核」，修正后的 `discovery-kernel.ts` 为 `630d6dc98ad7`，测试为 `ae8ea73c1d58`：手动及启用定时时都返回新鲜内核，旧采样被隐藏。此结果是资产详情 owner 接口观测，不是实际机器的配置合规判断。

标识独验：Chrome 以 188×24 比较同一官方字样及私有装饰，浅/深色 × 1×/2× 四组，三组完全相同，1× 深色拼缝仅一像素最大差 5/255；主体和红标均无变化。日志 `7cd46fceb391`，不是已安装窗口截图。

I 的 `result-evidence.ts` 为 `ddf4a19fe0f7`，测试 `m7-coverage.test.ts` 为 `96db8f0aaaf3`。现场 CPU 样本中内层 PASSED、code=0、raw_exit=0、NUMA 字段存在，但无 DCU/Card/device_index。新规则拒绝把 DCU 卡 0 当作 CPU 证据，并拒绝相互矛盾的成功状态。仍不能为物理卡身份不完整的 DCU 原件签发资格。

## 逐场景证据

「本地」包含夹具、SQLite 或隔离进程；「宿主」为开发版真实原生 Web 入口，设备/模型可能为替身；「现场只读」标明真实远端的特定证据；「阻塞」表示不能据此签收。每行只写本轮触达的部分。

| 场景 | 本轮证据 | 尚缺 |
|---|---|---|
| T01 · 长历史召回 | 本地 C：分页、显式任务优先、窗口与换代守卫 | 超长真实历史换代后未决版本召回 |
| T02 · 多消息批次 | 本地 A/C：受理键、批次身份、推迟后再调度 | 混合输入在真实模型处理中途到达 |
| T03 · 三任务指向 | 本地 A/C：目标解析、权限边界 | 三项并行时实际要求不广播 |
| T04 · 多 owner 归还 | 本地 J、宿主 F：单条未处理要求归还、丢回执不重投 | 多方释放与订阅者并发 |
| T05 · 任务尾部输入 | 本地 A：取得、纳入与处理分别记账 | 实际任务终态边缘新来消息 |
| T06 · 终态消息 | 本地 A/C：身份、权限与控制边界 | 结束后人和 bot 同时追加 |
| T07 · 无模型与失效输出 | 宿主 E/G：未选模型受理；中断后显式重判 | 真实提供方截断及预算核算 |
| T08 · 混合意图 | 本地 A/C：意图与控制的版本校验 | 真实查询、建单、暂停相互冲突 |
| T09 · 重试 | 宿主 E/F：受理丢回执与显示重绑；本地 A 幂等 | 跨外部来源复合重试 |
| T10 · Router 超预算 | 本地 C：历史与工具信封、输出余量 | 真实模型触顶后拆批完整性 |
| T11 · 单槽并发 | 本地 B/C：双队列公平、父等待子任务及恢复重认 | 真实三方长时竞争及实际用量 |
| T12 · Worker 权限 | 本地 A/C：执行会话隔离、来源与提交边界 | 真实外部代理和新工具再验证 |
| T13 · 长作业与等待 | 本地 B/C：模型槽、等待与调查 | 在途远程维修跨重启 |
| T14 · 暂停时补充 | 本地 A/C：暂停守卫和控制权切换 | 现场回执与连续恢复竞争 |
| T15 · 反复改向 | 本地 A/B/C：换代、准入失效和原证保留 | 真实任务 A→B→A 与在途结果 |
| T16 · 停止和取消 | 本地 J：ACK 仍持有；宿主 F：本地停止及丢回执；现场只读：已退出键与未证实键 | 真实取消竞态，不能据 ACK 释放占用 |
| T17 · 多依赖等待 | 本地 A/B：子报告版本与恢复重认 | 混合多个外部 Wait 同刻满足 |
| T18 · 失联与旧 fence | 本地 B/C：旧代结果、最终发送重检 | Linux 实机暂停与迟到旧实例 |
| T19 · SQLite 至展示记录 | 本地 B/C、宿主 E：投递重放、刷新历史及固定身份 | 逐交接点强杀并同时离线 |
| T20 · 模型结果已落库 | 本地 C：从已存提案继续，不再发模型 | 真实提供方断连后的账单核验 |
| T21 · 未知用量 | 本地 C：重试仍保留首次未知扣账 | 真实模型服务重启、候补与计费 |
| T22 · 工具写入约束 | 宿主 E、本地 A：预演、双确认、原始工具路径拒绝 | 现场受控真实写入 |
| T23 · 预演后漂移 | 现场只读：连接修改退回待握手；本地 A/C：提交前守卫 | 真实在途动作与审核撤回竞态 |
| T24 · 承诺和重算 | 本地 A/B/J：发送前及丢响应后强杀，重开只用原键查证；现场只读：既有作业核验 | 断网前后逐点注错且不重发 |
| T25 · 乱序回执 | 本地 A/B：去重、隔离、重放 | 现场多源冲突和早到回执 |
| T26 · 物理别名 | 本地 A/B/J：资源保留和精确绑定 | 现场多任务别名争用 |
| T27 · 来源与游标 | 本地 B/C/D/J：来源恢复、计划开关及迁移 | 实际外部游标坏记录与保留期 |
| T28 · 资产发现 | 现场只读：两次单节点完整预览；本地 D、宿主 H：模拟准入 | 部分成功、带外、身份冲突及现场纳管 |
| T29 · 换件与验收 | 本地 B/C：影响范围、换件调查和变更失效 | 实际换件期间并行验收 |
| T30 · 无基线与不可达 | 本地 D、宿主 H：仅新鲜受审观测，缺失不推断 | 现场逐项 desired/observed 及敏感配置 |
| T31 · 分批变更 | 本地 C：预检、批次进度与证据依赖 | 真实环境 canary、丢回执查证和验证失败停止 |
| T32 · 不可逆与补偿 | 本地 B/C：变更预检和独立补偿条件 | 已批准真实补偿与回滚失败处理 |
| T33 · 结果与原件 | 现场只读：HPL 原件核对；宿主 E/F：模型替身走基准提案及验收 | 同一 DSH 绑定的真实下发、卡级归属、规模和解析 |
| T34 · 节点及 POD 交付 | 宿主 E、本地 C：受限交付、台账签署与 NHC 门禁 | 现场 POD 逐成员复核；签署不是上线 |
| T35 · 服务准入 | 阻塞，宿主 E 及本地 B：独立证据控制放行 | 需已审排空、同实体探针、稳定窗和补偿窗口 |
| T36 · 告警与复发 | 宿主 E、本地 B：观察、归并、复发及调查 | 实际跨策略故障与修复限次 |
| T37 · 工单与换件 | 本地 B：人工维修状态、重新发现和复检约束 | 实机关闭工单但复检失败 |
| T38 · 撤回与承诺 | 本地 A/B/C：授权撤回与发送前重审 | 现场真实承诺点竞争 |
| T39 · 成果外发 | 本地 B/C：本地核对、身份和重放，非真实外发 | 获批外部目的地错误和未知送达 |
| T40 · 同名成果与发布 | 宿主 F：10 MiB 原件下载；本地 B/J：原件与同名文件分离，发布归属重验 | 真实发布目的地漂移及未知结果 |
| T41 · 经验草案 | 本地 B：受限草案、评测和独立签发条件 | 正式隔离评测产物及人工签发 |
| T42 · Skill 大小与漂移 | 本地 B：1/8/9/32 KiB、分片、撤回后拒绝 | 生产宿主已签发版本全链 |
| T43 · 受影响重测 | 本地 B：硬件、配置和拓扑变动，双分母保留 | 软件及解析器漂移后实际复测和新交付 |
| T44 · Watchdog | 本地 B/J：单元映射、无模型只读诊断、运行责任分离 | Linux systemd 现场重启与误判 |
| T45 · UI 离线与重开 | 现场只读：非空开发宿主重启前后回执未变；本地 B 单 writer | 实际长作业与 UI 离线并行竞争 |
| T46 · 无界面重启 | 本地 B/C：独立 daemon 与恢复 | 模型和外部作业均在途的 systemd 重启 |
| T47 · 非空备份与恢复 | 本地 A/B/C：离线归档、清单及恢复隔离 | 独立现场备份、旧实例和精确释放演练 |
| T48 · 迁移与回退 | 本地 A/B/C/J：非空迁移、来源恢复和回滚保护 | 现场滚动升级及旧代拒绝重放 |
| T49 · 新节点全交付 | 阻塞：现场到发现预览；配置、交付、服务与签发仅分段 | 真实纳管→逐项配置→部署/测试/NHC→服务准入→验收及人工签发 |
| T50 · 故障全恢复 | 阻塞：隔离组合验证 7/7，原任务仍待人工输入 | 独立窗口完成调查→排空→修复/换件→重测→业务恢复→关单复盘 |

### 故障恢复：关单不等于任务验收

交叉核对同轮 Typert + SQLite + 离线 stdio 替身试验，场景脚本 `d3168b73b722`，发现替身 `337eb8eb7024`，日志 `d5e0346a46a5`。测试执行方记录 7/7，退出 0，15.15 s。六例关闭故障后，事件为 closed、设备为 in_service、维修预约释放一次、活动预约为 0，但原任务仍为 waiting_user / input_required，待答问题、任务 Run、验收事件均为 0。须核对任务还有什么需人工决定、如何引导，不得代用户签收。另一次独立 NHC 复查失败，维修预约保留且未恢复业务。已证实业务探针失败后恢复的样例才产生对应失败复盘事件；单纯完成、状态未知或成功刷新不能作为此类学习来源。

补充验证：通过实际插件 owner 接口核对直接恢复、换件后失败再恢复两例，脚本 `ac6914de5e39`、日志 `bccc1aee7338`，执行方报告 2/2、4.98 s。原任务无可答问题、无 Run、报告、Wait、输入、owner 命令或发布。通用验收返回 `runtime_acceptance_not_admissible`，工作区验收返回 `workspace_domain_task_incomplete`。应提供领域明确的收尾入口，不能把签收强制为成功。

**冻结后补丁（未进本轮 DMG）**。04:29，核验 `dock-pages.tsx`（`2e9620c41ce4`）和 `incident-repair-projection.test.ts`（`b63a2f4f2ea3`）：仅在同一任务、当前绑定和代际、当前工单已关闭且任务明确尚未验收时，面板同时列出「故障单：已关闭」和「调查成果：尚未验收」。不新增签收按钮，不改变任务、审批或权限。独立定向和关联回归见 K。另核对执行方隔离联测（脚本 `74f54e3f70c3`、日志 `e4de4e9ba094`，退出 0，2/2，4.21 s）：正常恢复与换件后失败再恢复均把真实 owner 接口数据交给该面板，显示符合预期。设备和服务为替身，仍缺实际调查成果的生成、交付和验收。

该联测只覆盖右栏 `dockOverview`、`incident/detail`、`runtimeTask` 与原生 `Fields` 的只读展示，不代表同屏 `assistantActions` 或安装包已全验。

**T50 仍缺的任务收尾（下一步设计，未实现）**。当前 `health-monitor.ts#investigate` 只受理 `open_investigation_only`，`control.ts#createTaskIn` 的初版合同中 `requirements` 和 `acceptance_criteria` 均为空。没有可验收的调查成果，不能仅凭工单关闭或资产 `in_service` 改为已验收。

1. 仅在新调查任务创建时冻结调查目标和验收条件，独立产出有原件引用、不可变的调查报告。不要给旧任务自动补合同、伪造 Run 或放宽通用任务守卫。
2. 由实际负责人明确签收或驳回，检查同一任务、展示绑定、合同和控制版本、恢复代际、工单终态与证据原件；有待处理的 Wait、未解除占用、未知效果或复发则拒绝。
3. 在一个事务中核准命令、写 `task_acceptances`、按预期版本更新任务、绑定本命令的 outbox 和幂等回执；驳回进入返工。验证断线重放、并发重复签收与证据漂移，再单独做现场演练。

### 候选范围

隔离构建快照 `2cc229b909dec2227d3814597daf88243e529452` 与原工作区分开。上表记录各测试运行当时的修订，不从快照存在推断打包、现场或整体发布合格。
- 构建方执行记录：DMG 大小 584,748,168 字节，SHA-256 `4141a0e35eba3acf5aa90f3fbbd9f1c883e2e52787ad4f669559aa0032e61a6e`。只读挂载、签名、入口 HTTP 200、原生输入、任务清单、折叠、装饰资源、关闭隐藏通过；独立读取该 DMG 校验摘要，与旁置校验文件一致。系统锁屏时，Swift AX 见证子进程在 12 秒内未识别到原生退出确认窗口，退出 8；外层 m12-desktop-check 和 release-desktop 均退出 1。仅凭此现象不能判断锁屏是唯一原因。首个未验项为 scheduled 退出确认，后续 combined、active 和 idle 退出场景未执行。不能把这次校验作为完整的本机发布签收。
- 单列源码回归（非冻结 DMG）：核对含 T50 提示的后续 21 文件修订日志，194 文件 2,115/2,115（161.08 s，日志 `d6c8de6e643f`）和独立进程归属 1 文件 6/6（2.60 s，日志 `0ff796e60b67`）均通过。此项不代表已交付包含 T50 增量的新安装包。

### 真实模型与隔离证据

1. **开发宿主前置拦截**。合成样本在空助手内按同一受理键提交两次只记一条。DSH 原生上下文包含开发目录定位信息，被本轮额外设置的本机隔离检查拦住，未向 Magpie 发出。宿主至测试转发层为 1 条 armed、预算预留 11,383、unknown 1；任务数、MCP 连接、Operation、Hold 均为 0。未改历史状态、未换键重放。该次汇总 `15bf2bf2e2da`，仅留摘要，无原始操作键。之后仅在断开上游的隔离探针中定位路径类别。不是 Magpie 返回失败，也不能认为宿主已完成模型链路。
2. **独立 SDK 样本**。04:26:30–04:26:34，使用另一条纯文本、不含工具和上下文的合成歧义请求，已有模型目录提供的 `group/deekseek-flash`（原拼写）、low，单次输出上限 1,024。真实 DSH 0.2.3-alpha.4 的 prepareCall / stream → 本机 Magpie：上游 1 次，HTTP 200，输入 140、输出 215、合计 355 token。最终同版插件 parseRouterProposal 返回唯一 clarify，原话精确匹配，不代为执行。执行脚本摘要 `975480d12da1`，回执摘要 `a045b2c39f91`，上游请求 SHA-256 `309e694d592898213cd3f8baca721d200349961467713e2cbe00ce8a1a779dc9`。这不是实际个人助手会话或完整 Router/Worker 发送、批准、执行的证明。
3. **仍需处理**。现场只读 schema 36 的校验不能外推到 `assistant-action-live.mjs --complete-local-fixture`，后者仍明确只接受 schema 21/22。未擅改门禁。要继续现场前，需在独立的合成回归里先校验当前提交、最终发送、审核范围和发起者约束。

<details>
<summary>仅保留模型统计原件（不含输入原文、输出正文、凭据或用户配置）</summary>

下列代码块的哈希以 UTF-8 读取，不含末尾换行。第一份为独立 SDK 样本，第二份为原生宿主被拦截的记录；后者 physicalSends 指测试转发层至上游，不指宿主至转发层。

```json
{
  "model": "group/deekseek-flash",
  "createdAt": "2026-12-12T20:26:30.159Z",
  "physicalSends": 1,
  "node": "v24.22.3",
  "scope": "direct pinned DSH LLM and restricted proposal parser, no owner session, no tools, synthetic only",
  "status": "passed",
  "dsh": "0.2.3-alpha.4",
  "keys": [
    "model",
    "messages",
    "stream",
    "stream_options",
    "store",
    "max_completion_tokens",
    "reasoning_effort"
  ],
  "effort": "low",
  "cap": 1024,
  "sha": "309e694d592898213cd3f8baca721d200349961467713e2cbe00ce8a1a779dc9",
  "initialized": "2026-12-12T20:26:30.350Z",
  "http": 200,
  "usage": {
    "inputTokens": 140,
    "outputTokens": 215,
    "totalTokens": 355
  },
  "finish": "stop",
  "textHash": "d50ee9b93c3313e31cefa626be2ea147c0dee1c3ecb20cbd1cb119bb8e6620e8",
  "intents": [
    "clarify"
  ],
  "exactQuote": true,
  "end": "2026-12-12T20:26:34.782Z"
}
```

```json
{
  "status": "failed",
  "model": "group/deekseek-flash",
  "time": "2026-12-12T20:22:36.379Z",
  "node": "v24.22.3",
  "boundary": "P1 owner RPC / isolated ephemeral developer / no SSH, MCP or real devices",
  "maxPosts": 4,
  "maxOutputPerPost": 4096,
  "schema": 36,
  "limits": {
    "revision": 2,
    "modelSlots": 1,
    "maxResident": 1,
    "maxCalls": 4,
    "maxTokens": 65536
  },
  "dedupe": true,
  "error": "transport refused",
  "tally": {
    "physicalSends": 0,
    "routerSends": 0,
    "workerSends": 0,
    "routerUsage": {
      "total": 1,
      "known": 0,
      "unknown": 1,
      "reserved": 0,
      "reservedTokens": 11383
    },
    "workerUsage": {
      "total": 0,
      "known": 0,
      "unknown": 0,
      "reserved": 0,
      "reservedTokens": 0
    },
    "querySnapshots": 1,
    "maxConcurrentModels": 0
  },
  "originalRows": {
    "tasks": 0,
    "run_assignments": 0,
    "assistant_inputs": 1,
    "assistant_intents": 0,
    "ops_operations": 0,
    "physical_holds": 0,
    "mcp_connections": 0
  },
  "live": [],
  "wires": 1,
  "armed": 1,
  "blocked": "private values prohibited",
  "cleanup": {
    "hostStopped": true,
    "forwarderClosed": true,
    "temporaryProfileRemoved": true
  },
  "elapsedMs": 3264
}
```

</details>

## 定向执行命令

以下按测试组列出执行命令。运行前准备隔离 HOME、有效 Chrome、独立临时目录及仓库锁定的依赖，A 使用安装版 Node 的绝对路径。日志重定向及临时输出目录已标准化；H 与现场一次性隔离脚本不是生产入口，不在此提供可误触设备的命令。

```sh
# A
node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=verbose tests/assistant-admission-store.test.ts tests/assistant-runtime-store.test.ts tests/assistant-router-store.test.ts tests/assistant-action*.test.ts tests/benchmark-domain-engine.test.ts tests/assistant-internal-sessions.test.ts tests/assistant-runtime-restore.test.ts tests/assistant-display-host.test.ts tests/assistant-live-readonly.test.ts
# B
node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=verbose tests/{assistant-projection-replay,assistant-recovery,assistant-runtime-restore,assistant-source-restore,assistant-workspace-restore,assistant-schedules,assistant-workers-host,assistant-runtime-store,assistant-daemon-cognition,assistant-watchdog,assistant-watchdog-profile,assistant-experience-identity,assistant-experience-worker,assistant-incident-retrospective,assistant-worker-skills,assistant-worker-skills-action,b09-report-open,b10-accepted-original,health-episodes,health-episodes-remote,incident-repair-projection,m7-incidents,m7-full-flow,serving-domain,serving-authority,serving-adapter,assistant-mcp-identity,m11-settings-mcp,rsi-replay,rsi-skill-execution-eval,rsi-skill-import}.test.ts
# C
node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=verbose tests/{assistant-model-slots,assistant-schedule-contract,assistant-schedule-host,assistant-schedule-migration,assistant-handback-ancestry,assistant-router-context,assistant-router-controls,assistant-router-guard,assistant-router-host,assistant-worker-guard,assistant-sources-host,assistant-intents-store,assistant-logical-store,assistant-durable-card,assistant-durable-joint,assistant-durable-projection,assistant-projection-correction,assistant-projection-sources,assistant-identity-boundary,assistant-headless,assistant-domain-headless,assistant-daemon-shutdown,b10-receipt-owner,config-change-preflight,config-change-progress,m3-backup,m7-delivery-nhc,scoped-delivery,scoped-delivery-migration,ops-ui-native-controls}.test.ts
# D
node node_modules/vitest/vitest.mjs run tests/{discovery-kernel,native-discovery-receipt,g3-identity,g3-discovery,g3-ledger-host,config-assessment,config-audit,config-audit-admission,config-admission-rule,dock-scope}.test.ts --maxWorkers=2
# E
node node_modules/@playwright/test/cli.js test --workers=1 --reporter=line tests/e2e/assistant-{actions,admission,benchmark-domain,health-monitor,node-delivery,router-recovery,runtime}.spec.ts
# F
node node_modules/@playwright/test/cli.js test --workers=1 --reporter=list --output="$TMPDIR/more" tests/e2e/{receipt-download,dock-review-reopen,assistant-input-ownership,assistant-display-rebind,local-stop,benchmark-proposal-control}.spec.ts
# G 1
node node_modules/vitest/vitest.mjs run tests/ui-client-reproducibility.test.ts
# G 2
node node_modules/@playwright/test/cli.js test --workers=1 --reporter=list --output="$TMPDIR/runtime-post" tests/e2e/assistant-{runtime,router-recovery}.spec.ts
# I
node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=verbose tests/{m7-coverage,assistant-benchmark-action-authority,assistant-benchmark-action-migration,assistant-benchmark-host,b10-accepted-original,benchmark-domain-engine,benchmark-draft-model,benchmark-native-card-model,benchmark-proposal-binding}.test.ts
# J
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --reporter=verbose tests/{source-subscriptions,stop-protocol,stop-race,artifact-origin,publication-reconciliation,receipt-classification,receipt-gap,receipt-interactive,receipt-reconcile-client,g3-topology,g3-lifecycle,g4-holds,g4-operations,b05-cell-basis,b05-member-dock,assistant-cognition-profile,assistant-rsi-logical-scope,m2-agent-crash,m7-profiles-revisions,health-episodes-migration,serving-authority-migration,m7-migration,rsi-signed-freshness,rsi-budget,rsi-context-history-reclaim,rsi-context-reclaim-host,p7-linux-split,p6-linux-execution-gate,p3-mcp-action-gate}.test.ts
# K
node node_modules/vitest/vitest.mjs run --no-cache --configLoader runner --maxWorkers=1 --testTimeout=0 --reporter=verbose tests/incident-repair-projection.test.ts
node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=verbose tests/{incident-repair-projection,assistant-incident-retrospective,ops-ui-native-controls,dock-scope,assistant-durable-projection,assistant-projection-replay,discovery-kernel}.test.ts
```
