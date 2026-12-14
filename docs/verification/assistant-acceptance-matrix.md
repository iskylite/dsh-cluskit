# 个人运维助手验收索引（分层增量与历史证据）

## 增量复核 · 2026-12-14 10:45（UTC+8，schema 39）

**T49 和 T50 均未通过现场验收。** 本轮在官方 Web 用模拟设备走通了一条人工维修恢复流程，可作为 T50 的 Mock 候选；并非线上修复。205 最近一次双节点实测仍是 F3：发现成功，原任务追问失败。后来重试经跳板到达 205，但公钥认证被拒，未发新扫描、配置或压测；不据此断言集群状态。

### 最新工作树与证据层级

- **本地协议**：源码、单测和故障注入。**原生 Mock**：官方 DSH 0.3.0-rc.1 Web / Chrome，模型及设备均模拟，若使用真模型另注；UI 的真实点击和存储结果可采信，不能据此认定发生了硬件动作。**205 现场**：只承认经 205 返回的相应实机回执。**未验或卡住**：尚缺的条件，不以其他包或另一份档案替代。
- **J · 工作树直接打包**：`codex/dsh-0.3.0-rc.1-plugin`，基线 `174662062102` 加本地改动，`pnpm build:plugin`。714 项清单 `sources.sha256 b5e366cd60efbab8`；`dsh-cluskit-0.0.6-57.20261214+workspace7c6846595c56.noarch.tgz`，1,394,412 字节，SHA-256 `a9dbccf4f9c1483b812987a4adc70d9c8a64fd6c8fd3d66dcd1b16a38f42badd`。独立预验 J0 压缩包 SHA 不同，解包文件 256/256 相同；J 的原生结果来自重新加载 J，不沿用 J0 的截图。未据此认定本机 Desktop 已更新。
- **复核方法**：从原始日志和断言重算，不重复跑旧包。以下证据名对应各包的原件，摘要为 SHA-256 前 16 位。整文件套件、独立注入、UI 场景与现场次数分开统计。J 的原生用例共 10 项通过（含 1 项负向），另 1 项复现了部分发现时追问失答，未通过（`checks.json 5dc37b0eefd34464`）。

| 索引 · 层级 | 经验证的步骤与边界 | 可追溯原件 |
| --- | --- | --- |
| J0 · 独立预验 | `fd8e59ddb6ac18bc`。类型检查通过，`serving-domain` 52/52；另做同工单三处注错及过期回滚，旧回复无效，重新取证后只记 3 次状态转换，同键重放不重复。一次原生演练与 J 重合，不累计。 | `summary.json 0b80035aaa24ea8e` |
| J · 本地协议 | 类型检查通过；217 个文件，2485 项通过、1 项 Windows 专项跳过，退出 0。 | `full.log 0886b04600b13d13` |
| J1 · 原生 Mock · T50 候选 | 助手里输入相同单节点预演请求两次，生成两份独立 B05 任务和两份独立 B06 准入。首次人工验收不等于服务上线。模拟告警后调查，未排空不准维修，排空后登记人工换件、重新识别和复检。右栏取消无变更，复核确认才依次进入待审、待调试、调试中，未自动重测或恢复。第二次由用户重新提问，复测并重新双确认。关单前业务探针首次失败，后来独立复查成功才人工关单。最后同一节点在役、活动占用 0；退出 Web 后由独立 daemon 生成 1 份待审复盘。两次上线调用均为模拟。 | `svc-trial.spec.ts` 1/1；`trial-report.json 4098803ca979675d`；`cancel.json`、`transition.json`、`new-prompt.json`、`authoritative-audit.json`、`service-io.json`、`review-pending.json`。两次宿主和一次 daemon 的载入路径已核，客户端 `a38da7cb17dd572b`。 |
| J2 · 原生 Mock · 发现 | 原任务明确引用，仅查旧回执：完整 2/2 时答候选 2、纳管 0；追问 0 新模型。部分 1/2 首次按完整路径等待 15 秒超时；独立负例确认未命中本地查询，普通模型只检索、无提案，仍未答复，未纳管。**负例防误报不是答复通过。** | `batch.log 2978a87160b05ebc`、`batch-partial.log d6ed122ea4aca085`、`part.log 599e9260adafa64b` |
| J3 · 原生 Mock · 观察计划 | 明确先保存停用，另行启用只观察；宿主时钟间隔 60 秒连续两次到期，2 条观察、0 投递；停用至修订 3，刷新无重放。不构成自动执行或现场调度排空证明。 | `two/replayed.json 7ef5ce3ecf9ef99b` |
| J4 · 原生 Mock · 配置 | 配置审核、批准只读、核对版本、原任务读回；来源刷新走旧审核无新采集。另验混合基线和模型提交有效提案的部分发现；后者不解决 J2 无提案时的悬挂。 | 4/4 `config.log 39942ea02d8af030`；2/2 `partial.log 7cdd09c4d6f134e5` |
| H · `f3674ae52caa` · 本地与原生 Mock | 同形脱敏回执仅作离线重放：原任务答 2/2、纳管 0，追问新增模型和 MCP 均 0。不能称为真实模型复测。另验无配置来源时明确提示、只读原报告、返工后只验新版、无补偿授权不显示操作；观察计划绑定变化后不再承诺或产生下次事件。全量 217 文件 2478 通过、1 跳过。 | `loc.json 3a6509344e6b779a`（离线）；`drift/no-wake.json 8136226265a8de22`；`full.log a35de713bdf7a84d` |
| K · `c1db2b233238` · 本地与原生 Mock | B03 配置审核 7/7，含错误身份、撤回、过期和批次刷新。首次全量的隔离目录缺 Git 元数据，3 项发布测试失败；修正隔离环境后重跑 217 文件 2479 通过、1 跳过，不累加。 | `direct-web.log 07081ab5ff8ec746`；`full.log ee9750743e78cccb` → `fullfix.log 45bb0be18ecc3ee9` |
| K1 · K · 真模型、模拟 MCP | 官方 Web + Magpie `deepseek-v4-pro-0813`，原长句 35.164 秒进入待复核，取消时没有发现调用；确认后仅本地合成发现成功 2/2、纳管 0；引用原任务查回执未再请求。不是对 J 的验证，也不是 205。 | `isolated-model-proof.json 999de28697b09995` |

**J1 的起点与终点**：隔离脚本预置了可审能力和配置，部分准备通过公开接口完成。真实经过 UI 的是助手提交、调查、工单、确认与复测等交互；预置动作、模拟的调度排空和业务健康都不是现场证明。待审复盘不是正式 Skill，不能据此补齐 T49。

### 10:00 以前的历史原件

以下索引记录不同入口、包和档案。旧失败保留为对照；同一场景重复运行不计为多个业务验收。

| 编号 | 包或环境 | 真实发生的事 | 不能据此宣称 |
| --- | --- | --- | --- |
| C | `cc2f3720162b` · 隔离组合，SHA-256 前 16 位 `7afeb7aa67acd26e` | 核对候选包与两套解包目录逐文件相符。Web 已绑定原任务，完整 2/2、未纳管时两种只读追问就地读取回执，刷新不重复，未追加模型或扫描。另核 17 个本地断言。混合纳管请求与 1/2 部分成功均不套用完整答案，走普通 Router；测试模型未提交有效提案，两次仍待处理。 | **答复成功 2 例，另外 2 例仅证明不误报、不执行。** 不比作现场 4 次答复成功。 |
| C0 | C · 本地与原生 Web | 705 个清单条目在复核时与共享源码相符。216 文件、2469 条通过、1 个 Windows 专项跳过，退出 0；另验排队回执和部分发现追问 10/10、间距 1/1（窄宽、草稿、折叠及重开等 6 个采样均 16 px）。插件载入包内 client.js，指纹 `ad9ea7f9186aef1b`；共享 dist 的 tgz 也已核对 C 包摘要。 | 与 C 中 4 例合计 15 个隔离用例，不是现场；不代表已升级 Desktop 或部署 205。 |
| CA | C · 官方隔离 Web 与独立 daemon，回环模型 | 在原生界面手选模型，从消息区要求核对清单 [1,2,3]，经右栏答复报告标题。两个独立档案分别走直接验收、驳回返工后仅验收新版，2/2，退出 0。原始输入、报告、验收均走 UI；各出现 1 条与签收摘要一致的待审经验草稿。模型请求分别 1+4、1+6（Router+Worker），验收后新增 0。自动签发、启用、操作、MCP 均 0。 | 仅此受控应用流程，不能把两个原件视为同一草案；首次老测试模型期待 JSON 输入而拒绝自然语言，修正模拟器后重新验证。不是对真实模型的考核。 |
| S0 | `0c491bdec599` · 独立历史对照 | 普通计划通过 Web 发起、答复后得到报告，但到期复核仍 0 计划、0 派发，测试退出 1。相应脱离 UI 的 4 文件 26 条测试通过。 | **缺少可见的计划保存或审核入口**，不得将普通报告当作计划发布或将零派发算作防重通过。本行仅记该旧包，不推断候选 C。 |
| C6 | C · 原生 Web 设置 → Skill 管理 | 手动导入两份本地草稿、分别冻结评测、共 6 次回环文本评测，无工具。取消签发时仍仅两份草稿；使用确认按钮签发 beta v2，不自动启用。再点击启用后仅一个绑定、0 操作、0 MCP。1/1，退出 0，2 张截图。 | 在独立临时档案用浏览器模拟人工操作；不是经验 Worker 自动提案，也不是可执行 Skill 实跑、实际管理员签发或授权写操作。 |
| C7 | C · 原生 Web 设置 → 备份与恢复 | 独立临时档，含合成未决作业、等待、占用及工作区文件。3 个宿主进程均核对包路径；运行中只登记，退出后备份 v3、9 文件，改写哨兵文件后再从界面安排恢复，关闭后将哨兵复原，代际 1→2，隔离开启。低一代解除请求遭拒；本代界面复核后解除隔离，作业仍 unknown、键未换、等待和占用未释放。1/1，退出 0，3 张截图；清单摘要 `25d0949b2c6425cb`。 | 低代请求为额外负向接口测试；备份恢复与本代复核走界面。首次宿主误载旧包，未计入；重测已核三次载入。不表示生产备份、跨机恢复、中断重启或原代际外部作业查证与精确释放。 |
| D | `3a2ed64f0db3` · 官方 Desktop | 上次明确记录安装的是该包；真实普通问答 1 次，无集群工具调用。本轮只复算包，不重新读取正在运行的 App。 | 不能说当前 Desktop 已安装或已运行后续包。另一次官方 Web 临时档案的能力域查询不算 Desktop。 |
| F1 | `48875e42e1b9` · 官方 Web 临时档案 → Magpie V4 Pro → 205 #48 → p4c5 | 自然语言发起发现，取消预览 0 次扫描，确认后 1 次 9.422 s、100%；纳管 1 台，身份复核后 `pending_debug`。另以自然语言单独询问该节点 DCU，唯一 `bench_info` 回执 960 ms，显示 4 张 BW1300_LC。 | 不是性能测试，不是自动闭环；旧问题仍 pending。节点、交付、服务均未签收。 |
| F2 | `adc9ee810569` · 独立官方 Web 临时档案 → Magpie V4 Pro → 205 #48 | 预览取消 0、确认后 1 次 6.098 s、100%；纳管 1 台，资产 `pending_review`，同任务右栏可见待人工验收，原 Wait 被替代，未代答。任务验收 0，纳管后模型请求 0、硬件查询 0。 | 浏览器脚本末尾 `priorWire` 作用域错误，退出 1；原数据库只读核数可证上述状态，不补算脚本通过。中心消息未确认送达，未点验收。 |
| F3 | `828cc0067b4c` · 官方 Web 临时档案 → Magpie V4 Pro → 205 #48 · p4c4、p4c5 | **09:23:58–09:24:09**，两台身份核对、作业复查后，取消预览 0 次，确认后 1 次带内只读发现，2/2 成功、2 个候选、纳管 0。09:24:10–09:24:26 原生引用原任务追问“这批发现成功了几台，哪些已纳管？只看刚才的回执，不要重新扫描。”，查询命中该任务，读全页，3 轮模型完成且用量已知，仍无有效提案。09:26:52 重开可见原话、提示未获完整回复及一个重试入口，未再次扫描。 | **追问失败**；原件不证明模型最后一步具体形式。首次附带限制的长句已接收，但脚本 30 秒超时中断 Worker，不记产品判定结果。无带外、无配置、无压测，不是全流程。 |
| R | `a82ee82e4b19` · 仅 Router 增量，官方隔离 Web | 基线 828 在合成同任务、同原话、同 search→read 后以文本结束时复现延后；修后只从有效原回执回答 2/2、候选 2、纳管 0，未显示模型编造的 99，重开一致。1/2 部分成功和另带纳管动作均不被这个兜底当成功消费。类型检查 0，6 文件 125 通过。 | 正例 1、负例 2、原包故障复现 1，不能记成四次业务通过。未在 205 验证修后结果。 |
| M | 真 Magpie + 合成 2/2 回执，隔离 Web | 仅最后的同任务追问用真实模型。仅检索一次，2 次模型请求完成；仍被延后，没有显示答案，没有再扫描。 | 修前反例，不是 205。既不证明真模型末轮一定用纯文本结束，也不证明修后一定通过。 |
| R2 | `eb0cb739f540` · 隔离组合 | 对明确引用当前原任务、仅查原回执、本轮用量已知并完整退出、成功数与候选、纳管状态都能核实的请求，允许从已验证的唯一检索结果直接核对本地回执，不要求模型再发读取。类型检查 0，6 文件 125 通过；原生 Web 合成 4/4。 | 对照：只检索、检索后读取，都答 2/2、纳管 0；部分成功或混合变更不会被当作已完成，仍待处理。此处不是在 205 重跑。 |
| V | `586d16c7882a` · 含 R2 和间距补丁的独立隔离包 | 原生 Web 合成 4/4，2 例有效答案、2 例保持未处理；每例仅原扫描 1 次，0 纳管。旧组合 `8aa448e3407c` 仅检索对照可复现挂起。 | 与 R2 是重复路径验证，不能相加。尚不能代替修后真实原任务自然语言验证。 |
| M2 | `586d16c7882a` · 真 Magpie + 合成 2/2 回执 | 09:43:56，4 次模型请求完成，唯一检索、按原任务读全页，依然没有答复。未重新扫描；原件未含末轮事件，不能推断模型最后输出类型。 | **V 的合成通过不能外推到真模型。原 R/R2 后置处理方案不再保留。** |
| R3 / R4 | `36f68d364842` / `44112011c2b9` · 官方隔离 Web，模拟模型和 MCP | 仅原生明确引用原任务、完整双目标原件、纳管 0、请求仅查回执时，由正式查询路径直接核实。两版各 4/4：原话和计数问法正确、重开不重复；1/2 或追加纳管不冒充成功。正例追问 0 新模型、0 新工具；均通过类型、6 文件 125 项。R3 另验无引用、计划换版 2/2；R4 再查同版复审状态和绑定的工具摘要，隔离合成快照 17 个断言。 | 正例属于**本地查原件**，不是模型作答，不是现场重新发现。反例仍交原流程；17 是断言数，不是 17 次现场验收。不外推到其他提问、其他规模或一般意图识别。 |
| W | `2d07b08672bb` · 另一路隔离组合 | 216 文件 2469 通过、Windows 1 跳过；已合法生成查询提案时原话能答，右栏排队同步基本场景已复验。 | 17 s 延迟探测仍有失败；不是 R，也不是 205。 |
| G | p4c4 · 人工中止 | 先空闲，操作前复查出现他人作业，人工未发起扫描。 | 该次为较早窗口，非 F3。隔离单/双目标对照：模拟外部变忙或未知仍派发 1 次，只有身份漂移阻止派发。不是产品自动拦截，不证明运行中自动退出、换机或跨目标安全。 |
| I | `828cc0067b4c` · 隔离副本及官方 Web，业务数据为夹具 | `full-sources.sha256` 隔离原版 703/703 相符，当前开发树另行计数；Vitest 214 文件、2441 通过、1 个 Windows 专用跳过；Web 7 组 15 次通过。 | 并非 15 项独立业务；本行不是当前 Desktop 或现场验证；同包单独实测见 F3。不得把 F1 与 F2 的局部结果标给 I。 |

- 归档核对：`full.log` 逐行复算 2441 个通过记录；`focus.log` 6 文件 71 通过，不叠加。`full/focus/types/check/pack.rc` 均为 0。Web 归档 `ack` 1、`new-guard` 4、`observe` 3、`overlay` 1、`priority` 3、`queue` 1、`resume` 2，各 `.rc` 为 0。含默认/none/zstd、档案分离、错误配置、离线、停止、旧实例、恢复及丢回执等分支；不是压测。此轮为复算留档，不冒充重新执行全套。
- 包与证据指纹（SHA-256 前 16 位；包名中的 workspace 指纹不是 tgz 的 SHA）：D `ed6cb5710371fb14`；F1 `b917b55e7bb3ed9e` / `observed.json d9e36f88aff31b0a`；F2 `1e106b4bef50d8e4` / `observed.json 0ff13d6eb0f18e85`；I `ecd6804d0ea59ab1` / `full.log 00b640e932cc4cb1` / `full-sources.sha256 7826fa1064407614`。F3 `observed.json afa42fb16290905d`（含 09:26:52 复查）；R `065138cdc982ec2d`；M `result.json 2cf14aede618b4d3`；R2 `44d465f05df9e1b1`；V `ca909271f623cf5a`；M2 `result.json 2777551d6df21511`；R3 `a05d26fb8c12a281`；R4 `20acced4856809c3`。现场原件仅本地复核，不随文档打包。
- 补充候选仅属历史隔离结果：`a224cb9fa52b` 的中心回执可见不补 F2 实机；`0c092db09530` 的 T30 是查看既存已审报告，未主动采集。未据历史批量夹具判定多节点通过。

### T01–T50 · 当前逐项差异

共 50 行，39 个不同回归入口。协议列显示 J 的 `tests/<入口>.test.ts` **整文件**通过数量，按 `full.log` 逐条核对，非单项验收数，不能纵向相加。复跑单个入口用 `node_modules/.bin/vitest run tests/<入口>.test.ts --reporter=verbose`。横线表示本轮没有该层可引用的新证据，不等于通过或失败。下方“逐编号续跑定位表”保留入口、消费者、持久点和依赖，验收要求以[设计 §23](../个人运维助手-完整设计.md#23-完整验收矩阵)为准。

| 编号 · 场景 | 本地协议 · 入口 / 文件通过数 | 原生 Mock 与局部交互 | 205 现场 | 未验或卡住 |
| --- | --- | --- | --- | --- |
| T01 · 长时间线/大量历史任务 | `assistant-router-context` / 21 | — | — | 超长真实历史换代后未决版本召回 |
| T02 · 同批多消息、批中途新消息 | `assistant-router-store` / 9 | — | — | 混合输入在真实模型处理中途到达 |
| T03 · 总时间线三任务，一条新要求 | `assistant-runtime-store` / 66 | — | — | 三项并行时实际要求不广播 |
| T04 · 多owner归还/context订阅 | `assistant-handback-ancestry` / 6 | J3 仅观察，无任务归属 | — | 多方释放与订阅者并发 |
| T05 · 任务结束边缘新输入 | `assistant-runtime-store` / 66 | — | — | 实际任务终态边缘新来消息 |
| T06 · 已验收/停止任务收到人/bot消息 | `assistant-runtime-store` / 66 | — | — | 结束后人和 bot 同时追加 |
| T07 · Router无模型/无效输出/截断 | `assistant-router-guard` / 19 | J2 部分发现追问被延后；M2 真模型失败 | F3 原话失败 | 1/2 未获有效提案时仍待处理；真模型截断及预算核算 |
| T08 · 查询+新任务+暂停混合输入 | `assistant-intents-store` / 23 | C 追加动作不走纯查询；非三意图全验 | — | 真实查询、建单、暂停相互冲突 |
| T09 · 相同受理/决定重试 | `assistant-admission-store` / 23 | I 丢回执；J3 重开未重放 | — | 跨外部来源复合重试 |
| T10 · Router批处理/召回超预算 | `assistant-router-context` / 21 | — | — | 真实模型触顶后拆批完整性 |
| T11 · 三Worker与总模型槽为一 | `assistant-model-slots` / 5 | — | — | 真实三方长时竞争及实际用量 |
| T12 · Worker/子智能体越界与伪造Session | `assistant-worker-guard` / 26 | — | — | 真实外部代理和新工具再验证 |
| T13 · 长Job、外部Wait、人工维修 | `assistant-runtime-store` / 66 | J1 人工维修等待，单节点 | — | 在途远程维修跨重启 |
| T14 · 暂停时补充、回执与恢复连点 | `assistant-runtime-store` / 66 | — | — | 现场回执与连续恢复竞争 |
| T15 · 运行中改要求、A→B→A | `assistant-runtime-store` / 66 | — | — | 真实任务 A→B→A 与在途结果 |
| T16 · 停止与远端取消竞态 | `stop-race` / 5 | J0 协议中停止撤回；未跑现场远端取消 | G 人工停止，非产品拦截 | 真实取消竞态，不能据 ACK 释放占用 |
| T17 · 多Wait只满足一个 | `assistant-runtime-store` / 66 | — | — | 混合多个外部 Wait 同刻满足 |
| T18 · 领取者失联/SIGSTOP/旧fence迟到 | `assistant-recovery` / 18 | — | — | Linux 实机暂停与迟到旧实例 |
| T19 · SQLite→Session各交接点崩溃 | `assistant-projection-replay` / 10 | I 夹具；J2 仅完整原件可见 | F2 右栏可见，中心待核 | 逐交接点强杀并同时离线 |
| T20 · 模型结果已存后应用失败 | `assistant-router-store` / 9 | — | — | 真实提供方断连后的账单核验 |
| T21 · 模型未知用量/重启/候补 | `rsi-budget` / 3 | — | — | 真实模型服务重启、候补与计费 |
| T22 · 通用MCP/动态代理/shell写 | `assistant-action-authority` / 22 | J4 受限只读；非通用写 | F1/F2 仅只读及临时台账 | 现场受控真实写入 |
| T23 · 预演后Schema/目标/配置/审批变化 | `assistant-action-engine` / 17 | K、J4 原批次变化不沿用旧审核 | F1/F2 取消无扫描 | 真实在途动作与审核撤回竞态 |
| T24 · 承诺前/后、网络前/后崩溃，Worker换RPC键重算 | `assistant-action-engine` / 17 | — | — | 断网前后逐点注错且不重发 |
| T25 · 重复/乱序/早到/冲突回执 | `assistant-action-engine` / 17 | — | — | 现场多源冲突和早到回执 |
| T26 · 多任务同物理别名争写 | `g4-holds` / 22 | — | G 人工拦下，非自动 | 现场多任务别名争用 |
| T27 · Source坏记录/游标竞争/关闭重开 | `source-subscriptions` / 19 | S0 原缺口；H 绑定漂移；J3 两次按时观察 | — | 实际外部游标坏记录与保留期 |
| T28 · 发现部分成功/身份冲突/带外成功 | `discovery-batch-receipt` / 31 | H 离线复演；K1 真模型＋假设备；J2 有 1/2 悬挂 | F3 双目标成功、未纳管、追问失败 | 同一新包实机追问、部分成功、身份冲突分流、带外映射、中心回执和人工验收 |
| T29 · 拓扑/换件与验收并发 | `g3-identity` / 12 | J1 换件复核；非真实并发 | — | 实际换件期间并行验收 |
| T30 · 检查无基线/不可达/敏感配置 | `config-audit` / 28 | H 缺来源；K、J4 版本只读，非修复授权 | — | 经核准的带内及带外版本采集；缺基线、不可达、敏感项和逐对象差异 |
| T31 · canary失败/部分升级/失回执 | `config-change-preflight` / 15 | — | — | 真实环境 canary、丢回执查证和验证失败停止 |
| T32 · 回滚失败/不可逆升级 | `config-change-progress` / 7 | — | — | 已批准真实补偿与回滚失败处理 |
| T33 · COMPLETE但日志/规模/parser不符 | `benchmark-domain-engine` / 5 | J1 两次模拟运行；未验真实规模 | F1 硬件信息，不是实测 | 同一 DSH 绑定的真实下发、卡级归属、规模和解析 |
| T34 · 单节点/POD的accept/activate | `scoped-delivery` / 3 | J1 单节点验收与上线独立 | F2 等待人工验收 | 现场 POD 逐成员复核；签署不是上线 |
| T35 · 健康通过但准入部分成功/挂流量后探针失败 | `serving-domain` / 52 | H 补偿入口；J1 模拟探针和稳定窗 | 卡住：排空及业务探针未获审 | 获审调度器排空、同身份业务探针、稳定窗和未知补偿处理 |
| T36 · 告警风暴/恢复后复发/跨策略修复 | `health-episodes` / 7 | J1 告警与人工调查，未验全套风暴 | — | 实际跨策略故障与修复限次 |
| T37 · 工单关闭但复检失败/换件 | `incident-repair-projection` / 13 | J1 换件、独立复检、重新发起测试、关单 | — | 实机关闭工单但复检失败 |
| T38 · 策略撤回与动作承诺竞态 | `assistant-action-authority` / 22 | K 仅只读审批撤回，非在途写 | — | 现场真实承诺点竞争 |
| T39 · 输出发送后本地未结/目的地坏 | `publication-reconciliation` / 34 | — | — | 获批外部目的地错误和未知送达 |
| T40 · 同名成果/人工改写/发布未明 | `b10-receipt-owner` / 1 | — | — | 真实发布目的地漂移及未知结果 |
| T41 · Skill草案/评测成功未人工签发 | `rsi-skill-import` / 20 | CA、C6 为两档；J1 仅待审草案 | — | 同草案升级提案、可执行 Skill 隔离实跑、现场签发 |
| T42 · 1/8/9/32KiB Skill与版本漂移 | `assistant-worker-skills` / 12 | — | — | 生产宿主已签发版本全链 |
| T43 · 硬件/拓扑/软件/config/parser漂移 | `b05-cell-basis` / 8 | J1 换件后新 B05，不沿用旧结果 | — | 软件及解析器漂移后实际复测和新交付 |
| T44 · Watchdog无模型/误判/重启建议 | `assistant-watchdog` / 8 | — | — | Linux systemd 现场重启与误判 |
| T45 · UI离线/重开与root/Worker争writer | `control-plane-ownership` / 6 | I 宿主；J3 观察重开；J1 从 Web 交回 daemon | — | 实际长作业与 UI 离线并行竞争 |
| T46 · headless服务重启与模型/作业在途 | `assistant-daemon-cognition` / 26 | I 档案边界；J1 正常退出，非强杀 | — | 模型和外部作业均在途的 systemd 重启 |
| T47 · 非空备份/中断恢复/旧实例在线 | `m3-backup` / 20 | C7 非空恢复，外部作业模拟 | — | 恢复中断、旧实例、跨机及真实作业核对与精确释放 |
| T48 · Source/能力版本迁移/旧版回退 | `assistant-source-restore` / 20 | — | — | 现场滚动升级及旧代拒绝重放 |
| T49 · 新节点完整交付 | `m7-full-flow` / 3 | J1 有预置条件；J4 是独立配置档案 | 未过；F1/F2/F3 只验前段 | 同对象从发现到配置、部署、实测、NHC、准入、验收和 Skill 人工签发 |
| T50 · 故障完整恢复 | `m7-incidents` / 87 | J1 人工维修路径 Mock 候选，不是现场验收 | 未过；须独立窗口 | 独立故障窗口内完成调查、排空、修复或换件、复检重测、恢复、关单和复盘 |

**同包隔离下一步**：优先修复 J2，验证只读、明确引用原任务且回执部分成功时能按原件回答，未知不报成功，也不代发新扫描。观察计划仍须覆盖外部游标和离线重开；复盘须从同一草案延续到评测、审核、签发及撤回，不能拼接另一档案。恢复另测归档替换、中断重入和旧实例。

**现场下一步**：205 恢复受控访问后，先确认当前安装包、模型和原任务，走助手输入区及右栏。从实时空闲、身份映射和预约核实开始，先验双目标发现和追问。带外缺可信绑定不发；纳管、配置变更、压测、上线各自独立核准。观察计划不是调度器排空证据。现场上线另需已审核的排空证明与同一对象的新鲜业务探针；出现他人作业立即停止本次测试。T49 与 T50 各自独立收证。

## 历史索引说明

以[设计 §23](../个人运维助手-完整设计.md#23-完整验收矩阵)为唯一编号口径。本地源码进度见[本地增量与门禁](#本地增量与门禁)。**12 月 13 日：schema 36 的 609 件快照 ac7a0bbb0329 在本地全量一次通过（190 文件、2064/2064）。** 不包含后续独立补验，不是可发布 DMG、正式宿主或现场验收。schema 35 的全量失败和重试在下方单列。

**历史快照：2026-12-12 17:17（UTC+8）：schema 31 R2 全量 Chrome 35/36；0.0.6 build 8 基础版与 OpsHarness 侧栏版均独立复核，仅供本机自测。schema 32 仅有分项证据。两者均非生产或现场签收。** 下表分列各场景及缺口，[续跑定位表](#逐编号续跑定位表)按同一入口归组，列出消费者、持久点和实际测试。原生宿主通过只证明对应交互，协议对端、时钟或目标为夹具时不代表真实站点通过。

## 候选与开发线 · 2026-12-12 至 13 日

时间均为 UTC+8。下列现场以外的证据来自本机隔离目录，临时原件不保证长期存在。摘要为 SHA-256 前 12 位。下表各行不得累加，历史全量不能替代新候选全量。

| 范围 | 入口、证据和结论 | 仍未证明 |
| --- | --- | --- |
| 31 初版 · 14:43–15:04 | `~/Library/Caches/dsh-006-candidate.YyLkhI/`：`source.json` 9c3e5ba59f84，`source.tar` 536c77498dce。bundle、构建、类型检查均退出 0；`pnpm test --maxWorkers=1 --reporter=verbose` 141 文件 1,180/1,180，退出 0。首次 Chrome 中断无结论，同源同产物续跑 `pnpm test:e2e --workers=1` 35/36，退出 1（`chrome-resume.log` ac2ca6e9f60c）。 | #25 在交付卡可见性断言失败，尚未请求 RCCL 图表；原失败现场没有写锁跟踪，不以另一场复现冒充该现场。 |
| 31 冷启动 · T19/T45 局部 | `~/Library/Caches/dsh-006-probe.XMdQep/`：原生创建与打开并发，`overlap.log` b9e025338043 中 3 张卡因 writer-held 未投递；修复后 `Green1.log` 548646d487e7 记录同一会话的本地 owner 就绪、3 次正常结束；无插桩 `clean1.log` 17c3ff58a7d1 通过 1/1，`clean-vitest.log` f75ed3d43978 通过 9/9。只补同一展示绑定、代际下的原图表与交付卡；4 张唯一卡含手动请求，Operation 不变、模型调用 0。 | 不抢其他 writer；未验全部崩溃点或所有审批类型。 |
| 31 修订候选 · 独立放行范围 | `~/Library/Caches/dsh-006-031-r2.5vhzC7/`：`source.json` bcd83c8765b4，`source.tar` 3adcb4741900。核对 504 项，初版只替换 `packages/plugin-ops-ui/src/cards.ts` 7636b6795493、`tests/e2e/m12-chart-fullscreen.spec.ts` 731ce6d8734f。 | 安装、bundle、构建和类型检查退出 0（`run/status.log` 93e87fb443b2）；不含下列 32 调度、新版返工或调查界面。 |
| 31 R2 · 全量 | 以下原件相对上述 R2 目录。`pnpm test --maxWorkers=1 --reporter=verbose` 141 文件 1,180/1,180，退出 0（`run/units.log` 37730311673f）。`pnpm test:e2e --workers=1` 在 15:38 结束，35/36，退出 1（`run/chrome.log` ab2e4dc4d473）；#25 通过，#16 失败。 | `m10-native.spec.ts:243` 恢复中立即请求手动图表，`offerCard` 返回 `assistant_turn_busy`，未进入 RCCL/HSL/STREAM 断言。 |
| 31 R2 · 原样独立复跑 | 全量退出后，`pnpm test:e2e tests/e2e/m10-native.spec.ts:225 --workers=1`，0/1，退出 1（`qa16.EYgeIr/run.log` a3725e0b84a4；错误原件 a8876dafc273）。 | 同一忙态拒绝，不能宣称快速点击必达；错误现场截图不是原件永久失效的证明。 |
| 31 R2 · 条件诊断 | `~/Library/Caches/dsh-006-probe.XMdQep/diag16.log` b93a7b8e763a：等 3 张原卡恢复且原生 idle 后，仅 1 次手动请求，4 个 `cardView` open，未核验卡 0，原图表断言通过 1/1。 | 单次 idle 不代表整批恢复完成。此诊断不覆盖前两行失败，不降低 busy、身份或隔离门禁。 |
| 31 R2 · 首包拒绝 | `package/build.log` c03acd2af901，`./build.sh --offline --check` 退出 1。临时 DMG eefab8161e14 只读挂载与 ad hoc 签名通过，但独立控制面入口无法解析 `@deepseek-ai/dsh-compaction-basic`。 | 生产依赖缺失，禁止据此交付。 |
| 31 R2 · 生产依赖修订 | `package-peer/source.json` a6194ad8b368，隔离快照 `056daca4`。504 项仅 UI package.json、pnpm-lock.yaml 变化，去除 4 项与 peer 重叠的 dev 声明，版本未变；280 项可发布编译文件等值（8e519b25d89d）。封装后 142 个首方 JS/MJS 共 419 个非内置依赖引用均可解析；空 HOME 无 NODE_PATH 下控制面 --help、6 插件及路由和原生压缩入口通过（`qa-peer.4ydodb/{help,load}.log`）。`package-peer/target.log` fc2fe9fe5928：5 文件 48/48。 | 本行非全量，不能将原 R2 的全量计为修订后重新跑过。 |
| 31 R2 · 第二次打包拒绝 | `package-peer/build.log` 9ff10fb3aca6，15:48:12 `./build.sh --offline --check` 退出 1。临时 arm64 DMG 86a652f28e12，583,865,758 字节，hdiutil、只读挂载、签名、0.0.6/8、封装摘要 da0227ce21dd、331 项桌面文件、31 项迁移及 4 项 UI 生产依赖均独验一致（`qa-dmg.BWkAkW/`）。独立桌面控制面、关于菜单和窗口启动通过。 | `scripts/m12-desktop-check.mjs:158` 未找到原生运维助手入口；隔离诊断 `package-peer/diagnostic/probe2.log` 6bd3fe09cb27 检索全页入口标记为 0；不能把进程启动当作界面通过。 |
| 31 R2 · 桌面缺口定位 | `package-peer/diagnostic/trace.log` 7060a1ffd3ee：插件初始化报 `native_submission_adapter_unavailable`。实际 Electron 读 app.asar 中 conversation/client.js（333b68d6c6ca），而浏览器与封装 kit 使用带适配的版本（05b10de0d549）。 | 不是选择器误判；Web 的入口通过不能证明原生包能打开助手。 |
| 31 R2 · 第三次打包拒绝 | `package-input/build.log` 1cf36358f09c，15:56:53 退出 1。半成品 app.asar 和 kit 对应入口已相同，但对照 `desktop-runtime.json` 的 21,549 项，唯一不一致是这份客户端的长度与摘要（734,353 → 735,386 字节）；上游 afterPack 拒绝。 | 未签名、未生成正式镜像。 |
| 31 R2 · 第四轮预检 | `package-input-seal/source.json` b23af5397421，临时快照 `c368da53`。对照 R2 仅生产依赖声明、锁及 3 个桌面脚本变化，504 个文件逐项核对，280 个可发布编译件不变。隔离预封装先校验上游完整性，再用原生成器更新唯一适配项并复核。 | 与 32 开发线无关，未改锁定上游。 |
| 31 R2 · 原生入口 | 16:00:42，签名后实际 Electron 窗口唯一入口点击，`openAssistant` HTTP 200 且 ok；品牌、策略、任务面板、唯一原生输入框断言通过。截图 `$TMPDIR/opeharness-m12-native-c54P4k/M12-Desktop-真实窗口.png` 06e23a0b43b4。 | 预检不是成盘检查，不覆盖 #16。 |
| 31 R2 · 原检查器拒绝 | `package-input-seal/build.log` 094bd620893e，16:02:35，原 `./build.sh --offline --check` 退出 1。已从镜像隔离复制、打开真实助手且关闭隐藏正常；检查器对零参 `cluskit.mcp/list` 多传 request，被 Typert 正确拒绝。 | 不能改写为构建命令成功。 |
| 31 R2 · 同镜像复验 | `package-input-seal/check-list/`：仅检查器删除 list 调用的空对象参数（`list.patch` 16ab31f7e07b），保留全部断言及 API。`check.sh` 8fec137d2b37 前后核同一摘要，16:04:04 内外退出 0（`check.log` c1c8076c969b）。助手唯一入口、openAssistant 200、任务面板、唯一输入框、关窗隐藏、定时/混合/活动退出告警真实取消、原键和物理占用保留、空闲退出均通过。截图 `$TMPDIR/opeharness-m12-native-ysILDo/M12-Desktop-真实窗口.png` 08dc4e6b2ca2。 | 本地隔离目录与模拟目录服务，不证明活动作业批准退出、现场验收或 Chrome #16 已解决。 |
| 31 R2 · 自测包独验 | `dist/DeepSeek-OPS-HARNESS-0.0.6-arm64-adhoc.dmg`，583,843,246 字节，SHA-256 `02e02deb8f9e56077d1cb1fa010b1ddd137ef7c7e0d6597320506156d3c81666`。16:04:32 `qa-dmg.8EJtiA/{verify,mount,sign}.log`：镜像校验、只读挂载、深度严格签名核验、正常弹出。版本 0.0.6/8，资源封装 da0227ce21dd，47 项必需文件、331 项桌面文件、31 项迁移、4 项依赖及运行时 21,549 项内容核对无差异；asar 与 Web 入口同为 05b10de0d549。 | 仅 arm64 ad hoc 自测，不是公证发行，不含后续开发线改动。 |
| 31 R2 · OpsHarness 初版检查器 | `package-branded/build.log` 57725fbd5a77，16:09:40 退出 1。首次折叠后试图点退场中的 Web 侧栏控件，macOS 标题栏拦截。独立诊断 `package-branded/rail/check.log` 3d8030e44eb7：原生 shell.leading 中的 opener 真实命中并成功重开。 | 非制成品验收；下轮仅将重开检查改为原生入口并核真实命中，未强制点击。 |
| 31 R2 · OpsHarness 侧栏 | `package-branded-mac/source.json` a1bd0130a3e0，隔离快照 `46a8de49`。对照 c368da53 只改 product-identity、对应单测、G7 原生导航用例和桌面检查器；280 份发布编译件中仅 UI client.js 变化（270ac007e7e7）。类型通过，`target.log` 8726da19ec07：6 文件 55/55；`g7.log` 93dd933bbcbe：Chrome 1/1，含名称/图标复制版本、复制被拒不误报、折叠不复制。 | G7 使用隔离写入端，不覆盖系统剪贴板；非全量回归。 |
| 31 R2 · OpsHarness 隔离成盘 | `package-branded-mac/build.log` f1cb06712080。16:17:55 `./build.sh --offline --check` 与外层均退出 0。签名后和从镜像只读复制后两次实际点击唯一助手入口，openAssistant 200 且 ok；唯一输入框、策略、任务面板、母图、版本 0.0.6、折叠并经原生标题栏命中后重开均通过。3 种退出告警均实际取消且保留原键与物理占用，空闲退出通过。 | 仅本机隔离启动；未覆盖活动作业批准退出、#16 或真实设备。 |
| 31 R2 · 侧栏版独验 | `dist/branded/DeepSeek-OPS-HARNESS-0.0.6-arm64-adhoc.dmg`，583,836,761 字节，SHA-256 `81b6e6e386b9b90d5850335e7fd9f4bed71b566ab5b9ba288b793a22bf0a3daa`。16:18:14 `qa-dmg.WSWdJv/` 独验退出 0：镜像、只读挂载、深度严格签名、0.0.6/8、封装摘要 4065535355aa、331 份桌面文件、21,549 项运行时文件、31 项迁移均一致，正常弹出；原基础包未覆盖。 | arm64 ad hoc 自测，未安装到用户环境；不是 schema 32、生产签收或公证发行。 |
| TaskDock 开发线 · T14 / T45 局部宿主 | `/tmp/dshTD.iimyQy/`：旧 `run.log`（f6c6458e03f3）2/4、rc 1 保留，不合计。隔离源 `pin`（31b2a4b41af3）逐项 13/13 匹配；`run2.log`（9cd934da85fe）、`rc2`、`output2/.last-run.json`：Chrome 单 worker，m9-native 三例、m11-navigation 一例，4/4、rc 0、36.7 s。原生 `conversation.input.dock` 复用 DisclosureRow、Button、StateDot；空态仅一个折叠入口，恢复夹具任务后查看详情、暂停和补充，普通会话无运维节点。 | 真 Web、合成历史。新建基准任务、审核当前基准执行端、MCP 工具审查不常驻。`client.sha` 的 6617e2a6 仅是构建快照，安装 profile 会重编，不能证明四例各自加载的字节。非自然语言首审，非现场；不在 16:18 侧栏版或基础版 DMG 内。 |
| TaskDock 开发线 · 独立空态探针 | 同目录 `empty2.mjs`、`empty2.log`（9c03bd989fb1）、`empty2.rc` 0：浏览器响应 094a3ccefa1b 完整包含重编后的 client.js 4388e3e9b365，非逐字节相等；助手只有一个原生输入框，任务清单展开为空，普通会话无该入口。`screenshots.sha`（610c1e8547a1）12/12 复核（四例 10 张、另测 2 张）。 | 只证明本次探针载入；不计为第 5 例，不替代首审、离线并发或全量回归。 |
| 基准自然语言首审开发线 · T09 / T33–34 局部 | `/tmp/dsh-bench-chrome.rbADg9YE/`：`pre.sha` 6d23ee8d6a7b（10/10 匹配）；`tsc.exit` 0；`run.log` e158540adac1，Chrome 单 worker 4/4，1.9 min，`exit` 0。原生输入先投递原卡，之后才能重放；初审仅发布能力，不建作业、物理占用或设备操作。原卡另授权预演、批准、最终确认。POD 质量负例未签收，正例最终审批已提交后丢 ACK，原请求重放 settled，重复批准 duplicate，仅一条操作。 | 独立于 TaskDock 的另一套测试，不能合并报数。真实浏览器 + 回环 Router 和本地协议，不是线上模型、真实设备或已封装 DMG；P0 proposal-control 仅原断言和日志，无独立截图。 |
| 基准首审 · 单节点签收与 B06 隔离准入 | 同目录 `artifacts/`：POD、台账单节点、模拟准入三组 `authoritative-audit.json` 分别 3028ac1cea74、1232e356634f、952934940946。三组共 17 张原图、12 个 JSON 与附件逐字一致；浏览器记录的 259 条带请求体原件 SHA 匹配。四个基准启动各一次、各原键查询两次。单节点签收仍为 accepted / pending_delivery；另一独立用例再次双确认，1 次模拟上线、原键查询、调度及业务观测各 3 次后人工完成交付，才见 activated / in_service、占用释放。 | 三组启动前编译清单中客户端为 bce8fd3cd5ac，并非下一包加载证明。T35 失败路径、真实业务健康及 T49/T50 现场仍待独立核验。 |
| 32 开发线 · T04–06/T27、T47–48 局部 | `032_assistant_schedules.sql` 1221f11bd7e1。唯一 owner 推进，未授权只观察；已核历史记录保护、非空 31→32、中断回滚、旧角色锁阻止升级、隔离恢复后不重放旧计划。 | 不是 32 全量；未覆盖全部外部 Source、独立介质及现场旧实例回退。 |
| B08 开发线 · T36–37 局部 | `tests/e2e/assistant-health-monitor.spec.ts`（a269f3ff1614），隔离原生 Harness + Chrome 1/1，MCP 为本地夹具。4 次 NHC，2 个关联 episode，仍为 1 个未关单事故。人工提交正反证 → 未授权、不可执行的检查提案 → 取消登记。 | 无已审核排空证据；无设备动作、维修或服务恢复。此项不是实际维修 Wait 或现场验收。 |
| B10 开发线 · T39–40 前置 | 原生任务详情 → owner 驳回指定报告 → 同任务只读返工 → 仅新版可验收。`tests/e2e/assistant-runtime.spec.ts` e8ee0fda8954；复核原件 `/tmp/dsh-b10-chrome.cvTMAG.log` 42a041899007，Chrome 2/2（45.5 秒），模型为本地协议夹具。双击只有一份返工回执；旧稿可读，发布和 Operation 均 0。 | 未验真实模型或外发；后续共用页面改动需另验。 |
| B10 开发线 · T40 本地 | 所有权独验 `tests/rsi-workspace.test.ts` 18/18（`$TMPDIR/dsh-ownership-qa.jftp6aLxDo/b10.log` dfd23ad6212c）。后续原件身份版 `workspace-io.ts` 12369b20cfac，`/tmp/dsh-b10-stage-identity-{red-2,green}.log` 591b580a658e、2de28df560b0：先 3 红 2 绿，后 3 文件 34/34。相同字节换原件或缺 staging 身份拒签，重验不改旧回执，合法回滚可核原件，新批准只验最新 ID。 | 不继承跨恢复的文件身份；不是外发或未知结果全链。 |
| P7/B10 开发线 · T40/T47–48 | `restore.ts` c2505b9418c7、`workspace-io.ts` 262114f7ef2f、`assistant-workspace-restore.test.ts` 739d586ddcae。`/tmp/dsh-p7-b10-restore-{red,green}.log` 5c96a4638b45、08a9d3c4c601：先 2 红 1 绿，后 13 文件 134/134。旧签收保留但不继承；同名占用、遗漏后到签收的旧归档及人工改件均拒绝；无旧成果负担时允许恢复新归档并隔离。 | 非 31 自测包；不替代现场备份、设备和真实外发。 |
| P7/B10 · 单独复核 | 15:43:34，隔离 HOME，Node 24.22.3，`node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism --no-cache tests/assistant-workspace-restore.test.ts`，6/6，7.49 秒，退出 0，前后 3 项哈希同上。另以真实 SQLite、非默认 `cluskit/workspaces/task-1` 核验：归档恢复至代际 2，解除隔离后同名及大小写别名均在生成待批准项前被拒，异名可预演。 | 仅终端回执，未另存文件；不合并到 134 项或 31 候选。 |
| B11 开发线 · T41–42 前置 | 15:44，Node 24.22.3，投影回放、纠正、经验 Worker、RSI 远程/回放与逻辑范围 6 文件 64/64，退出 0。另经临时 HOME 中生产 project 写 JSONL、原生审核服务核对 owner 复点单例，访客、错任务和输入拒绝；未开启推理或下发。 | 独验终端回执，不代表可执行 Skill 或人工签发完成。 |
| B05 开发线 · T43 局部 | 15:46，Node 独立夹具：同范围新授权后旧卡失效，未额外派发；独立正常实例双确认后仅首次推进，重复确认不重复启动。 | 终端回执，限单机本地授权；测试版本 `assistant-benchmark-host.test.ts` 2623eed4，后续更改另验。 |
| B05/B11 开发线 · 只读核验 | 15:52，Node 24.22.3，Vitest --no-cache 单 worker，`assistant-benchmark-host.test.ts` 8bb181c3 与 `assistant-projection-sources.test.ts` 10f392eb 共 14/14，5.92 秒，退出 0。独立隔离确认：覆盖跨代不复用，纠正来源 7 条分页 5+2，访客、错任务和过代拒绝；两条只读路径 SQLite total_changes 均不增加。 | 仅独验终端回执，不是客户端、现场或 31 镜像内功能。 |

B08 本机原件：`/tmp/b08-evidence.xouTCT/assistant-health-monitor-n-a8ce6--repair-or-service-recovery/`。`http-and-public-rpc-evidence.json`（ca058dea3680）核对编译服务、客户端和测试 3 项指纹；提案缺排空证明，未绑定的服务复核被拒绝。`authoritative-audit.json`（315b7a3b6f75）显示资产仍为 debugging，Operation、动作授权、物理占用均为 0；`protocol-evidence.json`（7f1dc66d6bee）基准调用 0。取消后 Wait 为 0 由该版测试第 227 行直读 SQLite 断言，未导出到终态审计。界面原件 `native-incident-proposal.png`（5c74858e979c）。

32 与 B10 独立定向复验：Node 24.22.3，`node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-cache tests/assistant-schedule*.test.ts tests/assistant-display-host.test.ts tests/assistant-runtime-store.test.ts`，退出 0，6 文件 58/58，16.59 秒；临时日志 `$TMPDIR/dsh-032-b10-accept.TWdOn6gXFe`（8c5bd112fc03）。含返工 owner 权限、版本与哈希、同键重放及事务回滚。T49、T50 继续分别等待现场窗口。

## 历史独立复验 · 2026-12-12 13:44

工作区基于 `a4fdae1`，不是仅测试该提交。Node 24.22.3、pnpm 11.28.5。13:27–13:44 同一轮开始、各阶段交接和结束时记录的源码与构建产物指纹一致；下列结果只属于该快照，不自动覆盖后续改动。

- 源码：`aede23ab917e63ea69ec95709357526ea25153c50d245706bf0353c3f7c840aa`
- 产物：`03027d5b15d58f8a455517b4b84b370cc41acb5321bb8bf515feb15acddb239e`

| 命令 | 退出码 | 13:44 快照结果 |
| --- | --- | --- |
| `pnpm typecheck` | 0 | TypeScript 通过 |
| `pnpm test --maxWorkers=1 --reporter=verbose` | 0 | 136 文件，1,112/1,112；失败 0、跳过 0；393.30 秒 |
| `pnpm test:e2e --output=/tmp/dsh-full-A3TSjq/acceptAE/results --reporter=list` | 0 | 实际 Harness / Chrome 36/36；失败 0、跳过 0；9.7 分钟 |

本机临时原件目录 `/tmp/dsh-full-A3TSjq/acceptAE/`，不保证长期存在，未将原始日志写入仓库。以下是生成时的文件 SHA-256，便于核对留存副本；摘要不替代原件。

| 文件 | SHA-256 |
| --- | --- |
| `status.log` | `b20e761b4dbf7942d06bb5cca77438175328f850ff157392566bf89e18de7b5a` |
| `type.log` | `70685b4df7789c854b9e1ceab7d78a6d0f9a0831c11eb0010b7b5fdbe0e50c39` |
| `units.log` | `9bd885cc868f6a499d5393ed889ede83d40dcdd861598158e4b97b1a3914b4c5` |
| `chrome.log` | `de93890fcb1956312e03eeb2a42015b436365b70c1d4a3d88cbabe8bdebb9c54` |

前两轮各自保留，不叠加：`f3085a14 / af594725` 为 1,107 项通过、Chrome 35/36（#29 策略界面失败）；`08eefe18 / c3502c1f` 为 1,109 项通过、Chrome 35/36（#25 冷恢复时 `assistant_turn_busy`）。schema 24 的 128 文件 / 1,029 项、schema 25 的 B06 14 场协议原件与后续 schema 25 全量也分别属于历史阶段。

**恢复边界**：本轮 #25 在核对原任务和资产的交付卡后，等待原生 `session/wait` 确认空闲，再明确请求该 RCCL Operation 的图表卡，验证全屏与交互；不证明所有图表卡都能自动恢复。另一次诊断曾遇到 `session/writer-held`。导航不抢写者已由 `tests/m9-policy.test.ts` 覆盖，但另一活跃写者仍持有会话时自动恢复所有卡片未签收。#32 验证助手输入各自受理、无聊天用量表；#33 只验证普通 Harness 会话的自动标题，不是助手任务标题。

## 本地增量与门禁

2026-12-12 19:53（UTC+8），按设计 §23 登记。工作树 HEAD `a4fdae159eef`，含未提交改动；不是该提交或已交 DMG 的验收结果。19:52 核对 schema 33 的 557 件源码，19:53 B08 落盘后核对 558/558（清单 `maintenance/post558.sha`，SHA-256 前缀 `0ca9b4c6e77c`）。**落盘、同源隔离重编和现场签收分列；历史或重叠用例不相加。**

原件索引（本机临时目录 `/private/tmp/dsh-ui-union.DBgknTWW/`，非随仓附件）：

- T16、T23–24：`three/main-core.log` 5534e571bfd0，11 文件 136/136；T40：`receipt/main-core.log` 9350b4b84450，23 文件 410/410。均为各自落盘时的定向测试，不是 558 件的全量验收。
- T11：旧编译件未导出 `previewRuntimeChildWait`，`t11-at64/main-vt.log` 109/112，保留三项失败；同源隔离重编 `iso-vt.log` 39bd84bfec3f，112/112。R3 新增四个子任务 owner 方法只在重编件实测，不据此认定已装应用可用。
- B11 落盘后，557 件同源隔离重编，`posted39/` 下 `legacy.log` 234aa3407806，214/214（含公平调度、非空迁移及回滚）；`core.log` 14b551141a80，100/100（含真实 Typert、分离守护进程、恢复父任务、换绑与回执漂移）；`rest-vt.log` 2a3464a449f1，13/13（停止与验收原件）。模型和设备对端不是现场。
- **19:55（UTC+8）补记 · T37 交叉回归未通过。** B08 已落盘，`maintenance/vt.log` 068770d4bfec 为 144/145（`independent_recheck_required`）。同一筛选先过 2/2（`two.log` ac6087a49f53），再过 1/2（`two2.log` d7d8af48ca6e，`measurement_unavailable`），两次各跳过 28 项，不能按稳定通过记录。另有先退出维护、未保留交接时无法补交接的问题；本地复检不等于故障闭环或现场恢复。
- T47：P7 仅隔离复现（另见 `/private/tmp/p7-b11.0ENvwNxR/gate.log` 45d7850ef114，17 文件 238/238）；B08 本轮只记录源码落点，未将孤立维护证据算作 T50。T43 的签发来源复核不等价于物理资产漂移的全链重测。

**20:13（UTC+8）补记 · 隔离全量未通过。** `/private/tmp/dsh-split02-qa.MXDxaXLT/t3/union/full562/` 下的 `base.sha` 9f9123967d6c 对应 562 件私有快照，包含手选模型 5 件（补丁 ecc66bfdf672），未叠加 split 夹具 2 件（补丁 048524f6740d），不是最终基线。类型检查退出 0；重编插件后单轮 Vitest 20:09:34 开始，234.95 秒，174/178 文件、1,870/1,880 项通过，退出 1（`test.log` f2cabe4c509d）。10 项失败分列，不以定向复跑冲销：

- `assistant-daemon-cognition.test.ts`（7）：旧 split 正控仅给普通会话指定模型，未为助手显式保存 Router/Worker。守护进程就绪后等待超限（79、103、129、158 行及 208 行三种 T11 情形）；无认知配置、缺少配置文件两项负例通过。
- `m2-store.test.ts:31`（1）：触发器清单预期 448，实得 458，多出 10 项 `rsi33_*`。
- `m12-release-desktop.test.ts:87`（1）：输出软链与上游物理锁定检查用例在 5 秒超时，不能由此判定上游版本不符。
- `stop-race.test.ts:88`（1）：换代后旧夹具未带恢复审批，解除隔离时被 `backup_review_required` 拒绝，未到延迟停止请求断言。

**20:18（UTC+8）补记 · 手选模型，仅隔离定向。** 相对上述 `t3/union/`，以下独验不改写全量结果。20:18:18 核对，组合清单 `34da7c61cbcf` 与主树 562 件中仍有 7 件不同（手选 5 件、split 夹具 2 件）。

- `manual62/test.log` c3b9e65abf79，8 文件 62/62。真实 owner 打开助手，Router、Worker 均为空；本地计数适配器验证普通会话按原选择调用一次，助手收件后与重开均零调用。手选并保存后，同一待办由 Router 调用一次、Worker 两次；清空角色切到仅规则模式后及再次重开均零调用。旧策略保留，失效选择不回退。这里的撤权是助手策略禁用，不是外部凭据吊销。
- `qa402/split.log` c896a4c1af98，显式选模后 8/9，UI 在公布受理后才监听退出信号，退出码为 null。只调整测试夹具就绪顺序后，`qa404/witness.log` 88bc5e22a78e（未选/手选 × SIGINT/SIGTERM）4/4 正常退出；`qa404/split.log` 6b600775ad1b，9/9，含两项禁用负例和三种 T11 情形。
- 后端与真实子进程使用本地替身，不代表浏览器可提交。干净 alpha.4 的独立负控 `t3/web-qa/pin4.log` 2c8215b83d75 报 `native_submission_adapter_unavailable`，普通输入仍可用，助手未注册。不能据此认定原生自然语言提交、设置到待办处理全链或真实模型发送通过。

**20:32:30（UTC+8）补记 · 落盘源码的独立隔离全量。** 工作树 HEAD 仍为 `a4fdae159eef`，含未提交变更。落盘清单 `landed-m12/final564.sha` e4554368ed9b 共 564 件；`t3/union/qa405/ordered.sha` 68fda451fea5 含同一批 564 件及另 12 件上下文。运行前后 576/576 一致，20:35 再与主树逐件核对一致。

- Node 24.22.3 / pnpm 11.28.5。`pnpm typecheck` 退出 0（`typecheck.log` 70685b4df778）；`pnpm test` 重编插件后单轮 Vitest 179/179 文件、1,887/1,887 项通过，136.72 秒，退出 0（`test.log` ef4b83d30f35）。其中 split 9/9、m2-store 21/21、m12-release-desktop 20/20、stop-race 4/4 已计入本轮，不与旧轮相加。
- 浏览器另计：`e2e.list` fb2a7ce19323 仅为 `--list` 枚举的 31 文件、42 项，不是执行结果。上述全量不证明干净宿主提交、DMG 可用或现场签收。

**20:37（UTC+8）补记 · 两项浏览器定向与一项独立后端负控。** 以下原件均在 `t3/union/`，退出 0。两项浏览器首跑均因隔离副本缺少上游 `packages/bundle/web-app/package.json` 退出 1（`qa407/web.log` 2a8d0486aeb7、`qa408/web.log` 8be6b5fe253e）；复跑分列，不是 42 项全跑。

- 旧桥：`qa407/web2.log` 72dff1ad69e5，`local-stop.spec.ts` 1/1。右栏本地停止覆盖本人操作、Esc、取消、旧草稿和丢回执；不等于远端退出，不证明无桥宿主可以提交。
- 干净 alpha.4：`qa408/web2.log` de869a881fbd，独立探针 `qa-stock-status.spec.ts` 1/1（不在上述 42 项内）。仅设置页提示缺少原生输入接口，无助手入口；普通输入和重载可用，模型请求为零。通过的是不可用提示与普通输入保护。
- 手选隔离：在 564 件落盘基线 e4554368ed9b 上复验，`qa408/roles.log` 5f6128fd1b42，`qa-role-default.test.ts` bf6a8409298c，1/1（1.14 秒）。使用真实 SessionController、Typert 和 SQLite，默认模型保存用可计数的私有文件替身，不是桌面 ConfigEditor。通过原生 `session.selectModel` 选定 A，助手手选 B 或保留旧策略 C 后，新普通会话仍使用 A；重开不改原生默认值。此项不计入浏览器结果。

**21:26:19–21:28:30（UTC+8）· schema 33，工作树隔离全量未通过。** `main` 的 HEAD 为 `a4fdae159eeffb426eb7f5955197924a49e1e352`，含未提交变更。上游 `dsh-v0.2.3-alpha.4` / `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` 干净；本轮全量使用旧桥依赖（conversation client `05b10de0d549`），并非官方无桥助手验收。以下原件根目录为 `/private/tmp/dsh-qa-b08b10.jQ6otPez/`，各项不相加。

- 启动前主树与副本 577/577 件逐项一致。副本运行前后清单 `final-snapshot.sha`、`post-snapshot.sha` 同为 `b89683d602d22bc337cb4deba8795b8a7a095e3d9d4bf1d140f3e7f4704cc673`。Node 24.22.3、pnpm 11.28.5；`pnpm test` 先重编插件再跑 Vitest，124.56 秒，178/179 文件、1,897/1,898 项通过，退出 1（`full/test.log` 92091907081b）。`tests/stop-protocol.test.ts:124` 的撤销回执后原键查询预期 [占用, 等待, 取消次数] = [1, 1, 1]，实为 [1, 0, 1]。物理占用仍在，日志未记录该次查询前的实际退出时刻，不能据此归因。其后 `pnpm typecheck` 退出 0（`full/typecheck.log` 70685b4df778）。
- 分项独验：B08 维护退出与 B10 原件只读翻页含追加夹具（原件跨 UTF-8 边界、四页拼接、非主人与错误代际），13 文件 358/358（`green2.log` 4f2f37eb4ba0）；B05 身份变更与交接、事故、右栏焦点等 5 文件 122/122（`green3.log` b628cbe4a2be）。这些早于冻结，不是额外全量项。
- **冻结后的 B08 变更单列。** 21:28:30 主树 `post-main.sha` e9b80a8f4b47 比冻结版仅变更 `incidents.ts` f79eb88adb56、`lifecycle.ts` 6d385f452d37、`m7-incidents.test.ts` a4c34523f800。新写入的在役节点先经台账隔离，再调查时保留隔离前状态；步骤 1/2 的无关健康结果不能单独退维护。独立复现 4 项失败后，三件同源隔离复验 2 文件 66/66（`extra-red.log` 3db770a7ded3、`extra-green.log` 34f10c64d8f9）。**旧版已隔离的未结事故仍有缺口**：用冻结版台账产生真实本地回执，换到上述三件后，步骤 1/2 各测无关健康结果退出、换件后无交接退出、仅复检关单，6 项均未拒绝（`extra/tests/qa-legacy-origin.test.ts` af5f1fc49940、`upgrade-exit.log` 24fa6f5c0d04）。不能用新写入验证代替旧单处置，也不能把旧回执追认为服务恢复。

**同期宿主分项 · 不代表 42 项全跑或 DMG 签收。**

- 官方 npm conversation client `a8c08b1d7764` 及完整声明：`node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` 修前 8 条错误退出 2，七件候选后退出 0（`npm-complete-red.log`、`npm-complete-green.rc`）；两项原生输入相关测试文件 12/12（`npm-tests.log` 38fab1d5b798）。
- `/private/tmp/dsh-stock-independent.QjGaHG9P/` 的三组隔离 Web M1 各 1/1：官方 npm（`clean-m1final.log` 68ca5910d296）、官方桌面端取出的客户端 JS `333b68d6c6ca`（`repo-m1final.log` 6caf3210e299）只验证无助手入口、设置内不可用说明与普通草稿保留；旧桥（`bridge-m1final.log` 6bf51af08991）才验证助手入口存在。桌面 JS 不等于运行已安装 App。
- 旧桥 Chromium 定向：`/private/tmp/dsh-ui-esc.F2hrrPsb/slowgreen.log` 8a3197b3f17e，恢复右栏焦点与慢读 1/1；同目录 `decision.log` 1500ca5b2345 的取消观察探针 1/1；`/private/tmp/dsh-owner-pages.Sols0DiJ/owner-web.log` b1eb57644062 的原件翻页 1/1。侧栏结果仅说明旧桥本地路径，不授予下载、发布或外发权限。

- 21:28 联合源码抽样（同上 `dsh-stock-independent.QjGaHG9P/`）：`union.sha` 3aec33434729 的 558 件对齐 `post-main.sha`，比下轮确认全量早六件。纯净 npm 的 M1 1/1（`clean-union-chrome.log` 4da6fd3b0c6e）；旧桥 M1、M11 设置导航与 Skill 导入 3/3（`bridge-union-chrome.log` 581a7a017bd5）。未抽到的浏览器用例不计通过或失败。

**21:32:04–21:34:02（UTC+8）· 两项修复合并后的确认全量。** 保留上轮 1 项失败和旧单跨版失败原件，不用定向结果覆盖。相同 Node、pnpm 和旧桥依赖，主树与独立副本 577 件在运行前后逐项一致，清单 `confirm/final-snapshot.sha` 为 `dea3642dafec3085c50681b7f32bfb6f651ceb942d5fcf01060dc86cce0b7d80`。相对上一轮全量仅变 6 件。下列路径仍相对于 `/private/tmp/dsh-qa-b08b10.jQ6otPez/`。

- `pnpm test` 重编插件后 Vitest 179/179 文件、1,903/1,903 项，109.69 秒，退出 0（`confirm/full/test.log` 991723237a74）；`pnpm typecheck` 退出 0（`confirm/full/typecheck.log` 70685b4df778）。这是本地源码验收，不是无桥宿主、模型发送、安装包或 T49/T50 现场签收。
- B08：`plugin-cluster-ledger/src/index.ts` 30e37ab19690、`lifecycle.ts` 7c404f70df16、`plugin-cluskit-ops/src/incidents.ts` bd71fa853bba、`m7-incidents.test.ts` 26fb25771265。使用新版读取旧版隔离回执，若同对象、同事故的在役转维护记录与工单前态冲突，只拒绝退出或关单，不回写旧凭据，不补授权。六个旧版回执精确拒绝且零新增写入（`v3-exact.log` 18c8e4e2dd1f），常规与其他边界 2 文件 68/68（`v3-regular.log` 6be6d61ac0a8）。不表示历史工单已修复或自动恢复。
- 停止协议：只改 `assistant-actions-lazy-stdio.mjs` c61b0c91f6b8 和 `stop-protocol.test.ts` 2eaa50f96e04，以原作业标识控制本地子进程自然退出顺序，不靠延时推断。独验 5/5（`stop-native.log` 2d1634619077）和两种交错时序 2/2（`stop-edges.log` 9f8a310087b1）。错误作业标识不触发退出；若子进程先退出，原键查证前等待仍在，查证后才关闭等待，物理占用仍保留。见 `stop-normal/stop-ack-wrong-key.json` 652f662fdff7、`stop-normal/stop-ack-cross-exit.json` 4ffd768ad56d。

**22:38:24–22:40:23（UTC+8）· 五线整合，本地源码。** 相对上轮 1,903 项快照有 20 件变更。Node 24.22.3、pnpm 11.28.5，锁定上游 `da0d9842537f`，本轮全量仍使用旧桥依赖。运行前后主树与隔离副本 577 件一致（`final-snapshot.sha`：`91390b667fcf863f80f36afb1cf87165ce69f8532a242bb502e5d284466a3795`）。`pnpm test` 重编并通过 179 文件、1,921 项，108.80 秒；`pnpm typecheck` 通过，均退出 0。原件在 `/private/tmp/dsh-review-round.JsUW23m8/`，`full/test.log` 1893cea5c800、`full/typecheck.log` 70685b4df778。下列定向证据不另加到全量。

- T27：`assistant-schedules.ts` 8fda66c7df23。退役绑定不唤醒 writer；按计划独立提交，坏回执不阻塞其他到期计划；满页失败后第 17 条仍受理。禁用、失锁、owner 退位与重接另验。只覆盖 schedule 生产者，不替代 T11 多队列公平性。
- T31–32：owner Typert `changeReadiness` 在同一 SQLite 快照读取草案、时间窗和排空证明；拒绝非 owner、替换对象和自填证明。重绑、制品或备份漂移不能沿用旧排空；原键历史仍可查。`localDomain` 只反映本进程注册情况，`executable:false`，不创建写入授权（`b04.log` 69c4d7647eda，11 文件 154 项）。
- T40：已验收的受限文本须主动点击，经 owner 逐页复验并复核整件 SHA 后交给宿主 `fileActions.save`。旧桥 Chromium 从第二页下载，读取测试临时文件，9,118 字节等于冻结报告（8,192 + 926），零发布、零 Operation；界面只显示已请求。见 `b10-browser/browser.log` 367a860dd1cb。桌面另存为仅有模拟；10 MiB 合成文本本地 1,280 次 RPC 耗时 51.782 秒（`b10-browser/whole-cost.jsonl` 4f0a86f1e0af），不是大件浏览器验收。
- T41–42：签发后添文件、扩大范围、替换正文及摘要或更改来源类型，禁止使用、重绑及投影修复，仍允许解绑（`p6.log` 582771eda91d，9 文件 97 项）。仅为文本签发保护。
- 宿主负例：官方 npm 锁版另测 14 项（`host/closure-wire.log` 01a1296e1792）。普通文本、仅附件仍走默认提交（`host/submit.log` dd39ea6e4a73）。编码后撤权，Native 与 Pi 两条回环路径仍各收到一次请求；用例通过证明缺口可复现，不是修复。正式发布继续拦截，未运行用户 App、未打包、未使用真实模型、未做现场操作。

**23:19:25–23:21:25（UTC+8）· 五线独立复验，仅本地。** 相对上次 `91390b667fcf` 的源码清单，26 件有变化（含 README）。Node 24.22.3、pnpm 11.28.5，宿主上游锁定 `da0d9842537f`、无修改；使用既有旧桥依赖。主树和隔离副本运行前后 581 件清单相同（`final-snapshot.sha`：`ebe762fe758128055bffd6370105fa5f55b7af36b9172ec970132d38977ca2ef`）。`pnpm test` 重编插件，通过 180 文件 1953 项，Vitest 111.69 秒；`pnpm typecheck` 通过，均退出 0。`full/test.log` 2c3e6e8fd635、`full/typecheck.log` 70685b4df778。 证据位于 `/private/tmp/dsh-qa-next.papE9MYT/`；下列定向结果不叠加到全量。

- **T31–32 / B04**：`action-authority.ts` 5e32a3ea355b 和 `config-change-install-proof.ts` a60b1eb18047。安装证据核验仅允许运行时 owner 注册；未接读端、恢复证明丢失、凭据或制品漂移、伪摘要不得放行。本地配置夹具通过 7 文件 103 项（`b04.log` 59279789bc33）。另测排空后调度器失联及同时间戳缓存不得恢复资格，更新的排空样本才可恢复：14 项通过（`drain.log` c5e16b9bfad0）。此处只有测试注册核验读端；正式安装源、独立恢复凭证、生产派发和现场回滚未验。
- **T40 / 发布来源**：`workspace-io.ts` b41cbff6c1ce。隔离 SQLite 与临时工作区，暂存请求丢失、摘要改变和代际漂移，分别注入到确认发布前和已发布待验收时。相同独立用例（`before-b09.test.ts` 2344d792e671）由 6 项错误放行变为 6 项正确拒绝（`before-b09.log` 894f93d9aebf、`after-b09.log` 96bb7556c25d）。前者不生成文件或 Operation，后者不改已有文件也不写验收。另有真 owner Typert 及访客拒绝；原件、分页和交互负例另验 4 文件 34 项（`b10.log` 884e1999c957），不代表 Worker 自动生成或发布成果。
- **T40 / 下载**：旧桥真实 Chrome，隔离 owner 通过暂存、确认、验收生成一份合成文本。右侧回执面板主动下载，预览仍为 8 KiB；40 次完整重验，每页最多 256 KiB；Playwright 临时下载文件 10,485,760 字节，与 SQLite 原件逐字节一致，SHA-256 `4d2401252486ae055cc8bf4650ad45a9b32490f96061282726a836a320f1a5b5`，点击到读完 6.962 秒。再次下载时仅第二请求改代际，零文件；两次前后发布、验收、Operation 均为 1。见 `frozen-browser.log` 031d953bf870、`frozen-browser/*/download.json` 2933472a6631、`owner-large.png`。这是浏览器端实测，非桌面另存为或 T39 外发；本次 Playwright 1/1（18.6 秒）与全量使用同一冻结快照，执行前后清单相同。
- **T41–42 / P6**：`tests/helpers/skill-execution-eval.ts` 91f1beaf9f90，`tests/rsi-skill-execution-eval.test.ts` e51cca061eb7。真实草案导入后，仅在测试内执行固定、无导入 Wasm：应用、幂等、指定失败、回滚，以及漂移、错误回执等负例。未接产品执行器、持久化可执行评测回执或人工签发，不提升正式验收等级。与 owner 发布、导入及签发漂移合测 4 文件 76 项（`p6-followup.log` 2d5d7614fbe6）。
- **T43 / B05**：`BenchmarkRevisions.readPodCoverageIn` 在同一读事务内核对原签署与两轴完整原件，由 `DockDataService.coverage` 返回，右栏消费 `podImpact`（`executable:false`）。两节点一件过期时，两轴均保留 1/2，只列需复核成员；换绑定、未知效果、隔离、代际漂移、在用预约、原件损坏不沿用。已批准服务卡遇代际漂移不派发。服务层定向 14/14（`b05.log` ec30cf569a34），不是浏览器实机验收，不会自动生成重测授权或替代 T49。

**23:35:14–23:37:52（UTC+8）· schema 34 整合独验，仅本地。** 以 1953 项为前一轮基线；本轮 21 件变动，未合入原型。Node 24.22.3、pnpm 11.28.5，锁定原生宿主 da0d9842537f（未改）；主树及隔离副本的 584 件清单运行前后一致：`b2c9896cd1e12804605f3d188f6a16d2fa17f7378fed6d5b76dbd2f20e515cd8`。隔离目录 `/private/tmp/dsh-qa-integrated.kvJChMwi/`；`pnpm test` 重编插件，181 文件 1962 项通过，Vitest 143.20 秒；`pnpm typecheck` 通过，均退出 0。`full/test.log` 622f897bb463、`full/typecheck.log` 70685b4df778。以下独验在 `/private/tmp/dsh-qa-next.papE9MYT/`，不与整合总数相加。

- **T40、T47–48 / 来源与恢复**：真实本地 owner Typert `stageArtifact(reportRef)` → 预览 → 确认 → 验收 → 读取原件。仅接收同任务、同版本和代际的已验报告，或显式手工文本，两者互斥；相同字节的另一 Run 或手工文本不能代替原件。访客、错绑定、重复映射及发布前后失效均拒。已验非空 33→34 与中断回滚、旧存量不自动补来源，旧档丢失已提交来源则拒绝恢复，损坏映射拒绝启动和备份。10 文件 108/108（`qa34-final2.log` 419053f68ddb）。另测发布并验收后恢复：同字节两件成果、两次验收、一个已发布文件、一条来源全部保留，文件摘要一致；恢复到代际 2 隔离，旧授权不可复用，1/1（`qa34-archive.log` 73eb744fb675）。不证明原生 UI 已接暂存、自动发布或外发。
- **T36–37 / B08**：`incidentRecheckFenceIn` 绑定任务控制版本、代际、物理资产、原作业与复检命令。停止或暂停再恢复使在途复检失效，不能换键拿到新移交；旧键可读历史。3 文件 61/61（`qa08.log` 43c931958af1）。不等于排空或现场维修成功。
- **T44 / P7**：仅 Watchdog 的写入保护。遇另一业务目录标记、别名及未创建子路径，在创建诊断目录前拒绝；正常独立目录可写，1 文件 7/7（`qa44.log` 9ee5de6abbbf）。实验性独立 profile 未合入。
- **T43 / B05 补证**：上一轮 6 件代码另有隔离 Chrome 原生右栏展开 1/1（10.3 秒，`/private/tmp/dsh-b05-active.XQhabxDK/browser/evidence.json` b24006893876），合成 stdio，未触发新派发。子任务单元证据原型未合入；父级分母不可用独立子结果替代。

**2026-12-13 00:19:49–00:23:03（UTC+8）· schema 35 本地整合。** 上一轮 1962 项留作历史。Node 24.22.3、pnpm 11.28.5，固定 DSH v0.2.3-alpha.4（da0d9842537f，未改上游）。主树和隔离副本运行前后比对 596 件，清单 7c68b9b1115ef20b6b2201a7374db8afe102f634267ee470cf3ab2f80f26198c。pnpm test 重建插件，Vitest 185 文件 1999/1999 项，172.55s；pnpm typecheck 通过，均退出 0。原件目录 /private/tmp/dsh-qa-follow.9JuDKZdm/，清单 integrated/final-snapshot.sha，日志 integrated/full/test.log b080c9a9b28f、typecheck.log 70685b4df778。下列定向验证含隔离副本额外用例，不计入该总数。

- **T13、T36–37、T47–48 / B08 工单**：本地 owner 先预演、再确认；daemon 用已审核的只读调度来源核同一目标的新鲜排空证据，才建立维修 Wait 与物理占用。工单回报不是复检；申报换件按整节点处理，重新发现后独立 NHC，复检失败或不明继续持有。通过也只到待复评，未上线。测试发现旧代际排队请求在隔离恢复后仍被领取（early/quarantine.log b9129f27e51d，退出 1）。修复后同例、非空 34→35 迁移中断回滚、报告原件保留、拒回退到回报前档、同档恢复继续隔离和持有均通过；b08/gate.log 4c677c26002a，7 文件 130/130，24.29s。另核开发副本 /private/tmp/dsh-incident-manual.trgrmikx/host-handoff.log ee42600734a9（1/1，5.88s）：嵌入式定时消费，模拟 stdio，换件回报经 B02 重新发现及 NHC 后仅移交 B05 复评，仍处维护状态，未自动重测。
- **T39 / 外发预审**：owner 的 prepareExternalReview → confirmExternalReview → decideExternalReview 绑定已验收原件、用途和目标标识，分三条不可变本地收据；过期、错绑、旧档覆盖被阻止。右栏只显示已决历史，明确未外发，不暴露目的地和原键。t39/review-final.log 61572e116e76，58/58；t39/projection.log 04eaf48bd211，8/8。未解析真实目的地，不存发送键或授予发送权。
- **T43 / B05 成员复测**：限既有签收的 POD 因配置漂移失效、必测和计划两轴共有的单机项。右栏手选成员及精确匹配的已发布单机方案，另建草案，在消息区预演、重新双确认。单独结果不回填父级；旧父计划仍为 1/2。只查最近 128 项同名单步方案，超限有提示。b05/projection.log 99724494221e，10 文件 81/81，9.86s。另核开发副本 Chrome 右栏实点选择、未提交，8 表计数与 stdio 记录大小不变，1/1，14.6s（/private/tmp/dsh-b04-next.kczhwkuF/browser/，evidence.json 10327cf95fdc，right-open.png 222560ffc86c）。同级 browser-create/ 另验 Chrome 主动建草案并展示原生卡，1/1，15.9s（evidence.json 18b8250f0788，right-open.png 4cf9e1bce593）：任务从 1 到 2，草案从 0 到 1，Operation、Hold 与 stdio 661 字节不变，未批准派发。
- **两条接线旁证**：按同一清单另建副本，加入两条临时测试；成员右栏 DOM 驱动 → Typert → 审批卡 → 本地 stdio，维修插件 Typert → 本地 stdio 的 NHC、调度观测、NHC。fused/hosts.log 92e003cdf25f，按名选中 2/2，21 项未选，3.43s。DOM 为布局夹具，stdio 为模拟对端；不代表正式桌面、完整浏览器全链、现场读写或调度变更。
- **T41–42、T44**：Linux 执行隔离不能靠配置自报启用，UI/daemon 拒绝，草案重开仍未激活（p6neg/checks.log 37c1122dfa85，21/21）。临时执行收据实验未合入。开发命令 node scripts/check-watchdog-profile.mjs 仅验证锁定 CLI 与私有 daemon 的启停（t44/actual.log 8841388a9593，退出 0；t44/verify.log de61238882d8，8/8），不等于生产诊断模型或 Linux 托管验收。

**00:24 增量 · T11 已绑定依赖的复核。** 在 1999 项整合之后，5 件变更，源清单 597 件 671bc63b20f1。右栏读取 runtimeChildReconfirmation，主人经原生确认控件明确复核后，reconfirmRuntimeChildWait 复用等待和控制版本对应的请求键；验收原件、绑定或代际变化不能续跑，只有 daemon 生成后继。DOM 夹具模拟取消、丢回执和迟到答复，最终请求走真实本地 Typert 与分离 daemon。/private/tmp/dsh-qa-follow.9JuDKZdm/fused/t11.log 34280c9778e6，4 文件 50/50，34.00s；追加隔离期间、任务控制版本与意图变化时关闭确认框，t11-extra.log 97dda98e8dd1，选中 1/1，6.01s，均退出 0。不是首次选择依赖、浏览器全链或持续压力下的公平性验收。

**00:29 增量 · T37 工单状态只读。** 原 cluskit.incident/detail 仅在展示绑定、任务及修订一致时返回工单状态，旧请求不附带工单。原接口不接受新增绑定参数，两个恢复用例在读详情时失败（b08/history-red.log c82d2d75c6d7，退出 1）。补丁 3524de176efa 后，等待工单回报、待重新发现两态均可用原件恢复，原占用仍在，旧代际标为历史；访客和跨任务请求被拒。读取前后 SQLite total_changes 一致。/private/tmp/dsh-qa-follow.9JuDKZdm/fused/pane.log 2ae6a18a77cf，7 文件 115/115，9.02s（含上述两条隔离用例）；node scripts/build-plugins.ts 和 tsc --noEmit -p tsconfig.json 均退出 0，源清单 597 件 dc6703c35a02。与 1999 项全量分列。

另核开发副本 Chrome 的工单详情与刷新，1/1，14.3s。/private/tmp/dsh-b08-pane.OGGuunjC/chrome3/ 内 before.json、after.json 摘要相同 ecf8e5721cd7。wire.json 5012eb789171 中刷新仅走 detail 与 dockOverview；native-wait.png 0d33150f659e。工单由本地模拟对端预置，不是现场操作，未验从界面开单或回报。

**00:32 增量 · T11 首次选择依赖。** 在原问题答复区显式选择子任务和执行记录，通过 previewRuntimeChildWait 读取所需版本；主人确认后 parkRuntimeChildWait 复用问题版本对应的请求键。新路径与前一轮已绑定后的复核分别验证。DOM 夹具驱动原生选择与确认控件，再经本地 owner Typert 和分离 daemon；取消不写、迟到回执和绑定往返不推进，丢回执后原键重放仅取回原结果。原件目录 /private/tmp/dsh-qa-follow.9JuDKZdm/：fused/t11bind.log b9d68f22aabc，7 文件 55/55，34.18s；另注入子任务状态、控制意图、控制版本或修订变化，撤回旧确认且不写，bind/child-state.log 3e4a6a25f5ea，选中 1/1，6.57s。重编插件、tsc 与上述测试均退出 0。源清单 598 件 1ad943042d52；不是全量复跑、Chrome 实点或多队列压力签收。

**00:43 增量 · T11 模型槽公平性及收尾。** Router 与工作两条队列各自先入先出，都有等待时按每次授予交替；不抢正执行的槽位，不承诺墙钟等待上限。52388b3fae2d 重编后验证真实本地 1/2 槽争用与分离守护进程，3 文件 40/40（58.82s）；另对 1/2/3/4/8/32 槽分别排队 256 个请求，撤销 48 个，其余 208 个顺序和重复释放符合预期。原件 /private/tmp/dsh-qa-follow.9JuDKZdm/race/ 下 fair-target.log f6e059521421、fair-check.log 64e023e597a0。

报告生效和原生写入者退出分两次持久提交。仅在隔离插件副本推迟后者 350ms，旧测试分别在第 212、301、83 行抢先读到 running（race/end-red.log、race/second-red.log、racedelay/before-83.log）。改为同次读取同时等待业务状态和全部分配已退出，保留原断言，两个场景同条件各通过 1/1（racedelay/all-delays.log 129810172f8f、racedelay/after-83.log 16ac98939c16）。1d38e1a1b6f1 仅补最后一处测试。两次合入后 599 件 1ffaac3eb039，不含延迟注入。以上不替代真实模型连续输入、动态扩缩容或多任务长稳验收。

**00:50 增量 · T11 配置扩缩容、T37 人工工单。** 两份候选合入后源清单 600 件 b3d8a12f1e6d，以下均为分项复验，不替代完整套件。原件根目录 /private/tmp/dsh-qa-follow.9JuDKZdm/。

- T11 c1a05197e72c：现有授权配置持久更新后，Worker 轮询按实际配置修订唤醒认知槽池。扩容不必等上个请求退出，缩容不抢在执请求；撤回与旧确认回执不复活已取消项。本地插件构建 0、真实本地宿主 2/2（7.88s，racedelay/resize-host.log 22691670c34e）；另在槽池检验 1→2/3/8/16/64→1，每组 128 项撤回 18、只放行 110，racedelay/resize-pure.log a9b56c5a586e。未验证原生设置交互或真实供应商并发。
- T37 68c25595f6ff：右栏原生控件只提供已审核调度观测源，登记预演和维修回报分别显式确认。观察明确已排空才建立 Wait，不主动排空、修复或上线。隔离 Chrome 丢弃登记和回报应答后，确认为各提交一次、按原登记键查两次，保留一份工单、回报和物理预约，未开始复检或恢复服务。原件 /private/tmp/dsh-b08-owner.B1XwQeWu/chrome-final/b08*/ 的 wire.json 94c5b6de8195 与 after.json affc9e583020；使用本地 stdio 模拟现场，非真实排空。该批 Chrome 另一个旧健康调查首步超时，非整批通过。
- B08 原件 b08owner/：重负载下 owner-check.log baee411ab17a 记录 156 通过、9 超时（其中 m7-incidents 75/75）。5 条既有用例按原时限单进程复验 5/5（23.90s，old-five.log 4dae0f738c4d）；独立临时验收取消默认单例时限，验证同一非空档恢复和换会话 5/5（37.79s，owner-opts.log 4219f194fc15）；按最终确认前复读契约更新临时调用序列后，原生组件 DOM→Typert 取消、双击、重入、错误回报键不刷新、正确原键回查 1/1（17.39s，owner-dom.log 798a3b56baea）。未合入临时验收或更改仓库超时，不将上述次数相加。

**2026-12-13 00:57:05–01:03:09（UTC+8）· schema 35 合并后本地全量。** 以此轮代替 596 件的本地全量计数，不累加 1999 或任何定向结果。主树与独立副本执行前后 600 件相同，SHA-256：b3d8a12f1e6dd4b9497c2bf10f5211b2fdea2e4221164e878e967bb896d7deb2。固定 DSH v0.2.3-alpha.4（da0d9842537f）干净，Node 24.22.3、pnpm 11.28.5。原件 /private/tmp/dsh-qa-follow.9JuDKZdm/release600/。

- 00:53:41 首跑遇主机断连，未写终态；full/test.log 0a655f1845c1 仅记录 rsi-workspace 的 1 项失败（5407ms、无失败栈，不能断言原因）。重连确认原进程不在、清单未变，原测试文件单独 23/23，11.92s，workspace-one.log 0921e4ef708b；pnpm typecheck 退出 0，10s，gate-type.log 70685b4df778。
- pnpm test --reporter=verbose（插件构建 + Vitest，默认并发与时限）退出 1，179/186 文件全通过，2002/2014 项通过，12 项达到原 5000ms 时限，Vitest 362.64s，suite.log 89f81b12d992。不标全绿。
- 仅对上述超时用例执行 Vitest --no-cache --maxWorkers=1 --no-file-parallelism -t（精确名称及命令见 reds-one.cmd），保留时限与断言，退出 1，11/12，20.60s，reds-one.log b5013111467b。涉及 7 个文件：m11-settings-backup × 1、scoped-delivery × 1、stop-race × 1、rsi-incident-migration × 1、assistant-benchmark-action-migration × 4、health-episodes-migration × 2、scoped-delivery-migration × 2。逐例耗时见 isolated-timings.tsv（b37cb4ff78b3）。其中 stop-race 真实 Typert 离线换代后拒绝旧停止命令仍超时（6177ms）；01:03:53 仅复验此项，原时限下 438ms 通过，退出 0，stop-only.log 00f440f1f3be。复验前后 600 件清单不变。分项通过不改变全量原始结论，也不足以断定超时原因。
- Chrome 另列：先前超时的旧健康调查在原 170s 限制下单项 1/1（1.2 分钟，/private/tmp/dsh-b08-owner.B1XwQeWu/chrome-health-retry.log c48d83218c7b），不是完整浏览器套件。

**2026-12-13 01:05 独验 · T37 换件和工单的新鲜度。** 436cc8dc505f 更新 3 件，合入后 600 件清单 89a35469d75e，不沿用上一版全量标签。按独立 NHC 相同顺序（sampled_at 降序、observation_id 升序）先选真实首行，再核采样和接收时间均严格晚于回报／换件并不晚于本次核验。早到快钟样本不能由另一条合格记录代替。

- /private/tmp/dsh-b08-owner.B1XwQeWu/fresh/：3 项失效回归修复前 3 红（red.log 73b054f6ebda），修复后 3/3（green.log 5ed2583f1383）；m7-incidents.test.ts 单文件 78/78，9.66s（suite.log abd1b9f062f6），类型检查退出 0。
- /private/tmp/dsh-qa-follow.9JuDKZdm/freshqa/：在隔离副本复用这 3 项，另加 5 项等时边界，单 worker 定向 8/8，2.35s，退出 0（exact.cmd，exact.log 5772e78bb50c）。以本地构造的 MCP 事件经 discoveryReceipt 和 AssetIdentity.recordBatch 落库，同毫秒并列首行早到时不得以次行替代，回报或换件同毫秒接收也拒绝。原预约保持不变，补齐新样本才允许一次独立复检，仍为 maintenance。临时独验未入主树；没有发出发现请求，也未证明对应单目标 lease、现场恢复或关单。

**2026-12-13 01:20 · schema 35 增量，不是新全量。** 主树与独立候选 601 件一致，清单 3be7d61eb31dbca46edb63697c1ca7f03f8fbeb35819e90aab50b1fdfcabb115。以下均为本地验证，保留上次完整套件退出 1 的结论。原件 /private/tmp/dsh-qa-follow.9JuDKZdm/triage/，命令、时间、退出码见同名 .cmd/.t/.rc；私有附加反例见 controls/，不进仓。pnpm typecheck 用时 16s，退出 0（triage-type.log 70685b4df778）。

- B04 d887f04c30e8：只读 changeReadiness 返回总批数、总成员数、当前批次、是否 canary、直接前序数。物化步骤须与已留存草案、当前物理身份和实际配置步骤一致，通用再次预演也不能改依赖。两项定向独验通过（b04-scope.log 24aab885ed8a，7.68s），含跨提案互换、计划替换、版本失效和不支持的必选步骤；无新 Operation/Hold。未注册生产变更执行域。
- T27 77a936fb8c5f 与 T40 831ed0cbce2c：两项独验通过（t40-27.log 21204f9d4064，5.49s）。两个 SQLite 连接在扫描后同一到期点关闭、重开，旧请求只能回读，旧授权不能绑回。原件下载末页摘要完成后按原引用向 owner 再查；撤销、摘要替换、错误偏移或错误宿主回执不报已保存。用锁版 FileActions 和受控桌面返回值，非真实桌面保存。首次 Chrome 复验在 openAssistant 非 2xx 时停止，未到下载（/private/tmp/dsh-b09-origin.MEBrZL/t40/chrome.log 0d613d9dc424）。
- T47 3c77d5e63e0d：解隔离回执丢失后重开存储，精确原键可回读；同字节替换原 owner 文件、过时代次或审核条件变化均拒绝。旧 Wait、Hold 及远端未知事实保持。单工首次含私有反例 9/15（6 项达到原 5s 时限，p7-one.log adfd2caf2c50，80.79s），仅对 6 个超时项按原时限重验 6/6（p7-timeouts.log 8acb02d6dc94，4.06s）。不合记为整批通过。

**2026-12-13 01:25–01:27 独验（UTC+8）· schema 36 定向验收。** 合并后 607 件与独立候选清单相同，SHA-256 f719f02f9ed149c47c7eb12bd9537933cf5cbcf84f83464e32afeb7a777dc390。原件同上 triage/，清单 landed607.sha。所有 Vitest 定向命令单 worker 串行，不改变原时限。联合 pnpm typecheck 退出 0，17s（v36-type.log 70685b4df778）。不是整套重跑。以下附加反例仅在独立副本 controls/ 运行。

- B02/B08 b5c7fde04951：对原生单 IPv4 的已提交任务按原键查证并持久化来源摘要，不从历史观测倒推。非空 35→36、中断回滚、隐藏目标、重复及异目标、旧代际已测。52 项仓内与 3 项附加（同代退回旧档被拒且同档仅恢复隔离历史、缺失收据、收据被改）通过，32.29s，退出 0（native-gate.log d975486069f4）。仅证明发现回执，不授权发起扫描、复役或释放 Hold。
- T27 411f5c09e65f：与上项合并后 restore.ts a4fb8a207e1e。已关闭且没有待办的 Source 仍须核对原件、游标、隔离、批次与所属回执；空来源不钉死。7 项及归档多出历史的反向附加例通过，另 13 过滤，7.82s，退出 0（source-gate.log 81acf116d21a）。
- B05 170978585597：单机口径拒绝隐式配对和自动分组；3 项及大小写、外部模板附加例通过，另 13 过滤，2.98s，退出 0（linked-gate.log b4ef181b9665）。没有据此批准多节点重测。
- T39 47dca98c59d2：只增测试，原件相同而用途或目标不同的本地审批分列，不展示无来源决议，不泄露接收标识；3/3，5.25s，退出 0（review-gate.log 87f28a614073），没有真实外发。
- T40 的 schema 35 隔离 Chrome 补验（不算作 36 宿主通过）：首次 404 由共享依赖引用旧构建导致，隔离依赖后 1/1，47.1s，退出 0。10,485,760 字节，40 次读取后再核一次，下载 18.921s；第二页换代 0 下载，外发 0。原件 /private/tmp/dsh-b09-origin.MEBrZL/t40/：chromeDiag.log bc931abb52fa、chromeAnchor.log 929db54dfb82、chromeAnchor/*/download.json 8417ebc27235。仍有 1 个宿主条目未激活告警，未证实条目身份，不视为所有功能通过。
- P7 a8b61a752744：仅比对暂存目录中三个 unit 与三个入口的第一方字节。3 项加目录软链接、硬链接两项附加例通过，666ms，退出 0（linux-gate.log f1ea3c20d224）。b06f90bb0d97 的 --check-split-only 只读模式当前件通过、混旧 Watchdog 失败符合预期（smoke-current.log 4f68299b8ac4 退出 0；smoke-mixed.log d5caa170028a 退出 1）。d05b9a7906aa 修正 smoke 脚本对任务详情按钮的定位，只作源码比对和 node --check；未启动 Linux、systemd 或桌面应用。

**2026-12-13 01:32–01:44 独验（UTC+8）· schema 36 后续定向。** 与 landed607.sha 相比 18 件改动；独立源码清单 t15_final.sha、类型检查后 type4_after.sha 和落地后 landed_t15.sha 均为 607 件，SHA-256 57f6261d2813dc81c8eb4a7405f18f0dac96f4e75593b8fe98a49245e5b72616。原件仍在 triage/；同名 .cmd / .rc 保存命令和退出码。最终联合 pnpm typecheck 11s 退出 0（v36-type4.log 70685b4df778）。各项为相应补丁的定向证据，不能相加或覆盖历史全量的失败记录。

- B03 9b6145bf17ad：未派发的旧代审核、原回执丢失与隔离中确认；同代解除隔离只读一次。audit-guard.log ac79ed46b0dc，19.32s 退出 0，7 次通过（仓内 4 项、独补 1 项、隔离文件重复命中 2 项）。不是设备配置变更。
- B07 0f391cfccc73：已有调查也不能绕过当前发布规则的连续异常阈值，短暂正常或未知后重计。rule-guard.log 0a22ac64bf45，仓内 3 项、独补 2 项，10.51s 退出 0；只准产生维修提案。
- B08 44f9865b6ff6：单目标原件只用于否决；异目标、部分成功、多义、关联缺失或原件损坏阻止新复检。manualRepairOptions 可按指定回报与租约预检，返回 authorized=false。link-authority.log be3e3a01d7a2，12 项 5.26s 退出 0。另在独立检查在途将同址的完整原件 A 换成完整原件 B，重开服务对象仍为未知、未释放原占用、未二次派发（link-swap.log c42b329b6df8，1 项 4.07s，退出 0）。不等于持久绑定授权、自动重扫或复役。
- T44 8623c55d5836：快照断读不报恢复、不重置原键和冷却。blind-guard.log 8ed61603f5a2，12.13s 退出 1，10 项通过，隔离副本缺编译产物致 2 个 CLI 例未过；仅在副本构建 plugin-ops-store 后重验这两例（blind-cli.log e8a0486ad6d2，2/2，2.22s 退出 0）。P7 38854de72507 的只读检查接受匹配的旧 35 副本，拒绝主树源码 36 与已有 dist 32 的混合（buildcheck2.log 0ede262f0a0b，反例命中，检查脚本退出 0）。未更新主树 dist，未据此发布或启动已安装应用。
- T15 82ff8172bf91：旧 A 的终报先存后改向，当前代际、未隔离时才可结束该旧 Run。按 old.runId 精确查行，初版在隔离和跨代两例误改运行态（t15-row-red.log 3493620a542b，退出 1）；修后场景含仅进度、旧终报重放、独占槽未提前释放（t15-v2-final.log 0dd69c3b7dec，仓内 6 项、独补 3 项，2.16s 退出 0）。这里未变更原有跨 owner epoch 清退策略。

**2026-12-13 01:46–01:50 独验（UTC+8）· schema 36 定向补验。** 同名命令、日志及退出码仍在 triage/，联合 pnpm typecheck 退出 0，9s（type11.log）。合入后的 609 件与 n11.sha 一致，SHA-256 ac7a0bbb032924702d6f1cb4503560a2a9cc64fb3d1a12348018e97e84f8939e。

- B03 b2efe8475772：较新但已过期的同一身份样本可以否决较宽 TTL 的旧依据。较早样本、同刻缺字段和部分字段时钟另有独补。T15 064dfd4b0d91：Worker 持久保存至应用之间暂停，工具回执 stale 与最终状态一致，二者联合 6/6，3.34s（b03-clock-worker.log f3d228fe19a9）；另测保存后停止，1/1，1.28s（worker-stop.log 302a817ac77d），均退出 0。
- B08 e92c8a91c900：区分已登记、排空结果待核对、复检结果待核对、明确未通过。工单已释放、错阶段或错目标不会覆盖原标签，8/8，1.23s（dock-unknown.log 4cc4056e6dbc）。随后叠加 B07 920c84ec41fd：展示目标、健康结果和期限，自动过期；错键、超长时限、未来时间或迟到的 A→B→A 不呈为当前结果。合跑 7/7，1.71s（dock-nhc.log fd6139942fb2），含前述工单 5 项。均退出 0；原生组件 DOM 夹具，不是实机、没有新增操作权限。
- B04 d1b4a756a8e2：旧代排空命令不堵塞当前读取，隔离后不补写 ACK，同代解隔离只读一次。P7 c69d94f5082f、15a2ca85b806：比较包核名称、可选显示名、私有 ID 及上游/私有版本；附属 CLI 和依赖清单重验。合跑 7/7，1.82s，退出 0（drain-identity.log 9e2602bced3d）。另用临时 plist 与仅文本依赖图检查，分别 2 正 7 负、1 正 6 负（dmg-probe2.log 8f22bda5e7a6、dmgclosure.log 7c2e9859f187）。无生产变更执行、未打包、未运行已安装 App。

**2026-12-13 01:52:25–01:57:14（UTC+8）· schema 36 本地全量。** Node 24.22.3、pnpm 11.28.5、上游 dsh-v0.2.3-alpha.4（da0d9842537f），上游前后无改动。物理隔离副本重建插件；`pnpm test --maxWorkers=2 --reporter=verbose` 仅降低并发，不改超时、不筛选，退出 0，190/190 文件、2064/2064 项通过，0 跳过，Vitest 281.83s，含构建 289s。主树与副本前后四份 609 件清单 SHA-256 均为 ac7a0bbb032924702d6f1cb4503560a2a9cc64fb3d1a12348018e97e84f8939e。原件 /private/tmp/dsh-qa-follow.9JuDKZdm/release600/：full609.log（SHA-256 c3f102a9b75a458ec88ba21f22fea0ac41289ac6ad715268c1d995c6cf92a475）、full609.pin、full609.t、full609.cmd、full609.rc、full609_{start,end}-{main,snapshot}.sha；full609_main.rc、full609_same.rc 均 0。旧 suite.log 属于 schema 35，不与本轮相加。

**全量后的独立场景，不计入 2064 项。** 01:59 T15 非空离线备份、恢复、审核解隔离、明确恢复原任务。新报告已完成、旧报告已按原键记为 stale、两次分配已结束，未结问题、等待与 Operation 均为零；旧代 result_pending 仍触发 runtime_wait_unsettled，拒绝新验收。首轮独补退出 1（triage/restore-current15.log 11de0ec350dc）。不能用改写旧代事实或跳过未结风险来消除此项。

**本地待补**：T11–T17 真实宿主多任务持续输入、取消与恢复组合；B04 生产变更与独立验收接线；B05 其余失效来源、联机组合与父级整体验收；B08 工单回报与单目标发现 lease、物理身份、任务版本及代际的强绑定（同址新样本不等同于独立重发现批次）；P6 正式隔离执行器、持久评测回执与人工签发；T39/T40 外发授权、投递和未知回执原键核销。上述本地测试不是宿主发布或现场交付验收。

**下一项：先补两项公开宿主契约的正反验收（未授权上线或接入真实模型）。** 普通自然语言须在原生默认提交前受理，绑定草稿、附件、代际与原请求键，只有匹配回执才清草稿；仅有斜杠命令不能代替。模型须在每次真实发送及重试前对最终序列化字节复核授权、版本与预算，不得旁路。固定宿主 `da0d9842` 仍缺这两项；正式桌面还缺独立 profile 交接；`llm/stream` 前置拦截不能覆盖后续换代。T49、T50 仍各缺独立现场窗口和全链原件，见下方 B06 门禁。不得以旧桥、改写上游或静默切换默认提供方代替。

## 逐项验收

| ID | 场景 | 当前证据层级 | 仍需验收 |
| --- | --- | --- | --- |
| T01 | 长时间线/大量历史任务 | [Router 部分本地/原生证据](assistant-runtime.md) | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T02 | 同批多消息、批中途新消息 | [Router 部分本地/原生证据](assistant-runtime.md) | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T03 | 总时间线三任务，一条新要求 | [Router 部分本地/原生证据](assistant-runtime.md) | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T04 | 多owner归还/context订阅 | [Source 部分本地/原生证据](assistant-source-runtime.md) | 32 已有 schedule 局部证据；仍需外部输入与关闭/重启完整场 |
| T05 | 任务结束边缘新输入 | [Source 部分本地/原生证据](assistant-source-runtime.md) | 32 已有 schedule 局部证据；仍需外部输入与关闭/重启完整场 |
| T06 | 已验收/停止任务收到人/bot消息 | [Source 部分本地/原生证据](assistant-source-runtime.md) | 32 已有 schedule 局部证据；仍需外部输入与关闭/重启完整场 |
| T07 | Router无模型/无效输出/截断 | [Router 部分本地/原生证据](assistant-runtime.md) | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T08 | 查询+新任务+暂停混合输入 | [Router 部分本地/原生证据](assistant-runtime.md) | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T09 | 相同受理/决定重试 | [Router 部分本地/原生证据](assistant-runtime.md)；基准审批丢 ACK 后重放见上 | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T10 | Router批处理/召回超预算 | [Router 部分本地/原生证据](assistant-runtime.md) | 核长历史、批中输入及跨任务复合场；不能用单条查询签收整项 |
| T11 | 三Worker与总模型槽为一 | [运行时局部证据](assistant-runtime.md)；单槽 A/B/C：过期无模型队头中断，合法依赖继续等；父让位，子原件验收后按新控制版本复核，重放不增派；右栏首次选择和恢复后复核见上 | 本地扩缩容见上；补真实模型持续输入与多任务长稳；重编证据见上 |
| T12 | Worker/子智能体越界与伪造Session | [运行时局部证据](assistant-runtime.md) | 父子依赖、三任务公平调度、远端容量及取消竞争待合并验收 |
| T13 | 长Job、外部Wait、人工维修 | [运行时局部证据](assistant-runtime.md)；本地工单领域的人工维修 Wait 见 T37；不代表通用外部 Job 或 Worker Wait | 父子依赖、三任务公平调度、远端容量及取消竞争待合并验收 |
| T14 | 暂停时补充、回执与恢复连点 | [运行时局部证据](assistant-runtime.md) | 父子依赖、三任务公平调度、远端容量及取消竞争待合并验收 |
| T15 | 运行中改要求、A→B→A | [运行时局部证据](assistant-runtime.md)；旧终报迟到不阻挡同代新验收，跨代与隔离保护、原生 Worker 最终回执一致性见上 | 父子依赖、三任务公平调度、远端容量及取消竞争待合并验收 |
| T16 | 停止与远端取消竞态 | [运行时局部证据](assistant-runtime.md)；本地停止复核任务、控制、绑定、代际；远端另行双确认。取消 ACK 后仍查原键，未证退出不解占用 | 补现场取消与自然退出竞态，独立核销 Hold |
| T17 | 多Wait只满足一个 | [运行时局部证据](assistant-runtime.md) | 父子依赖、三任务公平调度、远端容量及取消竞争待合并验收 |
| T18 | 领取者失联/SIGSTOP/旧fence迟到 | [恢复已有本地/原生部分证据](assistant-daemon-cognition-contract.md) | 补 Linux systemd，真实在途外部作业和独立备份恢复不计入旧证据 |
| T19 | SQLite→Session各交接点崩溃 | [恢复已有本地/原生部分证据](assistant-daemon-cognition-contract.md) | 补 Linux systemd，真实在途外部作业和独立备份恢复不计入旧证据 |
| T20 | 模型结果已存后应用失败 | [恢复已有本地/原生部分证据](assistant-daemon-cognition-contract.md) | 补 Linux systemd，真实在途外部作业和独立备份恢复不计入旧证据 |
| T21 | 模型未知用量/重启/候补 | [恢复已有本地/原生部分证据](assistant-daemon-cognition-contract.md) | 补 Linux systemd，真实在途外部作业和独立备份恢复不计入旧证据 |
| T22 | 通用MCP/动态代理/shell写 | [Action 本地协议和原生部分证据](assistant-action-runtime.md) | 补真实授权窗口、承诺边界的故障注入与同物理目标争用 |
| T23 | 预演后Schema/目标/配置/审批变化 | [Action 本地协议和原生部分证据](assistant-action-runtime.md)；B01：编辑先提交则旧预演不能派发；原动作先提交则 prepared/dispatched/unknown 保护原连接版本，损坏引用拒改 | 补同一现场授权下 Schema、目标、配置和审批各自漂移 |
| T24 | 承诺前/后、网络前/后崩溃，Worker换RPC键重算 | [Action 本地协议和原生部分证据](assistant-action-runtime.md)；本地丢 Start 回执后重开，只查原 provider/key/job；等价重提保持原 Operation | 补承诺和网络前后逐点崩溃、Worker 换键重算的整链故障注入 |
| T25 | 重复/乱序/早到/冲突回执 | [Action 本地协议和原生部分证据](assistant-action-runtime.md) | 补真实授权窗口、承诺边界的故障注入与同物理目标争用 |
| T26 | 多任务同物理别名争写 | [Action 本地协议和原生部分证据](assistant-action-runtime.md) | 补真实授权窗口、承诺边界的故障注入与同物理目标争用 |
| T27 | Source坏记录/游标竞争/关闭重开 | [Source 部分本地/原生证据](assistant-source-runtime.md)；schedule 逐计划提交、失败轮转、同刻关闭重开、跨库重启及失效回执拒绝见上；非活动来源晚到记录与同游标分叉不能被恢复覆盖 | 仍需外部真实输入和宿主进程跨故障完整场 |
| T28 | 发现部分成功/身份冲突/带外成功 | [资产与基准部分证据](assistant-p4-local-acceptance.md) | 补配置/拓扑变化端到端复核、多观测来源及双覆盖失效 |
| T29 | 拓扑/换件与验收并发 | [资产与基准部分证据](assistant-p4-local-acceptance.md) | 补配置/拓扑变化端到端复核、多观测来源及双覆盖失效 |
| T30 | 检查无基线/不可达/敏感配置 | [B03 台账、owner RPC 与 daemon 本地证据](assistant-config-change-core.md) | 原生配置页面、真实受审版本来源与纳管触发仍待验收；独立 B04 不由只读赋权 |
| T31 | canary失败/部分升级/失回执 | [B04 生产仅到只读预检；执行为夹具](assistant-config-change-core.md) | 已本地验证制品/备份字节、已审绑定及独立合同；原键草案已不可变保存，丢 ACK 可查；逐对象排空/原退出/后继批次本地门禁已验；排空样本已接原 daemon；变更后独立复检/原件写入已有内部合同；独立续接及原键 Operation 已用本地 ActionRuntime 夹具验证；本地已核最新排空、安装侧摘要、原退出后唯一 Ledger 修订；现场安装适配器、生产注册和数据平面未签收 |
| T32 | 回滚失败/不可逆升级 | [区分人工恢复与新授权补偿草案](assistant-config-change-core.md) | 已核备份/回滚字节校验边界；本地验证补偿另键与未知仅查证；隔离恢复证明有本地合同；实际备份恢复演练、不可逆设备确认和补偿未签收 |
| T33 | COMPLETE但日志/规模/parser不符 | [交付本地/原生部分证据](assistant-scoped-delivery-contract.md)；质量未达标拒签见上 | 质量负例不等于日志、规模及解析器漂移的完整覆盖 |
| T34 | 单节点/POD的accept/activate | [交付本地/原生部分证据](assistant-scoped-delivery-contract.md)；单节点隔离准入及 POD 台账见上 | 接受签署不是实际可服务；补真实 probe 与稳定窗 |
| T35 | 健康通过但准入部分成功/挂流量后探针失败 | [B06 本地协议及原生 #10 通过；现场阻塞](assistant-b06-serving-domain-acceptance.md) | [205 目录已核](assistant-serving-gap.md#b06-205-只读复核)；仍需原键与退出实证、明确排空和独立业务探针 |
| T36 | 告警风暴/恢复后复发/跨策略修复 | [健康观察及调查提案已有原生证据；故障闭环待验](assistant-health-episodes-contract.md)；排空观测丢回执、复检时停单或凭据漂移已作本地负控；当前规则的异常计数不足不出维修提案；NHC 目标、健康与过期标签已作 DOM 验证 | 补跨策略冲突、限次/冷却与现场复发到复役 |
| T37 | 工单关闭但复检失败/换件 | [健康观察及调查提案已有原生证据；故障闭环待验](assistant-health-episodes-contract.md)；本地工单覆盖整节点换件标记、重新发现和独立复检；不健康或结果未知继续持有；原生工单登记、回报、双丢回执及旧代际负控见上；同一观测双时间门禁已核，单目标发现原件可否决复检；显式预检不等同于持久的工单与租约授权绑定；前端区分未明与明确不健康 | 补实际排空与工单、换件后的受影响重测、B06 全链复役和关单 |
| T38 | 策略撤回与动作承诺竞态 | [Action 本地协议和原生部分证据](assistant-action-runtime.md) | 补真实授权窗口、承诺边界的故障注入与同物理目标争用 |
| T39 | 输出发送后本地未结/目的地坏 | [本地返工与新版验收已验，外发未签收](assistant-implementation-progress.md)；同一原件按用途和目标区分本地预审，历史决议可读、孤立决议不可见；不能派发 | 补真实目的地核准、独立外发授权和原发送键、目的地失败及丢回执原键恢复 |
| T40 | 同名成果/人工改写/发布未明 | [同名归属、身份重验、隔离恢复已有本地证据](assistant-implementation-progress.md)；现有 dockReceipts 按当前 owner、代际、精确认可件读取受限文本；同 SHA 异 ID 拒绝。待审、驳回、未知不打开同名旧文件；本地 FileActions 最终复核及隔离 Chrome 10 MiB 复验见上 | 补原生 UI 授权入口、真实桌面另存为和外部未知核销。T39 外发审批仍未接通 |
| T41 | Skill草案/评测成功未人工签发 | [Skill 版本/读取门禁已有证据](assistant-skills-watchdog.md)；B11：验收与纠正只产受限草案；分离 UI 不消费，签发来源撤回后拒绑定或使用，旧签名保留；[Linux 隔离门禁负例](assistant-p6-linux-execution-gate.md)已验，不能以配置自报启用执行器 | 仅固定 Wasm 本地夹具，补产品可执行 Skill 隔离验证及人工签发全链；不自动启用或增权 |
| T42 | 1/8/9/32KiB Skill与版本漂移 | [Skill 版本/读取门禁已有证据](assistant-skills-watchdog.md)；签发后四类漂移拒用见上 | 补自动经验 Worker、可执行 Skill 隔离验证和人工签发完整场 |
| T43 | 硬件/拓扑/软件/config/parser漂移 | [资产与基准部分证据](assistant-p4-local-acceptance.md)；仅局部：来源撤回后比较或签发被阻止，旧报告保留；右栏只读预览已实点；准入前漂移可阻止新 Start；POD 局部失效预览见上；签收后因配置漂移失效的必测单机项可从右栏手选同口径独立方案，另建草案并重新审批；自动配对/联机组不得拆成独立单机证据 | 补其余漂移来源、多节点重测与父级重新验收；不得拼接旧证据 |
| T44 | Watchdog无模型/误判/重启建议 | [Watchdog 本地证据](assistant-skills-watchdog.md)；另一业务目录写入防护及快照断读不误报恢复已验；锁定 α4 CLI 的隔离目录检查及 Linux 暂存入口检查仅属开发回归 | Linux 监督和独立诊断 profile 未签收 |
| T45 | UI离线/重开与root/Worker争writer | [恢复已有本地/原生部分证据](assistant-daemon-cognition-contract.md) | 补 Linux systemd，真实在途外部作业和独立备份恢复不计入旧证据 |
| T46 | headless服务重启与模型/作业在途 | [恢复已有本地/原生部分证据](assistant-daemon-cognition-contract.md) | 补 Linux systemd，真实在途外部作业和独立备份恢复不计入旧证据 |
| T47 | 非空备份/中断恢复/旧实例在线 | [本地迁移/恢复部分证据](assistant-daemon-cognition-contract.md)；P7 同机非空隔离恢复：旧写锁阻断，失败回滚；复核解除隔离不释放旧 Wait/Hold；已验发布后来源随档恢复至代际 2；已验工单与 Hold 回滚拒绝及同档恢复隔离，旧代际不领取；重开存储后查丢失 ACK、同字节替换 owner 文件拒绝、单目标发现收据恢复见上 | 补独立介质、跨机旧实例停写及现场原代际核销 |
| T48 | Source/能力版本迁移/旧版回退 | [本地迁移/恢复部分证据](assistant-daemon-cognition-contract.md)；非空 32→33 保留行号、原件及签发关系；重建中断回滚至 32，可从原事实重试；非空 33→34 及来源回滚拒绝见上；34→35 非空迁移、中断回滚、原件保留及同档隔离见上；35→36 非空迁移、中断回滚与原生收据保留已验，旧记录不补造 | 补旧版实际回退拒绝与 Source、能力版本互操作 |
| T49 | 新节点完整交付 | [现场未验收](assistant-implementation-progress.md) | 需交付窗口、B04/B06 和人工 Skill 签发原件 |
| T50 | 故障完整恢复 | [现场未验收](assistant-implementation-progress.md) | 需故障恢复窗口、B07/B08、受影响重测与 B06、关单复盘 |

## 收口顺序

B06 本地质量门和原生服务准入卡已通过，205 安装与目录已只读复核。现场两类受审观测、变更窗口、原键查证独立验收。B02–B05 和 B07–B08 的依赖完成后，才有条件签收 T49/T50。

## 历史基线复验（schema 25）

- Node 24.22.3 / pnpm 11.28.5。构建插件、TypeScript 与工作区 diff 检查通过。早期全量发现 schema 24 的版本及触发器目录断言已落后，更新预期时保留历史数据、锁与触发器断言。
- schema 25 最终全量 Vitest 为 132 文件、1,059 项通过（89.20 秒）。前次并行回归记录到本地 B06 MCP 子进程 transport_closed：测试以截断写覆盖控制 JSON，和子进程轮询冲突。修复夹具原子发布后，三套同时启动的 B06 回归各 16/16，未放宽业务门禁。新增场景证明健康探针不能跨越调度断档。
- 用已安装 Chrome 运行真实宿主的 Shell、单节点台账签署、健康观察三场，3/3（52.8 秒）。第一次缺 Playwright 配套二进制，未执行任何浏览器场。扩展单节点原生场后另跑 1/1（47.9 秒），确认进入实际服务 Modal 后缺已审核方案时禁止建立计划，零 serving 计划或步骤。随后新增 B06 正向场，与负向同跑 2/2（57.7 秒）。真实 Harness/Chrome 宿主对同一节点完成原生双确认、独立查询、稳定窗口及最终释放；协议对端是隔离 fixture，不是 205 或物理节点。
- B06 scheduler 本地 MCP 合同独立核查：DRAINING 不当成排空，DRAINED 仍要求确切目标及显式观测，IDLE 加无响应/未注册标记不当成可服务；业务探针与稳定窗仍独立。无 205 真实变更、无 T49/T50 现场放行。

## 历史阶段入口与依赖（按当时进度记录）

- **B02 发现/拓扑**：当前真实 producer 为 `DiscoveryService`，到期依据 `discovery_plans.cursor_at_utc`，消费沿原 lease 和原请求键，独立于助手通用 schedule Source。启动槽位不可迁出重建。发现、拓扑、发现 UI 及备份定向复验 4 文件 / 42 项通过；尚未验证纳管后由发布规则自动生成逐对象配置检查的链。
- **B03/B04 变更**：[配置核对与草案内核](assistant-config-change-core.md) 已有本地 MCP 协议证据；Schema 26 已保存按 owner 隔离的不可变基线和评估回执；已接 owner RPC → 原 outbox → 唯一 daemon，自动生产者及原生配置页面待接。下一步接 ActionAuthority / 唯一 ActionRuntime；未知结果原键查证，独立补偿，排空、canary、重测和重新交付分别把关。不能直接从配置检查跃迁到设备写。
- **P0–P2 通用调度**：旧阶段的 `schedule` 尚无生产者；从 schema 32 起已接入 `publishAssistantSchedule` → `AssistantSchedules.tick`，见 T27；不可把 B02 独立调度器当作通用 Source，不能给无 WorkMandate 的观察候选新增执行权。

### B06 原生正向证据（本地）

命令：`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm exec playwright test tests/e2e/assistant-node-delivery.spec.ts`（Node 24.22.3）。退出 0，2 passed；正向场 36.4 秒。重启隔离宿主后继续使用原 owner 与同一台账：第一次确认外部 Start 为 0，第二次才发送一次 online；NHC 1、原键查询 1、调度观测 3、业务探针 3、浏览器完成交付请求 1。独立 verification 已到但未人工确认时，记录仍 accepted，物理预约仍有一项；最终确认后为 activated / in_service，活动预约 0。零页面错误。原生 HTTP 证据 SHA-256：`2eabb5ce148c2012c72cd7f7b8000f35767ced45a3a53759e0a519fb7e394629`。无现场变更；B06 现场、T49/T50 仍待。

## 逐编号续跑定位表

本节的 # 号仅对应 13:44 历史 `chrome.log` 的测试序号，不是 T 编号；浏览器场在 `tests/e2e/*.spec.ts`，单测名对应 `tests/<名称>.test.ts` 和 `units.log`。各组只列已观察到的部分及尚缺条件，不将“有一项通过”解释成整组通过。

| 验收编号 | 真实入口 → 消费者 | 持久点 / 本轮证据 | 未闭合依赖 |
| --- | --- | --- | --- |
| T33–35 · B05/B06 | 原生交付签署 → `cluskit.serving/prepare`、预演双确认 → ServingService / ActionRuntime → `finalize` | `pod_acceptance_bases`、`serving_plans`、`serving_steps`、逐成员 Operation、`serving_observations`、`serving_verifications`、`serving_owner_receipts`；#5、#9–10、#13；`serving-domain`、`serving-adapter`；[历史原件](assistant-b06-serving-domain-acceptance.md) | 见下方现场门禁。accepted ≠ in_service；执行、观测、验证与未知分别记录，部分成功不能释放整个预约 |
| T22–26、T38 · B01/P3 | owner 审核绑定与原生双确认 → ActionAuthority / 唯一 ActionRuntime | `action_mandates`、`action_transport_attempts`、`physical_holds`；#1、#19–20、#34–36；`assistant-action-authority`、`assistant-action-engine`；[动作](assistant-action-runtime.md) | 正式能力 Start/Lookup/Evidence/Cancel、撤回与承诺前后故障、同物理别名竞争；未知只查原 provider/key/job |
| T28–29、T43 · B02/B05 | `cluskit.ledger` 发现、纳管 → DiscoveryService；已发布 Profile → 基准预演卡 → 原领域执行器 | `discovery_scan_leases`、`discovery_occurrences`、`discovery_plans.cursor_at_utc`、`benchmark_action_adoptions`、双覆盖原件；#18 仅登记计划、未扫描，#13 实际入队至原键取证；`g3-discovery`、`benchmark-domain-engine`；成员级入口：右栏 → benchmarkDraftOptions → prepareBenchmarkDraft → 新预演卡；独立结果不计入父签收 | 纳管触发逐对象检查；旧作业只查不双派；换件、拓扑、配置或解析器变化与验收并发后选择性重测 |
| T30 · B03 | `cluskit.configuration/publishBaseline`、`enqueue` → 原 daemon 的 ConfigurationAuditControl | `ops_outbox`、`configuration_baselines`、`configuration_assessments`；`config-audit`、`config-assessment`；[配置核对](assistant-config-change-core.md) | 站点版本读源、原生配置页和自动 producer；缺基线或不可达不得授权写 |
| T31–32 · B04 | `preflightChange/retainChange/sampleDrain/changeReadiness` → ConfigurationChangePreflight / ConfigurationDrainQueue；执行端只在夹具注册 | 原键 owner 回执、`configuration_change_reads`；本地 `configuration_plans`、`configuration_steps`、独立 Operation 与 `configuration_postchecks` 合同；`config-change-preflight`、`config-change-progress`、`assistant-benchmark-action-authority` | 缺生产 domain/adapter、安装侧同摘要及隔离恢复实证。未知不补偿，失败停后批；补偿须新授权。首次部署或资格失效返 B05/B06 |
| T36–37 · B07/B08 | `cluskit.health` 规则 → HealthMonitor → 人工调查；`cluskit.incident/recheck`、`retainRequalification`、`closeAfterServing` → Incidents / B06 | `health_episodes`、`incident_rechecks`、`incident_qualification`、`serving_owner_receipts`、`incident_commands`；#7 只验观察；`m7-incidents`、`serving-domain` 第 82 行覆盖单节点复检至关单的本地协议；暂停恢复和停止使旧复检失效；previewManualRepair → beginManualRepair → daemon → reportManualRepair；incident_repair_requests、incident_manual_waits、physical_holds、incident_repair_reports、incident_repair_releases | 补真实调度、工单、换件复验和现场复盘；NHC 好转与工单关闭都不是复役 |
| T01–03、T07–10 · P0/P1 | `cluskit.ui/admitAssistant` → Router → 固定消息投影 | `assistant_inputs`、`assistant_intent_decisions`、投递 outbox；#2–4、#11、#32；`assistant-router-store`、`assistant-admission-store`；[历史实机](assistant-runtime-live.md) | 长历史轮换后召回、批中并发、复合决定与超预算同场 |
| T04–06、T27 · P0 | 已审 Source、owner handback → Source / Worker | `source_events`、`source_deliveries`、游标与 ack；#6、#8、#36；`assistant-sources-host`、`source-subscriptions` | 32 已接 `publishAssistantSchedule` → `AssistantSchedules.tick` → `assistant_schedule_versions`、`assistant_schedule_occurrences`，无 WorkMandate 只观察；待关闭重开并发和外部事件全场 |
| T11–17 · P2/B09 | Task 控制与 owner 答复 → Worker、Wait、ActionRuntime | `task_runs`、`run_assignments`、`run_wait_receipts`、`run_dependencies`、原 Operation；#12；`assistant-runtime-store`、`assistant-worker-guard`、`assistant-benchmark-action-authority` | 单槽与父等待见本地增量；跨任务改向、持续负载及现场取消竞态待验 |
| T39–40 · B10 | owner 查看、答复、`rejectRuntimeReport` → 原任务只读返工与新版验收 | `run_results`、`action_owner_receipts`、`task_runs`、`task_acceptances`；`artifact_origins`、`rsi_workspace_requests`、`publications`、`rsi_publication_bindings`、`rsi_acceptance_outputs`；见上方开发线；外发预审三阶段和只读历史见本地增量，不包含外发权限 | 已验旧桥主动下载；本地发布与外发须另授权；补原生原子发布和未知回执查证 |
| T41–42 · P6/B11 | owner 审核 → RSI registry / 最终发送守卫 | 签发版本、manifest 和分片；#24 仅导入惰性草案；`assistant-worker-skills`、`assistant-worker-skills-action`；[Skill](assistant-skills-watchdog.md) | 验收与纠正已产草案；补失败触发、正常/幂等/失败/回滚负例及人工签发 |
| T18–21、T45–46 · P7 | split 启动、owner 核销 → 单 daemon、投影与目录锁 | 代际、原 attempts/charges、投递水位；#6、#11；`assistant-daemon-cognition`、`assistant-runtime-restore`、`assistant-display-host`；[daemon](assistant-daemon-cognition-contract.md) | Linux systemd、现场外部作业在途、另一 writer 持锁期间的恢复边界；未知用量不归零 |
| T44 · P7 | Watchdog CLI → 确定性观察和有界恢复 | `runtime-health.json` 与重启审计；`assistant-watchdog`；[监督](assistant-skills-watchdog.md) | 独立诊断 profile、受支持模型边界、Linux 托管与发行 |
| T47–48 · P7 | 原生离线备份/恢复 → BackupQueue、Store 迁移与恢复守卫 | #17 隔离目录实际非空 v3 归档恢复、代际 1→2 和复核，#30 隔离提示；`serving-authority-migration` 非空 24→25 至 30→31 各段；开发线另有 `assistant-schedule-migration` 非空 31→32、迁移出错回滚；`artifact-origin` 非空 33→34 与旧档保护；`m3-backup`；34→35 追加维修记录与 Hold 的旧档拒绝、同档原代际隔离；35→36 见 `native-discovery-receipt`、隔离反例见上 | 独立介质现场演练、迁移中断、旧实例仍运行、正式回退拒绝与旧 Hold 原代际核销 |
| T49 · 现场未签收 | 新节点发现 → B02–B06 → 验收 → B11 | 需同一物理对象的身份、配置、部署、实测、独立 NHC、服务准入、人工验收和 Skill 签发原件 | 独立现场窗口；单作业退出和台账签署都不是交付全链 |
| T50 · 现场未签收 | 告警 → B07/B08 → B05/B06 → 关单复盘 | 需同一事故的调查、修复或换件、原键退出、重测、稳定业务恢复、关闭与复盘原件 | 单独现场窗口；不从 T49 或单节点协议推导 |

**生产接线核对**：`packages/plugin-cluskit-ops/src/qualification-remote.ts:24,121–147` 已提供 B03 审计、B04 草案、排空和只读就绪 RPC；同插件 `src/index.ts:155–179,212` 注册 serving 与 benchmark，周期消费配置审计和排空采样。工作区 `registerConfigurationDomain` 调用仅见 `tests/assistant-benchmark-action-authority.test.ts:203–204`，不能把内部续接合同标成可生产下发。

**B06 现场门禁**：[12 月 12 日 13:48–13:51 205 只读复核](assistant-serving-gap.md#b06-205-只读复核)已确认 acceptance-35 安装、离线包及目录。保留默认 progressive；full 缺 `clus_tool_schema`。新版凭据未审核，原键可路由但未实调，ops 独立退出证据及同对象、同物理身份的新鲜调度排空（明确 drained）与业务探针合同仍缺，二者必须对齐同一 objectRef/physicalKey。当前 `serving-domain` 的部分成功、原键未知、探针失败、独立补偿、漂移、稳定窗口断档和尾部回执失败均为本地协议。

## 历史增量 · 2026-12-11 22:55

- 共享台账：B03 已审核目录 → owner RPC → 原 outbox → 现有 daemon → 受范围及代际约束的 schema 26 回执。UI 角色零发送，丢 outbox ACK 复用已提交的原回执。B04 原键预演不能获得执行权。实际命令与限制见[配置验收](assistant-config-change-core.md)。
- B02/B05 本地复核：`pnpm exec vitest run tests/g3-discovery.test.ts tests/control-plane-ownership.test.ts tests/benchmark-proposal-binding.test.ts tests/benchmark-domain-engine.test.ts` 退出 0，4 文件 / 25 项，不叠加全量。
- B06 205 现场复核本次在 SSH 握手退出 255；保留以前成功读到的 Schema，不能认领本轮频道、凭据、原键现场结果。[复核记录](assistant-serving-gap.md)。POD2/POD6 零测试和零业务派发。
