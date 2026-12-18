import type {AssistantActivityFilter} from '../src/trajectory-contract.ts'

export const activityDay=86_400_000
const pad=(n:number)=>String(n).padStart(2,'0')
export function activityZone(at=Date.now()){
 const offset=-new Date(at).getTimezoneOffset(),minutes=Math.abs(offset)
 return 'UTC'+(offset<0?'-':'+')+Math.floor(minutes/60)+(minutes%60?':'+pad(minutes%60):'')
}
function local(at:number){
 const d=new Date(at)
 return {year:d.getFullYear(),month:d.getMonth()+1,day:d.getDate(),date:[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('/'),
  time:[d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(':')}
}
export function activityClock(at:number){return local(at).time}
/** Month and day only; the year appears when it differs from the reader's year. */
export function activityDayLabel(at:number,now=Date.now()){
 const d=local(at),year=d.year===local(now).year?'':d.year+' 年 '
 return year+d.month+' 月 '+d.day+' 日'
}
export function activityStamp(at:number,now=Date.now()){return activityDayLabel(at,now)+' '+activityClock(at)}
export function activityTimeLabel({from,to}:AssistantActivityFilter,now=Date.now()){
 if(from===undefined&&to===undefined)return '全部时间'
 if(to===undefined)return '自 '+activityStamp(from!,now)+' 起'
 if(from===undefined)return '截至 '+activityStamp(to,now)
 const sameDay=local(from).date===local(to).date
 const differentZones=activityZone(from)!==activityZone(to)
 return activityStamp(from,now)+(differentZones?' '+activityZone(from):'')+' 至 '+
  (sameDay?activityClock(to):activityStamp(to,now))+(differentZones?' '+activityZone(to):'')
}

export function initialActivityRange(value:AssistantActivityFilter,now=Date.now()){
 const from=local(value.from??((value.to??now)-activityDay)),to=local(value.to??now)
 return {fromDate:from.date,fromTime:from.time,toDate:to.date,toTime:to.time}
}
export type ActivityRangeDraft=ReturnType<typeof initialActivityRange>
type DraftIssue=Partial<Record<keyof ActivityRangeDraft,string>>
type Validation={reversed?:boolean;issues:DraftIssue;range?:{from:number;to:number}}
/** DSH's scheduler pickers are not exported. Validate public Input text in local
 * civil time, including leap days and DST gaps, without UTC-only Date.parse. */
export function validateActivityRange(draft:ActivityRangeDraft):Validation{
 const issues:DraftIssue={}
 function endpoint(side:'from'|'to'){
  const d=`${side}Date` as const,t=`${side}Time` as const
  const date=draft[d].trim().replaceAll('-','/'),time=draft[t].trim()
  const [y=0,m=0,day=0]=date.split('/').map(Number)
  const noon=new Date(y,m-1,day,12)
  if(!/^\d{4}\/\d{2}\/\d{2}$/.test(date)||local(noon.getTime()).date!==date)issues[d]='请输入有效日期（年/月/日）。'
  if(!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time))issues[t]='请输入有效时间（时:分:秒）。'
  if(issues[d]||issues[t])return null
  const [h,min,s]=time.split(':').map(Number)
  const at=new Date(y,m-1,day,h,min,s).getTime()
  if(local(at).time!==time||local(at).date!==date){issues[t]='本地时区不存在这个时间。';return null}
  return at
 }
 const from=endpoint('from'),to=endpoint('to')
 if(from===null||to===null)return {issues}
 if(from>to)return {reversed:true,issues:{toTime:'结束时间不能早于开始时间。'}}
 // The retained-event query uses inclusive millisecond bounds on both sides.
 return {issues,range:{from,to:to+999}}
}

/** Read a YYYY/MM/DD draft without UTC conversion; null keeps the picker on today. */
export function parseActivityDate(value:string){
 const [year=0,month=0,day=0]=value.trim().replaceAll('-','/').split('/').map(Number)
 if(!/^\d{4}\/\d{2}\/\d{2}$/.test(value.trim().replaceAll('-','/')))return null
 const at=new Date(year,month-1,day,12)
 return local(at.getTime()).date===`${year}/${pad(month)}/${pad(day)}`?{year,month,day}:null
}
export function parseActivityTime(value:string){
 const match=/^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/.exec(value.trim())
 return match?{hour:Number(match[1]),minute:Number(match[2]),second:Number(match[3])}:null
}
export function formatActivityDate(year:number,month:number,day:number){return [year,pad(month),pad(day)].join('/')}
export function formatActivityTime(hour:number,minute:number,second:number){return [hour,minute,second].map(pad).join(':')}
/** Today's local civil date for the calendar panel footer. */
export function activityTodayDate(now=Date.now()){return local(now).date}
/** Normalized HH:mm:ss shown in the clock panel footer; invalid drafts stay unlabeled. */
export function activitySelectedTimeLabel(value:string){
 const time=parseActivityTime(value)
 return time?formatActivityTime(time.hour,time.minute,time.second):null
}
/** Six Monday-first weeks, including the adjacent month's days. */
export function calendarCells(year:number,month:number){
 const first=new Date(year,month-1,1)
 const lead=(first.getDay()+6)%7
 const start=new Date(year,month-1,1-lead)
 return Array.from({length:42},(_,index)=>{
  const at=new Date(start.getFullYear(),start.getMonth(),start.getDate()+index)
  return {year:at.getFullYear(),month:at.getMonth()+1,day:at.getDate(),current:at.getMonth()===month-1}
 })
}
export function clockValues(max:number){return Array.from({length:max},(_,index)=>index)}
