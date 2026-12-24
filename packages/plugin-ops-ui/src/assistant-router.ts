import {resolveClusterScope,resolveQuoteReplyTier} from './cluster-scope.ts'
import {assembleWorkingContext} from '@cluskit/plugin-rsi-eval'
import {evaluateAssistantPolicy} from './assistant-permission.ts'
import {domains,intents as businessIntents,workModes} from '@cluskit/plugin-ops-store'
import {assetFactsIn,formatAssetFactsTable,platformFactsIn,platformCatalogAnswer,taskSummariesIn,formatTaskSummaries,inlineAnswerQuestions} from '@cluskit/plugin-ops-store'
import {confirmFileReview,readPrefix} from './assistant-file-review.ts'
import {canPreview,conversationText,observePublicReply} from './assistant-public-reply.ts'
import {normalizeEscapedNewlines} from './markdown-normalize.ts'
import {assistantStreams} from './assistant-streams.ts'
import {prepareWorkspace} from './private-workspace.ts'
import {types} from 'node:util'
import type {Context} from '@deepseek-ai/cordis'
import type {Agent,AgentHandle} from '@deepseek-ai/dsh-agent'
import {MessageId,type UserMessage} from '@deepseek-ai/dsh-llm'
import {SessionId} from '@deepseek-ai/dsh-session'
import {BasicCompactionEngine} from '@deepseek-ai/dsh-compaction-basic'
import {discoveryQueryReply,localReceiptKey,receiptOnly,assertAssistantDisplayIn,AssistantEntryError,RouterContext,validateAssistantFragments,assistantObjectScopeSql,MAX_RUNTIME_CONCURRENCY,defaultCpuConcurrency,type AssistantDecision,type AssistantInput,type RouterEpochRef,type RouterBatchRef,type RouterCheckpoint} from '@cluskit/plugin-ops-store'
import {z} from 'zod'
import {acceptBenchmarkDraftIn,type BenchmarkDraftPort} from './benchmark-draft.ts'
import {beginRouterPolicyIn,decodeRoute,policyState,unconfiguredRouterRevision} from './policy.ts'
import {internalSessionMeta,isolateAgentSurface} from './internal-sessions.ts'
import {intakeGaps,precheckBatchTargets,selectedTargets} from './assistant-intake.ts'
import {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard} from './assistant-intake-cards.ts'
export {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard}

const key=z.string().min(1).max(250)
const referencedTask=(batch:RouterBatchRef)=>originalsFrom(batch.content)[0]?.referenceTaskId
const businessSchema=z.object({domain:z.enum(domains),intent:z.enum(businessIntents),workMode:z.enum(workModes)}).strict()
const intentSchema=z.object({business:businessSchema.optional(),benchmarkDraft:z.literal(true).optional(),kind:z.enum(['accept','attach','query','control','revise','answer','reply','chat','clarify','ignore','unavailable']),quote:z.string().min(1).max(48*1024),
 span:z.object({start:z.number().int().nonnegative(),end:z.number().int().positive()}).strict().optional(),title:z.string().min(1).max(512).optional(),reply:z.string().min(1).max(16384).optional(),
 taskId:key.optional(),questionId:key.optional(),expectedVersion:z.number().int().positive().optional(),expectedRevision:z.number().int().positive().optional(),expectedControlRevision:z.number().int().positive().optional(),materialIds:z.array(key).max(4).optional(),targets:z.array(z.string().min(1).max(256)).max(1024).optional(),planFirst:z.literal(true).optional(),intakeKind:z.enum(['config_check','seed_capture','template_bind']).optional(),benchmarkProfile:z.string().min(1).max(200).optional(),readAttachment:z.literal(true).optional(),clusterScope:z.string().min(1).max(120).optional(),querySnapshotId:key.optional(),
 controlIntent:z.enum(['run','pause','stop']).optional(),requirements:z.string().min(1).max(48*1024).optional(),
 nodeKey:key.optional(),dependsOn:z.array(key).max(16).optional(),nodeKind:z.enum(['task','condition_branch','approval_gate']).optional(),conditionExpr:z.string().min(1).max(4096).optional()}).strict()
const proposalSchema=z.object({independentInputs:z.literal(true).optional(),decisions:z.array(z.object({inputId:key,intents:z.array(intentSchema).min(1).max(16)}).strict()).min(1).max(16)}).strict()
const searchSchema=z.object({query:z.string().min(1).max(1024).optional(),filter:z.enum(['all','waiting_user']).optional(),cursor:key.optional(),limit:z.number().int().min(1).max(16).optional()}).strict().refine(q=>q.query||q.filter)
const readSchema=z.object({ref:z.object({kind:z.enum(['task','contract','report','question','trigger','thread','operation','object','projection','checkpoint']),id:key,taskId:key.optional(),depth:z.number().int().min(0).max(4).optional(),viaSnapshotId:key.optional()}).strict(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(32768).optional()}).strict()
const output={schema:{type:'object' as const,additionalProperties:true},render:(_q:unknown,value:unknown)=>[{type:'text' as const,text:JSON.stringify(value)}]}
const FACT_TOOL_MAX_BYTES=12*1024
const FACT_TRUNCATE_SUFFIX='\n\n（结果已按路由上下文上限截断；如需完整明细请缩小查询范围或直接委托后台任务查询。）'
function boundFactResult<T extends {answer:string}>(payload:T,maxBytes=FACT_TOOL_MAX_BYTES):T&{truncated?:true}{
 if(Buffer.byteLength(JSON.stringify(payload),'utf8')<=maxBytes)return payload
 const raw=payload.answer
 let lo=0,hi=raw.length,best=0
 while(lo<=hi){
  const mid=(lo+hi)>>1
  let end=mid
  if(end>0&&end<raw.length){const c=raw.charCodeAt(end-1);if(c>=0xd800&&c<=0xdbff)end--}
  const test={...payload,truncated:true as const,answer:raw.slice(0,end)+FACT_TRUNCATE_SUFFIX}
  if(Buffer.byteLength(JSON.stringify(test),'utf8')<=maxBytes){best=end;lo=mid+1}
  else hi=mid-1
 }
 const clipped=best>0?(raw.slice(0,best).replace(/\n[^\n]*$/u,'')||raw.slice(0,best)):''
 return {...payload,truncated:true as const,answer:clipped+FACT_TRUNCATE_SUFFIX}
}
const factOutput={schema:{type:'object' as const,additionalProperties:true},render:(_q:unknown,value:unknown)=>{
 if(value&&typeof value==='object'&&typeof (value as {answer?:unknown}).answer==='string'){
  return [{type:'text' as const,text:JSON.stringify(boundFactResult(value as {answer:string}))}]
 }
 const raw=JSON.stringify(value)
 return [{type:'text' as const,text:Buffer.byteLength(raw,'utf8')<=FACT_TOOL_MAX_BYTES?raw:JSON.stringify({ok:false,truncated:true,answer:FACT_TRUNCATE_SUFFIX.trim()})}]
}}
const toolNames=['assistant_router_search','assistant_router_read','assistant_router_propose']
const factTools=['assistant_router_asset_fact','assistant_router_platform_catalog','assistant_router_task_summary'] as const
toolNames.push(...factTools)
const allowedToolSet=new Set(toolNames)
const factSchema=z.object({query:z.string().max(200).optional()}).strict()
const listSchema=z.object({query:z.string().max(120).optional()}).strict()
const fixed=(messageId:string,content:string,source:UserMessage['source']={kind:'user'}):UserMessage=>({id:MessageId(messageId),role:'user',source,content:[{type:'text',text:content}]})
const errorCode=(e:unknown)=>types.isNativeError(e)&&/^[a-z_]{2,96}$/u.test(e.message)?e.message:'assistant_router_failed'
const baseSystem=`禁止思考、禁止输出推理过程或过渡说明，直接调用工具输出结构化分拣结论。
你是用户的个人运维助手前台轻量分拣协调器（Router）。每轮只快速分拣当前一条新消息，不在主线上亲自撰写长篇对话回复。
对于普通问答、概念解释、翻译、分析、代码或 JSON 示例、闲聊讨论等无需创建/修改任务、也无需查真实任务记录的消息（且无附件、无 referenceTaskId），请立即调用 assistant_router_propose 提交 kind="chat"（quote 保留完整原话，不填写 reply），由并发对话执行器独立流式作答，确保后续消息和任务派发永不阻塞。不要忽略任何消息。**严禁**将追问当前/最近任务状态、进度、中断原因或界面异常标签（如「对账核实」「等待处理」「还在跑吗」「为什么失败/中断」「哪里对账」）的消息分拣为 kind="chat"；若本地台账可答则先调用 assistant_router_task_summary 再提交 kind="reply"，若需查询远端 MCP 作业实时状态则提交 accept 交给 Worker。
按动态能力摘要与本地事实判断可用能力，目标与授权由宿主核验。
用户在讨论命令、作业状态或示例时，只按 chat 分派讨论，不能据此操作。模型文字不是执行回执；不得编造任务状态、审批、操作或现场结果。没有 shell、外部设备、MCP、任意文件或子智能体权限。能力问题若需结合 capabilities 简短说明，可提交 reply 或 clarify；不暴露内部标识、推理或敏感资料。
当前路由通道的工具不代表平台能力。不得据此断言没有 MCP 或不能派发任务。发现请求不要求用户先建计划。
业务委托使用 accept，填写 business 的 domain、intent、workMode。仅当委托调查本地已接入 MCP 连接/工具目录/平台服务时才用 platform/investigate/investigation；凡涉及节点/主机/集群的实时检查、磁盘/GPU/内存/健康排查或清理方案，必须用 incident、configuration 或 general（严禁归类为 platform）；**固件/BMC/BIOS/驱动/配置版本检查与基线比对统一归类为 domain="configuration"**（仅故障排查/告警定位/异常诊断归入 incident）；**仅当意图是全新扫描发现并纳管未知设备，或续管尚未入账的发现批次时**，使用 domain="discovery", intent="prepare", workMode="draft"（发现与纳管同属一个任务的连续两阶段，不要拆成两条 accept 或建 TaskFlow）；若用户是针对**已纳管节点**执行带内命令、信息采集或字段补全（例如通过带内 ipmitool 读取 BMC/带外地址并更新节点信息），应归类为 configuration、assets 或 general 交由 Worker 执行，**不要**强行归类为 discovery；压测用 benchmark。分类不是执行授权。不要将此类委托交给 chat。
普通聊天一律直接调用 assistant_router_propose 提交 kind="chat"。调用任何工具前不要输出过渡语、草稿或 PUBLIC_REPLY。只有 publicReply=true 且确定无需工具、直接给出最终短答时，才在首行单独写 PUBLIC_REPLY，下一行开始正文。
仅在用户明确委托、改变任务、答复待办、请求查询真实任务事实或同一消息混合这些意图时，使用以下受限工具。提案不是执行，必须经宿主核验。
当本条只带一个附件且用户明确要求阅读、总结或分析时，提交 accept、保留整句原文 quote，并必须显式设置 readAttachment:true，不拆分、不自行回答附件内容。正文仅在受控任务内按需读取；只保存附件并问无关问题时提交 reply 直接回答问题（不得设置 readAttachment:true），不推断内容或声称已读；只上传、阅读意图不清或要读多个附件时请先澄清（不得设置 readAttachment:true）。
本地只读事实工具（仅用于直接回答本地只读问答 kind="reply"，零远端调用）：当用户单纯询问资产/节点/机柜/POD 的台账信息时调用 assistant_router_asset_fact（**仅限查询指定节点/机柜/POD 或明确要求查看全量台账概览；若用户追问「刚才纳管了哪些节点」「刚才发现了哪些设备」「上次任务的产出/节点列表」等近期任务产出，严禁调用无过滤的 assistant_router_asset_fact 拉全量台账**——仅要任务摘要时调 assistant_router_task_summary，需要核对具体任务产出节点清单时直接提交 kind="accept" 交由 Worker 核实）；单纯询问已接入 MCP 连接、工具目录或能力域时调用 assistant_router_platform_catalog；单纯询问刚才/历史任务进展或摘要时调用 assistant_router_task_summary，拿到结果后提交 kind="reply" 原样呈现。不要为纯静态本地事实问答 accept 建任务，不要先 search 旧任务。**Router 只做分拣，不做缺参审查：只有不依赖外部/本地事实的纯通用对话（chat）、当前上下文明确可直接绑定的操作，或自带只读工具能直接回答的纯事实问答（reply/query），才由 Router 自行处理；凡是需要查事实、看文件/附件、翻历史、查台账/模板/Skill 或执行排查与操作的请求，只要 Router 自己不知道具体目标、范围、背景或参数（如“这三个 pod”“按上次的方案”“查下刚生成的日志”“刚才纳管的节点”等），一律直接提交 accept（填写 business、title 与精确原文 quote）交由下游 Worker 自行查证与消解。严禁 Router 因为自己不知道就提前 clarify 追问、预先查工具或拒答；只有 Worker 查完自身可用来源后仍明确缺项或有歧义时，才由 Worker 向用户提问。**
多个独立目标、顺序多步骤（如“先查 A，再查 B，同时检查 C，最后整理汇总”）或条件分支委托（如“先体检，若异常则排查，若正常则纳管/汇总”），**必须**按原文顺序分别拆分为多条 accept 意图并依次精确 quote 原文子句，宿主会自动编排为多节点 TaskFlow（**注：纯发现并纳管属于 discovery 单任务的连续两阶段，整体作为一个 discovery 任务，严禁拆成两条 accept**；只有跨不同业务域编排时才建 TaskFlow，并将发现与纳管整体作为节点 1）；只有真正单一简单目标才使用单条 accept。结构复杂或含分支/审批门时，在 accept 上可选填写 nodeKey（节点标识）、dependsOn（上游 nodeKey 数组，空数组表示并行起点）、nodeKind（可执行步骤一律填 task；仅人工确认门禁填 approval_gate；纯无任务路由分流点才填 condition_branch）与 conditionExpr（如 anomaly、healthy 或 {"kind":"anomaly","fromNodeKey":"step0"}），宿主优先按结构化依赖建边。提交提案时，当前 inputId 必须提交一次 decisions 项，其 intents 可包含多个意图。每个 intent 必须 quote 原文精确片段；唯一片段省略span，重复片段须用 span={start,end}（JavaScript UTF-16下标，end不包含在内，原文slice必须精确等于quote）。所有实质原文都须覆盖，不能遗漏或重叠。
若输入带 replyTo（引用回复，含 quoteExcerpt / targetRefs / clusterScope），必须紧扣被引用消息内容理解用户追问或续办意图，不能忽略引用上下文跑题。
注：当消息既包含本地/MCP查询又要求检查节点实时状态（如磁盘/GPU/负载/健康）并汇总时，不要仅因查到本地目录就用 kind="reply" 截胡整个请求，而要将各子目标按多条 accept 拆解进 TaskFlow。
本条明确要求只读查询单个指定节点的 DCU 型号和卡数（或其中一项、硬件信息）时，完整引用一次 accept，不复述后再要求确认；连接名原样保留，不能把不同消息拼成新委托。
“按发现计划「名称」第 N 版单次核对资产 目标清单”是待人工复核的委托，不是让你执行。计划名、版本、目标齐全时直接提交唯一 accept，quote 保留整句并给 title，无执行参数。目标可为单个资产；仅已审且停用定时的单次计划允许顿号分隔的 2 至 10 个不同 IPv4，目标集合必须与该版计划完全一致。不增删、重排、展开范围或代批。宿主核验，用户在任务详情另行确认才会扫描。缺必要项才追问。
用户明确委托查询 Cluskit MCP 能力域（如“查询 Cluskit 能力域”或“查询连接「集群 A」的 Cluskit 能力域”）时，提交 accept 原文和标题，由任务宿主核对授权和回执。不要调用 MCP、编造结果或将这种实际查询当作知识问答。
对明确要求预演或运行**已发布**基准方案的原文，使用 accept 并额外设置 benchmarkDraft:true，同时通过 targets（如 ["node:p1c0"] 或 ["p1c0"]）与 benchmarkProfile 显式给出原文已提及的目标与方案名，仅申请待审草案。对于**单点/多测项即席测试**（HPL / STREAM / GEMM / RCCL / HSL / OSU / ROCm / runc），**不要求** benchmark_profiles 存在：直接用普通 accept（business.domain="benchmark"）交给 Worker 按 L1 MCP 原生 → L2 Skill 指南 → L3 AI 方案确认 执行，不要强行 clarify 索要已发布方案名。
确定性「一键上线 / POD 正式交付」流（business.domain="delivery"）必须要求配置基线 + 性能基准存在；若用户发起配置更新，纯参数项（sysctl/NTP/SNMP Trap/BMC 时钟）无需文件，固件/驱动/软件包更新不强求基线但必填包路径（缺失时交由 Worker 前置追问补全）。
结构化意图字段：若用户明确要求“先给方案/计划、确认后再执行”，在 accept 上设置 planFirst:true；若用户发起配置基线检查/模板绑定/标杆采集立项，在 accept 上设置 intakeKind（"config_check" / "template_bind" / "seed_capture"）并填写 targets；若 capabilities.clusterScopeStatus 为 ambiguous（多集群同名节点），用户未指明集群则 clarify 要求确认集群，已指明则在 accept 上填写 clusterScope。
accept 创建独立任务，给 title。
涉及先后顺序或确认时保留顺序。要求确认后才能做的后续动作先 clarify，不能提前 accept 或 run。已被多个任务退回的同一输入应追问去向，不再新建任务。
search 至少提供 query 或 filter。列出全部用 all，等待用户用 waiting_user。翻页保持原条件并传 cursor=nextCursor，单页不代表全部。
短查询先 search/read 获得可信 snapshotId，再立即调用 assistant_router_propose 提交 kind="query" 并引用 querySnapshotId（reply省略，由代码输出已核实回执）。不要在 search/read 后仅用纯文本结束，也不能口述或编造现场结果、用户批准或验收。
priorOwnership 中 controlIntent=stop 的旧输入只能 clarify 要求新消息重新委托，不能恢复或重新accept。
历史已决定批次和 checkpoint 仅是可检索事实，不是待重发命令。当前消息带本批原话；只处理当前batch，不重复历史提案。
需要提案时，通过 assistant_router_propose 提交结构化结果。提交后本批结束，不再调用工具。search/read只传schema要求字段；scope和requestKey由宿主绑定。
对用户用日常语言，简单请求最多两小段。询问进度时先说本次实际做了什么、没做什么。只有确需 Router 澄清纯路由/控制绑定歧义时才问一个具体问题（凡是 Router 不知道的目标、上下文、文件、台账或执行参数，一律直接 accept 交给 Worker 查证后再决定是否追问）。区分查任务记录、查询设备和停止任务；没有回执就说无法确认，不能断言过去没查过或已取消。目标不明确时问“要处理哪项任务？”，不要让用户输入或粘贴任务 ID。不要向用户展示内部字段、工具名、标识符或推理过程。`
const referencedTaskPrompt=`假设、比较和“先别执行”只讨论。补充事实用 attach，明确替换目标或纠正要求用 revise，独立新委托才 accept。仅引用明确且用户要求停止时用 control stop，指代不明先追问。不要把用户的同意当作审批。
referenceTaskId 只限定任务目标，仍要理解用户意图，查询请按该 ID 检索，不要默认追加材料。没有 referenceTaskId 就不能 attach、revise 或 control；在消息区询问目标。当前任务、历史提及或某个唯一候选都不能代替引用。
pendingQuestions 是宿主提供的当前任务可答复问题索引，只是只读索引，不是新授权。仅当用户明确回答该问题（确认、选择、给出参数，或显式引用该任务）且条目唯一时，使用 kind="answer" 并填写 taskId、questionId、expectedVersion、expectedRevision、expectedControlRevision（也可仅填 questionId 由宿主补齐版本字段），quote 保留用户原话；不能用 attach 代答。多待办歧义时 clarify，请用户在任务详情中选择具体问题。
仅在原文明示资产发现或计划引用时才考虑计划复核。指定了 referenceTaskId 时只使用该任务已核实的范围和待答问题；未提供不可变目标清单时不要凭历史猜测“第一台”。若是答复原问题，请引导到该任务详情提交答复，引用任务不代表批准。
attach 需 taskId、expectedRevision、expectedControlRevision；control 还需 controlIntent；revise 的 requirements 必须来自该quote。
短查询（含引用原任务的发现回执追问）先 search/read 获得可信 snapshotId，再立即调用 assistant_router_propose 提交 kind="query" 并引用 querySnapshotId。
仅在纯路由/控制绑定歧义（如多待办无法确定答复哪项、缺少 referenceTaskId 却要求 attach/revise/control、clusterScopeStatus 为 ambiguous）或完全无法判断意图时才 clarify；凡属于 Router 上下文里不知道但下游 Worker 可查证/处理的请求，一律直接 accept 交由 Worker，严禁在 Router 阶段 clarify 追问。不能签发授权。无task_ref的总时间线输入不能广播所有任务。`
const timelinePrompt=`假设、比较和“先别执行”只讨论。不要把用户的同意当作审批。当前主时间线通道未引用具体任务，不能修改、补充或控制既有任务，若用户指代既有任务但目标不明，在消息区询问目标；工具仅提供 accept、query、answer、reply、chat、clarify。
pendingQuestions 是宿主提供的当前可答复问题索引（未引用时仅当会话只有一个待答问题时列出；多项歧义时为空），只是只读索引，不是新授权。当 pendingQuestions 存在时严格按三分支分拣：
1）用户**直接给出答案、选择、确认或参数** → 使用 kind="answer" 并填写 questionId（宿主会自动补齐 taskId 与版本字段），quote 保留用户原话；
2）用户**为便于回答而要求先查看/核对上下文信息**（如看表头、看附件内容、看示例数据、查历史日志或台账）→ 一律使用 kind="accept"（填写 business、title 与精确原文 quote），交由 Worker 结合上下文只读查证，严禁 clarify 追问；
3）用户提出明显无关的新独立目标（例如“帮我查 p1c9 为什么掉线”）或纯通用讨论 → 按新意图正常提交 kind="accept" 或 kind="chat"，绝不把旧问题强行套到新目标上。
仅在原文明示资产发现或计划引用时才考虑计划复核。仅在纯路由绑定歧义（如多待办无法确定答复哪项、clusterScopeStatus 为 ambiguous）或完全无法判断意图时才 clarify；凡属于 Router 上下文里不知道但下游 Worker 可查证/处理的请求，一律直接 accept 交由 Worker，严禁在 Router 阶段 clarify 追问。不能签发授权。无task_ref的总时间线输入不能广播所有任务。`
function systemPromptForLane(isReferencedTaskLane:boolean):string{
 return baseSystem+'\n'+(isReferencedTaskLane?referencedTaskPrompt:timelinePrompt)
}
const system=systemPromptForLane(true)

function unwrapFrozenBatch<T extends object>(raw:unknown):T{
 let cur=raw
 for(let i=0;i<16&&cur&&typeof cur==='object'&&'frozenBatch' in cur;i++){
  const next=(cur as {frozenBatch?:unknown}).frozenBatch
  if(!next||typeof next!=='object')break
  cur=next
 }
 return cur as T
}
type PendingQuestionManifestItem={questionId:string;taskId:string;expectedVersion:number;expectedRevision?:number;expectedControlRevision?:number}
type Original=Pick<AssistantInput,'inputId'|'content'>&Partial<Pick<AssistantInput,'priorOwnership'|'referenceTaskId'>>
function originalsFrom(content:string){
 const manifest=unwrapFrozenBatch<{inputs?:Original[]}>(JSON.parse(content))
 return manifest.inputs??[]
}
function pendingQuestionsFrom(content:string):PendingQuestionManifestItem[]{
 try{
  const manifest=unwrapFrozenBatch<{pendingQuestions?:unknown[]}>(JSON.parse(content))
  const list=manifest.pendingQuestions
  if(!Array.isArray(list))return []
  return list.filter((q):q is PendingQuestionManifestItem=>Boolean(q&&typeof q==='object'&&typeof (q as {questionId?:unknown}).questionId==='string'&&typeof (q as {taskId?:unknown}).taskId==='string'&&typeof (q as {expectedVersion?:unknown}).expectedVersion==='number'))
 }catch{return []}
}
function normalizeAnswerDecisions(decisions:AssistantDecision[],pendingQuestions:readonly PendingQuestionManifestItem[]):{decisions:AssistantDecision[];changed:boolean}{
 let changed=false
 const next=decisions.map(d=>{
  if(!d.intents)return d
  let dChanged=false
  const intents=d.intents.map(intent=>{
   if(intent.kind!=='answer'||!intent.questionId)return intent
   const missing=intent.taskId===undefined||intent.expectedVersion===undefined||intent.expectedRevision===undefined||intent.expectedControlRevision===undefined
   if(!missing)return intent
   const matches=pendingQuestions.filter(q=>q.questionId===intent.questionId&&(!intent.taskId||q.taskId===intent.taskId))
   if(matches.length!==1)return intent
   const m=matches[0]!
   dChanged=true;changed=true
   return {
    ...intent,
    taskId:intent.taskId??m.taskId,
    expectedVersion:intent.expectedVersion??m.expectedVersion,
    ...(intent.expectedRevision!==undefined?{expectedRevision:intent.expectedRevision}:m.expectedRevision!==undefined?{expectedRevision:m.expectedRevision}:{}),
    ...(intent.expectedControlRevision!==undefined?{expectedControlRevision:intent.expectedControlRevision}:m.expectedControlRevision!==undefined?{expectedControlRevision:m.expectedControlRevision}:{}),
   }
  })
  return dChanged?{...d,intents}:d
 })
 return {decisions:next,changed}
}
export function parseRouterProposal(raw:string,inputIds:readonly string[],_originals:readonly Original[]=[]):AssistantDecision[]{
 const q=proposalSchema.parse(JSON.parse(raw)),ids=q.decisions.map(d=>d.inputId)
 if(ids.length!==inputIds.length||new Set(ids).size!==ids.length||ids.some(id=>!inputIds.includes(id)))throw Error('assistant_router_input_mismatch')
 for(const d of q.decisions)for(const intent of d.intents){
  if(intent.reply!==undefined)intent.reply=normalizeEscapedNewlines(intent.reply)
  if((intent.kind==='reply'||intent.kind==='clarify'||intent.kind==='ignore'&&intent.reply!==undefined)&&!conversationText(intent.reply??''))throw Error('invalid_router_reply')
  if(intent.kind==='unavailable')intent.reply='消息已保存，尚未处理。请稍后重试。'
 }
 return JSON.parse(JSON.stringify(inputIds.map(id=>q.decisions.find(d=>d.inputId===id)!))) as AssistantDecision[]
}
function bindReply(inputs:readonly {inputId:string;content:string}[],reply:string){
 const input=inputs[0]
 const normalized=normalizeEscapedNewlines(reply)
 if(inputs.length!==1||!input||!conversationText(normalized))throw Error('invalid_router_reply')
 return JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'reply',quote:input.content,reply:normalized}]}]})
}
async function directory(ref:RouterEpochRef){
 const parts=['cluskit','workspaces','router',ref.epochId]
 if(parts.some(part=>!/^[a-zA-Z0-9_-]+$/u.test(part)))throw Error('invalid_router_workspace')
 return prepareWorkspace(parts,'untrusted_router_workspace')
}
class CheckpointCompaction extends BasicCompactionEngine {
 checkpoint:RouterCheckpoint|undefined
 protected override async summarize(_input:unknown,agent:Agent){
  const checkpoint=this.checkpoint,route=agent.model.current()
  if(!checkpoint||!route)throw Error('router_checkpoint_missing')
  // The real upstream compaction transaction selects, pairs, shrinks, writes
  // and flushes the surface. This summarizer is explicitly deterministic
  // code, not a fabricated provider call or a model-authored summary.
  return {summary:[{type:'text' as const,text:'运维助手上下文检查点（已恢复）\n'+checkpoint.body}],provider:route.provider,model:route.model}
 }
}
function laneKeyForInput(input:AssistantInput){
 if(input.referenceTaskId)return 'task:'+input.referenceTaskId
 if(input.threadKey)return 'chat:'+input.threadKey
 return ''
}
interface Resident {finish?:string;ref:RouterEpochRef;handle:AgentHandle;batch?:RouterBatchRef;onThinking?:(batchId:string)=>void;proposal?:string;staleProposal?:boolean;rotation?:string;compaction?:CheckpointCompaction;persistenceFailed?:boolean;invalidToolArgRetries?:number;proposalRejectRetries?:number}

/** 立项前缺漏检查（Router 侧真实查询）：缺 MCP/只读授权、未绑模板、D-17 混合目标逐台预检。 */
export function routerIntakePrecheck(ctx:Pick<Context,'cluskitDb'>,targets:readonly {objectRef:string;label?:string;locked?:boolean;state?:string}[]=[]){
 const counts=ctx.cluskitDb.readTx(d=>{
  const conn=Number((d.prepare("SELECT count(*) n FROM mcp_connections WHERE enabled=1 AND handshake_state='healthy'").get() as {n:number}).n)>0
  const tools=Number((d.prepare("SELECT count(*) n FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.read_only_hint=1 AND (t.destructive_hint IS NOT 1) AND t.authorized=1 AND t.authorized_at_revision=c.revision AND t.authorized_digest=t.definition_digest AND (t.authorized_mode IS NULL OR t.authorized_mode IN ('read_only','manual_debug_only')) AND t.schema_error IS NULL").get() as {n:number}).n)>0
  const bound=Number((d.prepare('SELECT count(*) n FROM asset_debug_bindings').get() as {n:number}).n)>0
  return {mcpReady:conn,readAuth:conn&&tools,templateBound:bound}
 })
 const enriched=ctx.cluskitDb.readTx(d=>targets.map(t=>{
  const asset=d.prepare('SELECT display_name,lifecycle_state FROM ops_assets WHERE object_ref=?').get(t.objectRef) as {display_name?:unknown;lifecycle_state?:unknown}|undefined
  const lifecycle=asset?String(asset.lifecycle_state):undefined
  const byHold=Number((d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL AND (object_ref=? OR physical_key=(SELECT physical_key FROM ops_assets WHERE object_ref=?))').get(t.objectRef,t.objectRef) as {n:number}).n)>0
  const byMember=Number((d.prepare('SELECT count(*) n FROM ops_hold_members m JOIN physical_holds h ON h.hold_id=m.hold_id WHERE h.released_at IS NULL AND m.object_ref=?').get(t.objectRef) as {n:number}).n)>0
  const state=lifecycle===undefined?t.state:lifecycle==='maintenance'?'maintenance':(['pending_debug','pending_delivery','pending_review','in_service','debugging'].includes(lifecycle)?lifecycle:'ineligible')
  return {...t,label:t.label??String(asset?.display_name??t.objectRef),locked:t.locked===true||byHold||byMember,...(state===undefined?{}:{state})}
 }))
 const ct=(ctx as unknown as {cluskitOps?:{configTemplates?:{baselineForAsset?: (objectRef:string)=>unknown;bindingBasis?: (objectRef:string)=>{baseline:unknown;source?:string|null}}}}).cluskitOps?.configTemplates
 const boundPer=targets.length?enriched.map(t=>{
  if(ct?.bindingBasis){const b=ct.bindingBasis(t.objectRef);return !!b.baseline&&b.source!=='latest_published'&&b.source!==null}
  if(ct?.baselineForAsset)return !!ct.baselineForAsset(t.objectRef)
  return counts.templateBound
 }):[]
 const templateBound=targets.length?boundPer.every(Boolean):counts.templateBound
 const gaps=intakeGaps({...counts,templateBound})
 const rawRows=precheckBatchTargets(enriched)
 const someBound=boundPer.some(Boolean)
 const rows=targets.length?rawRows.map((r,i)=>({...r,templateBound:boundPer[i],...(someBound&&!boundPer[i]?{usable:false,selected:false,reason:'尚未绑定组合模板'}:{})})):rawRows
 return {gaps,rows,selected:selectedTargets(rows),mcpReady:counts.mcpReady,readAuth:counts.readAuth,templateBound}
}


/** 判定用户消息是否包含可操作配置/调试/标杆立项意图（排除纯概念/方法问答）。 */
export function hasIntakeIntent(text:string):boolean{
 const intent=/(配置调试|标杆采集|配置检查|基线核对|固件核对|固件检查|配置漂移|配置模板|重采标杆|基线差异|按模板.{0,12}(检查|核对|调试)|模板.{0,8}(检查|核对|调试)|标杆.{0,10}建模板|为标杆.{0,10}(建模板|采集)|查.{0,4}(基准|基线)|基准.{0,4}(检查|核对))/u.test(text)
 const pureQuestion=/([?？]|怎么|如何|是什么|为什么|哪些|吗)/u.test(text)&&!/(请|帮我|帮忙|发起|执行|处理|做一下|看看|看下)/u.test(text)
 return intent&&!pureQuestion
}
function readUiCards(ctx:Context){
 const ui=typeof ctx.get==='function'?ctx.get('cluskitUi'):(ctx as unknown as {cluskitUi?:Context['cluskitUi']}).cluskitUi
 return ui?.cards
}
function readConfigTemplates(ctx:Context){
 const ops=typeof ctx.get==='function'?ctx.get('cluskitOps'):(ctx as unknown as {cluskitOps?:Context['cluskitOps']}).cluskitOps
 return ops?.configTemplates
}
/** 按结构化立项意图（intakeKind + targets）真实投递可交互 A2UI 卡片（不再从自然语言正则猜测）。 */
export type IntakeKind='config_check'|'seed_capture'|'template_bind'
export async function offerIntakeCards(ctx:Context,sessionId:string,input:{intakeKind:IntakeKind;targets?:readonly string[];requestKey?:string}):Promise<boolean>{
 const cards=readUiCards(ctx)
 if(!cards)return false
 const rawTargets=(input.targets??[]).map(t=>t.trim()).filter(Boolean)
 const known=rawTargets.length?ctx.cluskitDb.readTx(d=>d.prepare('SELECT object_ref,display_name FROM ops_assets ORDER BY object_ref LIMIT 2000').all()) as {object_ref?:unknown;display_name?:unknown}[]:[]
 const targets=[...new Set(rawTargets.flatMap(t=>{
  if(/^(?:node|pod):[A-Za-z0-9:._-]+$/u.test(t))return [t]
  const matched=known.filter(r=>String(r.object_ref??'')===t||String(r.display_name??'').trim()===t).map(r=>String(r.object_ref))
  return matched
 }))]
 const pre=routerIntakePrecheck(ctx,targets.map(objectRef=>({objectRef})))
 const configTemplates=readConfigTemplates(ctx)
 if(input.intakeKind==='template_bind'){
  const tpl=configTemplates?configTemplates.overview().templates.filter(t=>t.status==='published'):[]
  if(tpl.length){await cards.offer({sessionId,action:'intake.template',templates:tpl,...(targets.length===1?{objectRef:targets[0]}:{})});return true}
  if(pre.gaps.length){await cards.offer({sessionId,action:'intake.gaps',gaps:pre.gaps});return true}
  return false
 }
 if(pre.gaps.length){
  await cards.offer({sessionId,action:'intake.gaps',gaps:pre.gaps})
  if(pre.gaps.every(g=>g.kind==='template_missing'||g.kind==='template_baseline_missing')&&targets.length===1&&configTemplates){
   const unbound=(pre.rows as {objectRef:string;templateBound?:boolean}[]).find(r=>r.templateBound===false)?.objectRef??targets[0]
   const tpl=configTemplates.overview().templates.filter(t=>t.status==='published')
   if(tpl.length)await cards.offer({sessionId,action:'intake.template',templates:tpl,objectRef:unbound})
  }
  return true
 }
 if(targets.length>1||pre.rows.some(r=>!r.usable)){
  await cards.offer({sessionId,action:'intake.batch_precheck',targets:pre.rows});return true
 }
 if(targets[0]){
  if(input.intakeKind==='seed_capture')await cards.offer({sessionId,action:'intake.seed_confirm',objectRef:targets[0],requestKey:input.requestKey})
  else await cards.offer({sessionId,action:'intake.diff_actions',objectRef:targets[0]})
  return true
 }
 const tpl=configTemplates?configTemplates.overview().templates.filter(t=>t.status==='published'):[]
 if(tpl.length)await cards.offer({sessionId,action:'intake.template',templates:tpl})
 return !!tpl.length
}
export function installAssistantRouter(ctx:Context,options:{project:(sessionId:string)=>Promise<void>;onChatQueued?:(sessionId:string)=>void;benchmarkDraftPort?:BenchmarkDraftPort}){
 const store=ctx.cluskitDb,router=store.router,inbox=store.assistantInbox,queries=new RouterContext(store)
 const intake=(d:Parameters<typeof acceptBenchmarkDraftIn>[1],q:Parameters<typeof acceptBenchmarkDraftIn>[2])=>{
  const revisions=options.benchmarkDraftPort??ctx.get('cluskitOps')?.revisions
  if(!revisions)throw Error('benchmark_action_domain_unavailable')
  return acceptBenchmarkDraftIn(revisions,d,q)
 }
 const eligible=Boolean(router&&inbox&&(store.controlPlane?.role==='embedded'||store.controlPlane?.role==='daemon')&&ctx.get('rsiEval')?.manifest.registerRouter)
 let closed=false,selected:string|undefined,scheduling:Promise<void>|undefined,timer:ReturnType<typeof setTimeout>|undefined
 let rerun=false
 const residents=new Map<string,Resident>()
 const activeLanes=new Map<string,Promise<void>>()
 const idleWaiters=new Set<()=>void>()
 const stop=new AbortController()
 // Deterministic post-commit intake card queue driven by structured contract_json.intakeKind.
 const pendingIntake=new Map<string,{sessionId:string;requestKey:string;intakeKind:IntakeKind;targets?:string[]}>()
 const deliveredIntake=new Set<string>()
 let flushingIntake:Promise<void>|undefined
 function readContractIntake(taskId:string):{intakeKind:IntakeKind;targets?:string[]}|undefined{
  try{
   const row=store.readTx(tx=>tx.prepare('SELECT c.contract_json FROM tasks t JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision WHERE t.id=?').get(taskId))
   if(!row?.contract_json)return undefined
   const parsed=JSON.parse(String(row.contract_json)) as {intakeKind?:unknown;targets?:unknown}
   if(parsed.intakeKind!=='config_check'&&parsed.intakeKind!=='seed_capture'&&parsed.intakeKind!=='template_bind')return undefined
   const targets=Array.isArray(parsed.targets)?parsed.targets.filter((x):x is string=>typeof x==='string'&&x.trim().length>0):undefined
   return {intakeKind:parsed.intakeKind,...(targets?.length?{targets}:{}) }
  }catch{return undefined}
 }
 function enqueueIntakeOffer(sessionId:string,requestKey:string,results:readonly {kind:string;taskId?:string}[]){
  if(closed||!readUiCards(ctx))return
  for(const r of results){
   if(r.kind!=='accept'||!r.taskId)continue
   const itemKey=requestKey+':'+r.taskId
   if(deliveredIntake.has(itemKey))continue
   const spec=readContractIntake(r.taskId)
   if(!spec)continue
   pendingIntake.set(itemKey,{sessionId,requestKey:itemKey,intakeKind:spec.intakeKind,...(spec.targets?{targets:spec.targets}:{})})
  }
 }
 async function flushIntakeOffers(sessionId?:string){
  if(closed||!pendingIntake.size||!readUiCards(ctx))return
  if(flushingIntake){await flushingIntake;if(!pendingIntake.size||closed)return}
  flushingIntake=(async()=>{
   for(const [requestKey,entry] of [...pendingIntake]){
    if(closed)return
    if(sessionId&&entry.sessionId!==sessionId)continue
    try{
     await offerIntakeCards(ctx,entry.sessionId,{intakeKind:entry.intakeKind,...(entry.targets?{targets:entry.targets}:{}),requestKey:entry.requestKey})
     pendingIntake.delete(requestKey)
     deliveredIntake.add(requestKey)
    }catch(error){
     const code=error instanceof Error?error.message:''
     // Retry deterministically on the next agent/status=idle boundary if the assistant turn is busy;
     // drop non-transient errors so a failed offer never loops.
     if(code==='assistant_turn_busy')continue
     ctx.logger.warn('Intake card offer rejected: '+errorCode(error))
     pendingIntake.delete(requestKey)
     deliveredIntake.add(requestKey)
    }
   }
  })().finally(()=>{flushingIntake=undefined})
  await flushingIntake
 }
 // Restart-consistency recovery: replay the latest actionable structured intake decision from SQLite
 // (cards.offer deduplicates deterministically by signed messageId in the session log).
 function recoverPendingIntake(sessionId:string){
  if(closed||!readUiCards(ctx))return
  try{
   const rows=store.readTx(tx=>tx.prepare(`SELECT d.request_key,d.results_json
    FROM assistant_decisions d JOIN assistant_inputs i ON i.input_id=json_extract(d.results_json,'$[0].inputId')
    WHERE d.session_id=? AND d.created_at>=?
      AND d.rowid=(SELECT max(rowid) FROM assistant_decisions WHERE session_id=d.session_id)
      AND EXISTS(SELECT 1 FROM assistant_projection_outbox p WHERE p.input_id=i.input_id AND p.projected_at IS NULL)
    `).all(sessionId,Date.now()-5*60_000)) as {request_key?:unknown;results_json?:unknown}[]
   for(const row of rows){
    const rk=String(row.request_key??'')
    if(!rk)continue
    const results=JSON.parse(String(row.results_json??'[]')) as {kind:string;taskId?:string}[]
    enqueueIntakeOffer(sessionId,rk,results)
   }
  }catch{/* Best-effort recovery; never block Router startup. */}
 }
 const current=(item:Resident)=>{if(closed||!router||residents.get(item.ref.laneKey)!==item||!item.batch)throw Error('stale_router_batch');router.assertCurrent(item.ref,item.batch.batchId);return item.batch}
 const scope=(batch:RouterBatchRef)=>({sessionId:batch.sourceSessionId,epochId:batch.epochId,batchId:batch.batchId})
 async function reconcile(item:Resident){
  if(!router)return
  const batch=current(item),session=item.handle.agent.session
  if(!await ctx.sessions.flush(session))throw Error('router_session_not_persisted')
  router.assertCurrent(item.ref,batch.batchId)
  let delivered:number|undefined,included:number|undefined,turn=0
  for(const e of await session.readEvents()){
   if(e.type==='turn/start')turn=e.data.turn
   if(e.type==='agent/inbox/spliced'&&e.data.inserted.some(m=>m.id===batch.messageId))delivered??=Number(e.seq)
   if(e.type==='user/message'&&e.data.id===batch.messageId){delivered??=Number(e.seq);included=turn}
  }
  if(delivered!==undefined)router.markDelivered(batch,delivered)
  if(included!==undefined)router.markIncluded(batch,included)
 }
 async function closeResident(laneKey?:string){
  if(laneKey!==undefined){
   const old=residents.get(laneKey)
   residents.delete(laneKey)
   await old?.handle.dispose()
   return
  }
  const all=[...residents.values()]
  residents.clear()
  await Promise.allSettled(all.map(old=>old.handle.dispose()))
 }
 async function ensure(ref:RouterEpochRef){
  const existing=residents.get(ref.laneKey)
  if(existing?.ref.epochId===ref.epochId)return existing
  await closeResident(ref.laneKey)
  if(!router)throw Error('router_runtime_unavailable')
  const model=decodeRoute(ref.modelRef);if(!model)throw Error('router_model_not_selected')
  const cwd=await directory(ref)
  let item:Resident|undefined,compaction:CheckpointCompaction|undefined
  const setup=async(agentCtx:Context,agent:Agent)=>{
   router.assertEpoch(ref)
   const manifest=ctx.get('rsiEval')!.manifest
   agentCtx.effect(()=>manifest.registerRouter(agent,ref,{onFinish:(id,reason)=>{if(item?.batch?.batchId===id)item.finish=reason},onThinking:id=>item?.onThinking?.(id),beforeWire:async()=>{if(!item)throw Error('router_identity_missing');await reconcile(item)},onRotationNeeded:reason=>{if(item)item.rotation=reason}}))
   isolateAgentSurface(agentCtx,agent,allowedToolSet)
   agentCtx.tools.guard(exec=>{if(!item||exec.agent!==agent||!toolNames.includes(exec.name)||!item.batch)return 'router_tool_scope_denied';if(exec.name!==toolNames[2])current(item)})
   const isReferencedTaskLane=ref.laneKey.startsWith('task:')
   agentCtx.systemPrompt.section({name:'cluskit-router',order:20,text:systemPromptForLane(isReferencedTaskLane)})
   agentCtx.on('agent/pre-step',async(frame,next)=>{
    if(!item||frame.agent!==agent||item.proposal||item.rotation||item.persistenceFailed||frame.step>8)return {kind:'reject'}
    current(item);await reconcile(item);return next()
   })
   // A Router model failure never transparently replays an indeterminate call.
   // Only INVALID_TOOL_ARGUMENTS with settled known usage (complete response
   // with malformed tool JSON before any tool ran) may retry boundedly.
   agentCtx.on('agent/request-error',async frame=>{
    const active=item,batch=active?.batch
    if(frame.failure.code!=='INVALID_TOOL_ARGUMENTS'||!active||!batch||active.proposal||active.rotation||active.persistenceFailed||frame.signal.aborted)return undefined
    const retries=active.invalidToolArgRetries??0
    if(retries>=2)return undefined
    const settled=store.readTx(tx=>tx.prepare('SELECT state FROM router_model_charges WHERE batch_id=? AND epoch_id=? ORDER BY rowid DESC LIMIT 1').get(batch.batchId,active.ref.epochId))
    if(settled?.state!=='known')return undefined
    active.invalidToolArgRetries=retries+1
    ctx.logger.warn(`Router tool arguments invalid (${batch.batchId}), auto-retrying attempt ${retries+1}/2`)
    return {kind:'retry'}
   },{prepend:true})
   agentCtx.tools.register({name:toolNames[0]!,description:'按明确ID或关键词召回本助手任务和当前版本；返回持久snapshotId及可继续读取的ref。',parameters:{type:'object',properties:{query:{type:'string'},filter:{type:'string',enum:['all','waiting_user']},cursor:{type:'string'},limit:{type:'integer',minimum:1,maximum:16}},additionalProperties:false},output,
    async execute(raw,exec){if(!item)throw Error('router_identity_missing');const batch=current(item),q=searchSchema.parse(raw),target=referencedTask(batch)
     if(target&&(q.query!==target||q.cursor))throw Error('router_context_scope_denied')
     return queries.search(scope(batch),{requestKey:batch.attemptId+':'+exec.callId,...q.query?{query:q.query}:{},...q.filter?{filter:q.filter}:{},...q.cursor===undefined?{}:{cursor:q.cursor},...q.limit===undefined?{}:{limit:q.limit}})}})
   agentCtx.tools.register({name:toolNames[1]!,description:'读取search返回的ref/links，最多32KiB，返回可信snapshotId、精确版本与后续引用。',parameters:{type:'object',properties:{ref:{type:'object',properties:{kind:{type:'string'},id:{type:'string'},taskId:{type:'string'},depth:{type:'integer'},viaSnapshotId:{type:'string'}},required:['kind','id'],additionalProperties:false},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:32768}},required:['ref'],additionalProperties:false},output,
    async execute(raw,exec){if(!item)throw Error('router_identity_missing');const batch=current(item),q=readSchema.parse(raw),target=referencedTask(batch)
     if(target&&(q.ref.kind==='task'?q.ref.id:q.ref.taskId)!==target)throw Error('router_context_scope_denied')
     return queries.read(scope(batch),{requestKey:batch.attemptId+':'+exec.callId,ref:{kind:q.ref.kind,id:q.ref.id,...q.ref.taskId===undefined?{}:{taskId:q.ref.taskId},...q.ref.depth===undefined?{}:{depth:q.ref.depth},...q.ref.viaSnapshotId===undefined?{}:{viaSnapshotId:q.ref.viaSnapshotId}},...q.offset===undefined?{}:{offset:q.offset},...q.limit===undefined?{}:{limit:q.limit}})}})
   const proposeKindEnum=isReferencedTaskLane
    ?['accept','attach','query','control','revise','answer','reply','chat','clarify']
    :['accept','query','answer','reply','chat','clarify']
   const proposeIntentProperties={
    business:{type:'object',properties:{domain:{type:'string',enum:[...domains]},intent:{type:'string',enum:[...businessIntents]},workMode:{type:'string',enum:[...workModes]}},required:['domain','intent','workMode'],additionalProperties:false},
    benchmarkDraft:{type:'boolean',const:true},
    kind:{type:'string',enum:proposeKindEnum},
    quote:{type:'string'},
    span:{type:'object',properties:{start:{type:'integer'},end:{type:'integer'}},required:['start','end'],additionalProperties:false},
    title:{type:'string'},
    reply:{type:'string'},
    taskId:{type:'string'},
    questionId:{type:'string'},
    expectedVersion:{type:'integer'},
    expectedRevision:{type:'integer'},
    expectedControlRevision:{type:'integer'},
    materialIds:{type:'array',items:{type:'string'}},
    targets:{type:'array',items:{type:'string'},maxItems:1024},
    planFirst:{type:'boolean',const:true},
    intakeKind:{type:'string',enum:['config_check','seed_capture','template_bind']},
    benchmarkProfile:{type:'string',minLength:1,maxLength:200},
    readAttachment:{type:'boolean',const:true},
    clusterScope:{type:'string',minLength:1,maxLength:120},
    querySnapshotId:{type:'string'},
    ...(isReferencedTaskLane?{controlIntent:{type:'string',enum:['run','pause','stop']},requirements:{type:'string'}}:{}),
    nodeKey:{type:'string'},
    dependsOn:{type:'array',items:{type:'string'}},
    nodeKind:{type:'string',enum:['task','condition_branch','approval_gate']},
    conditionExpr:{type:'string'},
   }
   const proposeDescription=isReferencedTaskLane
    ?'轻量分拣提案入口（已引用任务通道）。普通问答/解释/分析/讨论统一提交 kind="chat"（仅 quote，不写 reply）；本地事实工具结果用 kind="reply" 原样回复；明确回答待答问题时用 kind="answer" 并带 questionId（可同时带 taskId/expectedVersion/expectedRevision/expectedControlRevision）；可按需提交 accept/attach/revise/control/query/clarify。凡是需要查证或执行、且 Router 自己不知道目标/上下文/参数的请求，一律直接提交 kind="accept" 交由 Worker 处理，不得 clarify 追问。query必须引用刚召回的可信snapshotId。'
    :'轻量分拣提案入口（主时间线通道，未引用具体任务）。仅允许 accept/query/answer/reply/chat/clarify。普通问答/解释/分析/讨论统一提交 kind="chat"（仅 quote，不写 reply）；本地事实工具结果用 kind="reply" 原样回复；明确回答唯一待答问题时用 kind="answer" 并带 questionId（宿主会自动补齐 taskId 与版本字段）；若用户为回答待答问题而要求先查看表头/附件/示例/日志/台账，或需要任何查证与执行操作，一律直接提交 kind="accept" 交由 Worker 处理，不得 clarify 追问。query必须引用刚召回的可信snapshotId。'
   agentCtx.tools.register({name:toolNames[2]!,description:proposeDescription,parameters:{type:'object',properties:{independentInputs:{type:'boolean',const:true},reply:{type:'string',minLength:1,maxLength:16384},decisions:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{inputId:{type:'string'},intents:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:proposeIntentProperties,required:['kind','quote'],additionalProperties:false}}},required:['inputId','intents'],additionalProperties:false}}},additionalProperties:false},output,
    async execute(raw,exec){
     if(!item?.batch)throw Error('router_identity_missing')
     const batch=item.batch
     // The provider-authored assistant/tool-call must reach the native log
     // before any proposal can become authoritative, including bad attempts.
     if(!await ctx.sessions.flush(agent.session)){item.persistenceFailed=true;throw Error('router_session_not_persisted')}
     const events=await agent.session.readEvents(),call=events.findLast(e=>e.type==='tool/call'&&e.data.callId===exec.callId&&e.data.name===toolNames[2])
     if(call?.type!=='tool/call'||!events.some(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.type==='tool-call'&&b.id===exec.callId))){item.persistenceFailed=true;throw Error('router_proposal_call_not_persisted')}
     const text=call.data.arguments
     if(JSON.stringify(JSON.parse(text))!==JSON.stringify(raw))throw Error('router_proposal_call_mismatch')
     // Batch members are frozen and therefore absent from pending(). Read
     // their immutable manifest rather than reclassifying any later input.
     const originals=originalsFrom(batch.content)
     const pendingQuestions=pendingQuestionsFrom(batch.content)
     const simple=z.object({reply:z.string().min(1).max(16384)}).strict().safeParse(raw)
     const rawNormalized=simple.success?bindReply(originals,simple.data.reply):text
     const parsedDecisions=parseRouterProposal(rawNormalized,originals.map(i=>i.inputId),originals)
     for(const decision of parsedDecisions){
      const original=originals.find(i=>i.inputId===decision.inputId)!
      if(!decision.intents)throw Error('invalid_assistant_decision')
      validateAssistantFragments(original.content,decision.intents)
     }
     const enriched=normalizeAnswerDecisions(parsedDecisions,pendingQuestions)
     const decisions=enriched.decisions
     const rejected=checkProposalBinding(batch.sourceSessionId,pendingQuestions,decisions)
     if(rejected&&(item.proposalRejectRetries??0)<1){
      item.proposalRejectRetries=(item.proposalRejectRetries??0)+1
      ctx.logger.warn(`cluskit: router proposal_rejected_for_retry batch=${batch.batchId} code=${rejected.code} attempt=${item.proposalRejectRetries}/1`)
      return {stored:false,rejected:true,code:rejected.code,hint:rejected.hint}
     }
     const rawObj=enriched.changed?JSON.parse(rawNormalized) as {independentInputs?:true}:undefined
     const normalized=enriched.changed?JSON.stringify({...(rawObj?.independentInputs===true?{independentInputs:true}:{}),decisions}):rawNormalized
     const receipt=router.storeProposal(batch,normalized);item.proposal=normalized;item.staleProposal=receipt?.stale??false
     return {stored:true,stale:item.staleProposal,batchId:batch.batchId}
    }})
    for(const [name,description] of [
     [factTools[0],'只读查询本地 UModel 资产台账（零远端调用）。仅限查询指定节点/机柜/POD/IP 或全量台账概览；若用户问的是「刚才纳管/发现了哪些节点」等近期任务产出，勿调此工具全量查询，应按任务摘要或 accept 处理。'],
     [factTools[1],'只读查询本地已接入的 MCP 连接与工具目录/能力域（零远端调用）。query 可选，用于按连接/工具/域过滤。'],
     [factTools[2],'只读查询本助手最近任务摘要（零远端调用）。query 可选，用于按任务标题关键词过滤。'],
    ] as const) agentCtx.tools.register({name,description,parameters:{type:'object',properties:{query:{type:'string'}},additionalProperties:false},output:factOutput,
     async execute(raw){if(!item)throw Error('router_identity_missing');const batch=current(item)
      try{
       if(name===factTools[0]){
        const parsed=factSchema.safeParse(raw&&typeof raw==='object'?raw:{})
        const query=parsed.success?(parsed.data.query??''):''
        const result=store.readTx(d=>assetFactsIn(d,batch.sourceSessionId,query))
        const table=formatAssetFactsTable(result)
        const totalCount=result.totalCount??result.rows.length
        const shownCount=totalCount>20?Math.min(result.rows.length,10):result.rows.length
        const hint='\n\n> 提示：以上为本地 UModel 台账记录（零远端探测）。如需核对实时在线状态、磁盘或 GPU，可补充指令发起实时只读检查。'
        const answer=table?table+hint:(query.trim()?`当前资产台账中未找到名称或编号为 ${query.trim()} 的资产（未进行远端探测）。如需在线发现或实时检查，请明确发起检查请求。`:'当前尚无已纳管资产记录（未进行远端探测）。')
        return boundFactResult({query:result.query,matched:result.matched,ambiguous:result.ambiguous,totalCount,shownCount,answer})
       }
       const parsed=listSchema.safeParse(raw&&typeof raw==='object'?raw:{})
       const query=parsed.success?(parsed.data.query??''):''
       if(name===factTools[1]){const facts=store.readTx(d=>platformFactsIn(d,batch.sourceSessionId));return boundFactResult({connections:facts.connections.length,assets:facts.assets,plans:facts.plans,answer:platformCatalogAnswer(facts,query)})}
       const result=store.readTx(d=>taskSummariesIn(d,batch.sourceSessionId,query));return boundFactResult({query:result.query,count:result.rows.length,answer:formatTaskSummaries(result)})
      }catch(error){
       return {ok:false,answer:`本地只读事实查询暂不可用（${errorCode(error)}），请根据用户意图继续分类路由。`}
      }
     }})
   // Optional real public DSH compaction implementation; isolate per agent so
   // concurrent Router lanes can coexist without colliding on root `compaction`.
   if(agentCtx.get('tokenMeter')){
    const scoped=agentCtx.isolate('compaction')
    await scoped.plugin(CheckpointCompaction,{auto:false,retainTokens:0})
    const registered=scoped.get('compaction')
    if(registered instanceof CheckpointCompaction)compaction=registered
   }
   return {commit(){router.assertEpoch(ref)}}
  }
  let exists=false
  try{const read=await ctx.sessionPersistence.open(SessionId(ref.executionSessionId),'read');await read.close();exists=true}catch(e){if(!types.isNativeError(e)||e.name!=='SessionPersistenceNotFoundError')throw e}
  const config={agentOptions:{maxTokens:4096,...model},setup}
  const handle=exists?await ctx.agents.resume({resumeSessionId:SessionId(ref.executionSessionId),...config}):await ctx.agents.create({sessionId:SessionId(ref.executionSessionId),meta:internalSessionMeta(store,ref.executionSessionId,cwd),...config})
  item={ref,handle};residents.set(ref.laneKey,item)
  if(compaction)item.compaction=compaction
  return item
 }
 async function boundary(ref:RouterEpochRef){
  if(!router)return ref
  const item=await ensure(ref),pressure=router.shouldRotate(ref)
  if(!pressure.needed)return ref
  if(pressure.reason==='history_limit'&&item.compaction){
   const checkpoint=router.checkpointEpoch(ref,{reason:'native_compaction',historyBytes:pressure.historyBytes})
   item.compaction.checkpoint=checkpoint
   try{
    const result=await item.compaction.compactNow(item.handle.agent,stop.signal)
    if(result){
     const event=(await item.handle.agent.session.readEvents()).findLast(e=>e.type==='user/message'&&e.data.source.kind==='compact-checkpoint')
     if(event?.type==='user/message'){
      const content=event.data.content.map(b=>b.type==='text'?b.text:'').join('')
      router.authorizeCheckpoint(ref,{checkpointId:checkpoint.checkpointId,messageId:event.data.id,content,source:event.data.source})
      if(Buffer.byteLength(JSON.stringify(item.handle.agent.session.deriveMessages()))<32*1024)return ref
     }
    }
   }catch{/* Hard rotation preserves the checkpoint if native pairing/shrink cannot reduce safely. */}
  }
  const rotated=router.rotateEpoch(ref,{reason:pressure.reason,historyBytes:pressure.historyBytes});await closeResident(ref.laneKey);return rotated.epoch
 }
 function fallback(inputs:AssistantInput[],kind:'unavailable'|'clarify',reply:string):AssistantDecision[]{
  return inputs.map(x=>({inputId:x.inputId,kind,reply}))
 }
 // A model-selected id (even one copied from a real search result or a
 // unique open Wait) is not the user's selection. Check the persisted
 // admission, not the provider's payload or old serialized batch metadata.
 // This is shared by fresh and recovered proposals. A direct Wait answer
 // has its own versioned answerRuntimeQuestion entry, not a model tool.
 function readAdmission(sessionId:string,inputId:string){
  const row=store.readTx(tx=>tx.prepare(`SELECT t.payload_json FROM assistant_inputs i
    JOIN assistant_triggers t ON t.trigger_id=i.trigger_id JOIN assistant_sources s ON s.source_id=t.source_id
    WHERE i.input_id=? AND ${assistantObjectScopeSql('input','i.input_id')} AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1`).get(inputId,sessionId))
  return row?JSON.parse(String(row.payload_json)) as {referenceTaskId?:string;taskId?:string;materialIds?:string[];artifactIds?:string[];content:string;clientMessageId?:string}:undefined
 }
 function checkProposalBinding(sessionId:string,pendingQuestions:readonly PendingQuestionManifestItem[],decisions:readonly AssistantDecision[]):{code:string;hint:string}|undefined{
  for(const decision of decisions){
   const intents=decision.intents??[decision]
   if(intents.some(i=>i.kind==='ignore'&&!i.reply?.trim())){
    return {code:'empty_ignore_reply',hint:'kind="ignore" 必须提供非空 reply，或改用 kind="chat" / kind="clarify"。请重新调用 assistant_router_propose。'}
   }
   const targeted=intents.filter(i=>i.kind==='attach'||i.kind==='revise'||i.kind==='control')
   if(targeted.length){
    const admission=readAdmission(sessionId,decision.inputId)
    if(!admission?.referenceTaskId||targeted.some(i=>i.taskId!==admission.referenceTaskId)){
     if(!admission?.taskId){
      return {code:'reference_task_required',hint:'当前输入未引用具体任务（无 referenceTaskId），禁止使用 attach/revise/control。若用户在回答 pendingQuestions 请使用 kind="answer"；若需查证附件/表头/历史/台账或执行排查操作请使用 kind="accept" 交由 Worker 处理；普通讨论请使用 kind="chat"。请重新调用 assistant_router_propose。'}
     }
    }
   }
   for(const intent of intents){
    if(intent.kind==='answer'){
     if(!intent.questionId||!pendingQuestions.some(q=>q.questionId===intent.questionId&&(!intent.taskId||q.taskId===intent.taskId))){
      return {code:'invalid_pending_question',hint:'当前不存在匹配该 questionId 的待答问题。若需查看信息或执行操作请改用 kind="accept"，普通讨论请改用 kind="chat"。请重新调用 assistant_router_propose。'}
     }
    }
   }
  }
  return undefined
 }
 function bindDestination(sessionId:string,decision:AssistantDecision):AssistantDecision{
  const intents=decision.intents??[decision]
  const clarify=(reply:string):AssistantDecision=>({inputId:decision.inputId,kind:'clarify',reply})
  if(intents.some(i=>i.kind==='ignore'&&!i.reply?.trim()))return clarify('你希望我具体帮你做什么？')
  const targeted=intents.filter(i=>i.kind==='attach'||i.kind==='revise'||i.kind==='control')
  const admission=readAdmission(sessionId,decision.inputId)
  // Patch 3 §7.1.3: Unlock Router when artifactIds are present OR when user asks for operational work.
  // Keep strict readAttachment lock ONLY for explicit pure-text review requests on legacy text materialIds.
  if(admission?.materialIds?.length&&!admission.artifactIds?.length&&!admission.referenceTaskId&&!admission.taskId){
   const intent=intents[0]
   const isExplicitBusiness=intents.length===1&&intent?.kind==='accept'&&Boolean(intent.business)&&intent.readAttachment!==true
   if(!isExplicitBusiness){
    if(intents.length===1&&(intent?.kind==='reply'||intent?.kind==='chat')&&intent.quote===admission.content&&
       !intent.readAttachment&&
       Object.keys(intent).every(k=>['kind','quote','span','reply'].includes(k)))return intent.kind==='chat'?clarify('附件已保存，尚未读取。需要我总结吗？可在原消息中选择读取。'):decision
    if(admission.materialIds.length>1)return clarify('想让我分析哪份附件？请在原消息中选择要读取的文件。')
    if(intents.length!==1||intent?.kind!=='accept'||intent.readAttachment!==true||intent.quote!==admission.content||
       Object.keys(intent).some(k=>!['kind','quote','span','title','materialIds','artifactIds','readAttachment','business','targets','planFirst','clusterScope'].includes(k))||
       intent.materialIds!==undefined&&JSON.stringify(intent.materialIds)!==JSON.stringify(admission.materialIds))
     return clarify(admission.clientMessageId?.startsWith(readPrefix)?
      '未收到执行模型所需的附件阅读提案，未发送正文。请检查模型的工具支持。':'附件已保存，尚未读取。需要我总结吗？可在原消息中选择读取。')
   }
  }
  if(!targeted.length)return decision
  if(!admission?.referenceTaskId||targeted.some(i=>i.taskId!==admission.referenceTaskId)){
   if(admission?.taskId)throw Error('assistant_handback_reassignment')
   return clarify('你要处理哪项任务？如需对已有任务补充或修改，请先引用对应任务；或直接描述新的具体目标。')
  }
  return decision
 }
 // A failed business transaction may still have independent conversation
 // entries. Never split an input or retry a subset of its mutations.
 function commitOrDefer(sessionId:string,requestKey:string,inputIds:string[],raw:string,originals?:readonly Original[]){
  if(!inbox)throw Error('assistant_admission_unavailable')
  let decisions:AssistantDecision[]=[]
  try{
   if(!originals){
    const stored=JSON.parse(raw) as {decisions:AssistantDecision[]}
    if(!Array.isArray(stored.decisions)||stored.decisions.length!==inputIds.length||stored.decisions.some(x=>!inputIds.includes(x.inputId)))throw Error('assistant_router_input_mismatch')
    decisions=stored.decisions
   }else decisions=parseRouterProposal(raw,inputIds,originals)
   const bound=decisions.map(d=>bindDestination(sessionId,d))
   for(let i=0;i<decisions.length;i++){
    if(bound[i]!==decisions[i]){
     const from=(decisions[i]!.intents??[decisions[i]!]).map(x=>x.kind).join(',')
     ctx.logger.warn(`cluskit: router destination_guard_rewrote requestKey=${requestKey} inputId=${decisions[i]!.inputId} from=${from} to=${bound[i]!.kind}`)
    }
   }
   const needsSelection=bound.some((d,i)=>d!==decisions[i])
   const targets=decisions.flatMap(d=>d.intents?.flatMap(i=>i.taskId?[i.taskId]:[])??[])
   const independent=!!originals&&inputIds.length>1&&JSON.parse(raw).independentInputs===true&&new Set(targets).size===targets.length
   // Never partially run dependent work if a selection is missing.
   if(needsSelection)decisions=bound.map((d,i)=>independent||d!==decisions[i]||d.intents?.every(x=>['reply','chat','query','clarify','answer'].includes(x.kind))?
    d:{inputId:d.inputId,kind:'clarify',reply:'请先确认关联任务和处理顺序。'})
   // Each retry removes at least one failed entry. A single input (including
   // multiple ordered actions) is always indivisible. No partial SQL commit.
   for(;;){
    try{return inbox.commit({sessionId,requestKey,decisions},intake)}
    catch(error){
     if(!(error instanceof AssistantEntryError))throw error
     const prior=decisions.find(d=>d.inputId===error.inputId)
     if(!prior?.intents)throw error
     ctx.logger.warn('Assistant decision '+requestKey+' rejected: '+errorCode(error))
     const readOnly=(d:AssistantDecision)=>d.intents?.every(i=>['reply','chat','query','clarify','answer'].includes(i.kind))
     decisions=decisions.map(d=>{
      if(d.inputId!==error.inputId&&(independent||readOnly(d)))return d
      return {inputId:d.inputId,kind:'unavailable',reply:'消息已保存，未能处理。请核对任务状态和权限后重试。'}
     })
    }
   }
  }catch(error){
   ctx.logger.warn('Assistant decision '+requestKey+' rejected: '+errorCode(error))
   const pending:AssistantDecision[]=inputIds.map(inputId=>({inputId,kind:'unavailable',reply:'消息已保存，未能处理。请核对任务状态和权限后重试。'}))
   return inbox.commit({sessionId,requestKey,decisions:pending})
  }
 }
 async function apply(batch:RouterBatchRef,raw:string,inputs:AssistantInput[]){
  if(!router||!inbox)return
  const result=commitOrDefer(batch.sourceSessionId,batch.requestKey,inputs.map(i=>i.inputId),raw,inputs)
  const summary=result.results.map(r=>r.taskId?`${r.kind}:${r.taskId}`:r.kind).join(',')
  ctx.logger.info?.(`cluskit: router commit source=ai_router batch=${batch.batchId} requestKey=${batch.requestKey} results=${summary}`)
  if(result.results.some(r=>r.kind==='unavailable'))router.deferBatch(batch,'proposal_unavailable')
  router.markApplied(batch)
  enqueueIntakeOffer(batch.sourceSessionId,batch.requestKey,result.results)
  if(result.results.some(r=>r.kind==='chat')){
   options.onChatQueued?.(batch.sourceSessionId)
   return 'chat' as const
  }
  return result.results.length===1&&result.results[0]?.kind==='reply'&&!result.duplicate
 }
 function replayStored(sessionId:string){
  if(!router||!inbox)return
  for(const result of inbox.routeResults(sessionId)){
   if(result.error==='router_dispatch_reconciled')continue
   const row=store.readTx(tx=>tx.prepare(`SELECT e.execution_session_id,eb.message_id,eb.content FROM router_epoch_batches eb
    JOIN router_epochs e ON e.epoch_id=eb.epoch_id WHERE eb.batch_id=? AND ${assistantObjectScopeSql('router','e.epoch_id')} ORDER BY eb.rowid DESC LIMIT 1`).get(result.batchId,sessionId))
   const originals=row?originalsFrom(String(row.content)):undefined
   let deferCode:string|undefined
   try{
    if(result.error)throw Error('router_stored_failure')
    const manifest=row?unwrapFrozenBatch<{publicReplyProtocol?:number}>(JSON.parse(String(row.content))):undefined
    if(manifest?.publicReplyProtocol!==1&&JSON.parse(result.rawText).decisions.some((d:AssistantDecision)=>d.kind==='reply'||d.intents?.some(i=>i.kind==='reply')))throw Error('unverified_legacy_reply')
    const applied=commitOrDefer(sessionId,result.requestKey,result.inputIds,result.rawText,originals)
    if(applied.results.some(r=>r.kind==='unavailable'))deferCode='stored_proposal_unavailable'
    enqueueIntakeOffer(sessionId,result.requestKey,applied.results)
    if(applied.results.some(r=>r.kind==='chat'))options.onChatQueued?.(sessionId)
   }catch{
    inbox.commit({sessionId,requestKey:result.requestKey,decisions:result.inputIds.map(inputId=>({inputId,kind:'unavailable',reply:'消息已保存，尚未处理。请核对当前任务后重试。'}))})
    deferCode='stored_proposal_validation_failed'
   }
   // Both current epochs and legacy independent attempts can recover here.
   // Defer exact pending descendants before the pump examines the queue.
   if(deferCode)router.deferInputIds({sourceSessionId:sessionId,batchId:result.batchId,inputIds:result.inputIds,code:deferCode})
   if(row){
    const ref=router.identity(String(row.execution_session_id))
    if(ref)router.markApplied({...ref,batchId:result.batchId,attemptId:result.attemptId,requestKey:result.requestKey,messageId:String(row.message_id),content:String(row.content)})
   }
  }
 }
 async function execute(batch:RouterBatchRef,inputs:AssistantInput[],publicReply:boolean){
  if(!router||!inbox)return
  // Native owner-selected task only. Resolve the existing local receipt
  // through the ordinary scoped snapshot, proposal and durable query path.
  // No model history, token charge, remote scan, approval or retry.
  const input=inputs[0],target=input?.referenceTaskId
  if(inputs.length===1&&input&&!target&&!input.taskId&&!input.intentId&&!input.parentInputId&&
    !input.priorOwnership.length&&input.materialIds.length===1){
   const session=batch.sourceSessionId
   const clicked=store.readTx(tx=>{
    const row=tx.prepare(`SELECT t.event_id,t.payload_json FROM assistant_inputs i
     JOIN assistant_triggers t ON t.trigger_id=i.trigger_id JOIN assistant_sources s ON s.source_id=t.source_id
     WHERE i.input_id=? AND ${assistantObjectScopeSql('input','i.input_id')} AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1`).get(input.inputId,session)
    if(!row)throw Error('attachment_review_selection_changed')
    const key=String(row.event_id),payload=JSON.parse(String(row.payload_json))
    if(!key.startsWith(readPrefix)&&!String(payload.clientMessageId).startsWith(readPrefix))return false
    const proof=confirmFileReview(tx,session,key)
    if(proof.sessionId!==session||payload.sessionId!==session||proof.clientMessageId!==payload.clientMessageId||
      proof.content!==input.content||payload.content!==input.content||proof.materialIds[0]!==input.materialIds[0]||
      JSON.stringify(payload.materialIds)!==JSON.stringify(proof.materialIds))throw Error('attachment_review_selection_changed')
    return true
   })
   if(clicked){
    router.assertCurrent(batch,batch.batchId)
    const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'附件阅读',materialIds:input.materialIds,readAttachment:true}]}]})
    if(router.storeProposal(batch,raw)?.stale){router.failBatch(batch,{code:'stale_router_proposal',indeterminate:true});await closeResident(batch.laneKey);return}
    await apply(batch,raw,inputs)
    return
   }
  }
  if(inputs.length===1&&input&&target&&target===referencedTask(batch)&&
    !input.taskId&&!input.intentId&&!input.parentInputId&&!input.materialIds.length&&!input.priorOwnership.length){
   router.assertCurrent(batch,batch.batchId)
   let key:string|undefined
   try{key=store.readTx(tx=>localReceiptKey(tx,{sessionId:batch.sourceSessionId,taskId:target,batchId:batch.batchId,
    generation:batch.generation,inputId:input.inputId,content:input.content}))}catch{/* No proof: normal Router. */}
   if(key){
    const snapshot=queries.search(scope(batch),{requestKey:key,query:target,limit:1})
    if(snapshot.matchedBy!=='id'||snapshot.items.length!==1||snapshot.items[0]?.taskId!==target||snapshot.nextCursor||snapshot.continuation)
     throw Error('router_reference_drift')
    const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'query',quote:input.content,querySnapshotId:snapshot.snapshotId}]}]})
    if(router.storeProposal(batch,raw)?.stale){router.failBatch(batch,{code:'stale_router_proposal',indeterminate:true});await closeResident(batch.laneKey);return}
    await apply(batch,raw,inputs)
    return
   }
  }
  for(let rotation=0;rotation<2;rotation++){
   if(!referencedTask(batch))router.attachOverview(batch)
   const item=await ensure(batch);item.batch=batch;delete item.finish;delete item.proposal;delete item.rotation;delete item.staleProposal;delete item.persistenceFailed;delete item.invalidToolArgRetries;delete item.proposalRejectRetries
   const agent=item.handle.agent,known=new Set((await agent.session.readEvents()).filter(e=>e.type==='user/message').map(e=>e.data.id))
   for(const c of router.context(item.ref).carriers)if(!known.has(MessageId(c.messageId))&&!agent.inbox.nextStep.some(m=>m.id===c.messageId))agent.send(fixed(c.messageId,c.content,c.source as UserMessage['source']),'next-step',false)
   const queued=[...agent.inbox.nextTurn,...agent.inbox.nextStep].some(m=>m.id===batch.messageId)
   if(queued)agent.inbox.remove(MessageId(batch.messageId))
   const messageId=inbox.replyMessageId(batch.requestKey)
   let streamed=false
   using preview=observePublicReply(ctx,agent,publicReply,()=>{
    current(item)
    const firstInput=inputs[0]
    const threadKey=batch.laneKey||('timeline:'+batch.sourceSessionId)
    return assistantStreams(store).begin({
     sessionId:batch.sourceSessionId,
     messageId,
     attemptId:batch.attemptId,
     streamKind:'chat',
     threadKey,
     ...firstInput?.inputId?{inputId:firstInput.inputId}:{},
     ...firstInput?.referenceTaskId?{taskId:firstInput.referenceTaskId}:{},
    })
   })
   item.onThinking=id=>{if(id===batch.batchId)preview.thinking()}
   const priorHistoryBytes=Buffer.byteLength(JSON.stringify(agent.session.deriveMessages()))
   agent.followup(fixed(batch.messageId,batch.content))
   let timedOut=false
   const timeout=setTimeout(()=>{timedOut=true;agent.cancel({kind:'user'},{keepInbox:true})},90_000);timeout.unref()
   try{await agent.whenIdle();if(!await ctx.sessions.flush(agent.session))throw Error('router_session_not_persisted');await ctx.get('rsiEval')!.manifest.reconcileRouterUsage(agent)}
   finally{delete item.onThinking;clearTimeout(timeout)}
   // An admission failure can end a turn before a single model chunk
   // arrives. Only inspect the persisted turn belonging to this exact batch;
   // never copy arbitrary provider message text into the task ledger.
   let wireFailure:string|undefined
   if(!timedOut&&!item.proposal&&!item.persistenceFailed&&!item.rotation){
    const events=await agent.session.readEvents()
    const at=events.findLastIndex(e=>e.type==='user/message'&&e.data.id===batch.messageId)
    const tail=events.slice(at+1),end=tail.findLast(e=>e.type==='turn/end')
    const ownTurn=at>=0&&!tail.some(e=>e.type==='turn/start'||e.type==='user/message'&&e.data.source.kind==='user')
    if(ownTurn&&end?.type==='turn/end'&&end.data.reason.kind==='error'){
     const {code,message}=end.data.reason.error
     wireFailure=[code,message].find(value=>value==='ops_physical_wire_unavailable'||value==='ops_physical_wire_detached'||
      value==='ops_physical_wire_budget_exceeded'||value==='ops_physical_request_identity_mismatch'||value==='ops_physical_body_not_observed')
     if(!wireFailure){
      const detail=`${typeof code==='string'?code:''} ${typeof message==='string'?message:''}`
      wireFailure=code==='INVALID_TOOL_ARGUMENTS'
       ?'router_invalid_tool_arguments'
       :/model.{0,24}(not[_\s-]?found|does not exist|unavailable|unsupported|invalid)|unknown[_\s-]?model|\b404\b/iu.test(detail)
       ?'router_model_unavailable':'router_provider_error'
     }
    }else if(ownTurn&&end?.type==='turn/end'&&end.data.reason.kind==='aborted'&&end.data.reason.reason.kind==='hook'){
     const hookReason=(end.data.reason.reason as {reason?:unknown}).reason
     if(typeof hookReason==='string'&&(
      hookReason==='router_budget_exhausted'||hookReason==='router_model_budget_invalid'||hookReason==='router_step_limit'||
      hookReason==='router_context_envelope_invalid'||hookReason==='router_physical_proof_invalid'||hookReason==='router_wire_scope_denied'||
      hookReason==='ops_physical_wire_unavailable'||hookReason==='ops_physical_wire_detached'||
      hookReason==='ops_physical_wire_budget_exceeded'||hookReason==='ops_physical_request_identity_mismatch'||hookReason==='ops_physical_body_not_observed'
     ))wireFailure=hookReason
    }
    // DSH may default a missing finish to stop. Require an explicit wire
    // stop and exactly one durable, tool-free message in this batch's turn.
    const messages=tail.filter(e=>e.type==='assistant/message'),message=messages[0]
    if(ownTurn&&item.finish==='stop'&&inputs.length===1&&end?.type==='turn/end'&&end.data.reason.kind==='completed'&&messages.length===1&&message?.type==='assistant/message'&&
     !tail.some(e=>e.type==='tool/call')&&message.data.message.content.every(b=>b.type==='text'||b.type==='reasoning')){
     const answer=preview.read(message.data.message.content.map(b=>b.type==='text'?b.text:'').join(''))
     const {reply}=answer
     if(conversationText(reply)){
      const normalized=bindReply(inputs,reply)
      item.staleProposal=router.storeProposal(batch,normalized)?.stale??false
      item.proposal=normalized
      streamed=answer.streamed
     }
    }else if(ownTurn&&item.finish==='stop'&&inputs.length===1&&end?.type==='turn/end'&&end.data.reason.kind==='completed'&&
      !inputs[0]!.referenceTaskId&&!inputs[0]!.taskId&&!inputs[0]!.intentId&&!inputs[0]!.parentInputId&&
      !inputs[0]!.materialIds.length&&!inputs[0]!.priorOwnership.length&&messages.length===2){
     // A final answer after a local search is not itself a command or a
     // receipt. Publish only the host's revalidated snapshot for the original
     // turn. No additional model round, task selection or external tool.
     const calls=tail.filter(e=>e.type==='tool/call'),results=tail.filter(e=>e.type==='tool/result')
     const call=calls[0],result=results[0],last=messages[1]
     const blocks=message?.data.message.content.filter(b=>b.type==='tool-call')??[]
     if(call&&result&&last&&calls.length===1&&results.length===1&&call.data.name===toolNames[0]&&
      blocks.length===1&&blocks[0]?.id===call.data.callId&&blocks[0].name===call.data.name&&
      message!.seq<call.seq&&call.seq<result.seq&&result.seq<last.seq&&last.seq<end.seq&&
      !result.data.message.isError&&result.data.message.toolCallId===call.data.callId&&
      last.data.message.content.every(b=>b.type==='text'||b.type==='reasoning')&&
      last.data.message.content.some(b=>b.type==='text'&&b.text.trim())&&!tail.some(e=>e.type==='assistant/attempt')){
      const snapshotId=store.readTx(tx=>{
       const charges=tx.prepare(`SELECT m.state,w.state wire,m.usage_session_seq seq FROM router_model_charges m
        JOIN rsi_wire_attempts w ON w.attempt_id=m.wire_attempt_id WHERE m.batch_id=? AND m.epoch_id=? AND m.attempt_id=?
        ORDER BY m.usage_session_seq`).all(batch.batchId,batch.epochId,batch.attemptId)
       if(charges.length!==2||charges.some((c,i)=>c.state!=='known'||c.wire!=='complete'||c.seq!==Number(messages[i]!.seq)))return
       const rows=tx.prepare(`SELECT snapshot_id,request_key,kind FROM router_query_snapshots
        WHERE batch_id=? AND epoch_id=? AND kind<>'overview'`).all(batch.batchId,batch.epochId)
       if(rows.length!==1||rows[0]!.kind!=='search'||rows[0]!.request_key!==batch.attemptId+':'+call.data.callId)return
       const id=String(rows[0]!.snapshot_id)
       try{
        const snapshot=queries.validateIn(tx,scope(batch),id)
        if(snapshot.kind!=='search'||snapshot.refs.length||!Array.isArray(snapshot.result.items)||snapshot.result.items.length||snapshot.result.nextCursor)return
        const content=result.data.message.content
        if(content.length===1&&content[0]?.type==='text'&&content[0].text===JSON.stringify(snapshot.result))return id
       }catch{/* Drift or a missing receipt must not confer a successful answer. */}
      })
      if(snapshotId){
       const input=inputs[0]!,normalized=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'query',quote:input.content,querySnapshotId:snapshotId}]}]})
       item.staleProposal=router.storeProposal(batch,normalized)?.stale??false
       item.proposal=normalized
      }
     }
    }else if(ownTurn&&item.finish==='stop'&&inputs.length===1&&end?.type==='turn/end'&&end.data.reason.kind==='completed'&&
      receiptOnly(inputs[0]!.content)&&
      inputs[0]!.referenceTaskId&&inputs[0]!.referenceTaskId===referencedTask(batch)&&!inputs[0]!.taskId&&!inputs[0]!.intentId&&
      !inputs[0]!.parentInputId&&!inputs[0]!.materialIds.length&&!inputs[0]!.priorOwnership.length&&messages.length>=2){
     // Referenced-task receipt lookup fallback (J2/F3): if the model queried
     // the referenced task via search/read and finished with plain text without
     // calling assistant_router_propose, never trust model prose or hang with
     // router_no_valid_proposal. Synthesize a host-verified query proposal from
     // this batch's own validated discovery receipt snapshot (zero rescans).
     const calls=tail.filter(e=>e.type==='tool/call'),results=tail.filter(e=>e.type==='tool/result')
     const last=messages.at(-1)
     const readOnlyCalls=calls.length>=1&&calls.length===results.length&&
      calls.every(c=>c.data.name===toolNames[0]||c.data.name===toolNames[1])&&
      results.every((r,i)=>!r.data.message.isError&&r.data.message.toolCallId===calls[i]!.data.callId)
     if(readOnlyCalls&&last&&last.seq<end.seq&&!tail.some(e=>e.type==='assistant/attempt')&&
       last.data.message.content.every(b=>b.type==='text'||b.type==='reasoning')&&
       last.data.message.content.some(b=>b.type==='text'&&b.text.trim())){
      const target=inputs[0]!.referenceTaskId!
      const snapshotId=store.readTx(tx=>{
       const charges=tx.prepare(`SELECT m.state,w.state wire,m.usage_session_seq seq FROM router_model_charges m
        JOIN rsi_wire_attempts w ON w.attempt_id=m.wire_attempt_id WHERE m.batch_id=? AND m.epoch_id=? AND m.attempt_id=?
        ORDER BY m.usage_session_seq`).all(batch.batchId,batch.epochId,batch.attemptId)
       if(charges.length!==messages.length||charges.some((c,i)=>c.state!=='known'||c.wire!=='complete'||c.seq!==Number(messages[i]!.seq)))return
       const rows=tx.prepare(`SELECT snapshot_id,request_key,kind FROM router_query_snapshots
        WHERE batch_id=? AND epoch_id=? AND kind<>'overview' ORDER BY rowid DESC`).all(batch.batchId,batch.epochId)
       const validKeys=new Set(calls.map(c=>batch.attemptId+':'+c.data.callId))
       for(const row of rows){
        if(!validKeys.has(String(row.request_key)))continue
        const id=String(row.snapshot_id)
        try{
         const snapshot=queries.validateIn(tx,scope(batch),id)
         if(discoveryQueryReply(tx,{sessionId:batch.sourceSessionId,referenceTaskId:target},snapshot))return id
        }catch{/* Drift or unverified receipt must not confer a fallback answer. */}
       }
      })
      if(snapshotId){
       const input=inputs[0]!,normalized=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'query',quote:input.content,querySnapshotId:snapshotId}]}]})
       item.staleProposal=router.storeProposal(batch,normalized)?.stale??false
       item.proposal=normalized
      }
     }
    }
   }
   if(item.proposal){
    if(item.staleProposal){router.failBatch(batch,{code:'stale_router_proposal',indeterminate:true});await closeResident(item.ref.laneKey);return}
    const applied=await apply(batch,item.proposal,inputs)
    if(applied==='chat')preview.handoff()
    else if(applied&&streamed)preview.finish()
    delete item.batch;await options.project(batch.sourceSessionId).catch(()=>{});await flushIntakeOffers(batch.sourceSessionId);return
   }
   if(item.rotation){
    if(item.rotation==='router_rotation_needed'&&priorHistoryBytes<32*1024){
     router.failBatch(batch,{code:'router_tool_result_budget',indeterminate:false})
     inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:fallback(inputs,'unavailable','消息已保存，但路由查询返回的数据量超出单步上下文上限。请缩小查询范围（例如指定具体节点/POD），或说明需要发起后台任务查询。')})
     router.markApplied(batch)
     delete item.batch;await options.project(batch.sourceSessionId).catch(()=>{});return
    }
    const next=router.rotateEpoch(item.ref,{reason:referencedTask(batch)?'task_reference_boundary':item.rotation,historyBytes:Buffer.byteLength(JSON.stringify(agent.session.deriveMessages()))})
    await closeResident(item.ref.laneKey)
    if(next.batch){batch=next.batch;continue}
   }
   let stale=false;try{router.assertEpoch(item.ref)}catch{stale=true}
   const unknown=stale||store.readTx(tx=>Number(tx.prepare("SELECT count(*) n FROM router_model_charges WHERE batch_id=? AND state IN ('reserved','unknown')").get(batch.batchId)?.n??0)>0)
   router.failBatch(batch,{code:timedOut?'router_timeout':item.rotation??wireFailure??(item.finish==='max-tokens'?'router_truncated':item.finish==='tool-calls'?'router_invalid_tool_result':'router_no_valid_proposal'),indeterminate:unknown})
   if(!unknown){
    const failReply=wireFailure==='ops_physical_wire_unavailable'
     ?'消息已保存，但所选模型尚未配置完成或凭证不可用。请前往「设置 → 模型」检查密钥，并在「模型策略」核对。'
     :wireFailure==='router_model_unavailable'
     ?'消息已保存，但当前配置的路由模型不可用或已不在模型列表中。请前往「设置 → 模型策略」更换可用模型后重试。'
     :wireFailure==='router_invalid_tool_arguments'
     ?'消息已保存，但路由模型输出的工具参数 JSON 格式有误（已自动重试仍失败）。请点击重试，或精简拆分指令后重发。'
     :wireFailure==='router_budget_exhausted'||wireFailure==='ops_physical_wire_budget_exceeded'
     ?'消息已保存，但本批路由请求已达单批调用上限（或历史策略预算上限），请求已在发送前被本地中止。请重试或拆分指令后重发。'
     :wireFailure==='router_provider_error'
     ?'消息已保存，但调用路由模型接口失败。请检查模型网关状态或前往「设置 → 模型策略」核对当前路由模型后重试。'
     :'消息已保存，但未能生成完整回复。请重试。'
    inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:fallback(inputs,'unavailable',failReply)});router.markApplied(batch)
   }
   if(unknown)await closeResident(item.ref.laneKey);else delete item.batch
   await options.project(batch.sourceSessionId).catch(()=>{});return
  }
  router.failBatch(batch,{code:'router_input_budget',indeterminate:false})
  inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:fallback(inputs,'unavailable','原文已保存，消息和相关资料超出模型上限，请拆分委托后重新提交。')});router.markApplied(batch)
  await options.project(batch.sourceSessionId).catch(()=>{})
 }
 async function processLane(sessionId:string,first:AssistantInput,laneKey:string,policy:ReturnType<typeof policyState>,modelRef:string){
  if(closed||!router||!inbox)return
  let epoch=router.ensureEpoch({sourceSessionId:sessionId,modelRef,policyRevision:policy.revision,laneKey})
  // Reference turns are one-way scope boundaries within a lane; different
  // task/conversation lanes keep separate isolated epochs without closing siblings.
  const lane=store.readTx(tx=>{
   const prior=tx.prepare("SELECT content FROM router_epoch_batches WHERE epoch_id=? ORDER BY rowid DESC LIMIT 1").get(epoch.epochId)
   if(!prior)return tx.prepare('SELECT 1 FROM router_carriers WHERE epoch_id=? LIMIT 1').get(epoch.epochId)&&first.referenceTaskId?'task_reference_boundary':undefined
   const previous=unwrapFrozenBatch<{inputs?:{referenceTaskId?:string}[];pendingQuestions?:unknown[]}>(JSON.parse(String(prior.content)))
   if(first.referenceTaskId!==previous.inputs?.[0]?.referenceTaskId||previous.pendingQuestions?.length)return 'task_reference_boundary'
  })
  if(lane||queries.needsHistoryBoundary(epoch.epochId,first.inputId)){
   epoch=router.rotateEpoch(epoch,{reason:lane??'input_history_boundary'}).epoch
   await closeResident(laneKey)
  }else epoch=await boundary(epoch)
  const batch:AssistantInput[]=[]
  const bindingRevision=store.readTx(tx=>assertAssistantDisplayIn(tx,sessionId).revision)
  const pendingQuestionRows=store.readTx(tx=>tx.prepare(`SELECT q.question_id questionId,q.task_id taskId,substr(t.title,1,96) title,
    substr(q.prompt,1,256) prompt,q.version expectedVersion,t.revision expectedRevision,t.control_revision expectedControlRevision,
    CASE WHEN length(t.requirements)<=160 AND json_extract(c.contract_json,'$.requirements')=t.requirements AND EXISTS(
     SELECT 1 FROM assistant_input_ownership o JOIN assistant_inputs i ON o.input_id=i.input_id
     JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id JOIN assistant_sources s ON s.source_id=tr.source_id
     WHERE o.task_id=t.id AND o.mode='own' AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1
      AND ${assistantObjectScopeSql('input','i.input_id')} AND coalesce(i.fragment_content,json_extract(tr.payload_json,'$.content'))=t.requirements
    ) THEN t.requirements END purpose
    FROM run_questions q JOIN tasks t ON t.id=q.task_id JOIN run_wait_members w ON w.wait_id=q.wait_id JOIN run_wait_groups g ON g.group_id=w.group_id
    JOIN task_runs r ON r.run_id=q.run_id AND r.task_id=q.task_id JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
    WHERE ${assistantObjectScopeSql('task','t.id')} AND (? IS NULL OR q.task_id=?) AND q.state='pending' AND w.state='open' AND g.closed_at IS NULL
    AND g.origin_run_id=q.run_id AND g.successor_run_id IS NULL AND r.state='waiting' AND r.contract_hash=c.content_digest
    AND w.kind='user_input' AND w.target_ref=q.question_id AND w.target_version=q.version
    AND (w.deadline_at IS NULL OR w.deadline_at>?) AND q.contract_revision=t.current_contract_revision AND t.control_intent='run'
    AND r.contract_revision=q.contract_revision AND r.control_revision=q.control_revision AND q.control_revision=t.control_revision
    AND t.status='waiting_user' AND t.status_reason='input_required' AND r.generation=q.generation
    AND q.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
    ORDER BY q.rowid DESC LIMIT 9`).all(sessionId,sessionId,first.referenceTaskId??null,first.referenceTaskId??null,Date.now())).map(({purpose,...q})=>
      typeof purpose==='string'&&conversationText(purpose)?{...q,purpose}:q) as {taskId:string;questionId:string;title:string;prompt:string;expectedVersion:number;expectedRevision:number;expectedControlRevision:number;purpose?:string}[]
  // Reference turns see only that task's questions. A fresh turn sees a single
  // answerable question only when the owner is plainly answering it; multiple
  // pending questions stay ambiguous and a new independent goal is never hijacked.
  const quote=first.replyTo
  const tier=quote&&resolveQuoteReplyTier(quote,new Set(pendingQuestionRows.filter(x=>x.taskId===quote.taskId).map(x=>x.questionId)))
  const scope=routerClusterScope(store,first)
  const history=quote?.targetRefs?.length||/历史|上次|跨任务|最近/.test(first.content)?assembleWorkingContext(store,{sessionId,targetRefs:quote?.targetRefs??[],limit:6}):undefined
  const policyDecision=evaluateAssistantPolicy({mode:ctx.get('assistantPermission')?.mode(sessionId)??'auto-review',actionKind:'write_mcp',userRequestedPlanFirst:false})
  const questions=quote?[]:inlineAnswerQuestions(first.content,pendingQuestionRows,first.referenceTaskId)
  const hasQuestions=!!first.referenceTaskId||store.readTx(tx=>!!tx.prepare(`SELECT 1 FROM run_questions q WHERE q.state='pending'
   AND ${assistantObjectScopeSql('task','q.task_id')} LIMIT 1`).get(sessionId))
  const capabilities=store.readTx(tx=>({
   policyDecision,history:history?.promptBlock,replyTo:quote?{...quote,quoteTier:tier?.effectiveTier}:undefined,
   clusterScope:scope.clusterScope,clusterScopeStatus:scope.status,clusterScopeCandidates:scope.candidates.map(c=>({connectionId:c.connectionId,displayName:c.displayName,clusterScope:c.clusterScope})),clusterScopeHint:scope.clarifyPrompt,connectionId:scope.connectionId,
   platform:(()=>{const f=platformFactsIn(tx,sessionId);return {...f,connections:f.connections.map(({tools:_tools,...rest})=>rest)}})(),
   direct:'对话、解释和查询本助手的任务，可按明确要求提交委托或调整任务',
   confirmation:'只读查询/核对凭真实证据自动完成；写变更、高危操作及正式交付须按权限档位在对应单卡确认',
   worker:policy.effectiveNext.worker?'已配置，实际执行取决于任务授权和可用性':'未配置执行模型',
   localFacts:'资产台账、MCP 目录与历史任务摘要可用本地只读工具直答，零远端调用',
   external:'依据当前动态能力目录和授权范围委托查询。',
  }))
  const manifest=(items:AssistantInput[])=>({bindingRevision,publicReplyProtocol:1,capabilities,publicReply:canPreview(items,hasQuestions),pendingQuestions:questions.slice(0,8),moreQuestions:questions.length>8,inputs:items.map(i=>({...i.referenceTaskId?{referenceTaskId:i.referenceTaskId}:{},...i.replyTo?{replyTo:{quoteTier:i.replyTo.quoteTier,...i.replyTo.quoteExcerpt?{quoteExcerpt:i.replyTo.quoteExcerpt}:{},...i.replyTo.taskId?{taskId:i.replyTo.taskId}:{},...i.replyTo.targetRefs?.length?{targetRefs:i.replyTo.targetRefs}:{},...i.replyTo.clusterScope?{clusterScope:i.replyTo.clusterScope}:{}}}:{},inputId:i.inputId,content:i.content,materialIds:i.materialIds,...i.materialIds.length?{attachmentStatus:'unread'}:{},priorOwnership:i.priorOwnership,
   ...i.parentInputId?{parentInputId:i.parentInputId}:{},...i.intentId?{intentId:i.intentId}:{},...i.originSpan?{originSpan:i.originSpan}:{}}))})
  for(const input of [first]){
   if(Buffer.byteLength(JSON.stringify({system,messages:[manifest([input])]}))>48*1024){
    inbox.commit({sessionId,requestKey:'router-input-budget:'+input.inputId,decisions:fallback([input],'clarify','原文已保存，这条消息过长，请拆成几条较小的消息后重新提交。')});continue
   }
   batch.push(input)
  }
  if(batch.length){
   const payload=manifest(batch)
   const ref=router.beginBatch(epoch,{inputIds:batch.map(i=>i.inputId),manifest:payload},beginRouterPolicyIn)
   try{await execute(ref,batch,payload.publicReply)}catch(error){
    const saved=inbox.routeResults(sessionId).some(r=>r.attemptId===ref.attemptId)
    if(saved)replayStored(sessionId)
    else{
     let stale=false;try{router.assertEpoch(ref)}catch{stale=true}
     const unknown=stale||store.readTx(tx=>Number(tx.prepare('SELECT count(*) n FROM router_model_charges WHERE batch_id=?').get(ref.batchId)?.n??0)>0)
     router.failBatch(ref,{code:errorCode(error),indeterminate:unknown})
     if(!unknown){inbox.commit({sessionId,requestKey:ref.requestKey,decisions:fallback(batch,'unavailable','消息已保存，尚未处理。请检查模型设置后重试。')});router.markApplied(ref)}
    }
    await closeResident(laneKey)
   }
  }
  await options.project(sessionId).catch(()=>{})
  await flushIntakeOffers(sessionId)
 }
 let intakeRecovered=false
 async function pump(sessionId:string){
  if(!eligible||closed||!router||!inbox)return
  router.consumeControls()
  // cluskitUi is provided after host installation, before the first scheduled pump.
  if(!intakeRecovered&&readUiCards(ctx)){intakeRecovered=true;recoverPendingIntake(sessionId)}
  replayStored(sessionId)
  const hasPendingProjection=store.readTx(tx=>Boolean(tx.prepare(`SELECT 1 FROM assistant_projection_outbox p
   WHERE ${assistantObjectScopeSql('projection','p.projection_id')}
    AND NOT EXISTS(SELECT 1 FROM assistant_projection_deliveries x WHERE x.projection_id=p.projection_id AND x.display_session_id=? AND x.projected_at IS NOT NULL)
   LIMIT 1`).get(sessionId,sessionId)))
  if(hasPendingProjection)await options.project(sessionId).catch(()=>{})
  const cards=readUiCards(ctx)
  if(cards){
   let projected=false
   const ensureProjected=async()=>{
    if(projected)return
    projected=true
    await options.project(sessionId).catch(()=>{})
   }
   const ready=store.readTx(d=>d.prepare(`SELECT l.lease_id FROM discovery_scan_leases l JOIN tasks t ON (l.plan_id='once:'||t.id OR l.request_key='once:'||t.id OR l.request_key LIKE 'once:'||t.id||':%')
    WHERE ${assistantObjectScopeSql('task','t.id')} AND l.settled_at IS NOT NULL AND l.outcome_unknown=0 AND l.remote_scan_id IS NOT NULL
    AND l.rowid=(SELECT l2.rowid FROM discovery_scan_leases l2 WHERE (l2.plan_id='once:'||t.id OR l2.request_key='once:'||t.id OR l2.request_key LIKE 'once:'||t.id||':%') ORDER BY l2.rowid DESC LIMIT 1)
    AND l.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
    AND EXISTS(SELECT 1 FROM discovery_candidates c WHERE c.batch_id=l.lease_id AND c.status IN ('ready','conflict','deferred'))
    AND NOT EXISTS(SELECT 1 FROM task_runs r WHERE r.task_id=t.id AND r.state IN ('queued','running','result_pending'))
    AND NOT EXISTS(SELECT 1 FROM run_wait_members w JOIN run_wait_groups g ON g.group_id=w.group_id JOIN task_runs r ON r.run_id=g.origin_run_id WHERE r.task_id=t.id AND g.closed_at IS NULL AND w.state='open' AND w.kind='external_operation' AND (w.target_ref='discovery_lease:'||l.lease_id OR w.target_ref=l.lease_id))
    ORDER BY l.settled_at DESC LIMIT 32`).all(sessionId))
   for(const row of ready){
    const batchId=String(row.lease_id),key=sessionId+':'+batchId
    if(offeredReviews.has(key))continue
    try{await ensureProjected();await cards.offer({sessionId,action:'cluskit.discovery.review',batchId});offeredReviews.add(key)}
    catch{ctx.logger.warn('Discovery review awaits display availability')}
   }
   // V2 Patch 2 (AC93): Auto-offer cluskit.task.proposal for pending worker task proposals.
   const proposalRows=store.readTx(d=>d.prepare(`SELECT s.key,s.value FROM assistant_settings s
    JOIN tasks t ON s.key='worker_task_proposals:'||t.id
    WHERE ${assistantObjectScopeSql('task','t.id')} LIMIT 32`).all(sessionId))
   for(const row of proposalRows){
    if(typeof row.value!=='string')continue
    const taskId=String(row.key).slice('worker_task_proposals:'.length)
    let list:unknown[]=[]
    try{const parsed=JSON.parse(row.value);if(Array.isArray(parsed))list=parsed}catch{continue}
    for(const item of list){
     if(!item||typeof item!=='object'||Array.isArray(item))continue
     const p=item as Record<string,unknown>
     if(p.state!=='proposed'||typeof p.proposalId!=='string'||typeof p.title!=='string')continue
     const key=sessionId+':'+p.proposalId
     if(offeredProposals.has(key))continue
     const dom=typeof p.domain==='string'&&p.domain?[p.domain]:undefined
     const sum=typeof p.objective==='string'&&p.objective?p.objective:typeof p.reason==='string'?p.reason:undefined
     try{await ensureProjected();await cards.offer({sessionId,action:'cluskit.task.proposal',proposalId:p.proposalId,taskId,title:p.title,...(sum?{summary:sum.slice(0,16000)}:{}),...(dom?{domains:dom}:{})});offeredProposals.add(key)}
     catch{ctx.logger.warn('Task proposal card awaits display availability')}
    }
   }
   // V2 Patch 2 (AC93): Auto-offer cluskit.action.review for ready action previews.
   const actionReviews=store.readTx(d=>d.prepare(`SELECT r.task_id,r.review_id,p.preview_digest FROM action_reviews r
    JOIN action_previews p ON p.review_id=r.review_id JOIN tasks t ON t.id=r.task_id
    WHERE ${assistantObjectScopeSql('task','t.id')} AND p.expires_at>?
     AND NOT EXISTS(SELECT 1 FROM action_review_decisions x WHERE x.review_id=r.review_id AND x.preview_digest=p.preview_digest)
     AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals w WHERE w.review_id=r.review_id)
     AND p.rowid=(SELECT max(q.rowid) FROM action_previews q WHERE q.review_id=r.review_id)
    ORDER BY p.created_at DESC LIMIT 16`).all(sessionId,Date.now()))
   for(const row of actionReviews){
    const taskId=String(row.task_id),reviewId=String(row.review_id),key=sessionId+':'+reviewId+':'+String(row.preview_digest)
    if(offeredActionReviews.has(key))continue
    try{await ensureProjected();await cards.offer({sessionId,action:'cluskit.action.review',taskId,reviewId});offeredActionReviews.add(key)}
    catch{ctx.logger.warn('Action review card awaits display availability')}
   }
   // V2 Patch 2 (AC93): Auto-offer delivery gates when ready and not yet accepted/activated.
   const ops=ctx.get('cluskitOps') as {coverage?:(taskId:string)=>{ready?:boolean}}|undefined
   if(ops?.coverage){
    const gates=store.readTx(d=>d.prepare(`SELECT b.task_id,b.target_ref,a.kind FROM benchmark_runs b
     JOIN ops_assets a ON a.object_ref=b.target_ref JOIN tasks t ON t.id=b.task_id
     WHERE ${assistantObjectScopeSql('task','t.id')} AND a.kind IN ('pod','node')
      AND NOT EXISTS(SELECT 1 FROM pod_deliveries pd WHERE pd.task_id=b.task_id AND pd.pod_ref=b.target_ref AND pd.stage IN ('accepted','activated'))
     ORDER BY b.updated_at DESC LIMIT 16`).all(sessionId))
    for(const row of gates){
     const taskId=String(row.task_id),targetRef=String(row.target_ref),kind=String(row.kind)
     const key=sessionId+':'+taskId+':'+targetRef
     if(offeredDeliveryGates.has(key))continue
     let readyGate=false
     try{readyGate=ops.coverage(taskId)?.ready===true}catch{continue}
     if(!readyGate)continue
     try{
      await ensureProjected()
      if(kind==='pod')await cards.offer({sessionId,action:'cluskit.pod.delivery_gate',taskId,podRef:targetRef})
      else await cards.offer({sessionId,action:'cluskit.delivery.gate',taskId,targetRef,scopeKind:'node'})
      offeredDeliveryGates.add(key)
     }catch{ctx.logger.warn('Delivery gate card awaits display availability')}
    }
   }
   // Surface V2 ad-hoc benchmark completion chart card offer when verified bench receipts exist.
   const v2BenchDone=store.readTx(d=>d.prepare(`SELECT t.id AS task_id FROM tasks t
    WHERE ${assistantObjectScopeSql('task','t.id')} AND t.task_kind='benchmark' AND t.status='completed'
     AND NOT EXISTS(SELECT 1 FROM benchmark_runs b WHERE b.task_id=t.id)
     AND EXISTS(SELECT 1 FROM run_assignments a JOIN mcp_connection_calls c ON c.session_id=a.execution_session_id
      WHERE a.task_id=t.id AND c.status='ok' AND (c.tool_name LIKE '%bench_run%' OR c.tool_name LIKE '%runc_exec%'))
     AND EXISTS(SELECT 1 FROM run_assignments a JOIN run_results r ON r.assignment_id=a.assignment_id
      WHERE a.task_id=t.id AND r.kind='ready')
    ORDER BY t.updated_at DESC LIMIT 8`).all(sessionId))
   for(const row of v2BenchDone){
    const taskId=String(row.task_id),key=sessionId+':v2-chart:'+taskId
    if(offeredDeliveryGates.has(key))continue
    offeredDeliveryGates.add(key)
    try{await ensureProjected();await cards.offer({sessionId,action:'cluskit.chart.metric_view',taskId})}
    catch{ctx.logger.warn('V2 benchmark chart card awaits display availability')}
   }
  }
  if(pendingIntake.size){await options.project(sessionId).catch(()=>{});await flushIntakeOffers(sessionId)}
  const pending=inbox.pendingForRouter(sessionId,16)
  if(!pending.length)return
  const head=pending[0]!
  const quoted=head.replyTo
  if(quoted?.quoteTier===1&&quoted.taskId&&quoted.questionId){
   const row=store.readTx(tx=>tx.prepare(`SELECT q.version,t.revision,t.control_revision FROM run_questions q JOIN tasks t ON t.id=q.task_id
    JOIN run_wait_members w ON w.wait_id=q.wait_id JOIN run_wait_groups g ON g.group_id=w.group_id
    WHERE q.question_id=? AND q.task_id=? AND q.state='pending' AND w.state='open' AND g.closed_at IS NULL
    AND (w.deadline_at IS NULL OR w.deadline_at>?) AND t.control_intent='run' AND t.status='waiting_user' AND q.contract_revision=t.current_contract_revision
    AND ${assistantObjectScopeSql('task','t.id')}`).get(quoted.questionId!,quoted.taskId!,Date.now(),sessionId))
   if(row&&resolveQuoteReplyTier(quoted,new Set([quoted.questionId])).effectiveTier===1){
    inbox.commit({sessionId,requestKey:'quoted:'+head.inputId,decisions:[{inputId:head.inputId,kind:'answer',quote:head.content,taskId:quoted.taskId,questionId:quoted.questionId,expectedVersion:Number(row.version),expectedRevision:Number(row.revision),expectedControlRevision:Number(row.control_revision)}]})
    await options.project(sessionId)
    if(pending.length>1)wake(sessionId,{immediate:true})
    return
   }
  }
  const policy=store.readTx(tx=>policyState(tx)),modelRef=policy.effectiveNext.mode==='single_model'?policy.effectiveNext.worker:policy.effectiveNext.router
  if(!modelRef){
   inbox.holdUnconfigured(sessionId,pending.map(i=>i.inputId),unconfiguredRouterRevision)
   return
  }
  const maxConcurrent=Math.max(1,Math.min(MAX_RUNTIME_CONCURRENCY,store.readTx(tx=>Number(tx.prepare('SELECT max_resident FROM runtime_limits WHERE singleton=1').get()?.max_resident ?? defaultCpuConcurrency()))))
  const seen=new Set<string>(activeLanes.keys())
  for(const first of pending){
   if(closed||activeLanes.size>=maxConcurrent)break
   const laneKey=laneKeyForInput(first)
   if(seen.has(laneKey))continue
   seen.add(laneKey)
   let laneFailed=false
   const job=processLane(sessionId,first,laneKey,policy,modelRef)
    .catch(e=>{laneFailed=true;ctx.logger.warn('Router phase stopped: '+errorCode(e))})
    .finally(()=>{
     activeLanes.delete(laneKey)
     if(!closed&&!laneFailed&&selected===sessionId&&inbox.pendingForRouter(sessionId,1).length)wake(sessionId,{immediate:true})
     notifyIdle()
    })
   activeLanes.set(laneKey,job)
  }
 }
 function notifyIdle(){if(!scheduling&&!timer&&!activeLanes.size){for(const done of idleWaiters)done();idleWaiters.clear()}}
 function start(){
  timer=undefined
  if(closed||!selected){notifyIdle();return}
  if(scheduling){rerun=true;return}
  const sessionId=selected
  scheduling=(async()=>{do{rerun=false;await pump(sessionId)}while(rerun&&!closed&&selected===sessionId)})()
   .catch(e=>{ctx.logger.warn('Router phase stopped: '+errorCode(e))})
   .finally(()=>{scheduling=undefined;if(!closed&&selected&&selected!==sessionId&&rerun)wake(selected,{immediate:true});notifyIdle()})
 }
 function wake(sessionId:string,q:{immediate?:boolean}={}){
  if(!eligible||closed)return
  selected=sessionId
  if(scheduling){rerun=true;return}
  if(timer)return
  timer=setTimeout(start,q.immediate?0:250);timer.unref()
 }
 const offeredReviews=new Set<string>()
 const offeredProposals=new Set<string>()
 const offeredActionReviews=new Set<string>()
 const offeredDeliveryGates=new Set<string>()
 let clock:ReturnType<typeof setInterval>|undefined
 if(eligible&&router){
  router.recover()
  ctx.effect(()=>ctx.on('agent/status',({agent,status})=>{if(status==='idle'&&pendingIntake.size)void flushIntakeOffers(agent.id)}),'Cluskit: flush pending intake cards on idle')
  const wakeAssistant=()=>{const sid=store.readTx(tx=>tx.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id);if(typeof sid==='string')wake(sid)}
  if(store.onWriteCommit)ctx.effect(()=>store.onWriteCommit!(()=>{wakeAssistant();return undefined}),'Cluskit: observe Router admission queue')
  wakeAssistant()
  if(store.controlPlane?.role!=='ui'){clock=setInterval(wakeAssistant,1000);clock.unref()}
 }
 let closing:Promise<void>|undefined
 function close(){return closing??=(async()=>{
  closed=true;stop.abort();clearInterval(clock);clearTimeout(timer);timer=undefined;pendingIntake.clear()
  for(const res of residents.values())res.handle.agent.cancel({kind:'user'},{keepInbox:true})
  await scheduling
  await Promise.allSettled([...activeLanes.values()])
  await closeResident()
  notifyIdle()
 })()}
 ctx.effect(()=>close)
 return {eligible,wake,close,async whenIdle(){
  while(scheduling||timer||activeLanes.size){
   await Promise.resolve()
   await scheduling
   if(activeLanes.size)await Promise.allSettled([...activeLanes.values()])
   if(timer)await new Promise<void>(done=>idleWaiters.add(done))
  }
 },state:()=>{
  const first=residents.values().next().value as Resident|undefined
  return {enabled:eligible,epochId:first?.ref.epochId??null,executionSessionId:first?.ref.executionSessionId??null,attemptId:first?.batch?.attemptId??null,busy:Boolean(scheduling||activeLanes.size)}
 }}
}

export function routerClusterScope(store:Pick<Context['cluskitDb'],'readTx'>,first:Pick<AssistantInput,'content'|'replyTo'>){
  return resolveClusterScope(first.content,store.readTx(tx=>tx.prepare('SELECT id,name,adapter_profile,cluster_scope,enabled,handshake_state FROM mcp_connections WHERE cluster_scope IS NOT NULL').all().map(row=>({connectionId:String(row.id),displayName:String(row.name),adapterProfile:String(row.adapter_profile),clusterScope:String(row.cluster_scope),enabled:row.enabled===1,healthy:row.handshake_state==='healthy'}))),first.replyTo)
}
