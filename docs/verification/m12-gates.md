# M12 验收索引：要求、可执行证据和边界

按 [SPEC 06 §3](../SPEC/06-插件开发排期与验收矩阵.md) 和 [UI §3 跳转映射](../UI/README.md) 核对。测试文件仅说明具备可执行断言，不等于本次运行通过。实跑退出码与最终包绑定见 [PROGRESS](../../PROGRESS.md)；不以截图替代业务回执，不把本地夹具记作现场数据。

| 门禁 | 可执行证据 | 检查层级 |
| --- | --- | --- |
| G1 存储与控制 | [m2-store](../../tests/m2-store.test.ts)、[m2-agent-crash](../../tests/m2-agent-crash.test.ts)、[M9 Web](../../tests/e2e/m9-native.spec.ts) | SQLite 非法原因码及 INSERT OR IGNORE 回滚；暂停时补充要求排队；实际宿主一次 AgentLoop 中 SIGKILL 后恢复、不创建第二 Run；坏目录在 Inspect 阶段阻止启动。浏览器覆盖暂停、带工作区材料续办和并发事项定位。 |
| G2 受控 MCP | [m4-schema](../../tests/m4-schema.test.ts)、[m4-gateway](../../tests/m4-gateway.test.ts)、[m4-transport](../../tests/m4-transport.test.ts)、[M11 MCP Web](../../tests/e2e/m11-mcp-native.spec.ts) | 显式只读、非破坏性、外部引用拒绝、定义漂移撤权、缺失/坏结构化回包、输出脱敏、真实 12 秒级超时后原调用不重放。Web 验预检/登记不启动进程；目标、跳板分别核验指纹；只有主动握手/同步才读取工具清单。本地测试，不等同现场 SSH。 |
| G3 台账与 D-09 / D-17 | [g3-identity](../../tests/g3-identity.test.ts)、[g3-lifecycle](../../tests/g3-lifecycle.test.ts)、[g3-discovery](../../tests/g3-discovery.test.ts)、[发现配置 Web](../../tests/e2e/m11-discovery.spec.ts) | 相同地址不同 SN 不误合并，拒绝全 0/F UUID 和虚拟 MAC，带外补带内不判漂移；D-17 有占用整组阻断；D-09 回环 stdio 丢应答原键查证，随后不同计划修订不能派发旧租约。Web 明确绑定来源、范围与时间后才能登记默认停用的计划；零扫描。 |
| G4 基准与交付 | [g4-operations](../../tests/g4-operations.test.ts)、[g4-holds](../../tests/g4-holds.test.ts)、[m7-profiles-revisions](../../tests/m7-profiles-revisions.test.ts)、[m7-coverage](../../tests/m7-coverage.test.ts)、[m7-delivery-nhc](../../tests/m7-delivery-nhc.test.ts) | A→B→A 只使受理前预演失效；已受理修订保留原快照；发送前与丢回执用原请求键查证，无法证实终态不放占用；D-19 双分母、缺组测不冒通过、换件后降级阻断上线。非生产基准。 |
| G5 卡片、图表与右栏 | [m10-cards](../../tests/m10-cards.test.ts)、[m10-card-domains](../../tests/m10-card-domains.test.ts)、[m10-chart](../../tests/m10-chart.test.ts)、[m10-dock-poll](../../tests/m10-dock-poll.test.ts)、[M10 Web](../../tests/e2e/m10-native.spec.ts) | 伪造/过期/跨任务拒绝；只纳管勾选项，原卡重复仍回原结论。浏览器实测 38px 顶栏、28×28 按钮/15×15 图标，HPL 静默仍运行、原键单飞及切换取消；RCCL 零/缺测/CSV、HSL 非对称、DCU STREAM 五项。图表使用受控样本证据，不是现场性能结果。 |
| G6 交付、RSI、备份 | [rsi-workspace](../../tests/rsi-workspace.test.ts)、[rsi-replay](../../tests/rsi-replay.test.ts)、[rsi-native-guard](../../tests/rsi-native-guard.test.ts)、[rsi-provider-wire](../../tests/rsi-provider-wire.test.ts)、[m3-backup](../../tests/m3-backup.test.ts)、[备份 Web](../../tests/e2e/m11-backup-native.spec.ts) | 人工改写已确认文件触发 SHA 复核拒绝；禁止复用及盲测持留；未知发布阻止备份，双向清单缺项/多项拒绝恢复。宿主持锁时不复制，主动停止后隔离工作器完成恢复、升代进入隔离；解除隔离不虚构作业终态。回环真实 Messages 的逐 POST 证明不等同生产模型。 |
| G7 双入口与作用域 | [M9 Web](../../tests/e2e/m9-native.spec.ts)、[M11 导航](../../tests/e2e/m11-navigation.spec.ts)、[M12 原生作用域](../../tests/e2e/m12-g7-native.spec.ts) | 普通会话保留原生编辑器、默认零运维工具及 DOM；显式开放/收回的真实模型 HTTP 名单与 stdio 调用计数；伪造基准和资产跃迁只收到未知/拒绝的工具返回且没有事项、外部作业或资产改动；重启保持助手 ID。以实际端到端断言、不是仅勾选授权框为准。 |

## 1280×820 视图与导航证据

| 图号或入口 | 脚本与范围 |
| --- | --- |
| 01 / 09 助手主屏、事项、会话活动、设置跳转 | M9 原生 E2E 验证折叠、Composer、事项及子作业、暂停、续办；M11 导航验证配置摘要准确进入模型页、四页签、键盘、普通会话无法以伪造事件打开指定配置。 |
| 02 六类卡；03 概览/故障；04 对账；05 回执、双覆盖；11 拓扑/修订 | M10 实测真实发现卡、过期拒绝、原生四子页、HPL、切换和焦点；六类卡按各域原生宿主和真实数据库专项验证，不把每一类说成逐一点击的 Chrome E2E。故障五步及修订业务守卫也有 G4/G5 底层测试。八种可持久化资产状态，第九个筛选项为「全部」，不恢复借还。 |
| 02 / 05 跳转性能曲线；明细/导出/全屏 | M10 有图表零、缺测、断线、CSV、HSL 键盘验证。另见 [M12 原生全屏专项](../../tests/e2e/m12-chart-fullscreen.spec.ts)；区间缩放不等于全屏。 |
| 05 原生文件报告、资产拓扑、引用续办 | G6 验证工作区真实报告字节及签发；另见 [M12 原生导航专项](../../tests/e2e/m12-g7-navigation.spec.ts)，从已发布回执和右栏验证原生报告、拓扑与草稿保留。 |
| 06 / 12 MCP 配置模态 | M11 三输运配置、目标/跳板验证、预检登记和两窗冲突；嵌套设置 Escape 不误关外层。对实际 205 的网络、主机指纹和权限不作推定。 |
| 07 备份恢复与隔离 | M11 真离线工作器导出、恢复、核对代数、保留在途作业及 Wait。 |
| 08 / 13 Skill 手工导入及内容查看 | M11 真文件选择器四形态、惰性草稿、加密 ZIP 阻断、只读资源、换件后待复审；底层 G6 检查盲测和晋升签名。 |
| 10 原生模型配置 | M11 原生模型设置入口、实际固定试答、两窗保留草稿及下一真实回合生效。没有检验线上账户/额度。 |
| M12 产品标记 | [命名转换单测](../../tests/m12-product-identity.test.ts) 与 [导航专项](../../tests/e2e/m12-g7-navigation.spec.ts) 区分原生标题、助手标题、普通会话标题与侧栏品牌；分发包标记由各平台的独立启动验收负责。 |

**最终同一主线回归：** `pnpm typecheck`、`pnpm test`（57 文件、412 通过）与 `pnpm test:e2e`（1280×820、真实 Chrome 16 通过、2.6 分钟）均退出 0，未跳过任何用例。

## 原 M12 Mac 发行包现场（历史记录；非 Linux / 非生产集群）

- 载荷指纹：`8dc13920187ce60846533f94e0157ae9abb190ac354a2c6f6294494298594f08`；arm64 ad-hoc DMG SHA-256：`95c23f86019c167741aefeddc6bdb3184b6ebb3c62f86ebd8a9102f816140f92`。前者标识插件和发布配置，不是 DMG 或提交哈希。宿主固定在 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。打包时 `sourceBase` 是 M11；M12 通过后原子提交，见仓库根进度。
- 真正从验证过的只读 DMG 安装至 `~/Applications/DeepSeek OpeHarness.app`；包内 Electron 44.11.5、Node 24.22.3，隔离测试数据，未替换系统 DSH。应用首次建立助手会话、普通 Web 对照、后台保活、三类原生退出理由和真实点取消、空闲直接退出均有实测；另以全新隔离实例实点“有计划且有作业”时的“退出”，见进程正常退出、原键/占用不变且零重发。没有复用系统已装的 alpha.2。已禁用对原应用的更新源和 URI 接管；本机签名不等于 Apple 公证。系统退出标题仍来自不可修改的上游静态翻译。
- macOS 原生相关代码与验收：[守卫](../../packages/plugin-ops-ui/src/desktop-lifecycle.ts)、[已提交状态观测单测](../../tests/desktop-lifecycle.test.ts)、[跨模块错误类型判别](../../tests/m12-desktop-session-boundary.test.ts)、[安装及生命周期](../../scripts/m12-desktop-check.mjs)、[真实系统弹窗证人](../../scripts/m12-desktop-native-alert.swift)。实际操作只对本轮验收进程进行；无法读取系统弹窗不可以视为通过。Windows 未验证、Linux 发行由用户延期；配置模板验证不能当成已签收的 Linux 包。

## 当前 Mac 发布口径

产品版 `0.0.0-alpha01` 走 `pnpm release:desktop --output <仓外全新绝对路径>`。默认隔离校验，不覆盖个人 App。封缄清单、Electron、签名 App 的 `CluskitReleaseVersion` 和 DMG 名须一致；Apple 两个数值版本字段另行校验。查看输出目录内的 `release-receipt.json`、`desktop-check.log` 和 DMG SHA-256 旁车。

## 重跑

    pnpm typecheck
    pnpm test --maxWorkers=1
    PLAYWRIGHT_HTML_OPEN=never CLUSKIT_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line,html

本地生成的测试报告与截图不入 Git。DMG、Linux systemd/TLS 反代、现场模型与集群设备验收各自记录，不能用此本地检查替代。故障五步逐个按钮、六类卡全部在 Chrome 点击、以及每个横跨页面的入口，没有以少数代表场景冒充逐一实测。

### 2026-12-08 虎鲸品牌 macOS 复验

在源码提交 `e35205005c769ccde41866d5b1e07230f230c1e4` 和固定 Node `24.22.3` 上，类型检查退出 0、单测 417/417、实际 Chrome E2E 16/16（均 0 失败、0 跳过）。独立锁定宿主的完整原生构建、生产闭包预检、真实浏览器发布检查、全量 DMG（未复用 App）、只读挂载签名与实际图标／ASAR 欢迎图检查、独立实装与批准退出均退出 0。实际收据、制品和闭包摘要见根目录 `PROGRESS.md` 的 2026-12-08 虎鲸版签收。

保证：新包无 `CFBundleURLTypes` 登记，安装前后原版 `dsh://` 关联路径不变；所有 App 验证使用临时隔离 profile；没有触碰个人数据和原版 App，也没有将测试结果扩展为 Linux 发布或真实集群验收。
