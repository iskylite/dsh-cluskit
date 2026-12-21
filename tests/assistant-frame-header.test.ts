import {createRequire} from 'node:module'
import {describe,expect,it} from 'vitest'
import {mountAssistantFrame} from '../packages/plugin-ops-ui/client/assistant-frame.tsx'

const req=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
const {createElement}=req('react'),{renderToStaticMarkup}=req('react-dom/server')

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

 it('projects blank:false into cluskit.conversation.header while preserving undefined and non-blank refs',()=>{
  const registered:Array<{name:string;component:unknown}>=[]
  let observed:unknown='unset'
  const HeaderSpy=({useSession}:{useSession:<T>(select:(session:{id?:string;blank?:boolean}|undefined)=>T)=>T})=>{
   observed=useSession(s=>s)
   return null
  }
  const makeComponent=()=>()=>null

  const slotEntries:Record<string,Array<Record<string,unknown>>>={
   'main.conversation':[{
    component:makeComponent(),
    options:{},
    children:{'conversation.header':{kind:'single',scope:'session-maybe'}},
   }],
   'conversation.header':[{
    component:HeaderSpy,
    options:{},
    children:{'conversation.session.header':{kind:'single',scope:'session'}},
   }],
   'conversation.session.header':[],
   'conversation.session':[],
   'rightbar.session':[],
   'conversation.composer.bar':[],
  }

  const slots={
   entriesOfSlot:(key:string)=>slotEntries[key]??[],
   register:(options:{name:string},component:unknown)=>{
    registered.push({name:options.name,component})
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
   const header=registered.find(item=>item.name==='cluskit.conversation.header')?.component
   expect(header).toBeTypeOf('function')

   const renderWith=(session:{id?:string;blank?:boolean}|undefined)=>{
    observed='unset'
    renderToStaticMarkup(createElement(header,{
     useSession:<T>(select:(s:{id?:string;blank?:boolean}|undefined)=>T)=>select(session),
     renderSlot:()=>null,
    }))
    return observed
   }

   expect(renderWith({id:'s1',blank:true})).toEqual({id:'s1',blank:false})
   expect(renderWith(undefined)).toBeUndefined()

   const nonBlank={id:'s1',blank:false}
   expect(renderWith(nonBlank)).toBe(nonBlank)
  }finally{
   dispose()
  }
 })
})
