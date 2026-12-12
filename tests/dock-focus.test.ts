import {afterEach,expect,it,vi} from 'vitest'
import {restoreDockOrigin} from '../packages/plugin-ops-ui/client/card-review-pane.tsx'

afterEach(()=>vi.unstubAllGlobals())
it.each([
 ['collapsed',1],['closed',1],['detached',0],['rebound',0],['other focus',0],
 ['other tab',0],['still open',0],['absent source',0],['open guide',0],['guide after close',0],['no tab without abort',0],
] as const)('returns to a live source only on its own dismissal: %s',(mode,count)=>{
 const body={},focus=vi.fn()
 vi.stubGlobal('document',{body,activeElement:mode==='other focus'?{}:body})
 const source={isConnected:mode!=='detached',focus} as unknown as HTMLElement
 const origin=mode==='absent source'?undefined:new WeakRef(source)
 const controller=new AbortController()
 if(mode!=='collapsed'&&mode!=='open guide'&&mode!=='no tab without abort')controller.abort()
 const front=mode==='collapsed'?{id:'own'}:mode==='other tab'?{id:'other',kind:'files'}:
  mode.includes('guide')?{id:'initial',kind:'guide'}:undefined
 const sidebar={isExpanded:()=>mode==='still open',active:()=>front as never}
 restoreDockOrigin(sidebar,{id:'own' as never,signal:controller.signal},()=>mode!=='rebound',origin)
 expect(focus).toHaveBeenCalledTimes(count)
 if(count)expect(focus).toHaveBeenCalledWith({preventScroll:true})
})
