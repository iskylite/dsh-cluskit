import {createHash} from 'node:crypto'
import type {ConfigBaselineDefinition,ConfigBaselineEntry} from '@cluskit/plugin-ops-store'
import {configInstanceDef} from './config-template-catalog.ts'

export interface ObservedConfigEntry{instance:string;value:unknown;sampledAt?:number;state?:'ok'|'empty'|'error'}
export type ConfigDiffStatus='match'|'different'|'missing'
export interface ConfigDiffRow{
 domain:ConfigBaselineEntry['domain'];group:string;instance:string
 capability:ConfigBaselineEntry['capability'];postaction:ConfigBaselineEntry['postaction']
 expected:unknown;observed:unknown;status:ConfigDiffStatus
}
export interface ConfigDiffSummary{total:number;matched:number;different:number;missing:number;requiresReboot:boolean;checkOnlyDifferent:number;updatableDifferent:number;waivable:boolean}

const canonical=(v:unknown)=>JSON.stringify(v??null)
const empty=(v:unknown)=>v===undefined||v===null||v===''||(Array.isArray(v)&&v.length===0)
export function evaluateConfigBaseline(definition:Pick<ConfigBaselineDefinition,'entries'>,observed:Record<string,unknown>):ConfigDiffRow[]{
 return definition.entries.map(e=>{
  const got=observed[e.instance],has=Object.hasOwn(observed,e.instance)&&!empty(got)
  return {domain:e.domain,group:e.group,instance:e.instance,capability:e.capability,postaction:e.postaction,
   expected:e.want,observed:got,status:!has?'missing':canonical(e.want)===canonical(got)?'match':'different'}
 })
}
export function summarizeConfigDiff(rows:readonly ConfigDiffRow[]):ConfigDiffSummary{
 const different=rows.filter(r=>r.status==='different'),missing=rows.filter(r=>r.status==='missing')
 const checkOnlyDifferent=different.filter(r=>r.capability==='check_only').length,updatableDifferent=different.filter(r=>r.capability==='updatable').length
 return {total:rows.length,matched:rows.length-different.length-missing.length,different:different.length,missing:missing.length,
  requiresReboot:differenceNeedsReboot(rows),checkOnlyDifferent,updatableDifferent,waivable:different.length>0&&updatableDifferent===0&&checkOnlyDifferent>0}
}
export function differenceNeedsReboot(rows:readonly ConfigDiffRow[]):boolean{
 return rows.some(r=>r.status==='different'&&r.postaction==='REBOOT')
}

/** 安全裕度折算：100% / 95% / 90% 的阈值 = 实测基准 * 系数。 */
export function applySafetyMargin(baselineValue:number,marginPct:number):number{
 if(!Number.isFinite(baselineValue)||baselineValue<=0)throw Error('invalid_performance_baseline_value')
 if(!Number.isFinite(marginPct)||marginPct<=0||marginPct>100)throw Error('invalid_safety_margin')
 return Math.round(baselineValue*marginPct/100*1e6)/1e6
}
export interface PerformanceSample{metric:string;value:number;unit?:string;qualified?:boolean;source?:string;sampledAt?:number}
export interface PerformanceBaselineItem{metric:string;baseline:number;threshold:number;marginPct:number;unit:string;source:string}
export function performanceBaselineFromSamples(samples:readonly PerformanceSample[],marginPct=100):PerformanceBaselineItem[]{
 return samples.filter(s=>s.qualified!==false).map(s=>({metric:s.metric,baseline:s.value,threshold:applySafetyMargin(s.value,marginPct),marginPct,unit:s.unit??'',source:s.source??'historical'}))
}

export interface HpcEfficiencySeries{product:string;platform:string;model:string;rmax:number|null;effi:number|null}
export interface HpcEfficiencyDoc{version:string;modify:string;series:HpcEfficiencySeries[]}
/** Minimal read of share/environment/hpc.efficiency.yaml (only top-level scalar keys are read). */
export function parseHpcEfficiencyYaml(text:string):HpcEfficiencyDoc{
 let version='',modify='';const series:HpcEfficiencySeries[]=[];let cur:HpcEfficiencySeries|null=null
 for(const raw of text.split(/\r?\n/)){
  const line=raw.replace(/#.*$/,'');if(!line.trim())continue
  const m=line.match(/^(\s*)(-\s*)?([A-Za-z0-9_]+):\s*(.*)$/);if(!m)continue
  const [,indent,dash,key,rv]=m;const val=(rv??'').trim().replace(/^['"]|['"]$/g,'')
  if(!dash&&/^\s*$/.test(indent??'')&&key==='Version'){version=val;continue}
  if(!dash&&/^\s*$/.test(indent??'')&&key==='Modify'){modify=val;continue}
  if(dash){cur={product:'',platform:'',model:'',rmax:null,effi:null};series.push(cur)}
  if(!cur)continue
  const k=(key??'').toLowerCase()
  if(k==='product')cur.product=val
  else if(k==='platform')cur.platform=val
  else if(k==='model')cur.model=val
  else if(k==='rmax')cur.rmax=val?Number(val):null
  else if(k==='effi')cur.effi=val?Number(val):null
 }
 return {version,modify,series}
}
export function hpcEfficiencyBaseline(text:string,marginPct=100):PerformanceBaselineItem[]{
 const doc=parseHpcEfficiencyYaml(text)
 return doc.series.flatMap(s=>{
  const value=s.rmax??s.effi;if(value===null||value<=0)return []
  return [{metric:'Rmax:'+s.model,baseline:value,threshold:applySafetyMargin(value,marginPct),marginPct,unit:s.rmax!==null?'TFLOPS':'Effi',source:'hpc.efficiency.yaml'}]
 })
}

export interface BaselineSeedingCandidate{
 domain:ConfigBaselineEntry['domain'];group:string;instance:string
 capability:ConfigBaselineEntry['capability'];postaction:ConfigBaselineEntry['postaction']
 want:unknown;selected:boolean;anomaly:string|null
}
export interface BaselineSeedingDraft{candidates:BaselineSeedingCandidate[];anomalies:BaselineSeedingCandidate[];sampledAt:number|null}
/** 标杆节点只读 gather 返回的 result -> 回填草案。空值/未采到默认取消勾选（异常项）。 */
export function buildBaselineSeedingDraft(gathered:readonly ObservedConfigEntry[]):BaselineSeedingDraft{
 const candidates:BaselineSeedingCandidate[]=gathered.map(g=>{
  const def=configInstanceDef(g.instance)
  const anomaly=g.state==='error'?'error':g.state==='empty'||empty(g.value)?'empty':null
  return {domain:def?.domain??'inband',group:def?.group??'unknown',instance:g.instance,capability:def?.capability??'check_only',
   postaction:def?.postaction??'NONE',want:g.value,selected:anomaly===null&&g.state!=='error',anomaly}
 })
 return {candidates,anomalies:candidates.filter(c=>c.anomaly!==null),sampledAt:null}
}

export interface DraftDiffRow{
 key:string;domain:ConfigBaselineEntry['domain'];group:string;instance:string
 current:unknown;incoming:unknown;change:'new'|'changed'|'same'|'missing';selected:boolean
}
export function diffSeedingDraft(current:Pick<ConfigBaselineDefinition,'entries'>,candidates:readonly BaselineSeedingCandidate[]):DraftDiffRow[]{
 const by=new Map(current.entries.map(e=>[e.instance,e]))
 return candidates.map(c=>{
  const old=by.get(c.instance),has=old!==undefined&&!empty(old.want)
  const change=c.anomaly!==null?'missing':!has?'new':canonical(old!.want)===canonical(c.want)?'same':'changed'
  return {key:c.instance,domain:c.domain,group:c.group,instance:c.instance,current:old?.want??null,incoming:c.want,change,
   selected:change==='new'||(change==='changed'&&c.selected)}
 })
}
/** “仅勾选空白与新增项”快捷筛选。 */
export function selectOnlyBlankAndNew(rows:readonly DraftDiffRow[]):DraftDiffRow[]{return rows.map(r=>({...r,selected:r.change==='new'}))}
export function applySeedingSelection(current:Pick<ConfigBaselineDefinition,'entries'>,rows:readonly DraftDiffRow[]):ConfigBaselineDefinition{
 const map=new Map(current.entries.map(e=>[e.instance,e]))
 for(const r of rows)if(r.selected&&r.change!=='missing')map.set(r.instance,{domain:r.domain,group:r.group,instance:r.instance,
  capability:configInstanceDef(r.instance)?.capability??'check_only',postaction:configInstanceDef(r.instance)?.postaction??'NONE',want:r.incoming})
 return {schema:'cluskit2-config-baseline/v1',entries:[...map.values()]}
}

export interface ConfigUpdatePreview{
 items:ConfigDiffRow[];changed:number;requiresReboot:boolean;rebootItems:string[];digest:string;summary:ConfigDiffSummary
}
/** 预演摘要：明确列出每一处变更、能力（仅检查 vs 支持更新）与 REBOOT 门禁。 */
export function previewConfigUpdate(definition:Pick<ConfigBaselineDefinition,'entries'>,observed:Record<string,unknown>):ConfigUpdatePreview{
 const items=evaluateConfigBaseline(definition,observed),summary=summarizeConfigDiff(items)
 const rebootItems=items.filter(i=>i.status==='different'&&i.postaction==='REBOOT').map(i=>i.instance)
 return {items,changed:summary.different,requiresReboot:summary.requiresReboot,rebootItems,summary,
  digest:createHash('sha256').update(JSON.stringify([items,summary])).digest('hex')}
}
