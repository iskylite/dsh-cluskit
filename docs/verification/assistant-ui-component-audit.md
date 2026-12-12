# 运维助手 UI 组件与操作位置审计

**2026-12-12 17:26（UTC+8）｜HEAD a4fdae159eeffb426eb7f5955197924a49e1e352 + 本地工作树**。这是并行开发中的静态切片，不是 HEAD 发行状态。末表按源文件指纹定位，不将后续变更倒算为本次验收。下文行号相对 `packages/plugin-ops-ui/client/`；未改设计原件、锁定宿主、实现或验收矩阵。

## 结论与范围

1. **先修操作位置**。任务清单已缩到查看入口；中央业务卡仍直接展示操作表单，输入区和空白页还有“继续判断/结束未明判断”。用原生 Modal 弹出并不等于放进原生右栏。
2. **按能力复用，而非按外观判断**。本轮没有裸 select。38 处 DshSelect 引用共用原生 Menu、Button 与 selectedId；没有必要另造下拉。5 个裸按钮有直接替代；1 个 radio 定义、2 个多行输入定义、1 个全屏 dialog 需要逐项核对语义，不能把 9 处都等同于 9 项违规。设置里还有三个真 Button 拼成的选项切换器，单看 HTML 标签会漏掉它。
3. 扫描 packages 下第一方 UI 生产入口、公开贡献和 bundle 组合：插件前端集中在 plugin-ops-ui/client，bundle-cluskit 组合宿主与插件，不另计编译副本；未发现其它第一方插件自建第二套助手页面。覆盖当前 28 TSX、14 TS（含声明及正在接线的 card-review.ts）、14 CSS。锁定的 third_party/deepseek-harness 仅用于核对导出、组件行为和用法，不算缺陷。
4. 采用 TypeScript AST 枚举 JSX 起始/自闭合标签、追溯命名导入及别名，另核对包装器、动态元素、插槽注册、事件、选择器和样式。统计为静态调用点，不是屏幕实例数，亦不代表运行成功。直接引用官方 Button 189、Input 13、Checkbox 17、Modal 11、Tag 25、SegmentedTabs 2、DisclosureRow 3、InlineEditor 1、Menu 1、StateDot 1、Tooltip 1。业务语义结构含 ul 22、ol 4、table 5、svg 5；静态 role=status 62、role=alert 14（另有动态表达式），不能机械地替换为提示气泡。
5. 局部证据：17:25 独验回传 `/tmp/dsh-dual-owner.jxkjvmuk/{input.sha,m9-native.*,m11-policy.*,m12-g7-navigation.*}`，三次 Web 各 1/1，client.js 6690c20889e8796dd2cec65211a947dac00020bc541e0a3a9e92960cd9bf9b0b，仅对应当时任务清单、选择器和导航；本审计不重跑、不累计、不将其算作本轮卡片迁移、Desktop 或现场验收。

## 官方可用能力

公共入口为 `@deepseek-ai/dsh-client-ui-primitives`，宿主证据根 `third_party/deepseek-harness/packages/client/ui-primitives/src/client/`。行号与下述对应；不要从宿主私有源码深导入。

|原件与证据|可复用边界、第一方样例|
|---|---|
|index.ts:8–38，Button.tsx:11–27|Button（原生属性、ref）、Input、Checkbox、Switch、StateDot、Tag、Pill、DisclosureRow、TextShimmer、SegmentedTabs、SegmentedControl；任务行 index.tsx:179/187/189，设置 settings.tsx:48，领域 action-task.tsx:73–81。|
|index.ts:39–43，Menu.tsx:208|Menu、MenuItemButton、MenuSurface、MenuGroup；dsh-select.tsx:59–84 已将 selectedId、disabled、锚点 Button 与原生选中标识串起来。不要追加手画勾选或平行 listbox。|
|index.ts:46–56/76–79，Modal.tsx:25–26/34–52|Modal、RiskConfirmation、Tooltip、HoverCard、Toast。headless 是官方允许的无标题框架；能用默认标题/关闭/页脚时不重复实现。RiskConfirmation 的复选确认不等于业务分阶段授权。HoverCard 不是一个审批卡外壳。|
|index.ts:87–95，InlineEditor.tsx:6–24，SegmentedControl.tsx:15–26/111–131|SettingsForm、SettingsValueField、SettingsSecretField 依赖设置模型；InlineEditor 是自动聚焦、Enter 保存、Esc 取消的编辑交互。SegmentedControl 是 tablist/tab，支持禁用单项，不是 form radio。|
|index.ts:100–145、icons/index.tsx|JsonTree、JsonBlock、CodeBlock、DiffBlock、MarkdownText 等按输入类型选择；公开图标包括 IconChecklistOutlineRegular、IconAgentPresetOutlineRegular、IconWarningOutlineRegular、IconSlidersTwoOutlineRegular、IconFullscreenOutlineRegular。|
|@deepseek-ai/dsh-client-ui-action-cards/client；@deepseek-ai/dsh-client-ui-sidebar-right/client|前者 ActionCardRegistry 负责卡片注册，后者提供右栏 tab 注册/打开与槽位。biz-cards.tsx:198–235、dock.tsx:14–30/32–57/74–94/143 是具体接点，二者不自动互换。|
|本次未见直接同类导出|未见通用 Select/Dropdown、Radio、Textarea、通用业务 Card、List/Table、EmptyState、业务拓扑/热力图、ContextMeter 的公共原件。先组合可用的公有原件；确实无法保留所需语义才留窄适配，并记录原因和验证，不以 CSS 同形冒充原件。|

## P0：中央、输入区和右栏

|位置和证据|当前实现与缺口|最小变化和验证|
|---|---|---|
|中央入口 native-assistant-composer.tsx:26–32，index.tsx:256–266，ops-error-view.tsx:28–43|沿用宿主输入/提交桥、原生会话、错误视图回退。不是独立输入框。|保留消息提出、附件、简短答复和回执；普通会话不得挂运维清单或接管提交。验证 m9-home-isolation、m9-native。|
|中央卡 biz-cards.tsx:20–32/198–235|ActionCardRegistry 是公共扩展，conversation.chat.turnTail 与保留卡内容由插件绘制。8 类卡、19 个文案键含兼容和关闭，非 19 个权限。|保留标题、短摘要、状态、过期说明、只读来源/结果和“右侧查看”。非本插件卡回原渲染。不要给过期或未核实的卡造操作。|
|中央卡 biz-cards.tsx:55–72/121–127/159–169/171–177|步骤、参数、变更/回退、发现多选、服务交付、工具授权、发布差异及通用动作均在中央；Checkbox、Button 为原件但位置不符。|复杂细节和有业务效果的动作收进右栏同卡页；中心只保留导航。按服务端 action 清单显示，保留所有确认条件、局部禁用和结果回执。|
|中央卡 biz-cards.tsx:128–158/170|当前 provider 审核和详情使用中央 Modal，图表也可直接展开。|首审表单、批准/拒绝、后续变更确认移右栏。最后确认如仍需弹层，由右栏动作触发，不用 Modal 假装侧栏。图表缩成摘要及打开已有 perf-chart。|
|右栏 dock.tsx:25–28/32–57/74–108/143，card-review.ts:5–8/19/28/56/80|既有 targetOf 只接 sessionId + taskId，不能表达无任务发现/MCP 卡；新 CardReviewGate 文件正在接线，非已验入口。|新增受控 review tab，按 sessionId + cardId + action 身份重读 cardView，用原 actCard、审核摘要、原幂等键和所有权；事件只做导航。无右栏/切会话/换代/隔离/过期时停止，禁止退回中央执行。关闭恢复焦点。|
|卡片门禁 ../src/cards-domains.ts:186/213/236/242/255/266/301|授权源是服务器 view.actions，非文案表。|验证首审零派发→独立授权→第一确认零操作→第二确认唯一操作；丢 ACK 只按原键、跨会话拒绝、过期无动作、accepted 不等于 activate；不复活旧 lock_and_start。|
|输入区 index.tsx:159–196/266，右栏 dock.tsx:106–134、dock-followup.tsx:74–87|当前 TaskDock 已是 DisclosureRow + StateDot + 标题 Button，只读清单和跳转。右侧补充走 InlineEditor/Input/Button。|沿用 B10，不另开同文件改动。验空态/展开/详情、无右栏提示不写、提交重试不重复、定位原消息、普通会话隔离。|
|输入区与空态 index.tsx:267/274、assistant-recovery.tsx:69–106|另一独立挂点，公开 Tag/Button 中仍直接 retryAssistant、resolveRouterAttempt，并非清单本身。|保留待判断数量和回执；重试、核对未明尝试移入按 session 绑定的右栏，无 taskId 仍可查同一请求。验恢复、重复点击、换会话、隔离及不可用无写。|
|空态及会话面板 index.tsx:199–219/222–228/273/276|ActivityTree 在两处复用；右栏打开失败还会展开只读任务号/时间与定位，非直接写。|严格右栏详情时改为解释性状态，不派发，不伪造完成。验证 m11-navigation、m12-g7-navigation。|
|非活动旧入口 biz-cards.tsx:238–256，benchmark-draft.tsx:74–123|CardSources 未见生产调用，含三处 DshSelect、两处 Modal 关联旧组件。|不把孤立声明算作当前可用功能；不借改样式重新挂旧审批。|

## P1：通用小控件、设置与展示

|位置和证据|判定与最小修复|验证跟踪|
|---|---|---|
|composer 策略 policy-picker.tsx:12–14/29/39，公用 dsh-select.tsx:46–84|38 个 DshSelect 引用（业务 23 含旧入口 3，设置 15）。本次取样已用 Menu.selectedId + Button + IconChevronDown，保留公开 Menu 的选中、键盘与关闭机制；自身只负责值映射、可选说明、页脚及 portal。|m11-policy、m9-policy-picker-model、m11-discovery：Enter/方向键/Esc/回焦、禁用、pending 不发起、菜单不溢出。|
|助手入口、空态、面板 index.tsx:56–60/114/124/207/214/245，style.css:53/58–62/79/84–89|4 个裸 button → Button，Badge → Tag，图标换公开 AgentPreset、Warning、Checklist 等实际使用项；去掉自绘交互/双套硬编码颜色，保留截断和布局。|m9-native、m12-g7-navigation：恢复跳转、重试、定位、焦点、窄屏、浅深色。|
|composer 的测量入口 context-pressure.tsx:36–46|第 5 个裸 button → Button；现有 Modal 已为原件。仅有测量时显示；比例圆环不是固定图标，暂无公开同类，无需凭空引入任务级上下文。|m12-g7-native、普通会话与无量测不误显；检查 Enter/Esc 和读屏名称。|
|右栏任务、调查、服务与监测 action-task.tsx:66–81、runtime-task.tsx:41–45/140–166、incident-investigation.tsx:20–72、health-monitor.tsx:84–96、serving-plan.tsx:107–119|原生 Button、Input、Checkbox、Tag、Modal 及共享选择器已按各处接入。保留右侧入口和最终确认，勿改为从中央弹出同一表单。|m10-native、assistant-health-monitor：无授权和过期拒绝、焦点回原位、条件变化不沿用旧确认。|
|公用展开和确认 ops-content-controls.tsx:7/20–36、settings-controls.tsx:9/32|OpsDisclosure 与 SettingsDisclosure 真实复用 DisclosureRow；SettingsInput 转发到 Input，ConfirmAction 组合 Button + Modal，保留域确认绑定。|核展开状态、受控/非受控、键盘可达和不可重复提交。|
|业务/设置多行 ops-content-controls.tsx:13、settings-controls.tsx:15|OpsTextArea 5 处、SettingsTextarea 9 处。单行换 Input，独立短编辑考虑 InlineEditor。没有公开任意多行原件时合并单一窄适配；保留多行文本、JSON、IME 与回车不提交，不能造第二套聊天输入框。|m11-discovery、m11-backup-native、m11-mcp-native、m11-skill-import，另核右栏问答换行、限制和焦点。|
|设置 settings-controls.tsx:21、settings-mcp.tsx:135、settings-policy.tsx:30、settings-skills.tsx:111|一个 SettingsRadio 实现供三组使用。短单选可复用 DshSelect；模式含说明时可用描述项。需要原生表单 name/checked、方向键语义时保留 fieldset+legend+radio 窄适配。不能把 tablist 当 radio。|m11-mcp-native、m11-policy、m11-skill-import，验证组标签、初选、锁定和切换不误提交。|
|设置 settings.tsx:20–21/48–53/68–71|settings.section 与 SegmentedTabs 已复用。自绘设置图标 → IconSlidersTwoOutlineRegular；保留 data-cluskit-settings-glyph 导航标识和原生 section；不替换宿主品牌。|m11-navigation：从策略与恢复进入，普通会话不串路由。|
|设置 settings-skills.tsx:33–38/177–181、settings-mcp.tsx:39–41|两处使用 headless Modal，额外绘制标题/关闭。能原样保留忙态阻止关闭与焦点时用默认 title/closeLabel/footer；Skill 三枚 aria-pressed Button 是互斥页签，换 SegmentedControl（单项 disabled）并联动面板。|m11-skill-import、m11-mcp-native：上一版缺失时禁用差异页，忙态、Esc、回焦，不作写操作。|
|图表 chart-view.tsx:13–58，chart-plot.tsx:95–114/161–174，chart.css:23–26|唯一裸 dialog 以 showModal 在位全屏。优先用原生 Modal headless 并外提图表交互状态，避免 portal 重挂丢选点；若公开组件确实不能保持视口才限定例外。放大图标用 IconFullscreenOutlineRegular；多数据系列按钮是多选，热力和数据表为切换，不能全改 tab。|m10-chart、m12-chart-fullscreen：采样点、图例、矩阵键盘、放大/缩小、焦点与滚动，Esc 依次关闭菜单、图表而非误关右栏。|

## P2：独立候选，非当前写门禁失败

- **暂停与待确认可并存**。M9 的“1 待确认”与“已暂停”分别来自 `../src/service.ts:26/53–54` 的 needs_confirmation 汇总和 `model.ts:75–76` 的暂停优先级。建议保留已有主 StateDot，另以只读 Tag 显示待确认，或在右侧显示双状态。先核已有逐项字段，不能用汇总数推断某一项；不改变审批状态，不挤入本批。
- **回执与文本**。settings-mcp.tsx:198/201/280 的结构化 JSON 优先 JsonTree/JsonBlock，非 JSON 的预览不能强制解析；settings-skills.tsx:40–56/182–185 单独评估 MarkdownText、CodeBlock 与 DiffBlock，只有能禁用不受信链接/附件加载并保留精确原文时切换。整版并排不等于行差异。dock-pages.tsx:314 原始证据的文本保持已有显示范围，不改变内容。
- **状态、列表、卡片和图形**。dock-pages.tsx:55–66/129 的 Tag 是原件；Box 14、Info 27、Wait 16、Feedback 7 是业务分区和持久状态，加载文字可用 TextShimmer，保留明确空态、重试、状态播报，不把持久错误改成 Toast。列表/表格位置见索引；保留语义列表、表头及业务拓扑 SVG :449，不用一组菜单按钮伪装数据表。图例和矩阵内操作优先公开 Button/Tooltip。
- **宿主耦合**。index.tsx:68–88 的设置跳转回退依赖按钮文案及菜单 DOM，:331–345 通过选择器隐藏助手工作区；settings.tsx:20–21/68 的定位依赖标记，session-navigation.tsx:55/133 决定普通新会话与空白页范围。单独审查是否有稳定公有导航入口，缺扩展先说明最小取舍，不直接改锁定宿主。验多语言、原生新会话、历史侧栏和卸载清理。

## 修复批次与责任边界

|顺序|责任与状态|互斥文件及交接|
|---|---|---|
|1|B10 已派，任务清单及入口/Context|index.tsx、style.css、context-pressure.tsx/.css、dock-followup.tsx、dock-pages.tsx、dock.tsx 接线由一人整合。清单已有局部 Web 证据，后续外壳不计通过。|
|2|B07 已派，选择器|dsh-select.tsx/.css 及其选择器专项测试；已有局部 Web 证据。只暴露公共适配 API，不抢设置页或图表。|
|3|B11 已派，中央卡 → 右栏|biz-cards.tsx/.css、card-review.ts 及独立审核视图；通过明确接点交给第 1 组唯一接线者，或在交棒后串行修改 dock.tsx。待新审批链真实验证。|
|4|resume_gate 已派，设置按钮/图标|settings.tsx、settings-skills.tsx、settings-mcp.tsx 与各自 CSS，同一文件内一次合并；不代表已承接所有文本/表单重构。|
|5|未分配，恢复操作位置|assistant-recovery.tsx 与新恢复页；复用第 1/3 组右栏接口，不抢其文件。|
|6|未分配，共享表单与例外|settings-controls.tsx、ops-content-controls.tsx、ops-content-controls.css；按需新建共享窄适配。设置调用方和 CSS 须等第 4 组交棒。|
|7|未分配，图表|chart-view.tsx、chart-plot.tsx、chart.css；保留独立全屏回归。|
|8|未分配，原件回归与 P2|测试专人维护 tests/ops-ui-native-controls.test.ts:10，现只拦 select/option/optgroup/details/summary；扩展 AST 校验导入来源、封装与裸交互例外。P2 各项待原文件所有者释放后单列，不混本轮。|

**验收方式**：静态源规则与真实页面分开。对变化文件重新固定 SHA；新入口需真实宿主确认中心无业务写、左右载荷同身份、快捷键及回焦、暗色与窄屏、普通会话不受影响；首审至少覆盖 assistant-benchmark-domain、assistant-node-delivery、benchmark-proposal-control 的正反向和原键核对。保留原权限与持久状态断言，只调整呈现位置。未见新的同源运行证据一律视为待验，不由统计、截图或单条绿灯代替。

**中央卡迁移的待验约定**：原消息 `[data-action-card=ID]` 内保留摘要和“查看详情”，点击后在 `[data-cluskit-dock-tab=cluskit-card-review][data-review-card=ID]` 作用域内核对按钮；图表保持原 operationId，全部图表跳 cluskit-perf-chart。不能给右栏套消息标记绕过作用域。同步关注 m12-g7-navigation、action-approval-support、benchmark-intake-support、assistant-health-monitor，尚未据此宣称已实现。

## 工作树 JSX 逐文件索引

表中原件只统计直接命名导入（含别名），不把本地 wrapper 计作原件。右列列出主要封装与结构；同一行多次出现时行号只列一次。SHA 为本次切片，不要求并行开发停止。

|源文件（SHA-256 前 12 位）|直接引用公开原件：组件与行号|本地封装、裸控件与绘制：行号|
|---|---|---|
|action-task.tsx · 1c850366ea41|Modal 66；Checkbox 73,76,78；Input 81；Button 84,109,146,149,156,157,158,160,169,176,177,180；Tag 146,148,152,164,174|DshSelect 70；OpsDisclosure 148,171；ol 153|
|assistant-recovery.tsx · 526e5a066db6|Tag 96,102；Button 97,105,106|—|
|benchmark-draft.tsx · 3ca584a1f51c|Modal 74,117；Input 77；Button 83,84,85,126,127,128|DshSelect 78,79；OpsDisclosure 123；pre 123|
|biz-cards.tsx · 8f471b3f4bba|Checkbox 125；Button 137,144,145,166,173,174,175,248,251；Modal 138|ol 57；OpsDisclosure 69,143,157,247；pre 69,71,169；meter 77；ul 125,164；BusinessBody 202；DshSelect 249|
|chart-plot.tsx · 75a5e8ce4d0f|Button 33,35,95,96,102,103,105,161,162,173|DshSelect 49,135；table 109,167；OpsDisclosure 134|
|chart-view.tsx · 837d376fffb3|Tooltip 51；Button 51|dialog 45；svg 52；DshSelect 80；OpsDisclosure 85,89；ul 85|
|context-pressure.tsx · e08de2aaeace|Modal 44|button 36；svg 38|
|dock-followup.tsx · 9ddef5462259|InlineEditor 74；Input 78；Button 80,82,86,87|OpsDisclosure 77|
|dock-pages.tsx · 0e40b401ced7|Tag 56；Button 66,168,174,181,208,209,210,211,287,288,289,300,329,337,360,362,363,364,370,427,429,433,436,437,482,484,532,536,537,538,580,594,595,597；Input 509,577,582；Checkbox 579；SegmentedTabs 638|Box 152,201,276,292,297,320,356,390,420,431,497,526,568,602；ol 153,204；Info 159,160,173,175,265,281,282,283,284,294,295,299,336,354,355,373,393,410,421,435,499,535,557,569,589,602,618；Wait 161,163,172,264,294,310,350,397,410,416,505,525,556,619,639,641；OpsTextArea 167；ConfirmAction 169,182,185,188,285,366,502,510,583；Feedback 192,212,290,374,487,514,600；DshSelect 274,391,474,476,478,480,500,507,522,573,616；ul 293,297,422,432,498,530,570；pre 314；OpsDisclosure 325,394,426,473,506,581；table 394；svg 449|
|dock.tsx · eadbfe59b14e|—|—|
|dsh-select.tsx · 89f9ea395904|Menu 59；Button 72；IconChevronDownOutlineRegular 84|—|
|health-monitor.tsx · d30dacea40e5|Modal 84；Input 89,90,91,92；Checkbox 94；Button 99,100,101,102,103,104,110|OpsDisclosure 96,107；pre 96|
|incident-investigation.tsx · 5d5c5ce0259a|Input 45,50；Button 47,54；Tag 63|DshSelect 20,57；OpsTextArea 46,72；ConfirmAction 73|
|index.tsx · 7449acfd32e8|DisclosureRow 179；IconChecklistOutlineRegular 179；StateDot 187；Button 189|svg 59；Icon 123,277,368；button 124,207,214,245；Badge 149,152；ul 151,184,203；OpsDisclosure 227；ActivityTree 228,276；TaskDock 266；AssistantRecovery 267,274|
|native-assistant-composer.tsx · 898442561cf9|—|—|
|ops-content-controls.tsx · 9cbf7cfd586d|DisclosureRow 7；IconChevronDownOutlineRegular 8；Button 26,33,34；Modal 31|textarea 13|
|ops-error-view.tsx · 324394ccf719|—|—|
|policy-picker.tsx · 24620bde85c0|IconBranchOutlineRegular 12；IconBranchOutlineMedium 12；IconLayersOutlineRegular 13；IconLayersOutlineMedium 13；IconSlidersTwoOutlineRegular 14；IconSlidersTwoOutlineMedium 14；IconSettingsOutlineRegular 39|DshSelect 29|
|runtime-task.tsx · b07bad82ba14|Button 48,76,145,151,152,170,171；Tag 140,145,154；Modal 157|DshSelect 43；OpsTextArea 45,166；ul 143；OpsDisclosure 175|
|serving-plan.tsx · a78831825fa1|Modal 107；Button 125,126,127,128,129,130,131,132,134,135|OpsDisclosure 114,121；DshSelect 119；ConfirmAction 133|
|session-navigation.tsx · 1744488f6509|—|—|
|settings-backup.tsx · 977bd624152c|Button 131,136,145,151,152,157,169,170,178,184,193,194,201,208；Tag 138；Checkbox 165,166,199|SettingsDisclosure 29,142,181,206,216；ul 30,31,155；SettingsTextarea 168,207；SettingsInput 191|
|settings-controls.tsx · d7417a60d155|Input 9；DisclosureRow 32；IconChevronDownOutlineRegular 32|textarea 15；input 21|
|settings-discovery.tsx · 9423cae2b552|Tag 115,116；Button 117,175,176,205,206,208,209,219；Checkbox 202,218|ul 109；SettingsDisclosure 172；SettingsInput 182,198,199；DshSelect 183,187,189,200；SettingsTextarea 192,195,197|
|settings-mcp.tsx · 7e83bbd5e339|Modal 39；Button 41,167,172,173,174,203,282,348,349,365,371,378,381,382,383,384；IconCloseOutlineRegular 41；Checkbox 70,138,366,368,372；IconPlusOutlineRegular 348；Tag 358,359,365|SettingsInput 32,49,273,274；SettingsTextarea 35,48；DshSelect 63,64,152,153,272,275；SettingsRadio 135；pre 198,201,280；OpsDisclosure 280；table 362|
|settings-policy.tsx · fda068eb09af|Tag 49,132,133；Button 123,129,145,155,156,163,164,166,167|SettingsRadio 30；DshSelect 52,58；ul 160|
|settings-skills.tsx · a8dad4ba81a7|Tag 32,119,121；Modal 35；Button 36,132,133,134,178,179,180,189,193,194,196,197,198,199,200,270,271,272,273,274,286,292,324,334；IconCloseOutlineRegular 36；Checkbox 120；IconPlusOutlineRegular 324|pre 56,182,184,185；SettingsRadio 111；SettingsInput 112,124,284,291；ul 187,331,339；DshSelect 261,278,281；SettingsDisclosure 268,277,288；table 268；SettingsTextarea 285,290|
|settings.tsx · 152646f8b6bb|SegmentedTabs 48|svg 71|
