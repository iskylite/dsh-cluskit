# `IMPL-02` — DeepSeek Harness 宿主精确挂载与 RPC 接口契约

> 本文全部 Cordis Service、事件名、`ui-slots` 槽位与 `ActionCards` 类型定义均逐一核对自 `third_party/deepseek-harness`（`dsh-v0.2.3-alpha.4`），**可直接照搬用于编码接线，无需跨文档猜测 API**。

---

## 1. `bundle-cluskit/cordis.patch.yml` 精确插件装配

**锁定宿主的真实补丁语义。** `vendor/include/src/patch.ts` 的 `applyPatches` 把非 insert 行的 `name` 当作“原名匹配”而非赋值；同 ID 再 insert 也不会删除旧行。直接写 `id: mcp-manager, name: @cluskit/plugin-ops-mcp` 会静默跳过，不可使用。唯一原生注册位于 `packages/bundle/web-app/cordis.patch.yml`，不在 base。

Web Profile 依次装入官方 base 和本项目 bundle；后者从锁定的官方 Web Bundle 构建派生层，保留浏览器、鉴权及全部 preset，仅移除原生 manager 一行注册，再从本项目 `cordis.patch.yml` 插入同 ID 的受控 manager。生成器校验上游版本、补丁清单与文件摘要，升级有差异必须重新核验。Desktop 在同一组合之后保留官方私有 `@deepseek-ai/dsh-desktop-host`，其 Electron 入口由 `apps/desktop-host/src/index.ts` 调用 `loadProfileDirectory`，不是 Web CLI 的别名。两路不得向第三方目录写入。M1 暂禁用受控行，M4 的真实插件与授权门禁完成时才启用；其余插件随所属里程碑插入，禁止预先注册空实现。

**M12 原生 Desktop 的真实入口（不改宿主）。** 发行包以独立应用 ID 和数据目录启动锁定的 Electron。打包入口在加载原生主进程前安装 canonical `desktop` Profile，并保留 `@deepseek-ai/dsh-desktop-host`。宿主 `apps/desktop-host/src/update-tasks.ts` 用 `ctx.jobs.list` 检查活动，`quit-inspection.ts` 通过 `ctx.waterfall('workspace/session-activity', …)` 在已加载会话中检查非空 `kind:'schedule'`；不扫描产品数据库。新增桥接仅在本产品 Desktop 启用：在业务写事务**已提交后**读出未结外部操作，把它投影为个人助手所属的原生活动作业；对真正启用、未隔离且复核仍有效的计划返回原生日程项。没有提交的更改、普通会话、无法执行的计划不产生虚假活动；关闭窗口或清理监听不取消外部任务、不释放占用、不重发。对应 `packages/plugin-ops-ui/src/desktop-lifecycle.ts`、`packages/plugin-ops-store/src/db.ts`。独立虎鲸标与 OPS-HARNESS 词标分别使用宿主 `sidebar.brand.mark`、`sidebar.brand.name`，产品文档标题只替换宿主品牌本身或有明确分隔符的标题后缀。原生 AppFrame.tsx 使用 DSH_CLIENT_TITLE；未定义时回退到锁定宿主 zh/en 的 brand.localBuild（DSH 本地构建 / DSH Local Build）。保留当前会话名或独立文档标题。

**原生 Desktop 的双重依赖装载边界。** 宿主和插件独立解析相同版本的 session-query，故不能按 Error 构造函数引用判断会话是否存在。仅当真实原生 Error 类型名为 SessionQueryError，且其自身数据属性 code 严格等于 SESSION_QUERY_SESSION_NOT_FOUND，才按首次新建会话处理。网络故障、持久化失败、普通对象、仅含同名文本或其他错误仍原样失败；不改变会话所有者、工作区、代际和历史校验。对应 packages/plugin-ops-ui/src/host.ts 与 tests/m12-desktop-session-boundary.test.ts。

```yaml
# M4 启用后的唯一受控注册。M1 的实际清单显式 disabled: true。
- insert:
    - id: mcp-manager
      name: '@cluskit/plugin-ops-mcp'
      inject: [cluskitDb, tools, typert]  # 插件自身另声明 agents 依赖

# 2) 按拓扑依赖序增量插入其余 5 个纯插件（服务端 + 客户端）
- insert:
    - id: cluskit-ops-store
      name: '@cluskit/plugin-ops-store'
      config:
        dbPath: 'cluskit/ops.db'   # 相对 $DSH_HOME

    - id: cluskit-cluster-ledger
      name: '@cluskit/plugin-cluster-ledger'
      inject: [cluskitDb, schedule, ssh, opsMcp]

    - id: cluskit-ops-engine
      name: '@cluskit/plugin-cluskit-ops'
      inject: [cluskitDb, opsMcp, typert]  # M7：独立池 + 明确授权的 NHC 网关

    - id: cluskit-rsi-eval
      name: '@cluskit/plugin-rsi-eval'
      inject: [cluskitDb, sessions, systemPrompt, llm, typert, sessionQuery]

    - id: cluskit-ops-ui
      name: '@cluskit/plugin-ops-ui'
      inject: [cluskitDb, opsMcp, agents, sessions, sessionController, workspaceRegistry, sessionQuery, agentDefaultModel, typert] # 服务端；浏览器扩展由清单 dsh.client 单独装配
```

---

## 2. 后端 Cordis 服务接口与 `dsh-agent-loop` 真实事件挂载

### 2.1 插件间共享 Cordis Services（挂载于 `ctx`）

| 服务名 (`ctx.<key>`) | 注册包 | 核心对外方法与边界 |
| :--- | :--- | :--- |
| **`ctx.cluskitDb`** | `plugin-ops-store` | `readTx(fn)`, `writeTx(fn)`（`BEGIN IMMEDIATE` 同步封装）, `getRuntimeState()`, `backup(outDir)`, `restore(backupDir)` |
| **`ctx.opsMcp`** | `plugin-ops-mcp` | `preview()`、`save()`、`handshake()`、`syncTools()`、`saveToolScope()`、`debug()`；`tools(sessionId)` 根据服务端持久身份判定；`bindAssistant(sessionId)` 仅供受信宿主注册，禁止出现在 RPC |
| **`ctx.clusterLedger`** | `plugin-cluster-ledger` | `getInventorySummary()`, `getTrends()`, `runImmediateScan()`, `admitCandidates()`, `manualRegister()`, `applyLifecycle()`, `editTopology()` |
| **`ctx.cluskitOps`** | `plugin-cluskit-ops` | `previewProfile()`, `reviseBenchmark()`, `skipStep()`, `toggleDispatch()`, `getDoubleCoverage()`, `podAccept()`, `podActivate()`, `runNhc()`, `reconcileOperation()`, `advanceIncidentStep()` |
| **`ctx.rsiEval`** | `plugin-rsi-eval` | `assembleContextManifest()`, `checkRunWireMandate()`, `markCorrection()`, `previewSkillImport()`, `importSkillDraft()`, `runThreeArmReplay()`, `signSkillProposal()`, `markStaleForEntityChange()` |

### 2.2 `dsh-agent-loop` 精确事件拦截（依据 `packages/core/agent-loop`）

1. **`ctx.on('agent/pre-step', async ({ agent, turn, modelSelection }, next) => ...)`**：
   - 若当前 `sessionId` 为个人运维助手且绑定或引用了 `task_id`：
     - 从 `ops.db` 检查 `runtime_state.recovery_quarantine` 与 `tasks.control_intent === 'run'` + `control_revision`；若处于恢复隔离或暂停，直接返回阻断（拒绝 LLM 调用）；
     - 若模型策略模式为 `deterministic_only`（未配模型/零模型兜底），阻止 LLM 发起并将提示引导至斜杠命令或 Track A；
     - 调用 `ctx.rsiEval.assembleContextManifest(...)` 抽取 UModel 1–2 跳子图、活跃占用、`memories`（排除 `stale`/`revoked`）与启用 Skill，记录选材，但不宣称已经发出。锁定宿主 `core/agent-loop/src/agent.ts` 的 pre-step 只执行一次，而每次 provider 重试都重新准备模型并刷新 required runtime context。使用 `agent/pre-step` + `systemPrompt.context` 保存选材凭证，通过 `llm/stream` 对每个标记的 AgentLoop 请求独立执行 `checkRunWireMandate()`，核验 session、turn、step、signal、当前修订与隔离代。记录最终宿主输入及散列，不冒充提供商 HTTP 字节或已收到回答。失败与未发出分别留证。原生 `skill-filesystem` 仅注册 discovery provider，并没有 `ctx.skillFilesystem` 写服务。未签草稿与资源只入数据库；签核后只把主文档发布到私有目录，按会话显式绑定，普通会话不可见。
2. **`ctx.on('agent/turn-stopping', async ({ agent, turn }) => ...)`**：
   - 在 `writeTx` 内原子落盘本轮产出 `artifacts` 引用；
   - **不可覆盖守卫**：若运行在途期间 `tasks.control_intent` 已被用户切为 `'pause'` 或 `'stop'`，只保存客观产出，**严禁**将 `tasks.status` 改回 `'active'`。
   - 锁定宿主 `packages/core/agent/src/runtime-types.ts` 的 pre-step 有 `messages/step/signal`，收尾只有 `agent/turn/signal`；无 artifacts 或 usage 入参。宿主 JSONL 的 `assistant/message`、`tool/result` 才是用量、产出回执的事实源。以会话、回合、原始 seq 关联，不凭空推导完成状态。
   - `agent-loop/src/agent.ts` 的 abort/reject 可能跳过 turn-stopping。订阅 post-commit `session/event(session,event)`、冷加载时按需读 `session.readEvents` 补录，结算以 `turn/end` 为准。绑定采用显式 session+turn+task+控制版本，不按会话猜测“最近任务”。暂停只在事务提交后调用 `agent.cancel`，保留收件箱；不取消同一会话内其他任务的 Turn。
3. **`ctx.on('agent/status', ...)` / `ctx.on('agent/error', ...)`**：
   - 将推理中状态与异常投影到两级会话面板（`sessionActivities`）并同步刷新锚定卡片。

---

## 3. 前端 `plugin-ops-ui` 真实 `ui-slots` 精确挂载清单

全部 Slot 名称均已核对自 `packages/client/ui-conversation/src/client/apply.ts`、`ui-sidebar/src/client/contract/slots.ts`、`ui-session-panel`、`ui-sidebar-right`、`ui-chat/src/client/contract/slots.ts` 与原生 `ui-settings` 契约、`ui-settings-general` 外壳：

| 真实 Slot / API 标识 | 类型 & 作用域 | 宿主包源码基准 | `plugin-ops-ui` 注入行为 |
| :--- | :--- | :--- | :--- |
| **`sidebar.panellist`**<br>`sidebar.panellist.trailing` | `list` / `root` | `ui-sidebar/src/client/contract/slots.ts` | 注册全局唯一左侧入口 **`个人运维助手`**（不新增“集群概览”等独立导航）与待确认角标数 |
| **`conversation.input.dock`** | `list` / `session` | `ui-conversation/src/client/apply.ts#L355` | 仅当 `sessionId === assistantSessionId` 时渲染 **复刻原生 `TodoPanel` 两态组件**（折叠白胶囊 / 展开 `StateDot` 单行列表 + `@ 续办 / 定位 / 查看详情`） |
| **`sidebar.session.action`** | `hoc` / `root` | `ui-sidebar/src/client/SidebarRoot.tsx`、`ui-workspace/src/client/navigation.ts` | 保留原生「新会话」按钮。若原生隐式目标可能是运维助手工作区，或此时正打开全局面板，则退出该视图并向普通工作区打开原生草稿；不修改普通会话的常规新建行为。 |
| **`conversation.hero.workspace`** / **`conversation.hero.agentPreset`** | `single` / root、session-maybe | `ui-conversation/src/client/skeleton/ConversationContent.tsx` | 助手空会话不显示工作区触发器、工作区弹层和原生 Agent 预设。宿主工作区按钮写在弹层 Slot 的同级，插件通过唯一会话标识与稳定 Slot 锚精确限定其显示；任何普通会话原样保留两项控件。 |
| **`conversation.input.model`** / **`conversation.composer.dock`** | `single` / `list`，session | `ui-conversation/src/client/contract/slots.ts`、`skeleton/InputBar.tsx` | 助手右侧 model 槽显示路由策略，展开原生形制菜单才显示路由／执行／评测摘要和「配置」入口；输入卡上下方均不常驻摘要。切换只暂存偏好，在新的原生回合边界生效。保留原生 `conversation.composer.bar`、草稿与附件。 |
| **`ctx.sessionActivities.registerSource(...)`**<br>`conversation.session.panel.activity.icon` | Service + `keyed` Slot | `ui-session-panel/README.zh.md#L62` | 向右上角按钮 1 灵动岛与 `280px` 面板注入 **「一级：运维任务 → 二级缩进：远端作业 / 子智能体」** 两级树 |
| **`conversation.session.header.actions`** | `list` / `session` | `ui-conversation/src/client/apply.ts#L459` | 按钮 2「更多操作」按需追加「导出运维审计包（脱敏）」与「跳过至 Cluskit 运维设置」 |
| **`conversation.chat.turnTail`**<br>**`conversation.chat.markdown.fence`** | `ActionCards` 原生通道 | `ui-action-cards/src/client/mount.ts` | 渲染 6 类受控 `ActionCard`（底栏按钮统一 **`查看详情`** + 9 态圆角 Tag）与 `cluskit-chart` Recharts/Heatmap 图表 |
| **`conversation.chat.assistant-actions`** | `list` / `session` | `ui-chat/src/client/contract/slots.ts#L523` | 仅在消息右下 Hover 栏追加 **「标记为纠正」**（复用原生复制/点赞/Token 用量弹窗） |
| **`ctx.sidebarRightTabs.register(...)`**<br>**`sidebar.right.pane.tab`** + **`.tab.title`** | Service + `keyed` Slot | `ui-sidebar-right` / `ui-sidebar-documentpreview` | 注册 DockKit 右栏专属 Tab：**`cluskit-matter-detail`（概览/作业对账/双覆盖/回执与资产）**、**`cluskit-asset-topology`**、**`cluskit-perf-chart`**、**`cluskit-bench-revise`**（严格使用 `28×28` 头部尺寸，并与原生 `文件` / `终端` 共存） |
| **`settings.section`** | `list` / `root` | `client/ui-settings/src/client/contract/slots.ts` + `ui-settings-general/src/client/SettingsRoot.tsx` | 仅注册唯一设置入口 `id: 'cluskit-ops'`（`Cluskit 运维`），内部顶部分段 4 子页：**受控 MCP 管理 / 模型策略 / 备份与恢复 / Skill 管理** |

> **普通会话零侵入门禁**：以上与业务强相关的前端 Slot（`input.dock`、`composer.dock`、`sessionActivities`、`assistant-actions` 纠正钮）在 `renderer` 入口必须判断 `sessionId === assistantSessionId`；普通会话保持 100% 原生组件，仅受 `plugin-ops-mcp` 后端工具列表按授权注入控制。

**M9，装配和回合边界（锁定版本）。** 服务端行使用表中真实服务；浏览器端从 `package.json#dsh.client` 与 `exports["./client"]` 装入。入口先恢复或创建持久助手所归属的原生工作区，再使用 `uiWorkspace.openSession` 打开同一个会话，不把 cwd 字符串当作工作区成员关系。单会话选择发生变化时撤销旧运维槽，保持普通会话的工作区、Agent 预设、输入组件与原有统计。只针对持久化助手会话去除 Hero 的工作区与原生预设交互；恢复隔离和已有任务仍可在对应 Hero 扩展位提示。路由策略和阶段模型明细共用输入框右侧菜单，不在 Hero 或输入框上下方重复渲染。

策略选择写入**待生效**策略，不改在途回合的已接纳配置。宿主 `agent/inbox/claimed` 在 inbox 变更已经提交、当前回合首次模型解析之前触发；按真实 session + turn 在这个边界最多采纳一次，再由 pre-step / 每次请求前的已有门禁核验。不可在 `session/event(turn/start)` 的同步提交监听器中重入写原生日志。智能路由在无任务绑定的回合用 Router，已有任务绑定的回合用 Worker；单模型策略用 Worker，确定性模式不发模型请求。这里是助手回合的模型选择，不等于创建一个独立子智能体，也不改确定性基准调度器。宿主「标准模式」属于原生空会话的 Agent 预设，可影响该会话的工具/运行组合，不读取或写入这些阶段策略，故助手主页不展示它。恢复隔离时允许打开已经存在、已绑定的助手以核查记录；不能新建助手、放行新作业或更改策略。

侧栏入口是原生 `sidebar.panellist` 的全局唯一默认固定项，不创建新一级工作台。该版本 `ui-sidebar/src/client/panel-pins.ts` 唯一不可取消固定的内建 ID 是 `plugins`；自定义入口默认可见、用户可以用宿主的“更多”手动隐藏/恢复。隐藏导航不删除助手或改变其身份。同一侧栏的原生「新会话」由 `client/session-navigation.tsx` 接入 `sidebar.session.action`：切出当前全局面板/助手后，显式排除助手专属目录或含持久化助手的历史工作区，优先使用当前普通工作区，其次使用最近的普通工作区，再通过原生 `connectWorkspace` 与 `openSession` 切到它的草稿。若没有可用普通工作区，使用不指定会话 ID 的原生 `sessions.create()` 进入普通会话，不登记新的工作区。短暂等待视图没有侧栏入口；后续导航取消过时结果，不会被迟到的助手或普通会话创建抢回。

---

## 4. `ActionCardKind<Details>` 6 类交互卡片契约

6 类卡片由 `plugin-ops-ui` 在宿主侧通过 **`ctx.actionCards.register(kind)`** 注册；域内条件仍由 ledger、bench、MCP、RSI 服务逐项裁决。锁定 DSH 的真实类型是 `ActionCardKind<Details>`（`packages/interaction/action-cards/src/index.ts`），客户端同名服务则调用 **`ctx.actionCards.register({action,locale,Body})`**（`packages/client/ui-action-cards/src/client/registry.ts`）。两者不可互换：

| Card `action` 标识 | `verbs`（全部支持内建 `dismiss`） | `reconcile(agent, proposal)` 语义 |
| :--- | :--- | :--- |
| **`cluskit.discovery.review`** | `admit_selected` (`writes: true`), `defer` | 核对 `batch_id` 与 `discovery_scan_leases`，已全部纳管/过期则原地结算 |
| **`cluskit.benchmark.preview`** | `lock_and_start` (`writes: true`), `request_revise` | 校验受理前 `snapshotDigest` 或 `reviseBenchmark` 修订边界与 `physical_holds` 空闲 |
| **`cluskit.pod.delivery_gate`** | `accept_only` (`writes: true`), `activate_in_service` (`writes: true`) | 核对双分母覆盖、`nhc_evidences` 未过期、无换件与成员快照一致性 |
| **`cluskit.mcp.tool_review`** | `rehandshake`, `save_authorized_tools` (`writes: true`) | 复核 `connection_revision`、`definition_digest` 与服务端 `readOnlyHint: true` 正向证明 |
| **`cluskit.workspace.publish`** | `confirm_publish` (`writes: true`), `reject` | 核对 24h `expires_at`、工作区目标当前 `SHA-256` 与 `expected_old_sha256` |
| **`cluskit.chart.metric_view`** | `refresh_snapshot`（切换系列/表/导出 CSV 在客户端纯本地执行） | 复核当前对目标资产的读取有效性与最新 `operation_id` 证据状态 |

---

### M10 实际挂载与来源

- 宿主按已完成回合的第一段合法 `action-card` 建议生成原生投影。**普通 Markdown、卡片标题、动作名和卡内 JSON 都不是授权**。这六类卡只接受服务器按实际领域预演、工具名录、绑定作业或工作区凭据签发的原生消息；回执绑定实例、会话、回合、消息 ID 和恢复代数。重播只读；点击时再次查库，过期、跨会话、丢证明和授权漂移不执行原操作。
- 原生 `conversation.chat.turnTail` **是 list，不是 single**。仅在原生 action-cards 的同名 cell 增加来源门禁，普通会话不渲染保留运维类型；其他种类仍交还原生组件。异常运维卡不显示模型自填标题、链接或参数。用户从展开任务清单的「在会话中查看」按实有来源生成卡；已计算过的修订预演另从对应预演页出示。
- Dom / RPC：`cluskit.ui/cardSources`、`offerCard`、`cardView`、`actCard` 限所有者与唯一助手；`actCard` 发起原生对账和动作，不是第二套执行器。右栏点击调用 `ctx.sidebarRight.openTabIn(sessionId,kind,{params})`，实体和任务关联仍由服务端核对。四种原生标签定义用 `ctx.sidebarRightTabs`，`sidebar.right.pane.tab[.title]` 使用定义 id；不增设全局入口。原生事项详情内再切「概览 / 作业对账 / 双覆盖与证据 / 回执与资产」。
- 右栏查询为 `cluskit.ui/dockOverview, dockOperations, dockPoll, dockCoverage, dockReceipts, dockTopology, dockRevision, dockOriginal, dockChart`。离开可见标签或切换任务中止当前显示请求，不取消远程作业；依据原键回执的控制面连续失败计时，不用“性能输出多久没变”判定失联。远端仅已受理或排队的回执不能显示“远端运行中”，作业 ID 单独存在也不能证明正在执行。
- 资产模型以 SPEC03 / IMPL01 的八个可持久化状态为准；「全部」是第九个筛选选择，不是可写入的生命周期；**绝无借出态**。所有有效状态共享同一圆角 Tag。

## 5. `TypertRemoteService` 前后端统一 RPC 与错误码契约

`plugin-cluskit-ops` / `plugin-ops-mcp` / `plugin-cluster-ledger` / `plugin-rsi-eval` 对 `plugin-ops-ui` 暴露的 **Track A 确定性 RPC 方法清单**（基于 DSH 原生 `TypertRemoteService` WebSocket 多路复用 `/api/remote.mux`）：

### 5.1 核心 RPC 接口表

| 服务域 | RPC 方法名 | 核心入参（必含乐观锁/幂等键） | 核心返回值与 UI 联动 |
| :--- | :--- | :--- | :--- |
| **任务与控制** | `cluskit.tasks.listDock` | `{ sessionId }` | 返回 `TodoPanel` 列表与 `ui-session-panel` 两级（Task → Operation/Subagent）活动树 |
| **任务与控制** | `cluskit.tasks.control` | `{ taskId, intent: 'run'\|'pause'\|'stop', expectedControlRevision, reason }` | 事务更新 `control_intent` 并调用 `agent.cancel({kind:'user'}, {keepInbox:true})`；返回最新 `task` |
| **任务与控制** | `cluskit.tasks.submitFollowup` | `{ taskId, requestKey, expectedRevision, expectedControlRevision, content, materialIds }` | 幂等写入 `task_followups`；暂停期仅排队不唤醒 `AgentLoop` |
| **发现与台账** | `cluskit.ledger.topologySnapshot` | `{ filterState?, cursor? }` | 返回 UModel `Entity + Link + Data` 拓扑、7 态 `setup-status` 与异常列表 |
| **发现与台账** | `cluskit.ledger.saveDiscoveryPlan` | `{ planId?, sourceKind, scope, cronExpr, timezone, misfirePolicy, revision }` | 校验绑定及明确复核的 3 个工具摘要；使用锁定 `dsh-schedule` 的 cron/IANA 时区算法，由插件计时器派发，不为扫描创建聊天会话 |
| **发现与台账** | `cluskit.ledger.scanNow` / `manualRegister` | `{ planId, revision?, requestKey } / { requestKey, asset, reason? }` | 建 D-09 短租约扫描，或幂等录入离线 `manual` 设备 |
| **发现与台账** | `cluskit.ledger.applyLifecycle` | `{ objectRef, targetState, reason, requestKey, expectedRevision, expectedGeneration, expectedTopologyRevision?, evidenceRef? }` | 校验 D-17 占用锁 / 退役处置证据后写入 `asset_lifecycle_receipts` |
| **发现与台账** | `cluskit.ledger.previewTopologyEdit` / `commitTopologyEdit` | `{ changes, expectedTopologyRevision }` | 返回影响预览集合；若有 `physical_holds` 占用则阻断迁移；变更后触发 `stale` 联动 |
| **基准与 POD** | `cluskit.bench.manageProfileDraft` / `publishProfile` | `{ draftId?, profileId?, specJson, revision }` | 编辑草稿 / 发布新版本 / 切换默认（使旧未受理 `snapshotDigest` 失效） |
| **基准与 POD** | `cluskit.bench.pollOperation` | `{ taskId, operationId }` | **单飞控频接口**：读 `ops_operations` + Cluskit2 控制面存活；受前端 `AbortController` 管控 |
| **基准与 POD** | `cluskit.bench.reviseAccepted` / `skipStep` | `{ taskId, stepEdits, skipStepId?, syncCurrentValues?, requestKey, revision }` | 锁定已派发 `Operation`，仅修订/跳过 `queued` 步并更新 `planned` 口径 |
| **基准与 POD** | `cluskit.bench.reconcileUnknown` / `doubleCoverage` | `{ operationId }` / `{ taskId }` | 原键 Lookup 对账；仅在恢复隔离解除后，所有者可显式传 `confirmRestoredSettlement: true, expectedRecoveryGeneration` 重新获取原作业的退出证据以结清原占用，不接受客户端传退出证据或直接解锁；同事务投影双分母与 `current_applicability` |
| **POD 与故障** | `cluskit.pod.accept` / `activate` / `runNhc` | `{ podRef, taskId, revision, requestKey }` | 严格校验两步分离门禁（换件/成员变/TTL 过期均拒绝上线） |
| **POD 与故障** | `cluskit.incident.create` / `advanceStep` | `{ targetRef, stepNo, partsReplaced?, evidenceId?, revision }` | 建单或直推步骤 1–5；`partsReplaced=true` 同步触发降级与 `stale` 标记 |
| **受控 MCP** | `cluskit.mcp` 的 `preview / save / handshake / syncTools / saveToolScope / debug / list` | 每个业务方法只接收一个 `{ request: {...} }`；`list` 无参数；字段见 M4 节 | 服务端核对 owner；授权绑定连接修订与工具摘要，普通会话逐工具显式开放 |
| **模型与隔离** | `cluskit.ui/savePolicySettings` | `{ mode, router, worker, eval, expectedRevision }` | 仅对新任务或现有任务下一回合生效；`0` 改动不递增修订 |
| **模型与隔离** | `cluskit.store.backup` / `restore` / `releaseQuarantine` | `{targetDir}` / `{expectedGeneration, reviewDigest, reviewedJobs, reviewedEnvironment, releaseNote}`（详见 M11） | 离线维护命令预览 / 复核后解除隔离；确认安排维护用独立 schedule 接口 |
| **Skill 与 RSI** | `cluskit.rsi.previewImport` / `commitImportDraft` / `readBundleFile` | `{ bundlePayload, expectedSourceSha256?, previewBinding? }` | 支持 4 形态 + 两层目录批量 32 包导入为**惰性草稿**；只读查看资源内容 |
| **Skill 与 RSI** | `cluskit.rsi.runReplay` / `signProposal` / `rollbackOrDisable` / `clearStale` | `{ proposalId?, skillId, version, revision }` | 三组盲测对比、人工签核发布、`stale` 复审恢复或回滚停用 |

### 5.2 标准化确定性错误码（UI 局部拦截并显示下一步动作）

| 错误码 | 触发场景与界面处理 |
| :--- | :--- |
| **`revision_conflict`** | 并发修改同一 `Task / MCP / Policy / Asset / Skill`；UI **保留草稿不丢失**并拉取最新状态提示对比重试 |
| **`hold_conflict`** | D-17 整组占用锁拦截或重复发起独占基准；返回持有方 `holder_ref` 与释放条件，禁用按钮并跳往「作业对账」 |
| **`quarantine_active`** | 恢复隔离期内尝试派发新扫描或新基准；仅放行原键只读查证，提示点击顶部横幅直达 `07` 号图解除隔离 |
| **`ssh_host_key_untrusted`** | `ssh_stdio` 或发现源缺少 `SHA256` 指纹/`known_hosts`、同时声明多个信任依据，或指纹失配；阻止握手并在 `12` 号图表单局部高亮 |
| **`read_only_hint_missing`** / **`schema_drift_revoked`** | MCP 工具无 `readOnlyHint: true`、`destructiveHint: true` 或 Schema 漂移；Fail-Closed 自动取消授权并禁用勾选 |
| **`preview_digest_mismatch`** | MCP 或 Skill 批量导入在「预检 → 确认」之间文件或配置被改动；阻止入库并保留输入提示重新预检 |
| **`stale_review_required`** | 硬件换件或拓扑变动导致 Skill/Memory 被标 `待复审`；停止自动注入并在 `08` 号图提供复审确认入口 |
| **`invalid_task_status_reason`** | SQLite 触发器拦截非法状态原因码，事务回滚不留脏状态 |

### 离线维护入口的宿主事实（M3）

锁定版 `apps/cli/src/args.ts` 将 `dsh cluskit backup <dir>` 展开为选择 `cluskit` Profile 并传入应用参数；并非向宿主注册新的 Commander 子命令。独立离线 Profile 只装配 store 的维护入口，使用 `packages/boot/cmdline/src/index.ts` 已有的 `ctx.cmdlineArgs.get()`、`ctx.appReady.onReady()` 和 `ctx.appExit(code)`，不启动 Web、Agent 或调度器。原生附件来自 `packages/attachment/attachment-local/src/index.ts` 的 `$DSH_HOME/attachments/v1`，必须与会话一并备份。手工解除隔离须提供**当前恢复代际 + 非空人工核验说明**，过期代际拒绝；不得再启用历史授权。


### 受控 MCP 的真实宿主接线（M4）

- **连接管理属于 Host，不属于模型。** `packages/plugin-ops-mcp/src/index.ts` 用固定版的 `TypertRemoteService` 绑定 `cluskitMcpRemote`，以 `ctx.typert.register(contribution)` 注册 `cluskit.mcp` 名空间的调用描述符。实际端点标识是 `cluskit.mcp/<method>`。每次读取或变更都从真实调用上下文 `this.ctx.invocation.peer.principal` 核验 owner；不接收主体身份、会话角色或授权之外的任意额外字段。它不是产品 UI 自己实现的通用 HTTP 管理路由，也不是模型工具。
- **准确的请求形状。** `preview({config})`；`save({name,config,previewDigest,connectionId?,revision?,secrets?})`；`handshake/syncTools({connectionId,revision})`；`saveToolScope({connectionId,revision,toolName,digest,authorized,ordinary,mode?})`；`debug({connectionId,revision,toolName,digest,args})`；`list()`。Typert wire 把以上业务对象放入参数 `request`。输入和返回验证分别在 RPC 边界与网关业务层处理。列表只返回公开配置及凭据状态布尔值。
- **工具注册属于 Agent。** 锁定版 `core/agent/src/runtime-types.ts` 的 `agent/created` 是串行的，在首个 Turn 前安装 `agent.ctx.tools.register(ToolDefinition)`；`agent/status` 观察忙闲；`agent/disposed` 回收。工具已在 `agent-loop/src/agent.ts` 的 `preStep` 中于 `agent/pre-step` 之前由 `ToolStep.capture` 冻结，因此禁止在那里临时向当前轮注入。任意合规的已绑定会话通过真实作用域使用工具，而不是向根注册器投放。PTC 普通会话即使有原生 `run_code`，也不能从嵌套绑定看见未开放工具。
- **隔离与撤权。** 助手 ID 由受信业务服务传给 `ctx.opsMcp.bindAssistant(sessionId)` 并持久化。未绑定时全部为普通会话；客户端不能自报助手。普通会话只有经逐工具只读授权并显式开放的工具；忙时不扩大可见范围，收回权限即时撤除注册。执行端校验实际 Agent 身份，随后由网关重核 Schema 摘要、连接修订、授权时代、会话范围和恢复隔离；取消通过 `exec.signal` 传递。调用的规范输出先校验并脱敏再构造回执，宿主 renderer 只投影最终回执，不能接触原文凭据。
- **兼容边界。** 原生 `mcpManager` 的 OAuth 注册 API 不作为受控连接或挂载入口恢复；保留的是官方 Web/桌面外壳和工具注册器，不是自动加载原始 MCP 工具。旧版配置不会被隐式导入为受信限权连接。

### M5 台账 RPC 与发现执行边界（已核验钉住的宿主）

- `cluskit.ledger` 采用和 M4 相同的 Typert `{ request: {...} }` 调用封装，所有成员在实际调用上下文检查 owner。不注册为 Agent 工具；普通会话没有发现或台账操作入口。传入请求不接受自报的身份/权限。`listDiscoveryPlans({})` 与 `topologySnapshot({})` 只查本地配置/记录，不进行隐式握手和现场试探。
- 计划由 owner 通过 `saveDiscoveryPlan` 确认连接、范围、时区和三项原生工具的目录摘要（`discover/task_status/task_stream`），计划修订与连接修订分开。支持已确认的本地或 SSH-stdio Cluskit2，严格校验 MCP 跳板/目标与向下 SSH 策略。**信任的是 owner 确认部署的提供方；不是仅凭文件名验证二进制来源。** 若实际提供方不向该账号开放 `discover`（真实 Cluskit2 默认只对 root 开放）、连接漂移或无法证明向下 SSH 策略，就显示来源不可用，不自动提权。凭据留在提供方可信配置，不把明文送进幂等扫描与历史记录。
- `scanNow` 只接收已审核计划和原请求键。嵌套 `ops_operations`/任意 MCP 路径都不是此 RPC 的参数。收件后真实数据来源是 `command_results[].data.asset_discovery` 与封印的最终事件；未知回执覆盖率为空，只查原 provider 和键。接到陈旧观测不覆盖新故障，恢复隔离允许查证、禁止自动纳管。
- 批次 UI 读 `previewDiscoveryBatch({batchId})`；再以 `batchId+previewDigest+requestKey` 调用 `admitDiscoveryBatch`（可指定候选，否则取整个批次）或 `deferDiscoveryBatch`（带全部选中的 ID 和非空原因）。`reviewUnpairedMac` 只接受单一候选和人工核查说明；允许登记成本地资产，不把孤立 MAC 自动登记为身份别名。
- `assetDetail({objectRef})` 展示可公开的别名、按真实采样时间排序的观测与历史；`clusterTrends({range:'24h'|'7d'|'30d'})` 返回 UTC 桶、健康未知不冒充成功。`recordDisposition` 保存 owner 的处置凭据，退役/重新接管时必须与对象、修订、恢复代际一致。`applyLifecycle` 对整组操作要求 `expectedTopologyRevision`；`commitTopologyEdit` 还要求预览返回的 `previewDigest`。此层不可越过 POD 专用 `accept/activate` 或独立故障复检。

### M7：实际可调用的基准、POD 和故障 RPC

锁定宿主 `packages/typert/registry/src/service.ts:register` 将 (package, face) 作为唯一键，不能按 namespace 分三次注册。插件对三个 Remote 服务**一次注册全部描述符**；方法均核验实际调用的 owner，普通聊天工具表不添加任何入口。参数经 `args:{request:{…}}` 发送。下表取代上方同名方法的概略参数示意。

| 命名空间 | 实际方法与输入 |
| --- | --- |
| `cluskit.bench` 方案 | `listProfiles({})`；`profileDetail({draftId})` 或 `({profileId,version})`；`manageProfileDraft({profileId,name?,spec?,baseVersion?,draftId?,expectedRevision?,requestKey})`，可只给已发布基版来复制草稿；`publishProfile({draftId,expectedRevision,requestKey})`；`setDefault({profileId,version,expectedEpoch,requestKey})`。 |
| `cluskit.bench` 受理和修订 | `previewAdmission({taskId,targetRef,bindings:[{stepName,targets:[{objectRef,deviceRefs}]}],profileId?,version?})` 后 `admit` 另传 `snapshotDigest,requestKey`。服务端生成权威分母，调用方不能提交分母或成绩。`previewRevision({taskId,runId,stepEdits,originalInstruction?,syncCurrentValues?})` 后 `reviseAccepted` 另传摘要与原键；`skipStep({taskId,runId,stepId,expectedRevision,reason,requestKey})`；`dispatchControl({taskId,runId,paused,expectedControlRevision,requestKey})`。 |
| `cluskit.bench` 读数 | `runDetail({taskId})` 显示阶步及最后派发/取证原因。`collectEvidence({taskId,operationId})` 由服务端去原提供方拉取，不接收 stdout、外部文件名、数据或哈希；`doubleCoverage({taskId})` 用同一只读快照返回 required、planned、当时实测与当前适用性。`readOriginal({resultId})` 由服务端校验保存的原件，不接收外部路径；`compareResults({leftResultId,rightResultId})` 仅在授权且两侧范围、规模、实际配置、版本、量纲一致时给出数值差，否则只并列展示。旧原键查证接口仍在，不提供直接下发或强制释放的 RPC。 |
| `cluskit.pod` | 首次绑定 `bindNhc({connectionId,revision,digest,expectedGeneration,requestKey})`；`nhcSource({})` 查询，`unbindNhc({sourceRevision,expectedGeneration,requestKey})` 撤销；`runNhc({targetRef,expectedGeneration?,requestKey})` 自行读取管理地址。`accept / activate({podRef,taskId,revision,requestKey,expectedGeneration?})`，无旧交付记录时 accept 的 revision 为 0。 |
| `cluskit.incident` | `create({targetRef,expectedGeneration,requestKey,taskId?,originalOperationId?})`；`detail({incidentId})`；后续变更均带 `incidentId,expectedRevision,expectedGeneration,requestKey`。`addHypothesis` 另传 `summary,supportingObservationIds,counterObservationIds`；`advanceStep` 另传 `stepNo:2/3/5,note,observationIds?,confirmedHypothesisId?`；`recordReplacement` 另传 `note,componentRef?`；`recheck` 另传 `note`，只重检同一故障。不能提交客户端的“已修好”、自报健康或伪造证据。 |

M7 提供上表后端服务与协议，视图绘制、点击跳转与 `/incident` 的个人会话入口在 M9–M11 接线。单靠 RPC 测试不算这些 UI 已交付。

### M8 实施补充：知识的来源与生效边界

- 用户选定的引用使用 `cluskit.rsi.bindTurnInputs`，只绑定权威助手会话的指定回合/委托。已签 Skill 必须另行 `bindSkill`；普通会话不挂运维上下文，也不注册这组工具。读取记忆来源须持相同会话且版本有效；仅显示真实、同一消息的前 180 个 Unicode 字符。
- `previewImport/commitImportDraft/bundleDetail/readBundleFile` 只处理惰性数据；未签材料、附件与脚本不会因“导入成功”而获得执行或列表暴露。签核私有正文与自动探索的全局技能目录分开。
- `freezeSuite → createProposal → runReplay → signProposal` 以固定的显式评测路由、同一套隐藏评分条件与零工具运行 A/B/C；持留、无配对收益、任一退步、权限或范围变化均不能生效。模型输出不是人工签字；仅 owner 的 Typert RPC 可签核、回滚和复审。
- `systemPrompt.context({required:true,interpolate:false})` 可以在宿主准备每次请求时刷新；`llm/stream` 收到的冻结消息才是输入凭证。选择、拦截、交给适配器、适配器完整结束分别记录；序列化与摘要覆盖消息和工具声明，不宣称获得供应商私有网络报文。输出上限未知、图像开销不可证、预算仍超限或依赖过期均不发。辅助标题/摘要请求不可借用此权限；过大的历史只在宿主表面替换完整可裁轮次，不删除原始 JSONL。
- 私有 M4 工具的真实返回由 `presentationMeta` 附上受控调用号、授权代和定义散列；只承认与原生工具调用有准确引用关系、同会话同回合且当前授权仍有效的结果。不从文本反推工具回执。

- **实际发送的边界**：上面的 `llm/stream` 是宿主适配器交接，不等同于 HTTP。对锁定的原生 DeepSeek 官方密钥/账号路线，额外使用两处已核实的扩展：序列化 Messages 请求体时计算 UTF-8 字节、摘要及 Token 预算；原生适配器每次真正 POST 的同步头回调再次核验修订、控制意图、工具原授权代及恢复代。失败立即取消同一信号，不添加自定义请求头。项目 profile 仅关闭可选包清单上报；运维请求排除上传原始会话日志，普通会话保留宿主正常行为。实际扩展组合或路线身份不受本版支持时，运维请求明确报不能安全发送，普通会话不受限。精确 POST 守卫的证据为本地 HTTP，不是付费线上模型测试。
- **兼容提供方**：锁定的 `llm-pi-ai` 适配器支持目录提供方及已配置的兼容提供方。只有通过服务归属与 profile 核验的路由可选。宿主在交接时度量请求信封；适配器的 `llm-pi-ai/request-headers` 在调用 SDK 前同步复核身份、信号和当前授权，失败不发，不在请求里添加项目内部头。没有声明输出上限时，保守预留窗口的 25%（不超过 16,384），并把该上限实际传给适配器，非文本或窗口不足的模型不能保存。试答不带真实会话或工具。此通道的摘要是宿主信封摘要，不是 SDK 序列化后或网关翻译后的 HTTP 请求体摘要。
- 每个宿主准备尝试对应 `rsi_wire_attempts`；同一次尝试可能经历多次发送门禁并留下多条 `rsi_transport_proofs`。armed 表示本地准许发送，不能证明服务端收到。进程被终止后未收尾的记录标为结果未知，不推断完成，也不重放。宿主原生 fork 有时没有父会话编号；即使表面只剩压缩摘要也检查真实继承日志，不能把运维上下文带入普通会话。
- `cluskit.rsi.admitMaterial/readMaterialChunk/stageArtifact/previewPublication/confirmPublication/rejectPublication/reconcilePublication/verifyAcceptance` 均只接受 owner；会话身份与本地工作目录由宿主解析，不由浏览器传入。运行目录严格跟随 `workingDirectory.get(session)`，拒绝把远程环境误判为本地。24 小时预览绑定原件、目标、旧 SHA、意图与修订；同目录暂存，覆盖时先捕获并复核旧目录项，再使用无覆盖的原子发布，避免竞争覆盖第三方内容。失应答只按原请求、受控 inode 与 SHA 查证；验收再读全套输出。受控工作区、MCP 及私有工具均不向普通会话开放。
- 已签 Skill 私有投影只在 `$DSH_HOME/cluskit/skills-private/<摘要>/SKILL.md`，不加入普通会话的原生 Skill 扫描根。允许在解除恢复隔离后从签核证据重建同一不可变正文；备用目录、HTML/SVG、Shell 与其余惰性资源不进入可调用 Skill。

### M9：助手会话与任务清单的实际前端/服务端契约

仅受信 owner 的原生 Typert 连接可用 `cluskit.ui/<方法>`（`/api`，参数包在 `args.request` 内）。这五个入口不是模型工具，普通会话不会因此获得操作权限。客户端传入的会话 ID 仅用于定位，不能声明自己是助手。

| 方法 | 输入 | 权威结果与拒绝条件 |
|---|---|---|
| `state` | `{sessionId?}` | 全局返回固定入口身份、待办数和恢复状态；仅与持久助手 ID 匹配时返回任务树、模型策略和全量统计。验收数按当前有效验收签核，不把任务完成当验收通过；待办列表的条数上限不影响总数。定位只能使用同任务、同会话真实存在的回合。未知/普通会话不返回业务详情。 |
| `openAssistant` | `{}` | 建立或打开唯一原生时间线；再次点击及重启不产生第二条。已落盘的助手用原生 sessionQuery 只读核验 ID 与非派生身份，不因浏览历史抢占 JSONL 写锁；真正发送消息仍走原生写锁。只有宿主明确返回会话不存在才创建已预留的新身份。恢复隔离不允许创建或重新绑定，仅允许核对既有记录。 |
| `stagePolicy` | `{sessionId,mode,expectedRevision}` | 比对最新修订，只暂存下一回合偏好；同一修订的重复选择不叠加变更；过期、隔离或跨会话请求拒绝。 |
| `control` | `{sessionId,taskId,intent,expectedControlRevision,reason}` | 对指定任务执行已实现的暂停、继续或停止控制；不以列表次序推断对象，不释放缺乏证据的物理占用。 |
| `submitFollowup` | `{sessionId,taskId,requestKey,expectedControlRevision,expectedRevision,content,materialIds?}` | 只向同会话的确定任务提交，引用材料必须属于该会话；暂停时仅排队，不提前唤起执行。 |

后续右栏/设置接收已校验来源的目标导航（不授权操作）：`cluskit-ui:task-detail` 携带当前会话与任务 ID，`cluskit-ui:settings` 携带目标子页。处理方须重新按当前可见会话核对对象。任何业务写入仍走上述或相应领域的受控 RPC；浏览器事件不是授权依据。

### M11 原生设置与配置边界（锁定宿主实码）

- `settings.section` 是 root/list，由 `settings.section.view` 按 ID 挂载，页面只收到 `close()`。导航图标是同 ID 的 `settings.section.icon`。设置面板为宿主唯一的导航和弹窗，不存在任意插件可调用的全局 `ctx.settings.open()`。模型策略菜单内的「配置」和隔离提醒使用原生设置入口与本插件的 section 导航；不能依靠浏览器事件取得业务权限。几何以宿主原生宽 824px、自适应视口高度为准，不克隆一个固定框。
- MCP 配置预检与登记都不接触对端，显式握手和同步之后才有可审查工具；连接修订、工具签名及人工授权分开。普通会话不因设置保存自动获得工具。SSH 逐个验证目标与跳板，分别使用明确指纹、严格的 known_hosts，或经逐端点风险确认后显式跳过（`hostKeyCheck: false`，列表与表单持续标注未校验身份）；SSH 远端不支持发送任意环境变量，仅本地 Stdio 支持环境名称白名单。秘密只在显式保存时送达，列表不回显秘密；版本冲突保留非秘密草稿并重新预检。
- `cluskit.ui/policySettings`、`savePolicySettings`、`probePolicySettings` 都在 owner 端检查权限。模型目录由与宿主原生模型页相同的 provider/model 服务读取，实际能力以最后一次发出请求的物理发送边界为准。Router / Worker / Eval 连同推理强度以一个修订暂存，下一次真实助手回合才采纳；设置不会中断在途回合或改变普通会话。显式试答只发送固定的无工具、无会话内容短句；不证明模型能进行工具调用。
- `cluskit.store/status|backup|restore|releaseQuarantine`：运行中可由本人预览离线命令，或在支持独立维护进程的环境明确确认 `schedule`。后者把一次有期请求存入实例私有维护队列并启动专用 Node 子进程（无 shell）。工作期间不复制、不覆盖、不停止宿主；15 分钟内由本人停机后，重取真实排他锁，在锁内核对原实例/代际/当前请求，恢复另校验所选清单摘要。等待中可由 `cancelScheduled` 取消；生效后由维护队列记录实际 v3 结果而非预先报成功。受 systemd 整组回收或缺少独立 Node 能力时明确给出手工 CLI，不假设后台进程可存活。v3 产物为带清单的目录，不是原型示意压缩包。手工释放必须复核实际恢复代数、当前未结任务和环境摘要并记录说明；不会恢复旧工具授权、重派发、旁路外部查证或释放物理占用。定期操作遵循同一离线维护窗口，未部署外部调度时不宣称已配置自动备份。
- `cluskit.rsi/previewImport`、`commitImportDraft`、`bundleDetail`、`readBundleFile`：只处理显式选择的文档/目录/ZIP/批量文件字节，不将浏览器本地路径当作服务端读取授权。预检绑定版本、内容和作用域，编辑后重新预检。资源和原文只读且惰性；普通会话不会自动得到导入内容。
- 同一受控 MCP 子页折叠区可登记定时发现计划，默认不启用。服务器在 `saveDiscoveryPlan` 复验来源、版本与三项专用只读工具摘要，操作者逐次核对目标、时区、Cron 与漏跑策略。仅登记不开启扫描；即时扫描和手工入库仍在助手右栏，普通会话没有新增入口。

### 并发流式输出与方案 3 接口补充（schema 42–43）

- **`cluskit.ui/assistantStreams`**：入参 `{ sessionId, after?, taskId? }`（长轮询最多 10 秒；`taskId` 可选用于右栏活跃任务卡按任务过滤）。返回 `{ cursor, streams }`，每条 `Snapshot` 包含 `sessionId`、`messageId`、`attemptId`、`seq`、`time`、`text`、`status`（`'streaming'|'settled'`），以及可选字段 `label`、`streamKind`（`'chat'|'task'`）、`threadKey`、`inputId`、`taskId`、`anchorMessageId`、`origin`（`'status'|'budget'|'model'|'receipt'|'prompt'|'record'`）与 `truncated`（单条正文上限 48 KiB）。`resolveOrigin` 按 `message_id` 回查 `assistant_chat_jobs`（`failed` 标为 `'status'`，其余标为 `'model'`）。
- **`rsiEval.manifest.streamAssistantChat`**：供 `plugin-ops-ui/src/assistant-chat-workers.ts` 并发运行无工具对话回复，使用独立 `chatSlots` 池（并发上限 `Math.max(2, Math.min(8, max_resident ?? 3))`），与 `model_slots` 解耦；强校验 `tools: []`、`sessionId === undefined`、纯文本消息、上下文上限、`envelopeProof` 与 `proof.sequence === 1`。
- **模型策略分工语义更新（方案 3）**：在 `staged_routing`（智能路由）模式下，`router` 负责快速意图分拣、任务索引检索与派发（不直写长篇回复）；`worker` 负责并发流式回复自由对话（`assistant_chat_jobs`）及执行复杂任务（未单独配置 `worker` 时自由对话回退到 `router`）。`single_model` 模式下对话与任务共用 `worker`；`deterministic_only` 模式下不调用模型。
