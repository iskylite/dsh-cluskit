import {renderToStaticMarkup} from 'react-dom/server'
import {Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import {beforeEach,expect,it,vi} from 'vitest'
import {DomainCardFrame} from './client/task-detail/DomainCardFrame.tsx'
import {DiscoveryBody,type DiscoveryCandidateRow} from './client/domain-bodies/DiscoveryBody.tsx'

// Node resolves DSH's server face. Capture the public Modal boundary so we can
// inspect both the inline compact table and the fullscreen expanded table.
vi.mock('@deepseek-ai/dsh-client-ui-primitives',()=>({
 Button:({children,className,onClick,...rest}:{children?:React.ReactNode;className?:string;onClick?:()=>void;[k:string]:unknown})=>
  <button type="button" className={className} onClick={onClick} aria-label={typeof rest['aria-label']==='string'?rest['aria-label']:undefined}>{children}</button>,
 SegmentedTabs:({label}:{label?:string})=><div data-testid="segmented-tabs">{label}</div>,
 Tag:({children,tone}:{children?:React.ReactNode;tone?:string})=><span data-tone={tone}>{children}</span>,
 IconFullscreenOutlineRegular:()=><span>⤢</span>,
 IconChevronLeftOutlineRegular:()=><span>‹</span>,
 IconChevronRightOutlineRegular:()=><span>›</span>,
 IconEllipsisOutlineRegular:()=><span>…</span>,
 Modal:vi.fn(({children}:{children?:React.ReactNode})=><div data-testid="modal-capture">{children}</div>),
}))

beforeEach(()=>{
 vi.mocked(Modal).mockClear()
})

const sampleCandidates:DiscoveryCandidateRow[]=[
 {
  id:'cand-1',
  name:'p2c0',
  ip:'172.20.2.131',
  pod:'POD2',
  sn:'SN-0001',
  mac:'e8:61:1a:b7:74:62',
  bmcIp:'10.20.2.131',
  status:'existing',
 },
]

it('configures DomainCardFrame fullscreen Modal with wide classes and pinned toolbar/pagination slots',()=>{
 const inlineHtml=renderToStaticMarkup(
  <DomainCardFrame
   title="测试卡片"
   subtitle="共 1 条"
   headerActions={<span>操作</span>}
   fullscreenChildren={<div data-testid="wide-content">wide-body</div>}
   pagination={{page:1,totalPages:1,totalItems:1,onPageChange:()=>{}}}
  >
   <div data-testid="compact-content">compact-body</div>
  </DomainCardFrame>,
 )
 const modalProps=vi.mocked(Modal).mock.calls.at(-1)![0]
 expect(modalProps.className).toBe('ck-td-fullscreen-modal')
 expect(modalProps.contentClassName).toBe('ck-td-fullscreen-modal-content')
 expect(inlineHtml).toContain('compact-body')
 const modalHtml=renderToStaticMarkup(<>{modalProps.children}</>)
 expect(modalHtml).toContain('wide-body')
 expect(modalHtml).not.toContain('compact-body')
 expect(modalHtml).toContain('ck-td-fullscreen-toolbar')
 expect(modalHtml).toContain('共 1 条')
 expect(modalHtml).toContain('ck-td-fullscreen-scroll')
 expect(modalHtml).toContain('ck-td-fullscreen-pagination')
})

it('renders unified 7 single-semantic columns in both inline and fullscreen Modal for DiscoveryBody',()=>{
 const html=renderToStaticMarkup(<DiscoveryBody candidates={sampleCandidates}/>)
 const modalProps=vi.mocked(Modal).mock.calls.at(-1)![0]
 expect(modalProps.className).toBe('ck-td-fullscreen-modal')
 expect(modalProps.contentClassName).toBe('ck-td-fullscreen-modal-content')

 // Inline table uses unified 7 single-semantic columns (no merged 节点 / IP or SN / MAC)
 const inlineMatch=html.match(/data-testid="discovery-candidates-card"[\s\S]*?<\/section>/)
 expect(inlineMatch).toBeTruthy()
 const inlineCard=inlineMatch![0]
 for(const col of ['节点','管理地址','POD','SN','MAC','BMC','分类'])expect(inlineCard).toContain(`>${col}</th>`)
 expect(inlineCard).not.toContain('节点 / IP')
 expect(inlineCard).not.toContain('SN / MAC')
 expect(inlineCard).toContain('172.20.2.131')
 expect(inlineCard).toContain('POD2')

 // Fullscreen modal table expands with the same 7 columns
 const modalHtml=renderToStaticMarkup(<>{modalProps.children}</>)
 expect(modalHtml).toContain('ck-db-table-wide')
 for(const col of ['节点','管理地址','POD','SN','MAC','BMC','分类'])expect(modalHtml).toContain(`>${col}</th>`)
 expect(modalHtml).toContain('p2c0')
 expect(modalHtml).toContain('172.20.2.131')
 expect(modalHtml).toContain('POD2')
 expect(modalHtml).toContain('SN-0001')
 expect(modalHtml).toContain('e8:61:1a:b7:74:62')
 expect(modalHtml).toContain('10.20.2.131')
 expect(modalHtml).toContain('已在台账')
})

it('keeps summary mode unchanged without wide detail table in fullscreen Modal',()=>{
 renderToStaticMarkup(<DiscoveryBody candidates={sampleCandidates} completed/>)
 const modalProps=vi.mocked(Modal).mock.calls.at(-1)![0]
 const modalHtml=renderToStaticMarkup(<>{modalProps.children}</>)
 expect(modalHtml).toContain('ck-db-summary-text')
 expect(modalHtml).not.toContain('ck-db-table-wide')
})
