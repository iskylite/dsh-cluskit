// Historical deferrals retain the proposal, not the exception. Only report
// provable violations for a single decision with a single intent.
export function rejectionSql(batch:'b.batch_id'|'f.batch_id'){
 const intent="$.decisions[0].intents[0]"
 return `(SELECT CASE WHEN json_valid(rp.raw_text) THEN CASE
  WHEN json_array_length(rp.raw_text,'$.decisions')<>1 OR json_array_length(rp.raw_text,'$.decisions[0].intents')<>1 THEN NULL
  WHEN json_extract(rp.raw_text,'${intent}.kind')='chat' AND json_type(rp.raw_text,'${intent}.title') IS NOT NULL THEN 'chat_title'
  WHEN json_extract(rp.raw_text,'${intent}.kind')='query' AND EXISTS(
   SELECT 1 FROM router_query_snapshots s WHERE s.snapshot_id=json_extract(rp.raw_text,'${intent}.querySnapshotId')
    AND s.session_id=(SELECT session_id FROM assistant_route_batches WHERE batch_id=rp.batch_id) AND s.batch_id<>rp.batch_id
  ) THEN 'old_snapshot' END END FROM router_proposals rp WHERE rp.batch_id=${batch} AND rp.error IS NULL AND rp.stale_reason IS NULL LIMIT 1)`
}
export function rejectionText(code:unknown){
 if(code==='old_snapshot')return '本次查询引用了之前请求的结果，无法核实当前信息。请点击重试，重新查询。'
 if(code==='chat_title')return '助手在普通对话中多返回了标题，回复格式未通过校验。请点击重试。'
 if(code==='router_budget_exhausted'||code==='ops_physical_wire_budget_exceeded')return '路由本批调用已达上限（或历史记录受旧版 maxTokens 预留上限拦截），请求在发送前被本地中止。请重试或拆分问题。'
 if(code==='router_input_budget')return '输入与上下文超出路由模型上限，请拆分问题后重试。'
 if(code==='router_tool_result_budget')return '路由查询返回的数据量超出单步上下文上限，请缩小查询范围（如指定节点/POD）或发起后台任务查询。'
 if(code==='router_timeout')return '路由等待模型响应超时，请稍后重试。'
 if(code==='router_truncated')return '路由模型输出达到上限被截断，请重试或精简指令。'
 if(code==='router_no_valid_proposal')return '路由模型未返回有效结构化提案，请重试或查看步骤详情中的发送诊断。'
 if(code==='ops_physical_wire_unavailable')return '所选路由模型尚未配置完成或凭证不可用，请检查「设置 → 模型」。'
 if(code==='ops_physical_wire_detached')return '发送期间模型配置发生变更，请直接重试。'
 if(code==='router_model_unavailable')return '当前配置的路由模型不可用或已不在模型列表中，请前往「设置 → 模型策略」更换可用模型后重试。'
 if(code==='router_provider_error')return '调用路由模型接口失败，请检查模型服务或前往「设置 → 模型策略」核对路由模型后重试。'
 if(code==='router_invalid_tool_arguments')return '路由模型输出的工具参数 JSON 格式有误（已自动重试仍失败），请点击重试或精简拆分指令后重发。'
 if(code==='router_context_envelope_invalid')return '请求内容或工具配置超出路由安全限制。'
 if(code==='router_model_budget_invalid')return '当前路由模型的上下文窗口或最大输出配置无效，请核对「设置 → 模型」。'
 if(code==='router_step_limit')return '本批路由调用步数已达上限，请拆分问题后重试。'
 return '助手给出的处理方案未通过校验。请点击重试；若仍失败，请拆分问题后重新发送。'
}
