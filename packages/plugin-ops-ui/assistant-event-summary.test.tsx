import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it,vi} from 'vitest'
import type {ReactNode} from 'react'

// Only the pieces EventSummary renders; the filters imports stay unrendered.
vi.mock('@deepseek-ai/dsh-client-ui-primitives',()=>({
 Button:()=>null,StateDot:()=>null,
 Tag:({children}:{children?:ReactNode})=><span>{children}</span>,
 IconChevronRightOutlineRegular:()=>null,IconChevronUpOutlineRegular:()=>null,
}))

it('lays out an unlinked observation as the recorded event detail and its receipt row',async()=>{
 const {EventSummary}=await import('./client/assistant-trajectory.tsx')
 const item={id:'e',at:new Date(2026,11,14,9,30,6).getTime(),module:'external' as const,source:'external' as const,
  status:'observed' as const,title:'POD4 温度告警',summary:'收到温度告警，未触发处置。'}
 const html=renderToStaticMarkup(<EventSummary item={item}/>)
 for(const text of ['POD4 温度告警','事件详情','来源','对象','处置','仅记录，未下发操作','关联任务','未关联任务','接收记录','09:30:06','收到温度告警，未触发处置。'])
  expect(html).toContain(text)
 expect(html).not.toContain('原始回执')
})
