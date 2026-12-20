import {useState,type ReactNode} from 'react'
import {Button,IconFullscreenOutlineRegular,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import {TablePagination} from '../table-pagination.tsx'

export interface DomainCardFrameProps {
 title:string
 subtitle?:string|undefined
 headerActions?:ReactNode
 footerLeft?:ReactNode
 footerRight?:ReactNode
 fullscreenEnabled?:boolean
 pagination?:{
  page:number
  totalPages:number
  totalItems:number
  pageSize?:number
  onPageChange:(page:number)=>void
 }
 children:ReactNode
 fullscreenChildren?:ReactNode
 testId?:string
}

/**
 * S5-compliant domain card container:
 * - Auto-height up to max-height: 260px with internal vertical/horizontal scrolling
 * - Top auxiliary action slot + [⤢放大] fullscreen Modal with optional expanded children
 * - Complete pagination bar when paginated
 */
export function DomainCardFrame({
 title,
 subtitle,
 headerActions,
 footerLeft,
 footerRight,
 fullscreenEnabled=true,
 pagination,
 children,
 fullscreenChildren,
 testId,
}:DomainCardFrameProps){
 const [fullscreen,setFullscreen]=useState(false)
 return <>
  <section className="ck-td-card ck-td-domain-frame" data-testid={testId??'domain-card-frame'}>
   <header className="ck-td-card-head">
    <div className="ck-td-frame-title-wrap">
     <strong className="ck-td-card-title ck-td-ellipsis" title={title}>{title}</strong>
     {subtitle&&<small className="ck-td-muted ck-td-ellipsis" title={subtitle}>{subtitle}</small>}
    </div>
    <div className="ck-td-head-right">
     {headerActions}
     {fullscreenEnabled&&<Button size="sm" variant="ghost" className="cluskit-icon-22" title="放大查看" aria-label={`放大查看 ${title}`}
      onClick={()=>setFullscreen(true)}>
      <IconFullscreenOutlineRegular size={12} aria-hidden/>
     </Button>}
    </div>
   </header>
   <div className="ck-td-scroll-body">{children}</div>
   {pagination&&pagination.totalItems>0&&<div className="ck-td-pagination">
    <TablePagination page={Math.max(0,pagination.page-1)} totalPages={pagination.totalPages} summary={`第 ${pagination.page}/${pagination.totalPages} 页 · 共 ${pagination.totalItems} 条`}
     onPageChange={p=>pagination.onPageChange(p+1)}/>
   </div>}
   {(footerLeft||footerRight)&&<footer className="ck-td-frame-footer">
    <div className="ck-td-footer-left">{footerLeft}</div>
    <div className="ck-td-footer-right">{footerRight}</div>
   </footer>}
  </section>
  {fullscreenEnabled&&<Modal open={fullscreen} title={title} closeLabel="关闭" className="ck-td-fullscreen-modal" contentClassName="ck-td-fullscreen-modal-content" onClose={()=>setFullscreen(false)}>
   <div className="ck-td-fullscreen-body">
    {(subtitle||headerActions)&&<div className="ck-td-fullscreen-toolbar">
     {subtitle&&<small className="ck-td-muted">{subtitle}</small>}
     {headerActions&&<div className="ck-td-fullscreen-toolbar-right">{headerActions}</div>}
    </div>}
    <div className="ck-td-fullscreen-scroll">{fullscreenChildren??children}</div>
    {pagination&&pagination.totalItems>0&&<div className="ck-td-fullscreen-pagination">
     <TablePagination page={Math.max(0,pagination.page-1)} totalPages={pagination.totalPages} summary={`第 ${pagination.page}/${pagination.totalPages} 页 · 共 ${pagination.totalItems} 条`}
      onPageChange={p=>pagination.onPageChange(p+1)}/>
    </div>}
   </div>
  </Modal>}
 </>
}
