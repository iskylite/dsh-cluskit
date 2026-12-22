export type IntervalUnit='seconds'|'minutes'|'hours'|'days'
export type CalendarFrequency='daily'|'weekly'|'monthly'
export type MisfirePolicy='skip'|'catch_up_once'

export type TriggerSpec=
 | {kind:'interval';every:number;unit:IntervalUnit;timezone:string;misfire:MisfirePolicy}
 | {kind:'calendar';frequency:CalendarFrequency;time:string;weekdays?:number[];dayOfMonth?:number;timezone:string;misfire:MisfirePolicy}
 | {kind:'cron';cron:string;timezone:string;misfire:MisfirePolicy}

export interface CronFields{
 minute:string
 hour:string
 day:string
 month:string
 weekday:string
}

export const IANA_TIMEZONE_PRESETS=['Asia/Shanghai','UTC','Asia/Tokyo','America/Los_Angeles'] as const
const WEEKDAY_ZH=['日','一','二','三','四','五','六']

/** Split a pasted full 5-field cron expression into independent fields (auto-split helper). */
export function splitCronFields(expr:string):CronFields|null{
 const parts=expr.trim().split(/\s+/)
 if(parts.length!==5)return null
 return {minute:parts[0]!,hour:parts[1]!,day:parts[2]!,month:parts[3]!,weekday:parts[4]!}
}

export function joinCronFields(f:CronFields):string{
 return [f.minute,f.hour,f.day,f.month,f.weekday].map(s=>s.trim()||'*').join(' ')
}

function validateCronField(value:string,min:number,max:number):boolean{
 const v=value.trim()
 if(!v)return false
 if(v==='*')return true
 for(const part of v.split(',')){
  const m=part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/)
  if(!m)return false
  const step=m[2]?Number(m[2]):undefined
  if(step!==undefined&&(!Number.isInteger(step)||step<1||step>max))return false
  if(m[1]!=='*'){
   const [a,b]=m[1]!.split('-').map(Number)
   if(a===undefined||!Number.isInteger(a)||a<min||a>max)return false
   if(b!==undefined&&(!Number.isInteger(b)||b<a||b>max))return false
  }
 }
 return true
}

export function isValidCron(expr:string):boolean{
 const f=splitCronFields(expr)
 if(!f)return false
 return (
  validateCronField(f.minute,0,59)&&
  validateCronField(f.hour,0,23)&&
  validateCronField(f.day,1,31)&&
  validateCronField(f.month,1,12)&&
  validateCronField(f.weekday,0,6)
 )
}

export function isValidTimezone(tz:string):boolean{
 if(!tz||tz.length>80)return false
 try{new Intl.DateTimeFormat('zh-CN',{timeZone:tz});return true}catch{return false}
}

export function calendarToCron(spec:{frequency:CalendarFrequency;time:string;weekdays?:readonly number[];dayOfMonth?:number}):string{
 const [hhRaw='09',mmRaw='00']=spec.time.split(':')
 const h=Math.min(23,Math.max(0,Number(hhRaw)||0))
 const m=Math.min(59,Math.max(0,Number(mmRaw)||0))
 if(spec.frequency==='daily')return `${m} ${h} * * *`
 if(spec.frequency==='weekly'){
  const days=(spec.weekdays?.length?spec.weekdays:[1]).filter(d=>d>=0&&d<=6).sort((a,b)=>a-b)
  return `${m} ${h} * * ${days.join(',')}`
 }
 const dom=Math.min(31,Math.max(1,Number(spec.dayOfMonth)||1))
 return `${m} ${h} ${dom} * *`
}

export function validateTriggerSpec(spec:TriggerSpec,executionMode:'ai'|'deterministic'):{ok:true}|{ok:false;reason:string}{
 if(!isValidTimezone(spec.timezone))return {ok:false,reason:'IANA 时区无效，例如 Asia/Shanghai 或 UTC。'}
 if(spec.kind==='interval'){
  if(!Number.isInteger(spec.every)||spec.every<1)return {ok:false,reason:'间隔数值必须为正整数。'}
  if(spec.unit==='seconds'){
   if(executionMode==='ai')return {ok:false,reason:'AI 模式不支持秒级固定间隔，请改用至少 5 分钟。'}
   if(spec.every<30)return {ok:false,reason:'无 AI 模式秒级间隔下限为 30 秒。'}
  }
  return {ok:true}
 }
 if(spec.kind==='calendar'){
  if(!/^\d{1,2}:\d{2}$/.test(spec.time))return {ok:false,reason:'时间格式须为 HH:mm。'}
  if(spec.frequency==='weekly'&&(!spec.weekdays||spec.weekdays.length===0))return {ok:false,reason:'请至少选择一个星期。'}
  if(spec.frequency==='monthly'&&(spec.dayOfMonth===undefined||spec.dayOfMonth<1||spec.dayOfMonth>31))return {ok:false,reason:'每月日期须在 1–31 之间。'}
  return {ok:true}
 }
 if(!isValidCron(spec.cron))return {ok:false,reason:'五格 Cron 表达式无效（范围：分 0-59 / 时 0-23 / 日 1-31 / 月 1-12 / 周 0-6）。'}
 return {ok:true}
}

export function formatTriggerPreview(spec:TriggerSpec):string{
 if(spec.kind==='interval'){
  const unitZh:Record<IntervalUnit,string>={seconds:'秒',minutes:'分钟',hours:'小时',days:'天'}
  return `每 ${spec.every} ${unitZh[spec.unit]}执行一次（${spec.timezone}）`
 }
 if(spec.kind==='calendar'){
  if(spec.frequency==='daily')return `每天 ${spec.time} 执行（${spec.timezone}）`
  if(spec.frequency==='weekly'){
   const list=(spec.weekdays?.length?spec.weekdays:[1]).map(d=>`周${WEEKDAY_ZH[d]??d}`).join('、')
   return `每${list} ${spec.time} 执行（${spec.timezone}）`
  }
  return `每月 ${spec.dayOfMonth??1} 日 ${spec.time} 执行（${spec.timezone}）`
 }
 const f=splitCronFields(spec.cron)
 if(!f)return 'Cron 表达式待完善'
 if(f.minute.startsWith('*/')&&f.hour==='*'&&f.day==='*'&&f.month==='*'&&f.weekday==='*'){
  return `每 ${f.minute.slice(2)} 分钟执行一次（${spec.timezone}）`
 }
 if(/^\d+$/.test(f.minute)&&/^\d+$/.test(f.hour)&&f.day==='*'&&f.month==='*'&&f.weekday==='*'){
  return `每天 ${f.hour.padStart(2,'0')}:${f.minute.padStart(2,'0')} 执行（${spec.timezone}）`
 }
 if(/^\d+$/.test(f.minute)&&/^\d+$/.test(f.hour)&&f.day==='*'&&f.month==='*'&&/^[0-6](?:,[0-6])*$/.test(f.weekday)){
  const list=f.weekday.split(',').map(d=>`周${WEEKDAY_ZH[Number(d)]??d}`).join('、')
  return `每${list} ${f.hour.padStart(2,'0')}:${f.minute.padStart(2,'0')} 执行（${spec.timezone}）`
 }
 return `Cron ${spec.cron}（${spec.timezone}）`
}

function cronPartMatches(expr:string,val:number,min:number,max:number):boolean{
 const s=expr.trim()
 if(s==='*')return true
 for(const part of s.split(',')){
  const m=part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/)
  if(!m)return false
  const step=m[2]?Number(m[2]):1
  if(!Number.isInteger(step)||step<1||step>max)return false
  if(m[1]==='*'){
   if((val-min)%step===0)return true
   continue
  }
  const [a,b]=m[1]!.split('-').map(Number)
  if(a===undefined)return false
  const hi=b??a
  if(val>=a&&val<=hi&&(val-a)%step===0)return true
 }
 return false
}

function zonedDateParts(ms:number,tz:string):{minute:number;hour:number;day:number;month:number;weekday:number}{
 try{
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:tz,minute:'numeric',hour:'numeric',day:'numeric',month:'numeric',weekday:'short',hour12:false})
  const parts=fmt.formatToParts(new Date(ms))
  const get=(type:string)=>parts.find(p=>p.type===type)?.value??''
  const wkMap:Record<string,number>={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6}
  return {
   minute:Number(get('minute'))%60,
   hour:Number(get('hour'))%24,
   day:Number(get('day'))||1,
   month:Number(get('month'))||1,
   weekday:wkMap[get('weekday')]??0,
  }
 }catch{
  const d=new Date(ms)
  return {minute:d.getUTCMinutes(),hour:d.getUTCHours(),day:d.getUTCDate(),month:d.getUTCMonth()+1,weekday:d.getUTCDay()}
 }
}

/**
 * Determine whether a TriggerSpec is due at `now` given `lastRunAt` and `createdAt`.
 * Supports `interval`, `calendar`, and 5-field `cron` expressions in the configured IANA timezone.
 */
export function isTriggerDue(spec:TriggerSpec,lastRunAt:number|null,createdAt:number,now:number):boolean{
 const anchor=lastRunAt??createdAt
 if(spec.kind==='interval'){
  const mult=spec.unit==='seconds'?1000:spec.unit==='minutes'?60_000:spec.unit==='hours'?3_600_000:86_400_000
  return now-anchor>=spec.every*mult
 }
 const cronExpr=spec.kind==='calendar'
  ?calendarToCron({frequency:spec.frequency,time:spec.time,...(spec.weekdays?{weekdays:spec.weekdays}:{}),...(spec.dayOfMonth?{dayOfMonth:spec.dayOfMonth}:{})})
  :spec.cron
 const fields=splitCronFields(cronExpr)
 if(!fields)return false
 // Minute granularity: avoid firing twice in the same wall-clock minute.
 const currentMinute=Math.floor(now/60_000)
 const lastMinute=lastRunAt!==null?Math.floor(lastRunAt/60_000):-1
 if(currentMinute<=lastMinute)return false
 const checkAt=(ms:number)=>{
  const p=zonedDateParts(ms,spec.timezone)
  return (
   cronPartMatches(fields.minute,p.minute,0,59)&&
   cronPartMatches(fields.hour,p.hour,0,23)&&
   cronPartMatches(fields.day,p.day,1,31)&&
   cronPartMatches(fields.month,p.month,1,12)&&
   cronPartMatches(fields.weekday,p.weekday,0,6)
  )
 }
 if(checkAt(now))return true
 if(spec.misfire==='catch_up_once'&&lastMinute>=0){
  // Look back up to 24h to coalesce missed occurrences into a single catch-up run.
  const startMin=Math.max(lastMinute+1,currentMinute-1440)
  for(let m=currentMinute-1;m>=startMin;m--){
   if(checkAt(m*60_000))return true
  }
 }
 return false
}
