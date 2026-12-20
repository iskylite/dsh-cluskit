import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it,vi} from 'vitest'
import type {ReactNode} from 'react'

// Only the pieces EventSummary renders; the filters imports stay unrendered.
vi.mock('@deepseek-ai/dsh-client-ui-primitives',()=>({
 Button:()=>null,StateDot:()=>null,
 Tag:({children}:{children?:ReactNode})=><span>{children}</span>,
 Tooltip:({children}:{children?:ReactNode})=>children,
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
 expect(html).not.toContain('结论与数据')
})

it('renders structured conclusion and data rows in EventSummary when details are present',async()=>{
 const {EventSummary}=await import('./client/assistant-trajectory.tsx')
 const item={id:'r',at:new Date(2026,11,17,1,31,21).getTime(),module:'router' as const,source:'user' as const,
  status:'proposed' as const,title:'路由提案 · 分派对话',summary:'提案结论：普通对话（转交并发对话执行器）（共 1 项意图）。已登记提案，不代表授权。',
  details:[
   {label:'提案结论',value:'普通对话（转交并发对话执行器）'},
   {label:'分拣意图',value:'chat · 普通对话（转交并发对话执行器）'},
   {label:'原文片段',value:'那你知道目前接入的MCP具体啥样吗？'},
   {label:'授权边界',value:'已登记提案，不代表最终授权或执行'},
  ]}
 const html=renderToStaticMarkup(<EventSummary item={item}/>)
 for(const text of ['路由提案 · 分派对话','已提案','结论与数据','提案结论','普通对话（转交并发对话执行器）','分拣意图','原文片段','那你知道目前接入的MCP具体啥样吗？','授权边界'])
  expect(html).toContain(text)
})
