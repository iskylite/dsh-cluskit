import type {Row,Sql} from './db.ts'
import {assistantObjectScopeSql} from './assistant-identity.ts'

export const observationPrefix='task-observation:'
// A supported, explicit schedule in the accepted owner's task only supplies
// a timing preview. No Router decision, task answer or Worker can publish it.
// Keep offsets explicit; Date.parse alone would roll February 30 into March.
export function observationTiming(text:string){
 if(text.length>700||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text))return
 // Only project a review when all four fields were actually supplied in
 // the owner's accepted request. They may appear in any order. This does
 // not classify or intercept chat, resolve a local timezone, or infer intent.
 const request=/^(?:请)?(?:帮我)?(?:创建|新建|新增)(?:一个)?通用计划\s*(?:「([^「」\r\n]{1,64})」|“([^“”\r\n]{1,64})”)\s*[,，；;\n]([\s\S]+)$/u.exec(text.trim())
 const name=(request?.[1]??request?.[2])?.trim()
 if(!request||!name)return
 const body=request[3]!
 if(body.split('。').slice(1).some(part=>part.trim()&&!/^(?:先)?(?:保存为停用|存为停用|保持停用|暂不启用)/u.test(part.trim())))return
 const times=[...body.matchAll(/(?:从|首次(?:时间)?[：:]?)\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?)(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))(?=\s|开始|起|[,，。;；]|$)/gu)]
 const periods=[...body.matchAll(/每(?:隔)?\s*([1-9]\d{0,7})\s*(秒|分钟|小时)/gu)]
 const misses=[...body.matchAll(/(?:错过|漏跑)(?:就|则|时)?\s*(跳过|补一次)/gu)]
 const disabled=[...body.matchAll(/(?:^|[，,。；;\n])\s*(?:先)?(?:保存为停用|存为停用|保持停用|暂不启用)(?=\s*(?:[,，。；;\n]|$))/gu)]
 if(times.length!==1||periods.length!==1||misses.length!==1||disabled.length!==1||times[0]![2]==='-00:00'||
  body.match(/\d{4}-\d\d-\d\d/gu)?.length!==1||body.match(/每/gu)?.length!==1||body.match(/错过|漏跑/gu)?.length!==1||
  /自动启用|立即启用|自动启动|(?:创建|新建|新增).*计划|[？?]/u.test(body))return
 const local=times[0]![1]!,stamp=local+times[0]![2],firstUtc=Date.parse(stamp),wall=Date.parse(local+'Z')
 const unit=periods[0]![2],intervalMs=Number(periods[0]![1])*(unit==='秒'?1000:unit==='分钟'?60000:3600000)
 if(!Number.isSafeInteger(firstUtc)||firstUtc<0||!Number.isFinite(wall)||new Date(wall).toISOString()!==(local.includes('.')?local:local+'.000')+'Z'||
   intervalMs<60000||intervalMs>31536000000)return
 return {name,stamp,firstUtc,intervalMs,misfire:misses[0]![1]==='跳过'?'skip' as const:'catch_up_once' as const}
}

export function taskObservationIn(d:Sql,sessionId:string,t:Row){
 if(t.task_kind!=='general')return
 const scheduleId=observationPrefix+String(t.id),draft=observationTiming(String(t.requirements))
 // A changed task may still need to turn off its own previous observation.
 if(!draft&&t.current_contract_revision===1)return
 const head=d.prepare(`SELECT v.*,h.next_utc,p.mode,
   (r.recovery_quarantine=0 AND r.recovery_generation=v.generation AND p.generation=v.generation
    AND b.revision=v.binding_revision AND a.assistant_session_id=b.display_session_id
    AND p.revision=v.source_revision AND p.enabled=v.enabled) AS current_scope
  FROM source_ports p JOIN assistant_schedule_heads h ON h.source_id=p.source_id
  JOIN assistant_schedule_versions v ON v.source_id=h.source_id AND v.revision=h.revision
  LEFT JOIN runtime_state r ON r.singleton=1
  LEFT JOIN assistant_display_bindings b ON b.assistant_id=v.assistant_id
  LEFT JOIN mcp_session_authority a ON a.singleton=1
  WHERE p.kind='schedule' AND p.scope_json=? AND ${assistantObjectScopeSql('source','p.source_id')}`).get(JSON.stringify({scheduleId}),sessionId)
 if(!head&&!draft||head&&(head.task_id!==null||head.mode!=='observe'))return
 const last=head?d.prepare('SELECT scheduled_at_utc,disposition,revision FROM assistant_schedule_occurrences WHERE source_id=? ORDER BY scheduled_at_utc DESC LIMIT 1').get(head.source_id!):null
 // The persisted enabled bit is still required to retire an old version.
 // Like the owner tick, never promise another wake under a stale binding.
 const stale=!!head&&head.current_scope!==1
 const timing=head?{name:(t.current_contract_revision===1?draft?.name:null)??'到期观测',stamp:draft?.firstUtc===head.first_utc?draft!.stamp:new Date(Number(head.first_utc)).toISOString(),
  firstUtc:Number(head.first_utc),intervalMs:Number(head.interval_ms),misfire:head.misfire as 'skip'|'catch_up_once'}:draft!
 return {...timing,stale,scheduleId,revision:Number(head?.revision??0),enabled:head?.enabled===1,
  nextUtc:stale||head?.next_utc==null?null:Number(head.next_utc),canPublish:!stale&&!!draft&&t.current_contract_revision===1&&
   t.control_intent==='run'&&['active','waiting_user'].includes(String(t.status))&&(!head||head.first_utc===draft.firstUtc&&
    head.interval_ms===draft.intervalMs&&head.misfire===draft.misfire),
  last:last?{at:Number(last.scheduled_at_utc),disposition:String(last.disposition),revision:Number(last.revision)}:null}
}
