import {useEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode} from 'react'
import {TablePagination} from './table-pagination.tsx'
import './ops-data-table.css'

export interface OpsTableColumn<T> {
 key:string
 header:ReactNode
 title?:string|undefined
 render:(row:T,index:number)=>ReactNode
 align?:'left'|'center'|'right'|undefined
 mono?:boolean|undefined
 wrap?:boolean|undefined
 maxWidth?:number|string|undefined
 minWidth?:number|string|undefined
 fit?:boolean|undefined
 cellTitle?:((row:T,index:number)=>string|undefined)|undefined
 className?:string|undefined
 headerClassName?:string|undefined
 cellClassName?:string|undefined
}

export interface OpsDataTablePaginationInfo {
 page:number
 totalPages:number
 totalItems:number
 pageSize:number
}

export interface OpsDataTableProps<T> {
 columns:readonly OpsTableColumn<T>[]
 rows:readonly T[]
 getRowKey:(row:T,index:number)=>string
 rowClassName?:((row:T,index:number)=>string|undefined)|undefined
 emptyText?:ReactNode|undefined
 ariaLabel?:string|undefined
 caption?:ReactNode|undefined
 freezeFirstColumn?:'auto'|'always'|'never'|undefined
 stickyHeader?:boolean|undefined
 /** 'fit' = 对齐最近的纵向滚动祖先的可视高度（扣除其内 sticky 头部与分页栏） */
 maxHeight?:number|string|'fit'|undefined
 compact?:boolean|undefined
 pageSize?:number|undefined
 paginationMode?:'client'|'controlled'|'none'|undefined
 page?:number|undefined
 totalItems?:number|undefined
 onPageChange?:((nextPage:number)=>void)|undefined
 paginationAriaLabel?:string|undefined
 paginationSummary?:((info:OpsDataTablePaginationInfo)=>ReactNode)|undefined
 scrollClassName?:string|undefined
 tableClassName?:string|undefined
 tableTestId?:string|undefined
 wrapperClassName?:string|undefined
}

function toCssSize(v:number|string|undefined):string|undefined{
 if(v===undefined)return undefined
 return typeof v==='number'?`${v}px`:v
}

export function OpsDataTable<T>({
 columns,
 rows,
 getRowKey,
 rowClassName,
 emptyText='暂无数据',
 ariaLabel,
 caption,
 freezeFirstColumn='auto',
 stickyHeader=true,
 maxHeight,
 compact=false,
 pageSize=10,
 paginationMode='client',
 page,
 totalItems,
 onPageChange,
 paginationAriaLabel='表格分页',
 paginationSummary,
 scrollClassName,
 tableClassName,
 tableTestId,
 wrapperClassName,
}:OpsDataTableProps<T>){
 const effectiveMode=pageSize<=0?'none':paginationMode
 const [internalPage,setInternalPage]=useState(0)
 const effectiveTotal=effectiveMode==='controlled'?(totalItems??rows.length):rows.length
 const totalPages=effectiveMode==='none'?1:Math.max(1,Math.ceil(effectiveTotal/Math.max(1,pageSize)))
 const rawPage=effectiveMode==='controlled'?(page??0):internalPage
 const safePage=Math.max(0,Math.min(rawPage,totalPages-1))

 useEffect(()=>{
  if(effectiveMode==='client'&&internalPage!==safePage)setInternalPage(safePage)
 },[effectiveMode,internalPage,safePage])

 const visibleRows=useMemo(()=>{
  if(effectiveMode!=='client')return rows
  const start=safePage*pageSize
  return rows.slice(start,start+pageSize)
 },[effectiveMode,rows,safePage,pageSize])

 const scrollRef=useRef<HTMLDivElement>(null)
 const [fitHeight,setFitHeight]=useState<number|undefined>(undefined)
 useEffect(()=>{
  if(maxHeight!=='fit')return
  const el=scrollRef.current
  if(!el||typeof window==='undefined')return
  let parent:HTMLElement|null=el.parentElement
  while(parent){
   const oy=getComputedStyle(parent).overflowY
   if(oy==='auto'||oy==='scroll'||oy==='overlay')break
   parent=parent.parentElement
  }
  const host=parent
  const measure=()=>{
   const viewH=host?host.clientHeight:window.innerHeight
   let reserved=0
   if(host){
    for(const s of Array.from(host.querySelectorAll<HTMLElement>('.cluskit-settings-sticky'))){
     const cs=getComputedStyle(s)
     reserved+=s.offsetHeight+(parseFloat(cs.marginBlockEnd)||0)
    }
   }
   const pager=el.parentElement?.querySelector<HTMLElement>('.ck-ot-pager')
   if(pager)reserved+=pager.offsetHeight+8
   const next=Math.max(160,Math.floor(viewH-reserved-16))
   setFitHeight(prev=>prev===next?prev:next)
  }
  measure()
  const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(measure):undefined
  if(ro){if(host)ro.observe(host);const st=host?.querySelector<HTMLElement>('.cluskit-settings-sticky');if(st)ro.observe(st)}
  window.addEventListener('resize',measure)
  return()=>{ro?.disconnect();window.removeEventListener('resize',measure)}
 },[maxHeight])
 const [overflowState,setOverflowState]=useState<{overflowX:boolean;scrolledX:boolean}>({overflowX:false,scrolledX:false})

 useEffect(()=>{
  const el=scrollRef.current
  if(!el)return
  const measure=()=>{
   const overflowX=el.scrollWidth>el.clientWidth+1
   const scrolledX=el.scrollLeft>1
   setOverflowState(prev=>prev.overflowX===overflowX&&prev.scrolledX===scrolledX?prev:{overflowX,scrolledX})
  }
  measure()
  el.addEventListener('scroll',measure,{passive:true})
  let ro:ResizeObserver|undefined
  if(typeof ResizeObserver!=='undefined'){
   ro=new ResizeObserver(measure)
   ro.observe(el)
   const tableEl=el.firstElementChild
   if(tableEl)ro.observe(tableEl)
  }
  return ()=>{
   el.removeEventListener('scroll',measure)
   ro?.disconnect()
  }
 },[rows.length,visibleRows.length,columns.length,freezeFirstColumn,safePage])

 const shouldFreeze=freezeFirstColumn==='always'||(freezeFirstColumn==='auto'&&overflowState.overflowX)
 const handlePageChange=(nextPage:number)=>{
  const clamped=Math.max(0,Math.min(nextPage,totalPages-1))
  if(effectiveMode==='controlled')onPageChange?.(clamped)
  else{
   setInternalPage(clamped)
   onPageChange?.(clamped)
  }
 }

 const scrollStyle:CSSProperties|undefined=maxHeight==='fit'?(fitHeight!==undefined?{maxHeight:`${fitHeight}px`}:undefined):maxHeight!==undefined?{maxHeight:toCssSize(maxHeight)}:undefined
 const showPager=effectiveMode!=='none'&&effectiveTotal>pageSize

 const scrollCls=['ck-ot-scroll',compact?'is-compact':'',scrollClassName??''].filter(Boolean).join(' ')
 const tableCls=['ck-ot-table',tableClassName??''].filter(Boolean).join(' ')
 const wrapCls=['ck-ot-wrap',wrapperClassName??''].filter(Boolean).join(' ')

 return <div className={wrapCls}>
  <div
   ref={scrollRef}
   className={scrollCls}
   style={scrollStyle}
   data-sticky-first={shouldFreeze?'true':'false'}
   data-scrolled-x={overflowState.scrolledX?'true':'false'}
   data-sticky-header={stickyHeader?'true':'false'}
  >
   <table className={tableCls} aria-label={ariaLabel} data-testid={tableTestId}>
    {caption!==undefined&&<caption className="ck-ot-sr">{caption}</caption>}
    <thead>
     <tr>
      {columns.map(col=>{
       const thCls=[
        col.align==='center'?'ck-ot-align-center':col.align==='right'?'ck-ot-align-right':'',
        col.fit?'ck-ot-fit-col':'',
        col.className??'',
        col.headerClassName??'',
       ].filter(Boolean).join(' ')||undefined
       const thMaxW=toCssSize(col.maxWidth)
       const thMinW=toCssSize(col.minWidth)
       const thStyle:CSSProperties|undefined=(thMinW!==undefined||thMaxW!==undefined)
        ?{minWidth:thMinW,maxWidth:thMaxW}:undefined
       const thTitle=col.title??(thMaxW!==undefined&&typeof col.header==='string'?col.header:undefined)
       const useThEllipsis=thMaxW!==undefined&&!col.wrap
       return <th key={col.key} scope="col" className={thCls} style={thStyle} title={thTitle}>
        {useThEllipsis?<span className="ck-ot-th-ellipsis" style={{maxWidth:thMaxW}}>{col.header}</span>:col.header}
       </th>
      })}
     </tr>
    </thead>
    <tbody>
     {visibleRows.length===0?(
      <tr><td colSpan={Math.max(1,columns.length)} className="ck-ot-empty">{emptyText}</td></tr>
     ):visibleRows.map((row,idx)=>{
      const rowIndex=effectiveMode==='client'?safePage*pageSize+idx:idx
      const trCls=rowClassName?.(row,rowIndex)||undefined
      return <tr key={getRowKey(row,rowIndex)} className={trCls}>
       {columns.map(col=>{
        const tdCls=[
         col.align==='center'?'ck-ot-align-center':col.align==='right'?'ck-ot-align-right':'',
         col.mono?'ck-ot-mono':'',
         col.wrap?'ck-ot-wrap-cell':'',
         col.fit?'ck-ot-fit-col':'',
         col.className??'',
         col.cellClassName??'',
        ].filter(Boolean).join(' ')||undefined
        const maxW=toCssSize(col.maxWidth)
        const minW=toCssSize(col.minWidth)
        const tdStyle:CSSProperties|undefined=(minW!==undefined||maxW!==undefined)?{minWidth:minW,maxWidth:maxW}:undefined
        const content=col.render(row,rowIndex)
        const useEllipsis=!col.wrap&&maxW!==undefined
        const title=useEllipsis?(col.cellTitle?.(row,rowIndex)??(typeof content==='string'?content:undefined)):undefined
        return <td key={col.key} className={tdCls} style={tdStyle}>
         {useEllipsis?<span className="ck-ot-cell-ellipsis" style={{maxWidth:maxW}} title={title}>{content}</span>:content}
        </td>
       })}
      </tr>
     })}
    </tbody>
   </table>
  </div>
  {showPager&&<div className="ck-ot-pager">
   <TablePagination
    page={safePage}
    totalPages={totalPages}
    onPageChange={handlePageChange}
    ariaLabel={paginationAriaLabel}
    summary={paginationSummary
     ?paginationSummary({page:safePage,totalPages,totalItems:effectiveTotal,pageSize})
     :<>第 {safePage+1} / {totalPages} 页 · 共 <span className="ck-ot-mono">{effectiveTotal}</span> 条</>}
   />
  </div>}
 </div>
}
