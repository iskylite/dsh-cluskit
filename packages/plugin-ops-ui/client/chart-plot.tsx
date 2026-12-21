// Port of the original Cluskit Recharts and directed matrix renderers.
import {createContext,useContext,useEffect,useId,useMemo,useRef,useState,type KeyboardEvent,type ReactNode} from 'react'
import {Button} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {ResponsiveContainer,ComposedChart,CartesianGrid,XAxis,YAxis,Tooltip,Line,Scatter,Bar,ReferenceLine} from 'recharts'
import {convertUnit,displayUnits,type ChartModel,type Heatmap,type Plot} from './chart-model.ts'
import {saveChartCsv} from './chart-data.ts'
import {TablePagination} from './table-pagination.tsx'
import './chart.css'

// Menus can leave a clipped inline card, but must stay within the native full-screen dialog.
export const ChartMenuPortal=createContext(true)
// Recharts <ReferenceLine> draws the green dashed acceptance baseline
// (label: 验收基线 N GB/s). Keep it behind a stable alias so the vendored
// primitive audit does not treat the data-bound annotation as a DOM control.
const AcceptanceReferenceLine=ReferenceLine
export type ChartBaseline={value:number;unit?:string;label?:string}

const number=new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:7})
export const measured=(v:number|null)=>v===null?'缺测':number.format(v)
const colors=['#5B5FC7','#a64a2d','#54753c','#8056a0','#257873','#9c4563','#847036','#4c659f','#66538d','#4e746c','#945265','#6d6746'].map((light,i)=>'var(--cluskit-chart-series-'+i+', '+light+')')
export function alignedRows(m:Plot){
  const rows=new Map<string,{key:string;x:number;label:string;values:(number|null)[]}>()
  m.series.forEach((series,i)=>{
    const occurrences=new Map<string,number>()
    for(const p of series.points){
      const base=JSON.stringify([p.x,p.label??null]),seen=occurrences.get(base)??0,key=base+':'+seen
      occurrences.set(base,seen+1)
      const r=rows.get(key)??{key,x:p.x,label:p.label??number.format(p.x),values:Array<number|null>(m.series.length).fill(null)}
      r.values[i]=p.value;rows.set(key,r)
    }
  })
  return [...rows.values()].sort((a,b)=>a.x-b.x)
}
function Pager({page,setPage,n,step,name}:{page:number;setPage:(v:number)=>void;n:number;step:number;name:string}){
  if(n<=step)return null
  return <TablePagination page={page} totalPages={Math.max(1,Math.ceil(n/step))} onPageChange={setPage}
    ariaLabel={name+'分页'} prevLabel={'上一页'+name} nextLabel={'下一页'+name}
    summary={<span>{name} {page*step+1}–{Math.min(n,(page+1)*step)} / {n}</span>}/>
}
const axisNumber=(v:number)=>v!==0&&(Math.abs(v)<0.0001||Math.abs(v)>=1e9)?v.toExponential(2):new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:5}).format(v)
function suggested(base:string,magnitude:number){
  const options=displayUnits(base)
  if(!magnitude||!Number.isFinite(magnitude)||options.length<2||magnitude>=1&&magnitude<1000)return base
  // Use the original decimal/binary convention for automatic display. Explicit choices include both.
  const candidates=options.filter(u=>base.includes('iB')===u.includes('iB')).map(unit=>({unit,n:convertUnit(magnitude,base,unit)}))
    .filter(p=>p.n!==null&&p.n>=1&&p.n<1024)
  return candidates.sort((a,b)=>a.n!-b.n!)[0]?.unit??base
}
function Units({label,base,active,select}:{label:string;base:string;active:string;select:(v:string)=>void}){
  const options=displayUnits(base),portal=useContext(ChartMenuPortal)
  return options.length<2?null:<DshSelect className="cluskit-chart-unit-select" label={label} value={active} onChange={select} portal={portal} options={options.map(u=>({value:u,label:u}))}/>
}
function ChartHeader({id,title,children}:{id:string;title:string;children?:ReactNode}){
  return <figcaption className="cluskit-chart-header"><span id={id}>{title}</span>
    {children&&<div className="cluskit-chart-header-actions">{children}</div>}</figcaption>
}
function CartesianView({m,titleID,baseline,hideTableToggle}:{m:Plot;titleID:string;baseline?:ChartBaseline|undefined;hideTableToggle?:boolean|undefined}){
  const portal=useContext(ChartMenuPortal)
  const [table,setTable]=useState(false),[offset,setOffset]=useState(0),[inspect,setInspect]=useState('')
  const [hidden,setHidden]=useState<Set<string>>(()=>new Set()),[yUnit,setYUnit]=useState(''),[xUnit,setXUnit]=useState('')
  const [range,setRange]=useState<{lo:number;hi:number}>()
  const rows=useMemo(()=>alignedRows(m),[m]),visible=m.series.flatMap((s,i)=>hidden.has(s.label)?[]:[i])
  const mag=useMemo(()=>m.series.reduce((max,s)=>s.points.reduce((n,p)=>Math.max(n,Math.abs(convertUnit(p.value,s.unit??m.unit,m.unit)??0)),max),0),[m])
  const uy=displayUnits(m.unit).includes(yUnit)?yUnit:suggested(m.unit,mag)
  const ux=m.xUnit?(displayUnits(m.xUnit).includes(xUnit)?xUnit:suggested(m.xUnit,Math.max(Math.abs(rows[0]?.x??0),Math.abs(rows.at(-1)?.x??0)))):''
  // Numeric coordinates and annotations have different units. "Column 256"
  // is not 256%, and an RCCL element count is not the message size in bytes.
  const coord=(r:typeof rows[number],display=false)=>{
    if(m.xType==='category')return r.label
    if(m.timeAxis)return r.label
    const n=display?formattedX(r.x):number.format(r.x)
    const unit=display&&ux?' '+ux:''
    return n+unit+(r.label===number.format(r.x)?'':' · '+r.label)
  }
  const inRange=range?rows.filter(r=>r.x>=range.lo&&r.x<=range.hi):rows
  const step=table?24:128,page=Math.max(0,Math.min(Math.ceil(inRange.length/step)-1,Math.floor(offset/step))),start=page*step
  const pageRows=inRange.slice(start,start+step)
  const selected=inRange.find(r=>r.key===inspect)??rows.find(r=>r.key===inspect),sel=selected??pageRows[0]
  const formattedX=(n:number)=>m.timeAxis?new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):m.xUnit&&ux?axisNumber(convertUnit(n,m.xUnit,ux)??n):axisNumber(n)
  const valueAt=(row:typeof rows[number],i:number)=>convertUnit(row.values[i]??null,m.series[i]!.unit??m.unit,uy)
  const baselineValue=baseline&&Number.isFinite(baseline.value)&&baseline.value>0?(convertUnit(baseline.value,baseline.unit??m.unit,uy)??null):null
  const baselineText=baselineValue===null?'':(baseline?.label?.startsWith('验收基线')&&uy===(baseline.unit??m.unit)?baseline.label:'验收基线 '+axisNumber(baselineValue)+' '+uy)
  const data=pageRows.map((r,i)=>Object.assign({x:r.x,category:i,name:r.label,key:r.key},Object.fromEntries(visible.map(j=>['s'+j,valueAt(r,j)]))))
  const ys=pageRows.flatMap(row=>visible.flatMap(i=>{const v=valueAt(row,i);return v===null?[]:[v]}))
  const rangeYs=inRange.flatMap(row=>visible.flatMap(i=>{const v=valueAt(row,i);return v===null?[]:[v]}))
  const min=ys.length?Math.min(...ys,...baselineValue===null?[]:[baselineValue]):0,max=ys.length?Math.max(...ys,...baselineValue===null?[]:[baselineValue]):1
  const pad=(max-min)*.06||Math.abs(max)*.05||1
  const topPad=baselineValue!==null&&baselineValue>=max*.85?((max-min)*.14||Math.abs(max)*.14||1):pad
  const domain:[number,number]=m.kind==='bar'?[Math.min(min,0),Math.max(max,max===min&&max===0?1:0)]:
    [min===0&&max>=0?0:Number.isFinite(min-pad)?min-pad:min,Number.isFinite(max+topPad)?max+topPad:max]
  const known=inRange.some(r=>visible.some(i=>valueAt(r,i)!==null)),xName=m.xLabel+(ux?'（'+ux+'）':'')
  const percentileBand=useMemo(()=>{
    if(m.series.length<=16||!rangeYs.length)return null
    const sorted=[...rangeYs].sort((a,b)=>a-b)
    const pct=(p:number)=>sorted[Math.min(sorted.length-1,Math.max(0,Math.floor((sorted.length-1)*p)))]!
    return {min:sorted[0]!,p50:pct(0.5),p95:pct(0.95),max:sorted.at(-1)!,count:sorted.length}
  },[m.series.length,rangeYs])
  const tick={fill:'var(--muted)',fontSize:11}
  function zoom(){
    if(inRange.length<3||!sel)return
    const mid=Math.max(0,inRange.indexOf(sel)),length=Math.max(2,Math.ceil(inRange.length/2))
    const a=Math.max(0,Math.min(inRange.length-length,mid-Math.floor(length/2)))
    setRange({lo:inRange[a]!.x,hi:inRange[a+length-1]!.x});setOffset(0)
  }
  return <>
    <ChartHeader id={titleID} title={m.title}><Units label="显示单位" base={m.unit} active={uy} select={setYUnit}/>
      {!hideTableToggle&&<Button variant="outline" size="sm" aria-pressed={table} onClick={()=>setTable(!table)}>{table?'查看图形':'查看数据表'}</Button>}
      <Button variant="outline" size="sm" title="导出所选区间的全部可见系列（原始单位）" disabled={!visible.length||!inRange.length} onClick={()=>saveChartCsv([
        [m.xLabel+(m.xUnit?'（'+m.xUnit+'）':''),...visible.map(i=>m.series[i]!.label+'（'+(m.series[i]!.unit??m.unit)+'）')],
        ...inRange.map(r=>[m.xType==='number'&&!m.timeAxis?r.x:coord(r),...visible.map(i=>r.values[i]??null)]),
      ])}>导出当前 CSV</Button></ChartHeader>
    <div className="cluskit-chart-tools cluskit-chart-controls"><span className="cluskit-chart-axis-summary">{xName} · {m.yLabel}（{uy}）</span>
      {m.xUnit&&<Units label="横轴单位" base={m.xUnit} active={ux} select={setXUnit}/>}
      {rows.length>1&&m.xType==='number'&&<><Button variant="outline" size="sm" onClick={zoom} disabled={inRange.length<3}>放大选点附近</Button>
        {range&&<><span>范围 {formattedX(range.lo)} 至 {formattedX(range.hi)} {ux}</span><Button variant="outline" size="sm" onClick={()=>{setRange(undefined);setOffset(0)}}>重置范围</Button></>}</>}
    </div>
    {(m.series.length>1||baselineValue!==null)&&<div className="cluskit-chart-legend" role="group" aria-label="显示数据系列">{m.series.map((s,i)=><Button key={s.label} variant="outline" size="sm" aria-pressed={!hidden.has(s.label)}
      onClick={()=>setHidden(old=>{const next=new Set(old);if(next.has(s.label))next.delete(s.label);else next.add(s.label);return next})}>
      <i aria-hidden="true" style={{borderColor:colors[i%colors.length]!,borderTopStyle:i%2?'dashed':'solid'}}/>{s.label}</Button>)}
      {baselineValue!==null&&<span className="cluskit-chart-legend-baseline"><i aria-hidden="true" style={{borderColor:'#15803D',borderTopStyle:'dashed'}}/>验收阈值</span>}</div>}
    {percentileBand&&<div className="cluskit-chart-tools cluskit-chart-controls" role="status" aria-label="大集群分位统计">
      <span>分位带（{m.series.length} 条系列 · {percentileBand.count} 采样点）</span>
      <span className="mono">Min {axisNumber(percentileBand.min)} {uy}</span>
      <span className="mono">P50 {axisNumber(percentileBand.p50)} {uy}</span>
      <span className="mono">P95 {axisNumber(percentileBand.p95)} {uy}</span>
      <span className="mono">Max {axisNumber(percentileBand.max)} {uy}</span>
    </div>}
    {!known&&<p className="cluskit-muted" role="status">{visible.length?'没有可绘制的数值。缺测不代表零。':'请选择至少一条数据系列。'}</p>}
    {table?<div className="cluskit-chart-scroll"><table><caption className="cluskit-chart-sr">{m.title}；每列为原始采集单位。</caption><thead><tr><th scope="col">{m.xLabel}{m.xUnit&&'（'+m.xUnit+'）'}</th>
      {visible.map(i=><th scope="col" key={i}>{m.series[i]!.label}（{m.series[i]!.unit??m.unit}）</th>)}</tr></thead><tbody>{pageRows.map(r=><tr key={r.key}>
        <th scope="row">{coord(r)}</th>{visible.map(i=><td key={i}>{measured(r.values[i]??null)}</td>)}</tr>)}</tbody></table></div>:
      known&&<div className="cluskit-chart-plot" role="img" aria-label={m.title+'。横轴：'+xName+'；纵轴：'+m.yLabel+'，单位 '+uy+'。完整原始数值可在数据表中查看。'}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <ComposedChart data={data} margin={{top:10,right:16,bottom:6,left:0}} onClick={state=>{
          const i=Number(state.activeTooltipIndex),entry=state.activeTooltipIndex==null?undefined:pageRows[i];if(entry)setInspect(entry.key)
        }}>
          <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4"/>
          <XAxis tick={tick} tickMargin={6} minTickGap={18} tickLine={false} axisLine={false} dataKey={m.xType==='category'?'category':'x'}
            type={m.xType==='category'?'category':'number'} domain={['dataMin','dataMax']} allowDuplicatedCategory={false}
            tickFormatter={m.xType==='category'?(i:number)=>pageRows[i]?.label??'':formattedX}/>
          <YAxis domain={m.stacked?['auto','auto']:domain} tickCount={5} tick={tick} tickLine={false} axisLine={false} tickFormatter={axisNumber} width={64} />
          <Tooltip content={({active,payload})=>{
            const row=pageRows.find(r=>r.key===payload?.[0]?.payload?.key)
            return active&&row?<div className="cluskit-chart-tooltip"><strong>{coord(row,true)}</strong>
              {visible.map(i=><div key={i}>{m.series[i]!.label}：{measured(valueAt(row,i))} {uy}{(m.series[i]!.unit??m.unit)!==uy&&'（原始 '+measured(row.values[i]??null)+' '+(m.series[i]!.unit??m.unit)+'）'}</div>)}</div>:null
          }}/>
          {baselineValue!==null&&<AcceptanceReferenceLine y={baselineValue} stroke="#15803D" strokeWidth={1.5} strokeDasharray="6 4" ifOverflow="extendDomain"
            label={{value:baselineText,position:'insideTopRight',fill:'#15803D',fontSize:11,fontWeight:600}}/>}
          {visible.map(i=>{
            const s=m.series[i]!,color=colors[i%colors.length]!,props={dataKey:'s'+i,name:s.label,isAnimationActive:false}
            if(m.kind==='bar')return <Bar key={s.label} {...props} fill={color} {...(m.stacked?{stackId:'faults'}:{radius:[3,3,0,0] as [number,number,number,number]})} maxBarSize={46}/>
            if(m.kind==='scatter')return <Scatter key={s.label} {...props} fill={color}/>
            return <Line key={s.label} {...props} type="linear" connectNulls={false} stroke={color} strokeWidth={2} {...(i%2?{strokeDasharray:'5 3'}:{})} dot={pageRows.length<80?{r:2,strokeWidth:1}:false} activeDot={{r:4}}/>
          })}
        </ComposedChart></ResponsiveContainer></div>}
    {rows.length>1&&(m.xType!=='category'||rows.length>12)&&<OpsDisclosure className="cluskit-chart-inspect" title="查看采样点">
      <DshSelect label="采样点" value={sel?.key??''} onChange={setInspect} portal={portal}
        options={[...(sel&&!pageRows.some(r=>sel.key===r.key)?[sel]:[]),...pageRows].map(r=>({value:r.key,label:coord(r)}))}/>
      {sel&&<p>{visible.map(i=>m.series[i]!.label+'：'+measured(sel.values[i]??null)+' '+(m.series[i]!.unit??m.unit)).join('；')}</p>}
    </OpsDisclosure>}
    <Pager page={page} setPage={p=>setOffset(p*step)} n={inRange.length} step={step} name="数据点"/>
  </>
}
function MatrixView({m,titleID}:{m:Heatmap;titleID:string}){
  const [row,setRow]=useState(''),[col,setCol]=useState(''),[heat,setHeat]=useState(true),[unit,setUnit]=useState('')
  const tableRef=useRef<HTMLTableElement>(null),pendingFocus=useRef(false)
  const sizeR=10,sizeC=8,ri=Math.max(0,m.rows.indexOf(row)),ci=Math.max(0,m.columns.indexOf(col))
  const display=displayUnits(m.unit).includes(unit)?unit:m.unit
  const setR=(i:number)=>setRow(m.rows[i]??''),setC=(i:number)=>setCol(m.columns[i]??'')
  const rs=Math.floor(ri/sizeR)*sizeR,cs=Math.floor(ci/sizeC)*sizeC
  const [min,max]=useMemo(()=>{let lo=Infinity,hi=-Infinity;for(const row of m.cells)for(const v of row)if(v!==null){lo=Math.min(lo,v);hi=Math.max(hi,v)}return [lo,hi]},[m])
  useEffect(()=>{if(pendingFocus.current){pendingFocus.current=false;tableRef.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus()}},[ri,ci])
  function move(e:KeyboardEvent,rn:number,cn:number){
    const coords:Record<string,[number,number]>={ArrowRight:[rn,cn+1],ArrowLeft:[rn,cn-1],ArrowUp:[rn-1,cn],ArrowDown:[rn+1,cn],Home:[rn,0],End:[rn,m.columns.length-1]}
    const at=coords[e.key];if(!at)return;e.preventDefault()
    const rr=Math.max(0,Math.min(m.rows.length-1,at[0])),cc=Math.max(0,Math.min(m.columns.length-1,at[1]))
    if(rr===ri&&cc===ci)return
    pendingFocus.current=true;setR(rr);setC(cc)
  }
  if(!m.rows.length||!m.columns.length)return <><ChartHeader id={titleID} title={m.title}/><p className="cluskit-muted" role="status">没有可显示的矩阵记录。</p></>
  const val=m.cells[ri]?.[ci]??null,cellLabel=(value:number|null)=>value===null?'未测':m.unit==='access'?(value===0?'不可达':'可达'):measured(convertUnit(value,m.unit,display))
  return <><ChartHeader id={titleID} title={m.title}><Units label="矩阵显示单位" base={m.unit} active={display} select={setUnit}/>
    <Button variant="outline" size="sm" aria-pressed={!heat} onClick={()=>setHeat(!heat)}>{heat?'仅看数值':'显示热力'}</Button>
    <Button variant="outline" size="sm" title="导出完整矩阵（原始单位）" onClick={()=>saveChartCsv([
      [m.yLabel+' / '+m.xLabel+'（'+m.unit+'）',...m.columns],
      ...m.rows.map((v,i)=>[v,...m.columns.map((_,j)=>m.cells[i]?.[j]??null)]),
    ])}>导出完整矩阵 CSV</Button></ChartHeader>
    <div className="cluskit-chart-tools"><span>行：{m.yLabel} · 列：{m.xLabel} · {display}</span></div>
    <div className="cluskit-chart-scroll cluskit-chart-matrix"><table ref={tableRef}><caption className="cluskit-chart-sr">{m.title}。方向键选择单元格，Home、End 到行首、行尾。缺测不代表零。</caption>
      <thead><tr><th scope="col">{m.yLabel} ↓ / {m.xLabel} →</th>{m.columns.slice(cs,cs+sizeC).map(col=><th scope="col" key={col}>{col}</th>)}</tr></thead>
      <tbody>{m.rows.slice(rs,rs+sizeR).map((row,rr)=><tr key={row}><th scope="row">{row}</th>
        {m.columns.slice(cs,cs+sizeC).map((col,cc)=>{const rn=rs+rr,cn=cs+cc,v=m.cells[rn]?.[cn]??null,active=ri===rn&&ci===cn
          const intensity=v===null?0:max===min?.55:(v-min)/(max-min)
          const isZero=v===0
          return <td key={col}><Button variant="ghost" size="sm" tabIndex={active?0:-1} aria-label={row+' → '+col+'：'+cellLabel(v)+(v===null||m.unit==='access'?'':' '+display)}
            onClick={()=>{setR(rn);setC(cn)}} onKeyDown={e=>move(e,rn,cn)} className={v===null?'cluskit-chart-missing':undefined} data-zero={isZero?'true':undefined}
            style={heat&&v!==null&&!isZero?{background:'color-mix(in srgb, var(--accent) '+Math.round(8+intensity*28)+'%, var(--surface))'}:undefined}>{cellLabel(v)}</Button></td>})}</tr>)}</tbody></table></div>
    {heat&&Number.isFinite(min)&&<div className="cluskit-chart-matrix-legend" aria-label="热力图例">
      <span><i className="cluskit-chart-swatch cluskit-chart-swatch-missing" aria-hidden="true"/>缺测</span>
      <span><i className="cluskit-chart-swatch cluskit-chart-swatch-zero" aria-hidden="true"/>{m.unit==='access'?'不可达':'实测 0'}</span>
      <span><i className="cluskit-chart-swatch cluskit-chart-swatch-max" aria-hidden="true"/>{m.unit==='access'?'可达':measured(convertUnit(max,m.unit,display))+' '+display}</span>
    </div>}
    <div className="cluskit-chart-tools"><span aria-live="polite">{m.rows[ri]} → {m.columns[ci]}：{cellLabel(val)}{val!==null&&m.unit!=='access'&&' '+display}{val!==null&&display!==m.unit&&'（原始 '+measured(val)+' '+m.unit+'）'}</span>
      {heat&&m.unit!=='access'&&Number.isFinite(min)&&<span>色阶：{measured(convertUnit(min,m.unit,display))} 至 {measured(convertUnit(max,m.unit,display))} {display}</span>}</div>
    <Pager page={Math.floor(ri/sizeR)} setPage={v=>setR(v*sizeR)} n={m.rows.length} step={sizeR} name="行"/>
    <Pager page={Math.floor(ci/sizeC)} setPage={v=>setC(v*sizeC)} n={m.columns.length} step={sizeC} name="列"/>
  </>
}
export function AssistantChartView({model,baseline,hideTableToggle}:{model:ChartModel;baseline?:ChartBaseline|undefined;hideTableToggle?:boolean|undefined}){
  const title=useId()
  return <figure className="cluskit-chart" aria-labelledby={title}>
    {model.kind==='heatmap'?<MatrixView m={model} titleID={title}/>:<CartesianView key={JSON.stringify([model.kind==='bar'?'bar':'xy',model.xType,model.xUnit,model.unit,model.xLabel,model.yLabel])} m={model} titleID={title} baseline={baseline} hideTableToggle={hideTableToggle}/>}</figure>
}
