// Browser-safe: the renderer and the durable call audit share the same error vocabulary.
export interface OpsErrorCopy { title:string; cause:string; action:string }
const copy=(title:string,cause:string,action:string):OpsErrorCopy=>({title,cause,action})
const transportAction='请检查连接，再到「受控 MCP」测试连接。'
export const opsErrorCatalog={
 ssh_transport_failed:copy('SSH 连接失败','连接未建立或已中断。',transportAction),
 ssh_transport_closed:copy('SSH 连接已关闭','SSH 对端关闭了连接。',transportAction),
 ssh_host_key_untrusted:copy('SSH 主机身份未通过核验','主机密钥与已配置的信任依据不一致，或信任文件不可用。','请通过可信渠道核对相应主机的指纹或 known_hosts。'),
 ssh_jump_forward_failed:copy('跳板转发失败','跳板未能建立前往目标主机的通道。','请检查跳板到目标的地址、端口与转发权限。'),
 remote_command_failed:copy('远端命令未能启动','目标 SSH 主机未接受执行请求。','请核对命令路径、账号权限及服务端日志。'),
 transport_closed:copy('MCP 连接中断','与 MCP 服务的连接已关闭。',transportAction),
 CONNECTION_CLOSED:copy('MCP 连接中断','与 MCP 服务的连接已关闭。',transportAction),
 REQUEST_TIMEOUT:copy('等待 MCP 响应超时','在本次请求的时限内未收到服务端回执。','请先核对调用记录与服务状态，不要盲目重发。'),
 receipt_archive_failed:copy('本地回执归档失败','已收到远端回执，但本地未能完成归档。','请检查应用工作区的写入权限和可用空间，不要重复调用工具。'),
 transport_write_failed:copy('传输写入失败','未能完成向 MCP 服务写入数据。',transportAction),
 outcome_unknown:copy('工具执行结果未确认','请求已经发出，但未收到可确认结果的回执；系统没有重发。','请先根据调用编号查询服务端记录，不要直接重复操作。'),
 MCP_INVALID_ARGUMENTS:copy('工具参数不符合要求','输入没有通过已审核的参数定义校验。','请核对参数名、类型和必填项。'),
 MCP_TOOL_ERROR:copy('远端工具执行失败','MCP 工具已返回失败结果。','请查看本次调用详情，核对输入和服务端状态。'),
 MCP_INVALID_RESULT:copy('工具返回结果格式异常','响应与已审核的输出定义不一致。','请核对服务端响应及工具定义。'),
 tool_not_authorized:copy('工具未获授权','该工具未获本次调用所需的有效授权。','请在「受控 MCP」复核此工具的权限。'),
 session_not_authorized:copy('当前会话无权调用','该工具未对这个会话开放。','请核对工具的会话开放范围。'),
 schema_drift_revoked:copy('工具定义已变化','服务端定义与授权时不同，旧授权不能继续使用。','请同步目录，在核对变更后重新授权此工具。'),
 connection_requires_sync:copy('连接需要同步','此连接尚无可用的已核对目录。','请启用并测试连接，然后同步工具目录。'),
 native_managed_tool_history_unverifiable:copy('工具历史结果无法核验','审计账本没有匹配这条结果的可信记录。','请按调用编号核对账本，不要将该条历史作为执行依据。'),
 native_managed_tool_history_hidden_in_checkpoint:copy('工具历史已被压缩','原始工具结果位于历史摘要之中。','需要查看原始信息时，请核对审计记录。'),
 native_managed_tool_grant_changed:copy('历史工具授权已变更','当前权限与历史调用时不同。','请以当前授权决定能否发起新的调用。'),
 ops_model_policy_not_enabled:copy('运维模型策略未启用','当前没有可用于该助手的模型策略。','请在设置中选择并启用运维模型策略。'),
 ops_context_budget_exceeded:copy('上下文超过模型预算','输入与预留输出超出了当前模型可用的上下文。','请缩短输入、移除不必要的附件，或改用更大上下文的模型。'),
 attachment_budget_unbounded:copy('无法核算附件开销','当前提供方无法给出附件的可靠上下文上限。','请减少附件、改用文本或选择支持该附件类型的模型。'),
 unknown_output_reservation:copy('输出预算尚未确定','当前模型未提供可用的输出预留值。','请核对模型配置中的上下文和最大输出。'),
 ops_context_not_exactly_admitted:copy('请求与已核验的上下文不符','实际请求中的运维资料与本轮审查内容不一致。','请重新开始本轮请求并检查模型配置。'),
 inherited_private_context_blocked:copy('继承的历史包含私有资料','普通会话不能直接发送运维助手的私有上下文。','请使用原运维助手，或新建不带私有历史的普通会话。'),
 private_session_auxiliary_request_blocked:copy('辅助请求含私有会话资料','辅助请求不能直接使用未筛选的运维历史。','请在原运维助手中查看历史，不要转发私有资料。'),
 ops_physical_wire_unavailable:copy('无法核验模型发送路径','此提供方未能通过当前运维请求的发送前核验。','请检查提供方和模型策略，并测试连接。'),
 assistant_already_bound:copy('运维助手已绑定','另一个会话已关联为运维助手。','请打开已有助手，或检查会话绑定设置。'),
 reserved_tool:copy('工具需受控调用','此业务工具不能直接开放给模型调用。','请使用已审核的业务流程。'),
 mcp_confirmation_unavailable:copy('无法请求用户确认','本次操作未能进入原生确认流程，未发送请求。','请在当前运维助手内重试，并保持会话打开。'),
 mcp_confirmation_denied:copy('未确认 MCP 操作','用户未同意，本次请求未发送。','如确有需要，请重新发起并逐项核对。'),
 mcp_confirmation_stale:copy('操作确认已失效','运维运行代数已变化，本次请求未发送。','请在当前设置下重新核对并确认。'),
 mcp_confirmation_arguments_unsafe:copy('参数无法安全展示','参数包含凭据、控制字符或超出审批显示上限，本次请求未发送。','请缩小操作范围，勿在参数中填写连接凭据。'),
 mcp_confirmation_already_sent:copy('该请求已发送过','原始调用编号已经领用，系统没有重发。','请先查询原调用的执行结果。'),
 credential_unavailable:copy('连接凭据不可用','所选认证方式没有可用凭据。','请检查凭据配置，不要在会话内粘贴密码或密钥。'),
} as const satisfies Record<string,OpsErrorCopy>
const generic=copy('运维请求失败','本次操作未能完成。','请按调用编号核对日志。')
const transportReasons:Readonly<Record<string,string>>={ECONNRESET:'对端重置了连接。',ECONNREFUSED:'对端拒绝连接。',ETIMEDOUT:'等待连接或握手超时。',ENOTFOUND:'无法解析主机名。',EHOSTUNREACH:'目标主机不可达。',AUTHENTICATION:'SSH 认证未通过。'}
const atom=(text:string,n:number)=>text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,n)
export function lookupOpsError(code:string):OpsErrorCopy|undefined{
 if(code.startsWith('ssh_transport_failed:')){
  const reason=code.slice('ssh_transport_failed:'.length)
  const why=Object.hasOwn(transportReasons,reason)?transportReasons[reason]:undefined
  return why?{...opsErrorCatalog.ssh_transport_failed,cause:why}:opsErrorCatalog.ssh_transport_failed
 }
 return Object.hasOwn(opsErrorCatalog,code)?opsErrorCatalog[code as keyof typeof opsErrorCatalog]:undefined
}
export interface OpsErrorContext {connectionName?:string|undefined;toolName?:string|undefined;detail?:string|undefined;callId?:string|undefined;retried?:boolean|number|undefined}
/** detail is a pre-redacted transport description, never raw arguments, stderr or a remote error body. */
export function formatOpsError(code:string,ctx:OpsErrorContext={}):string{
 const safeCode=/^[\w:-]{1,96}$/.test(code)?code:'ops_request_failed'
 const {title,cause,action}=lookupOpsError(safeCode)??generic
 const location=[ctx.connectionName,ctx.toolName].filter((x):x is string=>Boolean(x)).map(x=>atom(x,100)).join(' / ')
 const receipt=ctx.callId&&/^[a-zA-Z0-9-]{1,64}$/.test(ctx.callId)?' (call '+ctx.callId+')':''
 return title+'：'+(location?'「'+location+'」':'')+cause+(ctx.detail?' '+atom(ctx.detail,640):'')+
  (ctx.retried?' 已在发送前重连 1 次。':'')+' '+action+' ['+safeCode+']'+receipt
}
/** Recognize known machine codes only; never echo raw, potentially credential-bearing RPC text. */
export function findOpsError(text:string):string|undefined{
 const tokens=text.match(/[A-Za-z][A-Za-z\d_]*(?::[A-Za-z\d_-]+)?/g)??[]
 return tokens.find(code=>lookupOpsError(code)!==undefined)
}
