import {createServer} from 'node:http'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {AiRelay,isRelayWebHost} from './src/ai-relay.ts'

const endpoint='https://api.deepseek.com/anthropic/v1/messages'
const options={method:'POST',body:'{"stream":true}',headers:{'x-api-key':'fixture','anthropic-version':'2023-06-01',cookie:'excluded'}}
const direct=vi.fn(async()=>new Response('direct'))
let relay:AiRelay,server:ReturnType<typeof createServer>,url:string,request:typeof fetch
beforeEach(async()=>{
 relay=new AiRelay(false,async()=>['1.1.1.1'])
 direct.mockClear()
 request=relay.wrap(direct)
 server=createServer()
 server.on('upgrade',relay.upgrade)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const addr=server.address()
 if(!addr||typeof addr==='string')throw Error()
 url='ws://127.0.0.1:'+addr.port+'/ops-ai-relay/v1'
})
afterEach(async()=>{
 vi.restoreAllMocks()
 relay.dispose()
 await new Promise<void>(resolve=>server.close(()=>resolve()))
})
async function dial(ticket:string,origin?:string){
 const ws=new WebSocket(url,{headers:{'x-ops-relay-ticket':ticket,...origin?{origin}:{}}})
 await once(ws,'open')
 return ws
}
const next=async(ws:WebSocket)=>JSON.parse(String((await once(ws,'message'))[0]))
it('requires an unexpired single-use ticket and excludes browser origins',async()=>{
 const {ticket}=relay.start()
 expect(()=>relay.start()).toThrow()
 await expect(dial('wrong')).rejects.toThrow('403')
 await expect(dial(ticket,'https://example.com')).rejects.toThrow('403')
 const now=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000)
 await expect(dial(ticket)).rejects.toThrow('403')
 now.mockRestore()
 relay.stop()
 await expect(dial(ticket)).rejects.toThrow('403')
 const active=relay.start()
 const ws=await dial(active.ticket)
 await expect(dial(active.ticket)).rejects.toThrow('403')
 expect(relay.status().state).toBe('on')
 const stopped=next(ws)
 relay.stop()
 expect(await stopped).toEqual({type:'stop'})
})
it('preserves streaming bytes and headers, drains and restores direct mode',async()=>{
 const ws=await dial(relay.start().ticket)
 const message=next(ws)
 const pending=request(endpoint,options)
 const frame=await message
 expect(frame.headers).toEqual({'anthropic-version':'2023-06-01','x-api-key':'fixture','content-type':'text/plain;charset=UTF-8'})
 expect(Buffer.from(frame.data,'base64').toString()).toBe(options.body)
 const id=frame.id
 ws.send(JSON.stringify({type:'headers',id,status:200,headers:{'content-type':'text/event-stream'}}))
 const response=await pending
 expect(response.headers.get('content-type')).toBe('text/event-stream')
 const reader=response.body!.getReader()
 ws.send(JSON.stringify({id,type:'chunk',data:'YWJj'}))
 expect((await reader.read()).value).toEqual(Buffer.from("abc"))
 expect(relay.stop().state).toBe('stopping')
 await expect(request(endpoint,options)).rejects.toThrow('unavailable')
 const stop=next(ws)
 ws.send(JSON.stringify({id,type:'end'}))
 expect((await reader.read()).done).toBe(true)
 expect((await stop).type).toBe('stop')
 expect(direct).not.toHaveBeenCalled()
 expect(await (await request(endpoint,options)).text()).toBe('direct')
})
it('isolates cancellations and fails closed on disconnect',async()=>{
 const ws=await dial(relay.start().ticket)
 await request('http://192.168.1.24/cluster',options)
 expect(direct).toHaveBeenCalledTimes(1)
 const ac=new AbortController()
 const first=next(ws)
 const a=request(endpoint,{...options,signal:ac.signal})
 const {id}=await first
 const second=next(ws)
 const b=request('https://api.openai.com/v1/responses',options)
 expect((await second).id).not.toBe(id)
 const cancellation=next(ws)
 ac.abort()
 await expect(a).rejects.toThrow()
 expect(await cancellation).toEqual({type:'cancel',id})
 ws.terminate()
 await expect(b).rejects.toThrow('unavailable')
 expect(relay.status().state).toBe('disconnected')
 await expect(request(endpoint,options)).rejects.toThrow('unavailable')
 expect(direct).toHaveBeenCalledTimes(1)
})

it('enables only the explicit Web profile, including on hosts with a shared WebServer',()=>{
 expect(isRelayWebHost(['--profile','cluskit-web'],undefined)).toBe(true)
 expect(isRelayWebHost(['--profile=cluskit-web'],undefined)).toBe(true)
 expect(isRelayWebHost(['--profile','cluskit-web'],'1')).toBe(false)
 for(const args of [[],['--profile','desktop'],['--profile','cluskit'],['--','--profile','cluskit-web']])
  expect(isRelayWebHost(args,undefined)).toBe(false)
})
it('forwards a public non-model API while preserving query, method and safe response headers',async()=>{
 const ws=await dial(relay.start().ticket)
 const incoming=next(ws)
 const url='https://weather.example.org/today?lang=zh'
 const response=request(url,{method:'GET',headers:{cookie:'private','x-client':'fixture'}})
 const message=await incoming
 expect(message).toMatchObject({method:'GET',url,headers:{'x-client':'fixture'}})
 expect(message.headers.cookie).toBeUndefined()
 ws.send(JSON.stringify({id:message.id,type:'headers',status:429,headers:{'retry-after':'60','set-cookie':'private'}}))
 ws.send(JSON.stringify({id:message.id,type:'end'}))
 const result=await response
 expect(result.status).toBe(429)
 expect(result.headers.get('retry-after')).toBe('60')
 expect(result.headers.get('set-cookie')).toBeNull()
 await result.text()
})

it('keeps private and mixed DNS destinations direct and delegates offline DNS to the local process',async()=>{
 const {publicTarget}=await import('./src/relay-http.ts')
 for(const destination of ['http://localhost','http://[::1]','http://10.0.1.2','http://169.254.169.254','http://node.local','http://[::ffff:192.168.1.1]']){
  expect(await publicTarget(new URL(destination),'GET')).toBe(false)
 }
 const service=new URL('https://service.example.org')
 expect(await publicTarget(service,'POST',async()=>['1.1.1.1','10.1.2.3'])).toBe(false)
 expect(await publicTarget(service,'POST',async()=>{throw Error('no DNS')})).toBe(true)
})
