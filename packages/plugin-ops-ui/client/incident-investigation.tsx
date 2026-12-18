import {useState} from 'react'
import {Button,Input,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {CluskitOps} from '@cluskit/plugin-cluskit-ops'
import {ConfirmAction,OpsTextArea} from './ops-content-controls.tsx'
import {DshSelect} from './dsh-select.tsx'

export type IncidentDetail=ReturnType<CluskitOps['incidents']['detail']>
export type InvestigationTarget={
 asset:{object_ref:string;physical_key:string;revision:number;display_name:string}
 observations:{observation_id:string;channel:string;sampled_at:number;health:string}[]
}
type Props={
 snapshot:IncidentDetail;target:InvestigationTarget;generation:number;busy:boolean
 run:(route:'cluskit.incident/advanceStep'|'cluskit.incident/addHypothesis',q:object)=>Promise<unknown>
}
const sources:Record<string,string>={inband_ssh:'带内',outband_redfish:'带外',manual:'人工'}
const states:Record<string,string>={healthy:'健康',unhealthy:'异常',unknown:'未知'}

function Evidence({label,rows,value,set,busy,emptyLabel}:{label:string;rows:InvestigationTarget['observations'];value:string;set:(v:string)=>void;busy:boolean;emptyLabel?:string}){
 return <><span>{label}</span><DshSelect label={label} value={value} pending={busy} onChange={set} options={[
  {value:'',label:emptyLabel??'选择'+label},
  ...rows.map(row=>({value:row.observation_id,label:[sources[row.channel]??row.channel,states[row.health]??'未知',
   new Date(row.sampled_at).toLocaleString('zh-CN',{hour12:false}),row.observation_id].join(' · ')})),
 ]}/></>
}

function DisabledHint({reason}:{reason:string|null}){
 return reason?<small className="cluskit-dock-disabled-hint">{reason}</small>:null
}

export function IncidentInvestigation({snapshot,target,generation,busy,run}:Props){
 const [summary,setSummary]=useState(''),[note,setNote]=useState(''),[ids,setIds]=useState('')
 const [support,setSupport]=useState(''),[counter,setCounter]=useState(''),[selected,setSelected]=useState('')
 const {asset,observations}=target
 const scope={incidentId:snapshot.incidentId,expectedRevision:snapshot.revision,expectedGeneration:generation}
 const refs=ids.split(/[,，\n]/u).map(id=>id.trim()).filter(Boolean)
 const known=(id:string)=>observations.some(row=>row.observation_id===id)
 const candidate=snapshot.hypotheses.find(h=>h.hypothesisId===selected)
 const p=candidate?.repairProposal
 const same=p&&p.kind==='manual_repair_v1'&&p.generation===generation&&p.targetRef===asset.object_ref&&
  p.physicalKey===asset.physical_key&&p.assetRevision===asset.revision&&p.incidentId===snapshot.incidentId&&
  p.taskId===snapshot.taskId&&p.hypothesisId===selected&&p.executable===false&&p.authorized===false
 if(asset.object_ref!==snapshot.targetRef||!asset.physical_key)return <p role="alert">无法核对当前设备身份，请先刷新资产信息。</p>

 const step1Reason=busy?'正在提交或当前任务不可操作，请稍候'
  :!refs.length?'请先选择或填写至少一条观测记录编号'
  :refs.length>64?'观测记录数量不能超过 64 条'
  :new Set(refs).size!==refs.length?'观测记录编号存在重复，请去重后再试'
  :!note.trim()?'请先填写人工核实说明'
  :null

 const counterValid=!counter||(known(counter)&&counter!==support)
 const hypReason=busy?'正在提交或当前任务不可操作，请稍候'
  :!summary.trim()?'请先填写根因假设摘要'
  :!known(support)?'请先选择一条有效的支持证据'
  :!counterValid?(counter===support?'反证不能与支持证据相同':'所选反证无效，请重新选择或留空')
  :null

 const maintainReason=busy?'正在提交或当前任务不可操作，请稍候'
  :!!p&&!same?'当前维修提案与设备或恢复代次不匹配，请核对证据'
  :!note.trim()?'请先填写人工维护说明'
  :null

 return <>
  <strong>{asset.display_name} · {asset.object_ref}</strong>
  <small>物理标识：{asset.physical_key} · 恢复代次：{generation}</small>
  {snapshot.stepNo===1?<>
   <Evidence label="观测记录" rows={observations} value={refs.length===1?refs[0]!:''} set={setIds} busy={busy}/>
   <label>观测记录编号（多个用逗号分隔）<Input value={ids} onChange={e=>setIds(e.currentTarget.value)}/></label>
   <label>人工核实说明<OpsTextArea value={note} maxLength={500} onChange={e=>setNote(e.currentTarget.value)}/></label>
   <div className="cluskit-incident-action-item">
    <Button variant="primary" size="sm" disabled={!!step1Reason}
     onClick={()=>{void run('cluskit.incident/advanceStep',{...scope,stepNo:2,note:note.trim(),observationIds:refs})}}>确认观测并进入根因调查</Button>
    <DisabledHint reason={step1Reason}/>
   </div>
  </>:<>
   <label>根因假设<Input value={summary} maxLength={500} onChange={e=>setSummary(e.currentTarget.value)}/></label>
   <Evidence label="支持证据" rows={observations} value={support} set={v=>{setSupport(v);if(v===counter)setCounter('')}} busy={busy}/>
   <Evidence label="反证（选填）" emptyLabel="不提供反证（选填）" rows={observations.filter(row=>row.observation_id!==support)} value={counter} set={setCounter} busy={busy}/>
   <small>支持证据必填；反证为选填（允许单条可信支持证据直接立假设，若选择反证需与支持证据不同）。</small>
   <div className="cluskit-incident-action-item">
    <Button variant="outline" size="sm" disabled={!!hypReason}
     onClick={()=>{void run('cluskit.incident/addHypothesis',{...scope,summary:summary.trim(),supportingObservationIds:[support],counterObservationIds:counter?[counter]:[]})}}>保存根因假设</Button>
    <DisabledHint reason={hypReason}/>
   </div>
   {snapshot.hypotheses.length>0&&<>
    <DshSelect label="人工确认的根因依据" value={selected} pending={busy} onChange={setSelected}
     options={[{value:'',label:'选择有证据的候选'},...snapshot.hypotheses.map(h=>({value:h.hypothesisId,label:h.summary}))]}/>
    {candidate&&<>
     <strong>{candidate.summary}</strong>
     <small>支持证据：{candidate.supportingObservationIds.join('、')}<br/>反证：{candidate.counterObservationIds.length?candidate.counterObservationIds.join('、'):'未提供（单条可信证据可立假设）'}</small>
     {same?<section aria-label="人工检查提案">
      <header><strong>建议人工检查</strong><Tag tone="warning">仅提案，未授权</Tag></header>
      <p>排查并处理故障，可能中断业务。需先核实原作业退出、独占预约及人工授权。</p>
      <dl className="cluskit-dock-fields">
       <div><dt>调度排空</dt><dd>缺少已审核的排空证据</dd></div>
       <div><dt>维修操作</dt><dd>未创建</dd></div>
       <div><dt>人工维修等待</dt><dd>未建立</dd></div>
      </dl>
      <small>异常证据：{p.evidenceId}。维修后须核对设备身份、独立复检、重测受影响项目并核实服务恢复。结果未知时只按原请求查证。</small>
     </section>:<p className="cluskit-dock-info">当前没有与设备和代次匹配的有效维修提案。请核对证据。</p>}
     <label>人工维护说明<OpsTextArea value={note} maxLength={500} onChange={e=>setNote(e.currentTarget.value)}/></label>
     <div className="cluskit-incident-action-item">
      <ConfirmAction variant="outline" size="sm" disabled={!!maintainReason}
       confirmation={{title:'登记人工维护',description:'确认 '+asset.display_name+' 的根因并将资产台账改为维护中。不会执行排空、物理隔离或维修，也不会建立维修等待。',confirmLabel:'确认登记',key:JSON.stringify([scope,asset.physical_key,asset.revision,selected,note,p?.evidenceId])}}
       onConfirm={()=>{void run('cluskit.incident/advanceStep',{...scope,stepNo:3,note:note.trim(),confirmedHypothesisId:selected})}}>登记人工维护</ConfirmAction>
      <DisabledHint reason={maintainReason}/>
     </div>
    </>}
   </>}
  </>}
 </>
}
