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
 if(code==='router_model_unavailable')return '当前配置的路由模型不可用或已不在模型列表中，请前往「设置 → 模型策略」更换可用模型后重试。'
 if(code==='router_provider_error')return '调用路由模型接口失败，请检查模型服务或前往「设置 → 模型策略」核对路由模型后重试。'
 if(code==='router_invalid_tool_arguments')return '路由模型输出的工具参数 JSON 格式有误（已自动重试仍失败），请点击重试或精简拆分指令后重发。'
 return '助手给出的处理方案未通过校验。请点击重试；若仍失败，请拆分问题后重新发送。'
}
