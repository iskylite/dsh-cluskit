import {Input,SegmentedTabs} from '@deepseek-ai/dsh-client-ui-primitives'
import {
 calendarToCron,formatTriggerPreview,IANA_TIMEZONE_PRESETS,joinCronFields,splitCronFields,validateTriggerSpec,
 type CalendarFrequency,type CronFields,type IntervalUnit,type MisfirePolicy,type TriggerSpec,
} from '../../plugin-ops-store/src/cron-utils.ts'

export interface TriggerScheduleEditorProps{
 executionMode:'ai'|'deterministic'
 value:TriggerSpec
 onChange:(next:TriggerSpec)=>void
}

const WEEKDAYS=[{v:1,l:'一'},{v:2,l:'二'},{v:3,l:'三'},{v:4,l:'四'},{v:5,l:'五'},{v:6,l:'六'},{v:0,l:'日'}]

/**
 * Patch 3 §3.6 & SVG 31: Unified Trigger Schedule component (decoupled from Mode A / Mode B).
 * Three tabs: 固定间隔 | 日历快捷 | 高级 Cron (5-box with paste auto-split + live plain-language preview).
 */
export function TriggerScheduleEditor({executionMode,value,onChange}:TriggerScheduleEditorProps){
 const validation=validateTriggerSpec(value,executionMode)
 const preview=formatTriggerPreview(value)

 const switchTab=(kind:'interval'|'calendar'|'cron')=>{
  if(kind===value.kind)return
  if(kind==='interval'){
   onChange({kind:'interval',every:executionMode==='ai'?15:60,unit:executionMode==='ai'?'minutes':'seconds',timezone:value.timezone,misfire:value.misfire})
  }else if(kind==='calendar'){
   onChange({kind:'calendar',frequency:'daily',time:'09:00',weekdays:[1],dayOfMonth:1,timezone:value.timezone,misfire:value.misfire})
  }else{
   const expr=value.kind==='calendar'?calendarToCron(value):'0 9 * * *'
   onChange({kind:'cron',cron:expr,timezone:value.timezone,misfire:value.misfire})
  }
 }

 const cronFields:CronFields=value.kind==='cron'?(splitCronFields(value.cron)??{minute:'0',hour:'9',day:'*',month:'*',weekday:'*'}):{minute:'0',hour:'9',day:'*',month:'*',weekday:'*'}
 const updateCronField=(key:keyof CronFields,raw:string)=>{
  if(key==='minute'){
   const pasted=splitCronFields(raw)
   if(pasted){
    onChange({kind:'cron',cron:joinCronFields(pasted),timezone:value.timezone,misfire:value.misfire})
    return
   }
  }
  onChange({kind:'cron',cron:joinCronFields({...cronFields,[key]:raw}),timezone:value.timezone,misfire:value.misfire})
 }

 return <div data-testid="trigger-schedule-editor" style={{display:'flex',flexDirection:'column',gap:8,padding:10,border:'1px solid var(--dsh-border,#e5e7eb)',borderRadius:8}}>
  <SegmentedTabs size="sm" label="触发周期方式" value={value.kind} onChange={v=>switchTab(v as TriggerSpec['kind'])} items={[
   {value:'interval',id:'trig-tab-interval',panelId:'trig-panel-interval',label:'固定间隔'},
   {value:'calendar',id:'trig-tab-calendar',panelId:'trig-panel-calendar',label:'日历快捷'},
   {value:'cron',id:'trig-tab-cron',panelId:'trig-panel-cron',label:'高级 Cron'},
  ]}/>

  {value.kind==='interval'&&<div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',fontSize:12}}>
   <span>每</span>
   <Input type="number" min={1} style={{width:80}} value={String(value.every)} onChange={e=>onChange({...value,every:Math.max(1,Number(e.target.value)||1)})}/>
   <select value={value.unit} onChange={e=>onChange({...value,unit:e.target.value as IntervalUnit})} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
    {executionMode==='deterministic'&&<option value="seconds">秒（下限 30s）</option>}
    <option value="minutes">分钟{executionMode==='ai'?'（建议 ≥ 5m）':''}</option>
    <option value="hours">小时</option>
    <option value="days">天</option>
   </select>
  </div>}

  {value.kind==='calendar'&&<div style={{display:'flex',flexDirection:'column',gap:8,fontSize:12}}>
   <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
    <select value={value.frequency} onChange={e=>onChange({...value,frequency:e.target.value as CalendarFrequency})} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
     <option value="daily">每天</option>
     <option value="weekly">每周</option>
     <option value="monthly">每月</option>
    </select>
    <Input type="time" style={{width:110}} value={value.time} onChange={e=>onChange({...value,time:e.target.value})}/>
    {value.frequency==='monthly'&&<label style={{display:'flex',alignItems:'center',gap:4}}>
     <span>第</span>
     <Input type="number" min={1} max={31} style={{width:64}} value={String(value.dayOfMonth??1)} onChange={e=>onChange({...value,dayOfMonth:Math.min(31,Math.max(1,Number(e.target.value)||1))})}/>
     <span>日</span>
    </label>}
   </div>
   {value.frequency==='weekly'&&<div style={{display:'flex',gap:4,flexWrap:'wrap'}}>
    {WEEKDAYS.map(d=>{
     const active=(value.weekdays??[1]).includes(d.v)
     return <button key={d.v} type="button" onClick={()=>{
      const cur=value.weekdays??[1]
      const next=active?cur.filter(x=>x!==d.v):[...cur,d.v]
      onChange({...value,weekdays:next.length?next:[d.v]})
     }} style={{padding:'2px 8px',borderRadius:6,fontSize:12,cursor:'pointer',border:'1px solid var(--dsh-border,#d1d5db)',background:active?'#2563eb':'transparent',color:active?'#fff':'inherit'}}>
      {d.l}
     </button>
    })}
   </div>}
   <div style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>等价 Cron：<code>{calendarToCron(value)}</code></div>
  </div>}

  {value.kind==='cron'&&<div style={{display:'grid',gridTemplateColumns:'repeat(5,1fr)',gap:6,fontSize:11}}>
   {([
    ['minute','分 (0-59)'],
    ['hour','时 (0-23)'],
    ['day','日 (1-31)'],
    ['month','月 (1-12)'],
    ['weekday','周 (0-6)'],
   ] as const).map(([key,label])=><label key={key} style={{display:'flex',flexDirection:'column',gap:2}}>
    <span>{label}</span>
    <Input value={cronFields[key]} onChange={e=>updateCronField(key,e.target.value)} placeholder={key==='minute'?'可粘贴整串':undefined}/>
   </label>)}
  </div>}

  <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,fontSize:12}}>
   <label style={{display:'flex',flexDirection:'column',gap:2}}>
    <span>IANA 时区</span>
    <select value={value.timezone} onChange={e=>onChange({...value,timezone:e.target.value})} style={{height:30,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
     {IANA_TIMEZONE_PRESETS.map(tz=><option key={tz} value={tz}>{tz}</option>)}
    </select>
   </label>
   <label style={{display:'flex',flexDirection:'column',gap:2}}>
    <span>错失策略</span>
    <select value={value.misfire} onChange={e=>onChange({...value,misfire:e.target.value as MisfirePolicy})} style={{height:30,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
     <option value="skip">跳过（skip，默认防堆积）</option>
     <option value="catch_up_once">仅补跑一次（catch_up_once）</option>
    </select>
   </label>
  </div>

  <div style={{fontSize:11,padding:'4px 8px',borderRadius:6,background:validation.ok?'rgba(37,99,235,0.06)':'rgba(220,38,38,0.08)',color:validation.ok?'#1d4ed8':'#dc2626'}}>
   {validation.ok?`实时预览：${preview}`:`校验未通过：${validation.reason}`}
  </div>
 </div>
}
