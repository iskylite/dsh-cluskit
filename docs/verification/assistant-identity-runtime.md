# 逻辑助手与展示会话换绑

schema20 已落地并完成本项验收：构建、TypeScript 和全量 100 个文件 / 866 项测试通过；实际 Chrome 的完整换绑场以及稳定布局、模型字节隔离断言通过。验收日期为 2026-12-11。完整 P0–P7 仍未签收。

`Task.session_id` 保留原始来源，逻辑助手 ID 与当前展示绑定独立保存。换绑只切换展示及 owner 入口，不重新受理输入、不迁移合同、不重派 Run，也不改变在途执行的 Assignment、恢复代际或预算。

## 权威与公开入口

`logical_assistants` 保存逻辑身份，`assistant_display_bindings` 保存当前展示 Session 和单调修订，`assistant_session_members` 保存可信历史来源。Task、材料、输入、Source、投影和 Router 使用不可变对象 owner 记录；会话成员关系不能收进目标窗口原有的普通数据，也不能把退役窗口后来产生的普通工作提升为助手工作。

`mcp_session_authority` 继续表示当前展示的精确 MCP 权限。换绑事务同时保存展示修订、旧原生历史截止点和不可变幂等回执。原展示失去助手业务权；普通聊天继续沿用退役历史裁剪和私有上下文隔离规则。历史可以在原窗口显示，不代表它进入普通模型请求。

公开请求为 `rebindAssistant({expectedSessionId, expectedBindingRevision, requestKey})`。宿主在创建新原生 Session 前核对持久回执；相同请求丢回执后的重放不会创建第二个窗口。新动作核当前展示、修订、原生窗口空闲及恢复隔离。历史回执不会回滚后来发生的换绑。

生产宿主创建新的可信原生展示 Session，旧成员或退役展示不能作为新目标，A→B→A 循环明确拒绝。后台 Router/Worker 继续核原有注册身份、Assignment/fence 及精确对象归属。原 Worker 的 unknown 预留跨换绑与恢复保留；同一活动 Router epoch 能处理新展示输入，新 Task 记录真实的新来源。

换绑已有公开 owner RPC，目前没有新增产品菜单。普通窗口不获得 Task/材料/Source 业务权；已明确向普通会话开放的只读工具继续遵守原授权。通用设备写入不在本项开放。

## 材料、发布与恢复

新展示读取原合同材料时，native 附件使用不可变来源摘要、受控相对根和文件身份；legacy 材料使用原 Session 的实际目录或最后的持久 `workspace-root/change`。同名新目录文件不能替代旧原件，远端环境不退化为本地目录猜测。

发布预演包含展示 binding revision。旧 pending 预演不能在新展示复用批准；重新预演仍指向原 Task 目录，并核原合同、generation、control、文件身份与效果。查证已经发生的效果不被包装成一次新执行。

恢复始终保护逻辑身份、当前绑定、成员、换绑回执及 retired cutoff，即使没有业务待办也不能恢复旧展示权限。未结认知闭包额外保全对象 owner、逐展示投影投递和活动 Router；同一 binding 下认知已结清、模型用量已知的人工复核回滚继续可用。实际 schema19 旧档可升级到20；升级后不能再次用不含身份事实的19档覆盖当前身份。

## 原生 UI 与实际浏览器

继续使用 Harness 的 Shell、InputHub、原生 user/assistant 聊天节点和组件。纯历史 renderer 改为插件生命周期注册，退役窗口保留自己的不可变记录；助手业务 dock 和按钮仍只对当前展示启用。跨来源 Task 在新展示清空无效的旧 Turn 锚点，原 Task 记录不变。

逐图验收发现刷新后的原生会话根容器实际横滚32px。稳定字体、无轨道动画、连续两帧几何均已成立，window/document 没有横滚；原生宽度把手在424px面板中产生582px溢出，`overflow:hidden` 的布局根仍允许程序性滚动。具体触发这次滚动的焦点事件没有采样证据，未作为已证因果。

现有固定版本 conversation 补丁仅为活动态 `ConversationRoot` 增加 `hidden→clip` 的源码与发布 CSS 修复。原 JSX、InputHub adapter、宽度调节、聊天纵向滚动控制器均保持。补丁从 pristine 包重放后，371 个文件与实际安装逐字节一致；逆替换发布包中该唯一 CSS 规则，字节哈希等于修复前 adapter 包。证据见 [native-clip-integrity.json](evidence/assistant-identity-20261211/native-clip-integrity.json)。

最终 [实际 Chrome 场](../../tests/e2e/assistant-display-rebind.spec.ts) 使用1280×820、devicePixelRatio=1，测试24.2秒、总45.7秒，通过：

1. 原生输入受理、持久 Question、原生卡片暂停，真实已应用 run_result 生产 Source/context。
2. 公开换绑丢回执后同体重放；Task/合同/Run/原来源/Source事实不变。换绑本身不派新工作。
3. 旧展示与普通窗口的业务 RPC 拒绝；旧窗口通过原生 InputHub 普通聊天与辅助标题请求均无私有原话、Question、Task/Run/Source ID 或 Worker runtime-context。原历史气泡继续显示。
4. 新展示打开同一 Task、回答原 Question、保存补充并显式恢复；后继 Worker 读取 Source context，报告进入待验收，背景被确认已读。这里没有自动验收报告。
5. 刷新及再次重放保持同一业务记录，不增加模型请求；普通聊天输入没有进入 Router/Worker。
6. 四个截图阶段的原生 root.scrollLeft 均为0。答题与刷新后的标题、内容和InputHub坐标一致；独立内滚动区仍为auto，隔离原生CSS验证中纵向scrollTop=120及sticky正常。

最后场发送7次**本地回环协议**HTTP：Router1、Worker4、普通聊天1、辅助标题1。实际正文、字节数与SHA-256已保存，主线程独立重建全部7份哈希和长度一致。不含headers或认证数据。这不是实际magpie消费或设备验收。

- [最终恢复报告截图](evidence/assistant-identity-20261211/final/display-rebound-restored.png)
- [旧窗口保留历史及普通聊天截图](evidence/assistant-identity-20261211/final/retired-display-ordinary-native.png)
- [最终布局测量](evidence/assistant-identity-20261211/final/native-layout-evidence.json)
- [实际回环请求正文与哈希](evidence/assistant-identity-20261211/final/model-wire-evidence.json)
- [最终结果与范围](evidence/assistant-identity-20261211/final-result.json)
- [最终全量回归](evidence/assistant-identity-20261211/regression-final.txt)

## 故障证据与验证边界

首轮全量为852过/14失败，原日志和 [首轮结果](evidence/assistant-identity-20261211/first-result.json) 保留。负责人逐项核对后，以合法绑定/真实对象创建、不可变引用语义、正确恢复读取home和更早身份保护调整旧fixture，未放宽对象授权。实际产品修复另有原历史 renderer 生命周期及原生 clip，未通过改掉原断言取得成功。

首个浏览器场发现历史气泡消失；随后业务通过场的HTTP附件未持久，已修为finally显式写文件。首个失败场的raw HTTP没有保存，不能补称已有。逐图发现的 [横移测量原件](evidence/assistant-identity-20261211/native-layout-before-fix.json) 与 [失败截图](evidence/assistant-identity-20261211/native-layout-before-fix.png) 同样保留。最终图和HTTP证据来自修复后的新完整场。

专项包括存储/恢复194项、公开宿主2项、RSI93项、独立身份9项、MCP及既有真实stdio28项、native adapter/composer/timeline20项，均已纳入最后全量或独立注明；这些数字有重叠，不相加冒充总数。[独立审查](assistant-identity-review.md)记录了四个实际边界缺口及修复。

schema20 [零模型Source预检查](evidence/assistant-identity-20261211/source-prepare-schema20.json)通过真实公开资产/拓扑API生产2个领域漂移与1个SourceEvent，物理发送0；临时host、转发器和profile已清理。此前真实group/mxflash的5次Source请求产生于schema19，原失败和离线审计纠正见[Source实机记录](assistant-source-live.md)，不冒充本次schema20的真实模型发送。

旧 `usability-latest-title.spec.ts` 前半使用已退役的助手自由原生认知协议，尚未迁移，未列为本轮或整套历史E2E通过。当前场独立验收退役窗口普通聊天与辅助标题的字节隔离。生产daemon/Watchdog、统一动作授权与发行交付仍按[总体进度](assistant-implementation-progress.md)保留未完成状态。本轮未访问205、启动硬件负载或提交commit。
