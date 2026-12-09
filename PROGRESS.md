# 实施进度

状态以真实门禁为准；测试未运行不计为通过。

| 里程碑 | 状态 | 单测 / 浏览器 E2E（当期全量） | 提交 / 实测证据 |
|---|---|---|---|
| M1 | verified | 5 / 1 | `082d04d25ecf2e13eac1387f2eced22437765e62` |
| M2 | verified | 27 / 1 | `469b1ffaa4bd6aa26df715207fba5a8ad984834a`；见下方实测 |
| M3 | verified | 47 / 1 | `dc39b2fe596d93e20839ba80a5b05d31d6e2d8c2`；见下方实测 |
| M4 | verified | 86 / 1 | `4ad2dfcc0ce2a97c2003816d5ffa1e91ee8eb7b9`；见下方实测 |
| M5 | verified | 125 / 1 | `cbd113c251525c6ad871c9835ea514c792a80688`；见下方实测 |
| M6 | verified | 188 / 1 | `5bc39998b5bfcd8212e2dc724313f11c3ad902f3`；见下方实测 |
| M7 | verified | 249 / 1 | `1d8b8c41d15bb46cf15b80657a7e2194fa299fd6`；见下方实测 |
| M8 | verified | 345 / 1 | `6e4d4b053b1691fc515ea2716391cff8ac8052b2`；见下方 G6 实跑 |
| M9 | verified | 356 / 4 | `d54d29ca1bd765555a0825b9e87bda395542c795`；见下方真实 Chrome 及宿主回归 |
| M10 | verified | 381 / 6 | `0446f7b1ad7fbaa2d6d15c47048f177f1e879266`；48 个文件 381/381；实际 Chrome 6/6；提交定位及 G5 证据见下 |
| M11 | verified | 399 / 13 | `a63340d96a64f55bb4914bb55c04a8abe1dacb6d`；全仓 399/399；真实 Chrome 13/13；提交定位及 G7 设置证据见下 |
| M12 | verified | 412 / 16 | `d7121d48cce77f1cd313f190b9e9142f158141a3`；当前范围：macOS App；Linux/systemd/TLS 完整系统验收、Linux 版本发行由用户明确延期，不判通过。 |

### M1 实测证据

- 宿主：`dsh-v0.2.3-alpha.4`，Git `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`，npm CLI `0.2.3-alpha.4`；Node `24.22.3`、pnpm `11.28.5`。未使用系统已装的旧版 CLI。
- `pnpm typecheck`：退出 0。`pnpm test`：5 passed / 0 failed / 0 skipped。覆盖锁定 Web 层及全部四个 preset、漂移拒绝、非本项目 Profile 保护、Desktop 私有宿主与 CLI 真实配置合成。受控 MCP 行仅一个，原生宽松管理器未注册；M4 前不启用受控行。
- `CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line`：1 passed / 0 failed / 0 skipped。实际执行 `dsh --profile cluskit-web --host 127.0.0.1 --port 3080 --no-open`；在 1280×820 的 Chromium 页面交换登录令牌获得 303 和认证 cookie，点击官方首启提示“Continue”，点击“New session”，验证真实可编辑 composer。初跑没有处理预览提示，点击被遮罩阻拦，修订测试按真实交互通过，未禁用或绕过提示。
- IMPL-02 §1 已纠正 Cordis Patch 的 `name` 仅为旧名匹配条件。Web/桌面共用构建期派生层，不修改锁定的宿主，M1 不代表 Electron 已实跑或 G1–G7 已完成。
- 本提交自身无法包含自身 SHA（写入会改变 SHA）：

  `git log -1 --format=%H --fixed-strings --grep="feat(bundle): verify M1 native Clusclaw profiles"`


### M2 实测证据

- Node 24.22.3 原生 `DatabaseSync`，实例独占锁、WAL、5 秒忙等待、`BEGIN IMMEDIATE`、同步事务回滚、回调离开后 SQL 句柄失效。DDL 与 IMPL-01 逐字比对，含 M2 明确增加的 3 张宿主回合绑定/收据映射表；消息原文、工具产出与模型用量仍以原宿主 JSONL 为准。仅匹配准确任务和控制修订，绝不按会话“取最新事项”。
- `pnpm typecheck` 退出 0；`pnpm test`：3 个文件、27 passed / 0 failed / 0 skipped。非法、迁移专用和 NULL 原因码在 INSERT / OR IGNORE / OR REPLACE 及 UPDATE 路径均拒绝；同一事务先改其他表随后触发 ABORT，重开文件确认此前修改未落地；独立 SQLite 写连接争锁得到原始 SQLITE_BUSY，回调 0 次，释放后可继续写。
- G1 重启测试：真实锁定宿主 AgentLoop + 文件 JSONL、隔离离线测试模型适配器；在首轮真实 model request 内对进程发 SIGKILL，重启插件和宿主，以原 `turn/end(interrupted)` 对账；请求计数 1 → 重启后 0，原物理锁和不相关任务无变化。暂停后补充仅排队，迟到正常收尾/错误回执保留事实但不改控制头；无效所有者、迁移漂移、缺密钥、损坏目录均在消费者启动前阻断。
- `CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line`：1 passed / 0 failed / 0 skipped，1280×820 真实 Profile 登录及创建会话；额外断言运行实例的 `ops.db` 已迁移到 v1。首轮回归发现宿主预览公告后可能还有「Get started / Could not sign in」账号设置弹窗；按原生 Close 操作后通过，未改产品设置，未验证云端模型登录。
- `git diff --check` 退出 0，锁定宿主无改动。M2 自身 SHA 由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-store): complete M2 SQLite store and task control gates"` 读取，下一里程碑记录精确值。

### M3 实测证据

- `pnpm typecheck` 退出 0；`pnpm test` 47 passed / 0 failed / 0 skipped（4 文件，M3 G6 离线备份专项 20 项）；`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line` 1 passed / 0 failed / 0 skipped。所有数据均为临时实例。
- 实际 `dsh cluskit backup` 与 `restore` 子进程分别返回 0。快照在独占锁内、SQL 事务外 `VACUUM INTO`，剔除精确凭据列、撤销授权后二次压实；拒绝未结发布、归档增删/字节漂移、软硬链、同哈希换 inode、伪造匹配哈希但缺少触发器的数据库。宿主原生历史附件与用户会话原样保留。
- 恢复原请求键可查，新请求键不可查；其他占用/Wait 不释放、任务中断、计划暂停，目标有包外存活证据拒绝覆盖；旧代际或空说明不能解隔离，放行有持久记录。真实 `SIGKILL` 打断跨目录切换后，普通启动被拒，离线重试从日志回滚并完成恢复，保留实例密钥，清理本次恢复暂存。未运行生产集群、未改锁定宿主。
- 第一轮专项揭示空库获取所有者锁可产生 `owner.sqlite-journal`，导致误判孤儿数据。空锁数据库使用内存 rollback journal 保留同一 OS 独占锁，不改业务库 WAL 策略；并发第二所有者与异常退出均实测。M3 专项并非全部 G6（交付、RSI 在后续阶段）；本提交哈希由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-store): seal M3 offline backups and quarantine restores"` 获取。

### M4 实测证据

- 仅启用受控管理器，不挂默认 DSH MCP 客户端；离线预检和保存不发网络/不启动子进程。真正握手、同步目录、编译 Schema 后，工具仍未授权。按连接修订、工具完整定义摘要和授权代次检查；普通会话默认零工具，连接或 Schema 漂移立即撤权。只读未显式声明、声明破坏性、业务专用名和通用转发器都拒绝模型直调。
- Node 24.22.3，`pnpm typecheck` 退出 0；`pnpm test --reporter=dot`：8 文件，86 passed / 0 failed / 0 skipped。其中新增 39 项：真实 stdio 网关 15，四种传输 11，v1/v2 存储迁移与旧包恢复 10，真实宿主工具作用域与 Typert 3。
- 本机临时 MCP 服务实跑 stdio、独立验证跳板和目标的 SSH、Streamable HTTP 及旧 HTTP SSE；校验错误指纹、带端口的 hashed known_hosts、撤销密钥、代理认证、HTTP 跨源凭据保护。真实子进程已复现并修复环境值轮换可能泄露旧值：连接池按实际凭据快照刷新，预览、SQLite 和磁盘归档逐一断言无明文。超长输出区分 16 KiB / 1 MiB；12 秒未应答保留发送前写入的同一调用号、标记不确定，重连不重发；明确 JSON-RPC 错误不误报为无回执。
- 锁定宿主的 AgentLoop、Typert 调用身份与实际工具表：普通会话（含 PTC 内层）和根作用域起始零 MCP，授权后仅对应会话可见，忙会话拒绝扩大权限，撤权后即使手持旧定义也不能执行；非 owner 不能管理连接。宿主接口差异已同步 IMPL-02。
- `CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line`：1 passed / 0 failed / 0 skipped；真实 `dsh --profile cluskit-web` 登录、新建普通会话、原生 composer 与 v2 库。未连接生产节点，未验证 M5/M6 的派发或 M11 设置界面。锁定宿主无改动。M4 自身 SHA 可由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-mcp): enforce M4 scoped tool authorization and verified transports"` 读取，下一里程碑登记。

### M5 实测证据

- G3 专项 39 项：发现租约/现代 MCP 8、身份准入 12、D-17 生命周期 5、拓扑趋势 10、真实宿主 RPC 1、存储迁移及恢复 3。IMPL-01 的 SQLite CHECK 与 SPEC-03 流程图只定义八态，原 SPEC-07 §3 所称的第九态为「借出」，已按明确禁借还要求删除遗留定义；不以未知健康、覆盖率或虚构状态凑数。此处验证 M5 边界，不代表 M7 的 accept/activate 或 M10 的界面验收。
- 固化 D-09 原提供方、连接修订、范围、时点与原键；丢失应答只读查原键、随后按原作业号翻页，NOT_FOUND/INCOMPLETE 不重派；恢复隔离期间不自动纳管。TCP/stdio 传输沿用 M4 安全门禁。实测原始发现页部分成功仍保留可信证据、缺证据覆盖为空、待发计划被新修订替换时零派发并释放该次未发送扫描（不操作物理锁）。原生 Cluskit2-MCP `e60dab7` 本机非 root 实际协商 MCP 2026-07-28，目录 18、原键查询 NOT_FOUND；不提权，此身份没有 discover。真实 scan 业务位于隔离的本地协议夹具，**没有连接生产集群**。
- 身份合并只接收可信整机 SN、双侧证实的系统 UUID 或永久物理以太网 MAC；不猜测同 IP/名称，不混用 Manager 身份。独立 MAC 只允许有说明的逐项人工登记为本地 ID。全批次确认含 34 个合格项、重复请求与确认前新冲突分别核验。D-17 在单次事务检查全部显式叶节点、加速卡、别名和祖先占用；任一冲突零迁移，账本动作不起基准。未受理的绕过交付请求一律拒绝。UTC 24h/7d/30d 数据不把未知当健康/在役，拓扑编辑含预览摘要和提交时占用再核。
- 锁定 Node 24.22.3：`pnpm typecheck` 退出 0；`pnpm test --reporter=dot` 14 文件、125 passed / 0 failed / 0 skipped（16.75 秒）；`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line` 1280×820，1 passed / 0 failed / 0 skipped（8.2 秒）；`git diff --check` 退出 0，锁定 DSH 无改动。Commit 以 `git log -1 --format=%H --fixed-strings --grep="feat(ledger): verify M5 discovery, identity, lifecycle and topology"` 复核；下一里程碑回填精确 SHA。

### M6 实测证据

- Node 24.22.3：`pnpm typecheck` 和 `pnpm exec tsc --build --force --stopBuildOnErrors packages/plugin-cluskit-ops/tsconfig.json` 退出 0。`pnpm test --reporter=json` 全量 20 文件，188 passed / 0 failed / 0 skipped。M6 63 项：宿主权限 2、跨进程原生协议 1、SQLite 占用和迁移 22、Operation/Wait 与崩溃恢复 14、传输与可信安装 10、预检与目标 14。真实 `dsh --profile cluskit-web`、1280×820、原生会话与 SQLite v4：`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line` 1 passed / 0 failed / 0 skipped（5.0s）。`git diff --check` 为 0，锁定宿主无改动。
- 新任务先在一个短同步事务内冻结提供方、原键、请求、Wait 和全部物理目标；握手后再次核对管理地址、身份、资源和整组占用。地址变换、叶子冲突、卡缺失、规模不符或用户暂停均不发。原生 `bench_run(sync:false)` 返回的是 `task_id`；按原键查询时只传 `tool:bench_run` 与原 `idempotency_key`，不混传会绕开原键的作业号。两个独立进程 SIGKILL 窗口分别覆盖发送前、对端受理后丢应答：恢复零重发，NOT_FOUND 也不能证明任务未运行。
- 只有同一原作业的终态、EXITED、明显肯定的 `remote_exit_verified`、有效原生退出代标记及匹配的 Wait/锁才能一起结案解锁；普通完成、取消回执、超时、迟到旧 Wait 均不能。真实备份→恢复之后自动流程不接管旧锁；只有人工解除隔离、明确授权当前恢复代，再用原提供方/键独立查出有效新证据，才可对账释放旧作业的精确占用。本阶段的步骤完成只表示进程退出，不构成测试成绩、验收覆盖或资产激活，均须由 M7 验证。
- 对照本机 Cluskit2-MCP 源码修正 IMPL-01 的迁移、IMPL-02 的真实 Typert 接线及 SPEC-04 的原生字段/退出条件；没有带密封退出的 TREE/MPI 结果不伪造证明。实际纯 Go 编译了本机参考版本，Mac 非 root 运行 `clusbench mcp` 明确拒绝启动，未提权、未连生产。正向长任务链路使用真实 SQLite、stdio 子进程与协议夹具；HTTP 是本地测试端点，不把这些记录当作现场基准或生产 HTTP 服务验收。提交可由 `git log -1 --format=%H --fixed-strings --grep="feat(cluskit-ops): verify M6 original-key recovery and physical hold gates"` 查询。


### M7 实测证据

- Node 24.22.3；`pnpm typecheck` 与 `pnpm exec tsc --build --force --stopBuildOnErrors packages/plugin-cluskit-ops/tsconfig.json` 均退出 0。`pnpm test --reporter=json` 全仓 27 个文件 **249 passed / 0 failed / 0 skipped**，其中 M7 新增 61 项（方案/预演 9、原件/双分母/历史对比 11、独立 NHC/交付 21、故障 15、跨流程 3、真实 Typert 1、实际迁移 1）。`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line` 实跑本地 Web 宿主、1280×820、真实普通会话与原生输入栏、SQLite v5，**1 passed / 0 failed / 0 skipped**（5.6 秒）。这不是 M9–M12 的新增 UI 验收。`git diff --check` 退出 0；锁定宿主、原 Cluskit、Cluskit2-MCP 均未修改，未访问生产集群或提权。
- G4 跟踪：默认 A→B→A 使受理前卡失效，不使已受理的修订预演失效；正式应用才修改未派发测项，不改原基线、原作业、在途占用或已承诺项。后续依赖必须有可归因的合格成绩；即便已收到退出证明，如果缺查证原件，子项不会被发送。另实测在最终发送前一刻证据到期，确认没有向服务发送子项，并保留已承诺占用，只按原键查证。
- 真实文件 SQLite + 两个独立子进程 MCP 测试服务：两台节点从发现/纳管及整组 D-17 阻断进入调试；原键找回作业、取得第二页和逐项原件；即使单机全过，缺组测或跳过不能替代。完成验收后登记换件，即时降级并拒绝上线；新身份观测、独立复检及人工签收后仍须重新调试、重新验收。原生 NHC 未知、缺项、无覆盖及复检期间变更均不可上线。重新验收再独立复检健康，才将整个 POD 与成员推进在役。不把模拟的外部固件/作业数据当作现场执行记录。
- 原件：核对实际 Cluskit2-MCP 源码的原键、任务编号、结果代际、RawLogStore 分段、校验和、测项/轮次及有向组。拒绝用命令行汇总、整个回包或用户提供的路径/哈希代替原件；不把潜在的 HTTP/DCU/RCCL 原件能力算作已验证。owner 历史成绩比较先核实双方原件、口径及单位，不可比只并列。DSH 源码核实后将同一插件的三个 RPC 命名空间合并到**一个** package/face contribution，保留三个独立远程服务；实际 owner 成功、非 owner 拒绝、普通模型没有运维工具。实现契约与 v5 全量 DDL 同步见 IMPL-01/02、SPEC-04。
- M7 精确提交由 `git log -1 --format=%H --fixed-strings --grep="feat(cluskit-ops): verify M7 benchmark evidence and POD delivery gates"` 查询，下一里程碑回填。

### M8 实测证据

- 本地 Node 24：`pnpm typecheck`、`pnpm exec tsc --build --force --stopBuildOnErrors packages/plugin-rsi-eval/tsconfig.json` 全部退出 0。`pnpm test --reporter=json`：39 个文件，**345 passed / 0 failed / 0 skipped**；其中 M8 专项 12 个文件 **96/96**。Vitest 同时最多 4 个进程以减轻多个独立 SQLite/native host 对同一磁盘的争用；保留原有 5 秒测试时限和所有断言。`pnpm test:e2e --reporter=line`：本地 Chrome、1280×820，原生 Web shell **1/1**，7.8 秒；此数不是后续运维 UI 的验收。
- G6：正式 v5→v6 的迁移没有将旧选材冒充真实请求。真实 DSH AgentLoop 完整执行、重试、准备期间任务或路由或选择变化、取消、嵌套 fork 压缩、SIGKILL 后同库重开均实跑；同一授权被撤销再授予也不能发送旧 MCP 结果。512 KiB、材料/消息来源、保留工具对与 90% token 窗口双重门禁。锁定原生 DeepSeek Messages 适配器访问**本机 HTTP 接收器**，核对实际序列化摘要/字节及失败 0 POST；完整 cluskit-web 200 个装配项证实两条官方路线均可启用。非可证明的运维路线禁止外发；不把本地证据说成收费线上模型调用。
- 同一 session 的宿主工作目录、材料快照/分片、24h 预览、拒绝/确认及验收复核：实际 SQLite + 本地 FS + owner/非 owner Typert。外部覆盖、对掉目录/软链、工作目录变化、原件丢失及文件内容变化均有负例；丢回执只核原 inode 和摘要。记忆真实来源只披露原始同会话 180 个 Unicode 字符；M7 换件和解析版本变化使相应记忆和 Skill 退出召回，历史快照不改写。
- 四形态手工导入、ZIP/文件边界、批次幂等、脏预检、只读预览 20 项皆通过；不同盲测臂由同一锁定模型独立调用、holdout 与答案隔离、人工核签、防旧审批和灾后复原。**未执行 Skill 附件**；未接现场集群、未发送商业模型请求，也未改锁定宿主。
- 原子提交由 `git log -1 --format=%H --fixed-strings --grep="feat(rsi-eval): verify M8 model admission and reviewed knowledge lifecycle"` 得到。宿主 Slot、模型最后发送边界与工作区接线差异已同步 IMPL 01/02。

### M9 实测证据

- 最终同一代码快照在 Mac 串行实跑；`pnpm typecheck`、`pnpm exec tsc --build --force --stopBuildOnErrors packages/plugin-ops-ui/tsconfig.json`、`pnpm test --reporter=json` 退出 0：42 个测试文件，**356 passed / 0 failed / 0 skipped**（其中 M9 新增：浏览器装配 2、状态和连接隔离 4、宿主策略/材料/真实写锁 5）。`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line,html` **4 passed / 0 failed / 0 skipped，49.9 秒**：M1 shell 和 M9 三个真实 Chrome 场景，1280×820。启动与桌面端分发仍按后续里程碑另验。保留 5 秒 DOM 断言，实际点击后还要求原生 owner RPC 接受、策略按钮完整在视窗内。锁定宿主状态干净；`git diff --cached --check` 退出 0。

- 个人助手打开的是持久化的原生 DSH 会话，而非另建工作台。新建、重复点击、宿主重启均只使用同一个助手 ID；绑定真实原生工作区后才打开，避免空会话只显示无法输入的工作区提示。原生重连期间只重试有明确网络性质的错误；离开入口即取消，已取得助手 ID 时不因工作区投影延迟再次创建。已有时间线始终只读获取：即使另一个原生写者持有 JSONL 写锁也能打开历史；不抢锁、不删锁，不改变真正发送消息的原生限制。助手默认固定在原生导航；锁定宿主允许用户将自定义入口收进「更多」，未侵入宿主强制禁止取消固定。
- 助手 Todo/摘要/模型选择器/恢复提醒和两级任务→外部作业/子智能体活动均按实际会话挂载、卸载。空白会话与已有对话使用宿主实际提供的不同挂载点，原生可编辑输入框不替换；模型名再长也不能把「配置策略」推到屏幕外。这里只统计**有验收证据**的任务。真实受控操作核对：暂停目标任务、向它提交补充要求与工作区材料，核对持久化材料快照 SHA、队列目标和无兄弟任务串写。未授权/跨会话及恢复隔离写入均有拒绝用例。
- 真实 Chrome 中切换模型策略不会截断在途流；下一回合选用新策略。使用锁定原生 DeepSeek Messages 适配器与本机隔离的 HTTP/SSE 接收器，核对线上格式的实际请求体摘要、字节、输出预算及工具名单。助手流有显式授权的只读 MCP；普通原生会话真实发出请求、正常收流，所有同轮普通请求均无运维上下文和 MCP；没有把回环接收器说成公网模型或真实集群。仅助手恢复隔离，普通输入框仍可正常使用。
- 浏览器截图及 HTML 报告随测试生成在 `test-results/m9-*/`、`playwright-report/index.html`，含助手任务展开、两级面板、在途策略/下一回合、普通会话与隔离状态。未把测试登录令牌、临时数据库或构建产物提交到 Git。后续 M10/M11 的右栏及设置页不计入 M9 已验证范围。
- 精确提交由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-ui): verify M9 native assistant timeline and scoped task controls"` 获取，下一里程碑回填。

### M10 实测证据

- 六类原生卡片按服务端确定的事项签发。普通 Markdown 不能取得写权限；受控通道会复核所有者、助手、任务归属、原消息、恢复代数及当前预演。打开卡片无需模型重算；重复提交不扩大选择，超期、越界、握手目录漂移、文件被外部修改或资产验收依据变化时均不执行原操作。原生卡片入口、真实 SQLite、隔离工作区和本机 MCP 分开验；没有把以上本地结果算成在线集群验证。
- 事项详情、资产拓扑、图表、方案修订挂在原生 DockKit。现有会话草稿及其焦点不被替换；大任务的计算输出静默不等于控制面失联，只有匹配原请求键与作业的运行回执才显示「远端运行中」。离开或切换事项立即中止显示查询，而不取消作业或重复下发。G5 Chrome 在 1280×820 实查四个详情子页、38px 顶栏、三个 28×28 按钮与 15×15 图标；旧卡没有产生新执行，普通会话即使模型回复含保留卡片语法也没有运维卡、轮询或 MCP 工具。
- 原生图表从已绑定来源读取测量值：明确区分实测零、缺测、保留断线；只导出当前可见系列；DCU STREAM 五项逐项显示，HSL 保留有向非对称矩阵。SQLite v7 附加不可变的测量快照和有界的原键在线采样凭据；只有有效的原始证据才进既有验收流程，绘图数据不替代通过凭据。测试数据库和回环 MCP 均隔离，没有连接现场模型或节点。
- 回归找到并修复两个跨组件问题：热加载时必须由插件自己持有六个原生卡片正文的注销函数，否则整个插件会因重复注册退出；右栏暂停事项后也必须同步 Composer 中的控制版本，否则下一次真实续办会被存储并发守卫拒绝。没有通过删除断言、放宽超时或关闭守卫来消除失败。

- 最终本机 Node 24.22.3 / pnpm 11.28.5：`pnpm typecheck`、`pnpm exec tsc --build --force --stopBuildOnErrors packages/plugin-ops-ui/tsconfig.json` 均退出 0。`pnpm test --maxWorkers=1 --reporter=json` 实测 **48 个文件，381 passed / 0 failed / 0 skipped / 0 todo**；其中 M10 卡片领域 4、重载 1、原生卡片 3、图表 7、右栏数据 5、轮询 5，共 25 项。源码产物重建后，`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line,html` **6 passed / 0 failed / 0 skipped，1.0 分钟**，含 M1、M9 及两项新 G5。七张 M10 浏览器截图在 `test-results/m10-native-*/`，全套报告 `playwright-report/index.html`。这些本地生成物未入 Git。
- 锁定宿主仍为 `dsh-v0.2.3-alpha.4`，工作树干净。当前里程碑提交由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-ui): verify M10 scoped action cards charts and native task dock"` 获取，下一里程碑回填，避免编造自引用 SHA。

### M11 实测证据

- Node 24.22.3、pnpm 11.28.5；`pnpm typecheck`、`pnpm exec tsc --build --force --stopBuildOnErrors packages/plugin-ops-ui/tsconfig.json` 退出 0。`pnpm test --maxWorkers=1 --reporter=json`：53 文件，399 passed / 0 failed / 0 skipped / 0 todo。`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line,html` 在 1280×820 串行实跑 13 passed / 0 failed / 0 skipped（1.9 分钟），覆盖 M1/M9/M10 和 M11 的 7 个真实浏览器场景。截图在 `test-results/m11-*/`，完整报告在 `playwright-report/index.html`。未提交测试令牌、数据库或本地截图。
- 唯一原生设置入口，四个子页；从助手摘要直达模型页，键盘选择与 Escape/Tab 焦点符合原生弹窗，普通会话不会响应运维专用跳转。MCP 开启、本机 Stdio/双跳 SSH/HTTP-SSE 预检与登记分开；坏 URL 和独立坏目标/跳板指纹拒绝，登记不启动进程。隔离 stdio 上验证握手不会同步目录，显式同步才出现原工具。两窗冲突保留草稿；人工授予助手的一项只读工具实际调用一次、输出脱敏，普通会话默认仍为零。来源明确、三摘要复核、范围和 Cron/时区确认后的发现计划默认停用；只保存不会扫描。
- 模型页使用宿主模型池和真实最后发送门禁。用户主动试答才向本机隔离 HTTP 发出一条固定短句，零工具、无会话、无集群数据；两窗配置竞争失效时留下草稿，不改在途模型，验证下一实际回合才采纳新策略。此处未使用真实 Magpie、不声称模型功能现场通过。
- Skill 文件、单目录、ZIP、两层批量目录均从真实文件选择控件验证到业务库；加密 ZIP 拒绝，变更作用域须重新预检。四份草稿全部惰性、零绑定，原文/脚本只读、恶意标记没有出网或执行。注入真实的换件变更使已存版本出现待复审提示。
- 一次性离线维护由本人显式安排。真实浏览器验证：宿主活跃时不会复制或替换文件，主动停止后专用工作进程才持 M3 原排他锁完成导出 v3，重开页面看到真实摘要；再次安排恢复后核对原工作区字节和第 2 代隔离。错误代际不放行，经本人双项复核并填写说明后解除隔离，原外部作业、Wait 与物理占用保持不变。待办可取消、过期失效、实例/清单变化拒绝；不能证明后台进程能在停机时存活的平台明确回退到真实维护 CLI，不自动停服务。固定宿主无修改。
- 处理了实际验收发现的问题：顶层 eager AbortController 导致极简宿主模块加载失败，改为挂载时才获取；嵌套对话框曾把 Escape 传给父设置窗口，已按顶层焦点修复。没有修改原测试条件来消除这些失败。
- 完整 SHA 由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-ui): verify M11 native settings and guarded maintenance"` 获取，下一里程碑回填。M12（包括双端打包和现场验证）不计入本次通过。


### M12 发行验收范围与独立证据

- **2026-12-08（UTC+8）范围调整**：按用户最新要求先签收 Mac App **DeepSeek OpeHarness**。Linux 应用发行、Web 服务形式的 systemd/TLS/断线重连实测暂缓；不是通过。保留单元/反代模板与既有独立环境验证；已停止本轮专用 Linux 容器及构建，不改 2222、既有 Docker 工作负载。后续使用 205 作为新版 `clusmcp` 远程 stdio MCP 服务端，与是否交付 Linux App 无关。
- **Mac 正式应用依赖闭包**：ARM64，打包及包内 Node 24.22.3，固定 DSH `0.2.3-alpha.4` / `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`，私有工作目录外的一份生产安装。六插件发布内容指纹（不等于 DMG 的 SHA）`8dc13920187ce60846533f94e0157ae9abb190ac354a2c6f6294494298594f08`；冻结依赖锁 SHA-256 `5cc00b1c73176847b65f3d9173bce839909046ea3a285e15adeee6d772a6f7c6`。`node scripts/m12-release-preflight.mjs <发布目录>` 调包内 DSH 原生命令输出六插件、受控 MCP 管理器恰一个、无 session-auto-resume。
- **实际本机 Web 佐证，不作为 Electron 安装或 Linux 验收**：`node scripts/m12-release-web.mjs <发布目录>`，退出 0。通过 DSH 原生登录与真实 Chrome 1280×820 显示新名；普通会话运维节点为 0、运维助手策略可见、SQLite 的助手身份唯一并完成七个迁移。截图保存在 `dist/m12/evidence/`。工程的浏览器/业务用例与负例总索引见 [M12 门禁](docs/verification/m12-gates.md)。

- **全仓类型与单元门禁（首次完整复验）**：锁定 Node 24.22.3，`pnpm typecheck && pnpm test` 退出 0；Vitest 56 个文件，408 passed / 0 failed / 0 skipped（58.45 秒）。最终 Mac 载荷复验 57 个文件、412 passed / 0 failed / 0 skipped（31.54 秒），含锁定宿主不同模块实例上的首次会话和原生中英文本地标题。拥载首跑发现资料库保护测试将整个数据库当 JS 对象枚举；改用原生 Buffer 全字节等同比较，既不缩小比较范围，也不加大任何断言或用例超时。

- **真实 macOS 安装包**：`DeepSeek-OpeHarness-0.2.3-alpha.4-arm64-adhoc.dmg`，583,902,050 字节，SHA-256 `95c23f86019c167741aefeddc6bdb3184b6ebb3c62f86ebd8a9102f816140f92`。镜像执行 `hdiutil verify` 通过；从只读挂载卷将严格校验的 App 安装进 `~/Applications/DeepSeek OpeHarness.app`，Downloads 副本重新计算一致。实际 `Electron 44.11.5`、`Node 24.22.3` 和私有 Desktop Profile 已启动；1280×820 真窗口从品牌侧栏点进个人运维助手，打开真实任务面板，不是 Web 模拟。没有改原 `/Applications/DeepSeek Harness.app`、原协议处理程序或其用户数据。签名为本机 ad-hoc，非 Apple 公证。
- **原生退出门禁**：`node scripts/m12-desktop-check.mjs "$HOME/Applications/DeepSeek OpeHarness.app" --expected-seal=8dc13920187ce60846533f94e0157ae9abb190ac354a2c6f6294494298594f08` 退出 0。关窗后宿主保活；仅已启用未来计划、仅未结作业、两者并存分别在系统原生提醒显示对应理由；分别实点取消，原作业请求键与物理占用不变；无计划/无在途时退出成功。另起隔离实例，以 `--approve-isolated-quit` 在「作业和计划同时存在」时真实点击系统“退出”，确认进程正常退出，原请求键、Wait、占用、隔离代数和计划未变，无外部重发。此处作业是隔离实例的测试数据，不是在生产集群执行。锁定上游系统退出提示标题仍写「退出 DeepSeek Harness？」；应用、菜单栏应用名、会话窗口与侧栏显示名均为 DeepSeek OpeHarness，不把原生静态翻译冒充已更名。
- **真实平台暴露并闭环的两处差异**：原生本地构建标题走固定中/英文本地化，该路径与发行版 Web 不同，现只替换品牌或其完整标题后缀。宿主和插件各自装载同版错误类，按原型判断会错把首次个人会话缺失当不可恢复错误；现仅精确接受固定的原生错误类型及代码，权限/存储异常继续拒绝。安装后的首个助手会话实点通过。

- **最终 G1–G7 回归**：当前主线 `pnpm typecheck`、`pnpm test`、`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e` 都实际退出 0。单元/集成 57 文件、412 passed / 0 failed / 0 skipped；真实 Chrome 1280×820 全量 16 passed / 0 failed / 0 skipped（2.6 分钟，串行、无自动重试）。独立双窗口模型测试额外 3/3。普通会话没有默认 MCP/运维 UI，授予一项读取后真调用一次、收回后不可再用；健康、资产换件与恢复、方案原键对账、运行中取消、惰性 Skill、受控图表、真实文件报告等的正/负例见 [G1–G7 索引](docs/verification/m12-gates.md)。本轮没有把本机模型收件器替代 `group/mxflash`，也没有以本地 MCP 夹具冒充 205 的真实服务。
- 锁定的宿主源码和子模块指针均未修改；`git diff --cached --check` 通过。M12 代码提交由 `git log -1 --format=%H --fixed-strings --grep="feat(bundle): verify M12 DeepSeek OpeHarness Mac release and G1-G7 gates"` 定位。

### 2026-12-08 DeepSeek OPS-HARNESS 虎鲸版 macOS 实测签收

- 品牌／重命名源码提交：`e35205005c769ccde41866d5b1e07230f230c1e4`。双色、单色 SVG 与 1024×1024 透明外框图标位于 `packages/bundle-cluskit/assets/`。首次欢迎图为单根 472×40 SVG，虎鲸替换原鱼标；侧栏原生品牌位使用同一单色路径，折叠和展开布局不变。只读挂载取出实际 `app.asar` 欢迎图，14,871 bytes，SHA-256 `056a95953b8741feb674a763d72d6971c04a405da3e9e166025e2b571b3c0b59`，与构建源字节一致，`xmllint --noout` 退出 0。实际 1024px ICNS 解码后与输入图标 RGBA 一致。
- Node `24.22.3`：`pnpm typecheck` 退出 0；`pnpm test` 57 文件／417 项通过，0 失败、0 跳过；指定本机 Chrome 的 E2E 16 项通过，0 失败、0 跳过。`git diff --check` 通过；仓内 pinned 宿主 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` 源码与 gitlink 未改。
- 仓外一次性副本完整编译并通过 pinned `package:desktop:dir mac-arm64 --unsigned` 和原生 smoke。生产闭包 `pnpm install --prod --frozen-lockfile`、封缄、`m12-release-preflight.mjs`、真实 Chrome `m12-release-web.mjs` 均退出 0。发布预检确认 6 个插件、1 个 MCP 管理器、私有 home；Web 检查确认普通会话运维节点 0、助手策略可见、会话身份持久、迁移 7。`payloadSha256=7dbfbf11d02e17dbdb28d2f4a1de87b7787c0b656bc4990cbe42e70c93e44d81`；`lockSha256=12c43f523821af3126b20f6c6736c299175a51bb6a75aa655b3728f95eab7773`。
- 全量品牌 DMG 构建未传 `reusableApp`。`~/Downloads/DeepSeek-OPS-HARNESS-0.2.3-alpha.4-arm64-adhoc.dmg`，583,319,346 bytes，SHA-256 `c76a09112a8b8f02d9a0d59c6ade2874c6ab06e37e826c674e23d1083348febb`，配套 `.sha256` 在 Downloads 复算通过。`hdiutil verify`、挂载后独立 ad-hoc 签名、实际欢迎图／图标检查、隔离装载验证均通过。
- 旧 OpeHarness App 和旧 DMG 已移至废纸篓的可恢复目录。`m12-desktop-check.mjs <dmg> --install --expected-seal=…` 实装至 `~/Applications/DeepSeek OPS-HARNESS.app`，退出 0；实装 App 的 `--approve-isolated-quit` 退出 0。三个关停场景的真实 AXPress Cancel、关窗保活、空闲退出及明确批准退出已通过；批准退出保持原请求键、Wait、持有与恢复记录，未向对端发送调用。新包未登记 URL 协议，安装前后 `dsh://` 首选仍是 `/Applications/DeepSeek Harness.app`。回归只使用隔离临时 `DSH_HOME`，未访问原版或派生 App 的个人数据目录。本段不改写历史 OpeHarness 记录。

### 0.0.0-alpha01 发布前核验（macOS arm64）

- 根清单和七个 workspace 包统一为 `0.0.0-alpha01`。封缄清单、Electron `app.getVersion()` 的打包配置、签名 `Info.plist` 自有字段 `CluskitReleaseVersion` 和 DMG 名使用完整版本；Apple 数字字段为 `CFBundleShortVersionString=0.0.0`、`CFBundleVersion=1`。宿主仍为 `dsh-v0.2.3-alpha.4` / `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` / Electron 44.11.5，Profile 选择器保持原结构。
- 一键发布固定 Node 24.22.3，要求干净的已提交工作树，校验封缄的源码提交与新路径；默认只读 DMG 隔离检查，不安装、不覆盖。全量与快速重打 dry-run 均退出 0（重打使用临时 ad-hoc 签名的同版本参数夹具，不当作成品）；签名旧版作为重打输入正确拒绝，脏树正式打包也在写入前拒绝。
- 针对原版数据路径，使用系统账号主目录，并在任何 mkdir 前检查原版 `.dsh` 的本名、子目录、祖先及物理别名。原生「关于」的 17 个字段在一次性构建副本内按原始 Git blob 校验后替换，保留原生退出文案和归属；静态核对了真实 pinned 编译结果。沿用原虎鲸 PNG 图标源，不复用旧 App 或其签名。
- Node 24.22.3：`pnpm typecheck` 退出 0；`pnpm test --maxWorkers=1` 退出 0（58 文件、435 passed / 0 failed / 0 skipped）；`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line --trace retain-on-failure` 退出 0（16 passed / 0 failed / 0 skipped，1280×820，5.5 分钟）；`git diff --check` 退出 0，宿主子模块工作树及指针无改动。
- 上文已有 DMG/实装验收是历史版本记录，不是 alpha01 产物。alpha01 成品以此提交实际出包生成的 `release-receipt.json`、`desktop-check.log` 和对应 SHA-256 旁车为准；未将旧包或临时测试产物纳入发布清单。

### 0.0.0-alpha02 桌面发行目标（macOS arm64）

- 本轮 Cluskit 交互和原生菜单对齐使用独立版本 `0.0.0-alpha02`，不覆盖上方的 alpha01 验收记录。八份一方清单、封缄清单、Electron 产品版本、DMG 名和包内 `CluskitReleaseVersion` 使用完整版本；Apple 数字段为 `CFBundleShortVersionString=0.0.0`、`CFBundleVersion=2`。宿主继续锁定 `dsh-v0.2.3-alpha.4`；不沿用 alpha01 的签名应用重打。
- 发行凭证以本次正式构建完成后生成的 `release-receipt.json`、`desktop-check.log` 和对应 DMG SHA-256 为准。

### 可用性重构

- 阶段 1（D1–D4、C1–C4/C9、E1/E2）：`a2a8b66`；`pnpm typecheck && pnpm test` 516/516；原浏览器运行留下 15 个通过，遗漏的 3 个用例另跑 3/3。
- 阶段 2（B1–B4、E3）：`2283dc4`；`pnpm typecheck && pnpm test` 518/518；锁定宿主原生审批用例通过。全量浏览器原为 18 通过、1 个旧标签断言失败；更新该断言为新契约后定向通过。
- 阶段 3（A1–A7、F1–F3）：`b87be27`；`pnpm typecheck && pnpm test` 64 文件、524/524；`pnpm test:e2e m1-shell.spec.ts m11-discovery.spec.ts usability-mcp-discovery.spec.ts` 3/3（46.2s）。第三方发现经原生审批、确定性只读执行、原始回执映射与候选复核入库；基准通过已核验目录绑定，第三方状态必须提供原键与确定性退出回执，LLM 不提供退出证据；保留旧 Cluskit2 快速路径及来源回归。
- 阶段 4（C5–C8）：`93987cc`；`pnpm typecheck && pnpm test` 64 文件、525/525；标题/换绑和模型设置定向原生 E2E 2/2，pi-ai/M9 原有策略与隔离用例定向 4/4。最新一条用户消息与序号出站/落账，晚到旧标题无效；原生手动改名、助手换绑后旧历史只留本地、新会话身份重启后保持。无法物理核验的发送及未知预算明确告警，真实授权、可计算上限、严格 Eval 门禁不变。

- 阶段 5（A8）：对齐 SPEC 00/02/03/04/05/07、IMPL 03 与 README，逐项记录原约束 → 新约束 → 原因；SPEC 04 的目录示例经实际编译后的配置解析器校验。统一浏览器审批夹具的普通会话路径，确保真实发出一次普通对话且零 MCP、不以侧栏标题代替消息回执；未放宽审批和重启断言。
- 最终回归（macOS、Node `24.22.3`）：`pnpm typecheck` 退出 0；`pnpm test` 64 文件、525 通过、0 失败、0 跳过（22.99s，退出 0）；`CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e` 使用锁定宿主、1280×820 和本机隔离夹具，全量 21 通过、0 失败、0 跳过（2.6 分钟，退出 0，1 worker）。末三项为标题与换绑（10.2s）、同轮审批及拒绝/取消/重启（8.3s）、第三方发现与候选纳管（7.0s）。未在生产服务器调度、未发包/安装、未推送；上游源码和指针保持原样。
