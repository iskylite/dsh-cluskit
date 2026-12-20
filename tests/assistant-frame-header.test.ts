import {describe,expect,it} from 'vitest'
import {mountAssistantFrame} from '../packages/plugin-ops-ui/client/assistant-frame.tsx'

describe('mountAssistantFrame header action filtering',()=>{
 it('filters out agent-preset and session delete/archive actions while keeping other actions',()=>{
  const registered:Array<{name:string;id?:unknown}>=[]
  const headerActionIds=['agent-preset','delete-session','archive-session','session-trash','agent-terminals']
  const makeComponent=()=>()=>null

  const slotEntries:Record<string,Array<Record<string,unknown>>>={
   'main.conversation':[{
    component:makeComponent(),
    options:{},
    children:{'conversation.session.header':{kind:'single',scope:'session'}},
   }],
   'conversation.session.header':[{
    component:makeComponent(),
    options:{},
    children:{'conversation.session.header.actions':{kind:'list',scope:'session'}},
   }],
   'conversation.session.header.actions':headerActionIds.map(id=>({
    component:makeComponent(),
    options:{id},
   })),
   'conversation.session':[],
   'rightbar.session':[],
   'conversation.composer.bar':[],
  }

  const slots={
   entriesOfSlot:(key:string)=>slotEntries[key]??[],
   register:(options:{name:string;id?:unknown})=>{
    registered.push({name:options.name,id:options.id})
    return ()=>{}
   },
  }

  const dispose=mountAssistantFrame(
   slots as never,
   {} as never,
   ((async()=>({})) as never),
   {subscribe:()=>()=>{},snapshot:()=>({current:null,data:null})} as never,
   {} as never,
   {} as never,
   {select:()=>null,component:makeComponent()} as never,
  )

  try{
   const actions=registered
    .filter(item=>item.name==='cluskit.conversation.session.header.actions')
    .map(item=>item.id)
   expect(actions).toEqual(['agent-terminals'])
  }finally{
   dispose()
  }
 })
})
