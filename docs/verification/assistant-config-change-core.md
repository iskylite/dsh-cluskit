# B03/B04：配置核对与变更草案的本地边界

2026-12-11。配置版本核对和**不可执行的**草案现已接入内部 SQLite 台账，不是新的产品入口或调度器。没有创建运行时队列、设备 Operation、物理预约或现场写入，也没有动锁定 DSH。

- `config-assessment.ts` 固定节点物理身份、配置修订、拓扑修订、每节点应检查项及基线版本。结果分成匹配、差异、未知和无基线。本次只核对受限的六类版本字段，不接收任意配置正文、凭据或 shell。无基线不输出合规；部分节点不可达仍保留完整分母。
- `config-audit.ts` 先校验已审核只读工具、确切 Schema、连接修订和凭据身份，在最终发送点以及回执后重核资产范围和代际。只允许逐节点 `nodes + sync:true`；远端回执须证明精确物理身份；本地配置修订由发送前后守卫绑定，不要求远端自报台账修订。摘要对应脱敏后的结构化回执，不是原始字节哈希。未核验的数据不进入配置事实。它目前是内部调用组件，不是新 RPC。协议夹具实际走 MCP stdio。
- 草案使用核对摘要，只纳入已明确出现差异的节点。保存旧值和期望值、版本与制品摘要、窗口、备份 / 探针引用、单节点 canary 和批次依赖。缺测、变更范围扩大、重复节点、无明确恢复方式均拒绝。引用是待核对的要求，不等于已由真实适配器核验；草案不含可执行参数，也不能作为应用许可。
- Schema 26：`configuration_baselines` 与 `configuration_assessments` 记录 owner 范围内不可变基线版本及回执。相同请求重放保留原评估时间；同键不同请求拒绝。最终范围复查与落盘在同一短事务内，旧拓扑/代际/基线版本或过期回执只作历史，不给当前合规结果。旧库迁移保留原行，不补造证据。
- 下一步：接入经 owner 验证的 UI/daemon 控制面入口，避免将内部账本方法直接暴露给 Worker 或 MCP；B04 再从持久评估装配 ActionAuthority，核真实制品、备份、窗口、排空、独立业务探针，具备原键查证才生成写动作。不要将现有草案接到裸命令、直接写设备或自动补偿。

定向验收：`pnpm exec vitest run tests/config-assessment.test.ts tests/config-audit.test.ts`，2 文件 8 项通过。覆盖基线缺失、缺测、过期、换件、错绑、批次顺序、无权限无发送；再由真实 MCP 定向用例核对审批前零请求、配置漂移阻断、源不可达 / 身份不符维持 unknown、零物理预约。

完整回归：Node 24.22.3 / pnpm 11.28.5 下 `pnpm typecheck && pnpm test` 退出 0，134 文件 / 1,067 项（87.02 秒）；最终契约调整后的两份定向规格另 8/8。锁定 DSH 工作树干净，`git diff --check` 通过。

Schema 26 定向回归：Node 24.22.3，配置核对、真实 MCP stdio 夹具、非空迁移及 schema 完整性共 4 文件 32 项通过。无 POD2/POD6 任务。

Schema 26 全量：`pnpm typecheck && pnpm test` 退出 0，134 文件 / 1,068 项。实际 DSH Web 启动与 schema 校验（`tests/e2e/m1-shell.spec.ts`）1/1；新增子进程在 COMMIT 前退出的定向复验通过。当前证据限本地，不表示控制面入口或现场验收已完成。

### 所有者入口与 split 接线

- `cluskit.configuration` 的 `options / publishBaseline / enqueue / status` 沿用 Harness owner RPC；Worker/MCP 工具列表不暴露这些入口。请求不能指定任意工具、正文、写参数或健康结论；仅可选部署配置 `configurationAudit` 中的固定已审只读 profile（profileId、selection、revision、maxAgeMs）。split 配置进入原控制面角色锁摘要，两端一致。
- 入队将目标范围、来源、现行基线、代际与请求体摘要冻结入现有 `ops_outbox`。UI 角色不消费。原 daemon/embedded Ops 循环每次最多取四条；发送前复核范围与基线，最终复核与回执提交同一事务。回执已提交但队列尚未结清时复用原回执，不重复读取。过期、撤回与漂移状态不能继续作为当前合规证据。
- 仍未交付原生配置页面、自动生产配置核对事件、站点正式只读版本探针和 B04 设备变更。现场不跑 POD2/POD6；未验收任何远端配置写入。

2026-12-11 22:55（UTC+8）续跑：Node 24.22.3 / pnpm 11.28.5 执行 `pnpm typecheck && pnpm test`，退出 0，134 文件 / 1,068 项（75.52 秒）。`pnpm exec playwright test tests/e2e/m1-shell.spec.ts tests/e2e/assistant-node-delivery.spec.ts` 退出 0，3/3（约 1.1 分钟）；包含真正 Chrome/Harness owner RPC、B06 本地协议对端正反场。未调用物理节点。

B04 的 `previewChange` 已接内部 owner RPC；从原键读取当前评估和冻结摘要，拒绝别的 owner、已过期或漂移的依据、相同排空与业务来源引用。仅返回 `executable:false` 的计划、canary/批次、不可逆/独立补偿政策及仍待审核的依赖。该方法不保存设备写命令、不假定制品/备份/排空已经核验。定向 `pnpm typecheck && pnpm exec vitest run tests/config-audit.test.ts tests/config-assessment.test.ts` 退出 0，8/8。

B04 预演与 B03 outbox 丢 ACK 注入合入后的全量复跑：`pnpm typecheck && pnpm test && git diff --check` 退出 0，134 文件 / 1,068 项（71.45 秒）；最后仅校正了 options 的已审核可用性投影，随后配置定向 8/8。原生 Shell 重新构建后 1/1（与前次 3 项含同一场，不累计）。

### B04 已审核制品、备份与来源的只读预检

- `configurationChange` 是可选且默认空的固定部署 profile，纳入 split 两端一致性摘要；RPC `changeProfiles` 仅列安全引用，`preflightChange` 只能选 profile 与当前 owner 原键预演，不接受文件路径、制品内容或任意工具。检查不新建队列、Operation、物理预约，也不运行命令、下载包、发 MCP 或接触节点。
- `config-change-artifacts.ts` 对仓库外已由部署配置固定的制品与备份文件按 FD 流式计算 SHA-256，拒绝链接、非当前属主/可组写文件、大小或读中身份/元数据变化。备份须为独立文件，绑定冻结目标全组、代际与 scope 摘要；校验原件字节不等于恢复演练通过。配置路径和原件字节不从 RPC 返回。
- `ActionAuthority.reviewConfigurationBinding` 审查当前逻辑助手、未撤回的精确 binding head、一个目标、destructive 设备写类别、同一原键查证和独立 verify 能力、已注册的真实适配器；它不签发 permit。保留 `configuration.install` 为 typed continuation 专用，当前 Worker catalog 不暴露它，即使已有通用绑定也不能越过最终发送门禁。
- 排空和业务 probe 复用 B06 两个经审核的只读来源合同，禁止同一 tool 冒充两路，异步核对后重读摘要。这里未采集实时排空或业务健康，未证明备份可恢复，未开放写入。下一关是确实取得同一目标的独立事实，并在现有 ActionRuntime 承诺点校验批次依赖和授权。

最终命令（Node 24.22.3）：`pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts` 退出 0；Vitest 135 文件 1,071 项（84.37 秒），本机真实 DSH Web/Chrome 1/1（5.4 秒），验证 owner 路由存在且空部署 profile 不发起预检。B04 定向覆盖真实 SQLite 及本地文件，观测目录为明确夹具；不代表排空、恢复或设备变更通过。

### B04 原键保存不可执行计划

`retainChange` 只能持 owner 的当前助手会话、部署 profile、原请求键及已显示的精确 `expectedEvidenceDigest`。先查既有回执；丢 ACK 后同键同体返回原件，不触碰文件或重复评估。第一次保存会重新核对预检，随后在原 ActionAuthority 事务复核助手、generation、评估分母/摘要、binding epoch 和两路合同，再写 `action_owner_receipts` 的独立 `configuration_draft_v1` 条目。同键异参拒绝，`changeDraft` 不跨助手读取。旧备份不能抹除已保存草案。此处是历史、不可执行回执，不发行 ActionPermit，不创建 WorkMandate 或物理预约。

定向 `pnpm exec vitest run tests/config-change-preflight.test.ts tests/config-audit.test.ts tests/assistant-benchmark-action-authority.test.ts` 退出 0，3 文件 20 项，覆盖最终事务漂移、同键回执先于文件 I/O、早期备份拒绝和外部发送为零。仍缺实际排空采样、复检、持久已批准的设备续接与逐批推进。

最终保存回归：Node 24.22.3 下 `pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts` 退出 0；135 文件 / 1,073 项（73.44 秒），原生宿主 1/1（5.6 秒）。没有执行现场变更、发布或提交。

### B04 逐对象排空、原退出与后继批次

`config-change-progress.ts` 复用审核后的 B06 scheduler / business probe 读合同，不复用其他 ServingPlan 的历史样本。当前范围、代际、节点物理身份/配置修订、窗口和新鲜度必须匹配；只有明确 `drained && !serving` 才能交给既有 Action 门禁。已存在 Operation 的责任不因超窗消失。完成必须有同 provider/revision/request key/job 的独立退出和其后采集的独立业务探针；未明不换键，失败或缺证据会挡住后继批次。旧代际只显示原键核对/历史，不能授权重派。

此分片是内部候选门禁与只读采样适配，尚无 B04 持久样本 producer 或对接到 `configuration.install` 的最终发送端；后者仍明确拒绝通用派发。定向 `pnpm typecheck && pnpm exec vitest run tests/config-change-progress.test.ts tests/config-change-preflight.test.ts tests/serving-domain.test.ts` 退出 0，3 文件 24 项，包含已有 B06 本地协议回归，不叠加全量。新增 B04 分片使用本地目录与响应替身，不是站点或设备验收。

源退出关联已增加 `readConfigurationOriginalIn`：只接受同一事务由原 ActionAuthority 加载的 B04 original，核装配出的单对象 scope、配置版本、冻结摘要及 binding；必须见原 start 的 wire 时点和同 provider/key/job 的独立 EXITED 回执。真实本地 benchmark Action 不可借作 B04 证据。不可逆走人工；可恢复路径也须使用另一个 Action/Operation/key，未知补偿只核对自己的原键，即使退出仍需验证，不自动开下一动作或释放物理预约。

阶段边界：配置本身发生已授权变更时，不能把新配置修订偷偷当作原快照。后续 typed continuation 必须把「原物理身份/原修订 → 原 Operation 退出 → 可信重新观测的预期新修订」单独串起来，才能复检；当前遇到修订漂移失败闭合，不把处置当已完成。

### Schema 27：持久逐对象排空样本

`sampleDrain` 是显式 owner 只读请求。`configuration-drain:` 使用已有 `ops_outbox` 的独立队列项；嵌入/daemon 的原 Ops 周期消费，UI 层零发送。提交和回执落盘前重查助手、不可变草案和证据摘要、B03 scope、代际、当前窗口、节点配置/物理身份及已审核 scheduler pin。只发送单对象 `nodes + sync:true`；观察事实写入 `configuration_change_reads`，与结清 outbox 同事务。已结请求同键原样返回，不再调用 gateway；同键异参拒绝。旧回执可读，但漂移或过期不再证明当前排空；transport 失败不显示 drained，不阻塞后续样本。该状态不产生 Operation、物理预约、WorkMandate 或写权限。

旧档不得抹除已保存逐对象回执；schema 26 的原件迁移时原行原样保留。此分片只接排空采样；变更后复检的持久 producer、真实备份恢复、审核后的 B04 Action 续接、实际设备变更和现场验收仍未完成。

本地证据：定向 `pnpm typecheck && pnpm exec vitest run tests/config-change-preflight.test.ts tests/config-change-progress.test.ts tests/serving-authority-migration.test.ts tests/m2-store.test.ts` 退出 0，四文件 36 项。实际 Gateway + JSON-RPC stdio 本地对端：UI 零 wire，daemon 精确发送一次 `scheduler_probe {nodes:"192.0.2.9",sync:true}`，SQLite 一条有效观察，同键重放不再调用；测试地址为文档测试网段，不是现场节点。另测了换件/过窗后历史回执失效、网络失败不占住队列、非空 26→27 保留原草案和伪造 scope 被触发器拒绝。

最终复跑（Node 24.22.3 / pnpm 11.28.5）：`pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts` 退出 0，全量 136 文件 / 1,081 项（72.25 秒），原生 DSH/Chrome 1/1（4.9 秒）。没有提交、推送或运行 POD2/POD6。

### Schema 28：变更后复检证据合同

`config-change-postcheck.ts` 仅在受信任 B04 续接内复用。必须从原 ActionAuthority 取得同一单节点真实 Operation、已审核 binding、原 provider/revision/key/job 和独立 EXITED 回执；当前配置修订必须是明确授权、同物理对象、原退出之后由可信续接提交的新修订，并与原制品摘要相同。随后独立重读逐项期望版本，再用分离的业务来源采样。两路都核时点、身份、来源摘要和前后 fence。任一证据未知、失败或晚到，都不解除占用或放后继。不将“运行返回成功”当作验证。

`recordConfigurationPostcheck` 仅提供内部入库点；当前未开放 UI/MCP 或自动设备触发。SQLite 自身还核验真实 `configuration.install` 原 Operation / frozen preview / 单成员旧身份与原退出回执；缺失或别的领域不能写入。旧凭据只留历史，旧档不能抹除新验证原件。现场受审变更 adapter、授权新修订的真实生产者和 B04 完整执行港仍待落地，不能将本地合同/夹具当成可派发或已验证现场。

下一阶段的派发边界：现有 ActionPlan SQLite 约束只允许普通 Wait、benchmark 和 serving 三种互斥续接。B04 不复用一个假的 benchmark/serving 外键。新增 typed configuration 续接前，`configuration.install` 的通用派发保持拒绝。现场 `install` 元数据仅证明工具输入，不能把本地文件 SHA 等同于远端实际制品、不能把 `task_status` 的名字等同于真实原键退出查证。正式绑定须先建立「已审制品 → 安装侧实际读取的同一摘要」和已演练恢复，再由现有 ActionRuntime 在承诺前同时核排空、双确认、当前代际/占用与批次；不另开第二个执行器。

Schema 28 最终：锁定 Node 24.22.3 下 `pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts` 退出 0，136 文件 / 1,083 单测（106.28 秒），真实 DSH/Chrome 1/1（6.7 秒）；SQL 增加原制品摘要限制后相关四文件定向 38/38，未把早期六文件 54 项和最后全量相加。

### Schema 29：配置变更独立的 typed Action 续接

`configuration_plans` 和逐成员步骤采用独立外键；普通 Wait、benchmark、serving、configuration 四个入口互斥。配置命令只接受明确 typed owner issuer，固定审核绑定、单成员、当前 CAS；不得混入同任务其他命令的提案。两次确认、一次性 permit、启动后原键查证都使用已有 ActionAuthority/ActionRuntime。排空事实失效时提交零派发；前序 Operation 即使真实退出，缺同代际独立 postcheck 仍不开始后继，也不能按通用释放路径解占用。

本地夹具使用真实 SQLite/ActionRuntime：首次发送回执丢失后只有一个原 Operation，后续只核原 provider/key/job；没有造 benchmark、serving 记录或 Worker。无现场 remote install binding/制品同摘要/恢复演练，因此真实部署尚不可下发，下一步接受审事实与 owner 领域 producer。非空 28→29 保留旧 ActionPlan rowid/证据。

锁定 Node 24.22.3 下全量构建、TypeScript、Vitest 136 文件 1,085/1,085（78.29 秒）、diff-check 和实际 DSH/Chrome Shell 1/1（5.3 秒）均退出 0。最新 ActionRuntime fixture 分片定向 43/43（8.68 秒），不与全量叠加。

### B04 当前排空事实门禁

原生运行时接线前增加了事务内的最新排空断言：按冻结草案、物理对象、配置修订、代际和审核来源读取持久观察。同时间冲突、后续恢复服务、未提交、过窗或过期都不能再使用原排空回执；UI 保留旧回执但标为非当前。该内部接口不新增 RPC、Operation 或物理预约。实际安装侧制品同摘要、备份恢复演练、允许的配置修订迁移以及现场绑定仍缺；不开放设备下发。

### B04 安装证据与恢复证据的本地合同

`config-change-install-proof.ts` 使用审核后的事务读取器：安装侧须证明实际读取指定制品摘要、经过审核的 binding 和同一物理对象/修订，并绑定待复核的逐项预期软件版本；恢复侧须来自不同的来源/凭据，使用经过审核的隔离目标复原原备份，并核对受影响字段的旧值。仅存在备份文件、来源凭据变更、过期、错机器或把计划目标当作隔离演练目标都不算恢复实证。该函数不授权设备写入、不新增 RPC，现场暂无受审证据读取器。三文件定向 29/29；包括错摘要、错对象、替代字段、过期、凭据轮换和零设备 Operation，均为本地测试，不是实际恢复演练。

最终发送守卫同时校验冻结草案的预演/制品摘要和安装证明字段：即使完成双确认，错制品也不进入 ready 列表。原 Operation 退出后的版本读源目录必须与发送前冻结的来源一致；本地 Ledger 修订按下节规则另行证明，不能由安装端自报。

本分片最终：锁定 Node 24.22.3 运行 `pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts`，退出 0，Vitest 136 文件 1,087/1,087（77.17 秒），实际 DSH/Chrome 1/1（5.1 秒）；最终定向 36/36，不与全量叠加。Ledger 的配置修订是本地失效记录的派生摘要，不是远端软件版本；下一步须建立由原退出证据约束的本地修订提交，现场仍未放行。

### B04 受控本地 Ledger 配置修订

冻结的安装证明现在使用逐项**预期软件版本摘要**，不是远端预测本地 revision。最终发送再次从保留草案核逐项版本摘要。真正的 Ledger revision 由本地失效记录计算：同一 typed Operation 已从原 provider/key/job 得到独立 EXITED、确属该草案和单成员、同代际和拓扑/身份别名、原物理预约仍在，才可以在原事务提交一条唯一失效记录。该记录沿用 Ledger 交付失效规则，仅使旧资格待复核，不能解锁或上架；原键重放不会重复写。新出现的其他变更会阻断续接。复检从本地事实重新计算，不再接受调用方传入新修订。恢复检查保护配置计划绑定的失效原件。

最终在锁定 Node 24.22.3：`pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts` 退出 0，136 文件 / 1,088 项全通过（97.41 秒），真实 DSH/Chrome 1/1（6.1 秒），上游工作树干净。37 条定向包括真实本地 ActionRuntime + 本地对端的原键无重发、恢复旧档拒绝和代际/身份/漂移核对，不与全量相加。仍未注册现场 provider，未执行硬件变更或释放预约。

### B04 · T31–32：保留草案的当前状态与排空证据失效

原来已保留的草案在制品或备份摘要变更、助手重新绑定后，仍可能沿用旧的排空观测。现在首次预演和保留草案共用部署 profile 检查；排空请求入队、daemon 取出、调用前及落库、消费已有证据时重新核对制品、备份、回退约束和当前绑定。重新绑定后，原键仍能读取历史草案，但不能以旧审核继续准入。持有人明确重审同一份配置后才产生新绑定版本，重放该次重审不会反复升级。

只读入口为 owner Typert 的 `cluskit.configuration/changeReadiness`，只接受 `sessionId`、`draftKey`、`objectRef`、`expectedEvidenceDigest`。在同一 SQLite 读事务中核对原草案、预演和证据摘要，返回时间窗、排空状态（缺失、过期、未经当前门禁核准、当前有效）和**本进程**的配置执行域注册状态。旧预演的 activeConsumer 不是配置执行域，更不能证明另一进程在线。该查询不刷新远端、不读文件、不写库；安装、隔离恢复和授权均标注未评估，始终 `executable:false`。生产执行域仍未注册，不等于设备写入、真实安装/恢复或 T49 现场验收。

本轮在隔离副本使用 Node 24.22.3；新增用例先复现 4 个失败（上述三个漂移及缺失 Typert 入口）。`node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` 退出 0；`node node_modules/vitest/vitest.mjs run tests/config*.test.ts tests/assistant-{benchmark-,}action-authority.test.ts` 退出 0，8 文件 113/113，10.29 秒。另在隔离副本执行四个依赖插件的 TypeScript build，退出 0；编译产物通过实际 Typert 网关解析到新方法，空请求在读取前拒绝。测试使用本地 SQLite 和本地来源，不是现场节点。
