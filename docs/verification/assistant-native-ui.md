# 个人运维助手原生 Harness UI 接回记录

日期：2026-12-11。依赖固定为 DSH `0.2.3-alpha.4`。本记录只描述本轮 UI 修正和实际验证，不代表完整运维设计已经签收。

## 组件来源

此前助手专用 textarea 和独立时间线偏离了项目已有的原生组件路线。本轮删除该展示入口，保持现有业务受理、权限和持久化合同，通过最小适配接回 Harness。

| 界面部分 | 实际实现 |
| --- | --- |
| 输入框、编辑器、附件、发送状态 | 使用 Harness 唯一的原生 InputBar、InputHub、SessionInputShell 及原有全部子插槽；没有第二套 Shell 或复制的 JSX/CSS |
| 助手提交 | 通过固定依赖补丁提供的 `conversation.input.registerSubmissionAdapter(binding, adapter)`，将精确助手会话的原生默认提交接到 `admitAssistant`；普通会话保持原默认提交 |
| 消息历史 | `uiConversation.events.register` 将不可变插件记录映射到已有 user / assistant-step 聊天渲染器；沿用原生历史、滚动和布局 |
| 问题与验收 | 使用原生 Button / Tag、已有 DshSelect / OpsTextArea 和既有业务卡片容器；保留问题/报告精确版本与 owner 决定 |
| 附件 | 使用原生上传、收据、附件存储和流式读取；导入既有材料快照后再提交文字 |

固定版本没有通用公开的 plain-submit middleware。曾尝试直接组装导出的 InputBar，但真实浏览器发现子插槽声明冲突；去掉声明又会丢失合法渲染能力，因此该路线已撤掉。最终采用受控 `pnpm patchedDependencies`，给固定包的 InputHub 增加公开、按精确 retained binding 绑定且随 scope 卸载的提交适配器；同 binding 重复注册会拒绝，旧会话 binding 不能替代当前 binding。命令、访问权限、ComposerBlocks 与全部原生 UI 代码不改。

补丁同时包含可审查源码、声明和该包发布的预编译客户端产物；预编译文件被压在长行中，因此 patch 大小不代表新增同等规模的 UI 代码。项目不再编译另一份原生 CSS 或 Lexical，也移除了试验路线增加的相关依赖。React、Cordis 与 primitives 继续从 Harness 模块表共享。升级 Harness 时必须复验补丁、类型和实际浏览器交互，不能假定新版本兼容。

## 受理与失败边界

同一原文和有序附件保留同一 `clientMessageId`；丢回执重试核对原输入。收到持久受理回执前，原生 Shell 不清空草稿或附件。普通会话的草稿、模型选择与提交仍走原有组件。

附件桥接只接受原生上传收据，不接受客户端路径或伪造文件引用。服务端核验真实 Agent/Session 归属、内容哈希和大小，将原件以私有快照存储，并保存收据来源。已完成批次可在 Session 重建后重新核验；未完成批次在收据失效后保持未完成，不制造成功。

当前材料支持最多四个、每个不超过 10 MiB 的既有文本格式。图片、二进制、无效 UTF-8 和活动标记内容会明确报错，草稿和附件保留。这是后端材料能力的实际限制，不代表原生附件组件已经支持全部材料类型。

## 验证状态

已通过完整构建与 TypeScript 检查。原生 API 的真实源码/发布产物 8 项、提交协议 9 项、真实附件桥接 9 项、既有工作区 13 项专项通过。原生历史注册器、组装器和聊天快照构造器另有 3 项检查。

实际 Chrome 浏览器使用 1280×820 内容视口，以下六项已通过：

1. 原生助手与普通会话的输入卡片 class、圆角、字号、内边距一致；切换助手、普通会话、插件和自动化页面时，草稿与导航隔离。
2. 无模型先受理、IME keyCode229 不误提交、服务器已提交但回执丢失后同键同体重试、数据库仅一条原始输入，以及重开恢复。
3. 真实 owner 受理及 outbox 生成 12 条插件历史，原生聊天跨刷新恢复，无假模型 Turn 或费用。
4. 原生文件选择器上传文本，核验材料 hash/长度/MIME、来源、批次与 input 引用；伪装成文本的二进制明确拒绝，原生草稿和附件保留。
5. Router 实际回环 HTTP 断流，owner 结束未明判断后明确重试，只多发送一次，unknown 用量与原件保持。
6. Worker 提问、owner 答复、ready 报告和精确版本验收，真实 Run/Assignment/Question/Acceptance 及计费审计一致，槽峰值为 1。

待判断状态区最后复用既有任务面板宽度和紧凑行布局，对齐后重跑第 2 项通过。所有截图已实际查看。普通/助手空白页见[普通会话](evidence/assistant-native-ui-20261211/ordinary-native-composer.png)、[助手会话](evidence/assistant-native-ui-20261211/assistant-native-composer.png)；实际消息和状态见[无模型受理](evidence/assistant-native-ui-20261211/assistant-native-no-model.png)、[历史恢复](evidence/assistant-native-ui-20261211/assistant-native-history.png)；业务交互见[任务提问](evidence/assistant-native-ui-20261211/worker-question.png)、[待验收报告](evidence/assistant-native-ui-20261211/worker-ready.png)。

原生 UI 接回阶段的证据：除 InputHub 外，发布客户端 bundle 与原包字节完全一致；另有 90 个原有源码文件完全一致，未改 JSX 或 CSS。校验结果见[组件完整性证据](evidence/assistant-native-ui-20261211/native-component-integrity.json)。以上是浏览器验收，不替代桌面发行、真实模型或现场设备验收；回环模型场使用明确的协议替身，未访问 205。


## schema20 后续原生修复

活动任务展示换绑已通过[原生产品验收](assistant-identity-runtime.md)。纯历史 renderer 使用插件生命周期，退役窗口仍显示自己的记录；消息仍交原生 user/assistant 组件呈现。逐图复验发现原生 active ConversationRoot 可横滚32px，现仅在固定conversation补丁中将该布局根的overflow从hidden改clip，源码及发布CSS同步；InputHub/JSX/宽度控制和内聊天滚动未改。此前“CSS未改”是上节原生接回阶段的历史事实，不代表此后没有这条修复。

新补丁hash为`6a7a57625643a62e69ffb71ad3bb25201270cdff1bd7121b8de7525f2953eff1`；pristine重放与安装371文件逐字节一致。修复后完整构建、100文件866项、TypeScript及原场业务/字节/同尺寸布局断言全部通过；最终恢复截图已实际查看，无原横移或裁切。证据见[原生补丁完整性](evidence/assistant-identity-20261211/native-clip-integrity.json)和[最终布局](evidence/assistant-identity-20261211/final/native-layout-evidence.json)。
