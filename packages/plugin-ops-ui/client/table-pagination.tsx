import type {ReactNode} from 'react'
import {
 Button,
 IconChevronLeftOutlineRegular,
 IconChevronRightOutlineRegular,
 IconEllipsisOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'

export type PageToken=number|'jump-prev'|'jump-next'

export function buildPageTokens(page:number,totalPages:number):PageToken[]{
 const total=Math.max(1,totalPages)
 const safePage=Math.max(0,Math.min(page,total-1))
 if(total<=7)return Array.from({length:total},(_,i)=>i)
 if(safePage<=3)return [0,1,2,3,4,'jump-next',total-1]
 if(safePage>=total-4)return [0,'jump-prev',total-5,total-4,total-3,total-2,total-1]
 return [0,'jump-prev',safePage-1,safePage,safePage+1,'jump-next',total-1]
}

function IconFirst(){
 return <span className="cluskit-pager-first" aria-hidden="true">
  <span className="cluskit-pager-bar"/>
  <IconChevronLeftOutlineRegular size={13}/>
 </span>
}
function IconLast(){
 return <span className="cluskit-pager-last" aria-hidden="true">
  <IconChevronRightOutlineRegular size={13}/>
  <span className="cluskit-pager-bar"/>
 </span>
}
function IconRewind(){
 return <span className="cluskit-pager-double" aria-hidden="true">
  <IconChevronLeftOutlineRegular size={12}/>
  <IconChevronLeftOutlineRegular size={12}/>
 </span>
}
function IconForward(){
 return <span className="cluskit-pager-double" aria-hidden="true">
  <IconChevronRightOutlineRegular size={12}/>
  <IconChevronRightOutlineRegular size={12}/>
 </span>
}

export interface TablePaginationProps {
 page:number
 totalPages:number
 onPageChange:(nextPage:number)=>void
 summary:ReactNode
 ariaLabel?:string|undefined
 disabled?:boolean|undefined
 prevLabel?:string|undefined
 nextLabel?:string|undefined
}

export function TablePagination({
 page,
 totalPages,
 onPageChange,
 summary,
 ariaLabel='表格分页',
 disabled=false,
 prevLabel='上一页',
 nextLabel='下一页',
}:TablePaginationProps){
 const total=Math.max(1,totalPages)
 const safePage=Math.max(0,Math.min(page,total-1))
 const tokens=buildPageTokens(safePage,total)
 return <div className="cluskit-recovery-pager cluskit-table-pager" role="navigation" aria-label={ariaLabel}>
  <span className="cluskit-table-pager-summary">{summary}</span>
  <div className="cluskit-table-pager-controls">
   <Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label="首页" title="首页"
    disabled={disabled||safePage<=0} onClick={()=>onPageChange(0)}><IconFirst/></Button>
   <Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label={prevLabel} title={prevLabel}
    disabled={disabled||safePage<=0} onClick={()=>onPageChange(Math.max(0,safePage-1))}><IconChevronLeftOutlineRegular size={13}/></Button>
   <span className="cluskit-pager-compact mono" aria-hidden="true">{safePage+1}/{total}</span>
   <div className="cluskit-pager-pages">
    {tokens.map(tok=>{
     if(tok==='jump-prev'){
      return <Button key="jump-prev" type="button" size="sm" variant="ghost" className="cluskit-pager-btn is-jump"
       aria-label="快退 5 页" title="快退 5 页" disabled={disabled}
       onClick={()=>onPageChange(Math.max(0,safePage-5))}>
       <span className="is-dots"><IconEllipsisOutlineRegular size={13}/></span>
       <span className="is-arrows"><IconRewind/></span>
      </Button>
     }
     if(tok==='jump-next'){
      return <Button key="jump-next" type="button" size="sm" variant="ghost" className="cluskit-pager-btn is-jump"
       aria-label="快进 5 页" title="快进 5 页" disabled={disabled}
       onClick={()=>onPageChange(Math.min(total-1,safePage+5))}>
       <span className="is-dots"><IconEllipsisOutlineRegular size={13}/></span>
       <span className="is-arrows"><IconForward/></span>
      </Button>
     }
     const active=tok===safePage
     return <Button key={tok} type="button" size="sm" variant={active?'primary':'outline'}
      className={'cluskit-pager-btn is-num mono'+(active?' is-active':'')}
      aria-label={'第 '+(tok+1)+' 页'} aria-current={active?'page':undefined} disabled={disabled}
      onClick={()=>onPageChange(tok)}>{tok+1}</Button>
    })}
   </div>
   <Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label={nextLabel} title={nextLabel}
    disabled={disabled||safePage>=total-1} onClick={()=>onPageChange(Math.min(total-1,safePage+1))}><IconChevronRightOutlineRegular size={13}/></Button>
   <Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label="末页" title="末页"
    disabled={disabled||safePage>=total-1} onClick={()=>onPageChange(total-1)}><IconLast/></Button>
  </div>
 </div>
}

export interface CursorPaginationProps {
 hasPrev:boolean
 hasNext:boolean
 onFirst?:(()=>void)|undefined
 onPrev:()=>void
 onNext:()=>void
 summary:ReactNode
 disabled?:boolean|undefined
 ariaLabel?:string|undefined
}

export function CursorPagination({
 hasPrev,
 hasNext,
 onFirst,
 onPrev,
 onNext,
 summary,
 disabled=false,
 ariaLabel='分页',
}:CursorPaginationProps){
 const isDisabled=Boolean(disabled)
 return <div className="cluskit-recovery-pager cluskit-table-pager" role="navigation" aria-label={ariaLabel}>
  <span className="cluskit-table-pager-summary">{summary}</span>
  <div className="cluskit-table-pager-controls">
   {onFirst&&<Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label="首页" title="首页"
    disabled={isDisabled||!hasPrev} onClick={onFirst}><IconFirst/></Button>}
   <Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label="上一页" title="上一页"
    disabled={isDisabled||!hasPrev} onClick={onPrev}><IconChevronLeftOutlineRegular size={13}/></Button>
   <Button type="button" size="sm" variant="outline" className="cluskit-pager-btn is-icon" aria-label="下一页" title="下一页"
    disabled={isDisabled||!hasNext} onClick={onNext}><IconChevronRightOutlineRegular size={13}/></Button>
  </div>
 </div>
}
