import {afterEach,expect,it,vi} from 'vitest'
import {browserSetup,detectInstaller} from '../packages/plugin-ops-ui/client/relay-installer.ts'
import {RelayControl,relayLink,type RelayMethod} from '../packages/plugin-ops-ui/client/relay.ts'

const ticket='a'.repeat(43)
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()})

it('limits the launch link to HTTPS origins or loopback development',()=>{
 for(const origin of ['https://ops.example:4080','http://127.0.0.1:3000','http://localhost','http://[::1]']){
  const link=new URL(relayLink(origin,ticket))
  expect(link.host).toBe('connect')
  expect(link.protocol).toBe('opsrelay:')
  expect(link.searchParams.get('server')).toBe(origin)
  expect(link.searchParams.get('ticket')).toBe(ticket)
 }
 for(const origin of ['http://ops.example','https://ops.example/path','https://test@ops.example','file:///']){
  expect(()=>relayLink(origin,ticket)).toThrow()
 }
 expect(()=>relayLink('https://ops.example','x')).toThrow()
})

function fixture(state='off',bundled=false,setup=browserSetup()){
 vi.useFakeTimers()
 const launch=vi.fn(),rpc=vi.fn(async(method:RelayMethod)=>{
  if(method==='relayStart')return {state:state='starting',ticket}
  if(method==='relayStop')state='off'
  return {state,bundled}
 })
 const control=new RelayControl(<T>(method:RelayMethod)=>rpc(method) as Promise<T>,launch,setup)
 const close=control.subscribe(vi.fn())
 return {control,launch,rpc,close,set:(s:string)=>{state=s}}
}

it('shares one polling loop, waits for handshake and does not stop on Composer unmount',async()=>{
 const {control,launch,rpc,close,set}=fixture()
 const release=control.subscribe(vi.fn())
 await vi.advanceTimersByTimeAsync(0)
 await Promise.all([control.toggle(),control.toggle()])
 expect(launch).toHaveBeenCalledExactlyOnceWith(ticket)
 expect(control.snapshot()).toEqual({state:'starting',busy:false,bundled:false})
 set('on')
 await vi.advanceTimersByTimeAsync(1000)
 expect(control.snapshot().state).toBe('on')
 expect(rpc.mock.calls.flat()).toEqual(['relayStatus','relayStart','relayStatus'])
 close()
 release()
 await vi.advanceTimersByTimeAsync(6000)
 expect(rpc).toHaveBeenCalledTimes(3)
})

it.each(['starting','disconnected','on'])('can stop a %s relay',async state=>{
 const {control,rpc,close}=fixture(state)
 await vi.advanceTimersByTimeAsync(0)
 await control.toggle()
 expect(control.snapshot().state).toBe('off')
 expect(rpc.mock.calls.flat()).toEqual(['relayStatus','relayStop'])
 close()
})

it('reports launch expiry and hides unavailable hosts',async()=>{
 const {control,set,close}=fixture()
 await vi.advanceTimersByTimeAsync(0)
 await control.toggle()
 set('off')
 await vi.advanceTimersByTimeAsync(1000)
 expect(control.snapshot().error).toContain('浏览器')
 set('unavailable')
 await vi.advanceTimersByTimeAsync(5000)
 expect(control.snapshot().state).toBe('unavailable')
 expect(vi.getTimerCount()).toBe(0)
 close()
})

it.each([
 ['MacIntel','','darwin-universal.zip'],
 ['Win32','arm','windows-arm64.exe'],
 ['Win32','x86','windows-amd64.exe'],
 ['Linux aarch64','','linux-arm64.run'],
 ['Linux x86_64','','linux-amd64.run'],
 ['iPhone','',undefined],
])('chooses the desktop installer for %s %s',async(platform,architecture,expected)=>{
 expect(await detectInstaller({platform:platform!,userAgent:'',maxTouchPoints:0,
  userAgentData:{platform:platform!,getHighEntropyValues:async()=>({architecture:architecture!})}})).toBe(expected)
})

it('downloads from this origin once and only starts after the next click',async()=>{
 const assign=vi.fn()
 vi.stubGlobal('navigator',{platform:'MacIntel',userAgent:'',maxTouchPoints:0})
 const values=new Map()
 vi.stubGlobal('window',{location:{assign},localStorage:{setItem:values.set.bind(values),getItem:values.get.bind(values)}})
 const {control,launch,rpc,close}=fixture('off',true)
 await vi.advanceTimersByTimeAsync(0)
 await control.toggle()
 expect(assign).toHaveBeenCalledOnce()
 expect(assign).toHaveBeenCalledWith('/ops-ai-relay/download/ops-ai-relay-darwin-universal.zip')
 expect(control.snapshot().notice).toContain('解压')
 expect(rpc.mock.calls.flat()).toEqual(['relayStatus'])
 expect(browserSetup().needed()).toBe(false)
 await control.toggle()
 expect(assign).toHaveBeenCalledOnce()
 expect(launch).toHaveBeenCalledExactlyOnceWith(ticket)
 close()
})

it('allows manual recovery downloads and an explicit already-installed launch',async()=>{
 const setup={...browserSetup(),download:vi.fn(),detect:vi.fn()}
 const {control,close,launch}=fixture('off',true,setup)
 await vi.advanceTimersByTimeAsync(0)
 await control.toggle(true)
 expect(launch).toHaveBeenCalledExactlyOnceWith(ticket)
 expect(setup.detect).not.toHaveBeenCalled()
 expect(setup.download).not.toHaveBeenCalled()
 await control.toggle()
 control.download('linux-arm64.run')
 expect(setup.download).toHaveBeenCalledExactlyOnceWith('linux-arm64.run')
 close()
})
