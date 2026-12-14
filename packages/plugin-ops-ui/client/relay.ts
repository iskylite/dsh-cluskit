import {browserSetup,type Installer} from './relay-installer.ts'

export type RelayMethod='relayStatus'|'relayStart'|'relayStop'
type State='unavailable'|'off'|'starting'|'on'|'stopping'|'disconnected'
type Reply={state:State;ticket?:string;bundled?:boolean}
type View={state:State;busy:boolean;bundled?:boolean;error?:string;notice?:string}
type Call=<T>(method:RelayMethod,request:object,signal?:AbortSignal)=>Promise<T>

export function relayLink(origin:string,ticket:string){
 const url=new URL(origin)
 if(url.origin!==origin||!(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
  throw Error('insecure_origin')
 if(!/^[A-Za-z0-9_-]{43}$/.test(ticket))throw Error('invalid_ticket')
 return 'opsrelay://connect?'+new URLSearchParams({server:origin,ticket})
}

// All session slots in one page share this instance. Unmounting the last
// Composer suspends status reads but never stops the independent process.
export class RelayControl {
 private view:View={state:'unavailable',busy:false}
 private listeners=new Set<()=>void>()
 private timer?:ReturnType<typeof setTimeout>
 private reading:AbortController|undefined
 constructor(private call:Call,private launch:(ticket:string)=>void,private setup=browserSetup()){}
 snapshot=()=>this.view
 subscribe=(listener:()=>void)=>{
  this.listeners.add(listener)
  if(this.listeners.size===1&&!this.view.busy)void this.refresh()
  return ()=>{
   this.listeners.delete(listener)
   if(!this.listeners.size)this.pause()
  }
 }
 private pause(){
  clearTimeout(this.timer)
  this.reading?.abort()
  this.reading=undefined
 }
 private update(view:View){
  this.view={bundled:this.view.bundled??false,...view}
  for(const listener of this.listeners)listener()
 }
 private schedule(){
  if(!this.listeners.size)return
  const delay=this.view.state==='starting'||this.view.state==='stopping'?1000:5000
  this.timer=setTimeout(()=>void this.refresh(),delay)
 }
 private async refresh(){
  const read=this.reading=new AbortController()
  try{
   const {state,bundled=false}=await this.call<Reply>('relayStatus',{},read.signal)
   if(read.signal.aborted)return
   if(state==='off'&&this.view.state==='starting')
    this.update({state,bundled,busy:false,error:'未连接到本地转发程序，请检查安装和浏览器打开权限。'})
   else if(state!==this.view.state||bundled!==this.view.bundled)this.update({state,bundled,busy:false})
   if(state==='unavailable')return
  }catch{
   if(read.signal.aborted)return
   this.update({state:'unavailable',busy:false})
  }
  this.schedule()
 }
 dismiss=()=>this.update({state:this.view.state,busy:this.view.busy})
 download=(file:Installer)=>{
  if(!this.view.bundled||this.view.state!=='off')return
  try{
   this.setup.download(file)
   this.setup.remember()
   const step=file.endsWith('.zip')?'解压后打开应用':file.endsWith('.run')?'用 bash 运行下载的 .run 文件':'打开下载的安装程序'
   this.update({state:'off',busy:false,notice:step+'，确认后再打开本地转发。'})
  }catch{this.update({state:'off',busy:false,error:'无法下载，请在本地转发菜单中重新选择安装包。'})}
 }
 toggle=async(installed=false)=>{
  const {state,busy}=this.view
  if(busy||state==='unavailable'||state==='stopping')return
  this.pause()
  this.update({state,busy:true})
  try{
   if(state==='off'&&this.view.bundled){
    if(installed)this.setup.remember()
    else if(this.setup.needed()){
     const file=await this.setup.detect()
     if(file)this.download(file)
     else this.update({state,busy:false,error:'请在本地转发菜单中选择适合电脑的安装包。'})
     return
    }
   }
   const reply=await this.call<Reply>(state==='off'?'relayStart':'relayStop',{})
   if(state==='off'&&reply.state==='starting'&&reply.ticket){
    try{this.launch(reply.ticket);this.setup.remember()}
    catch{
     const stopped=await this.call<Reply>('relayStop',{})
     this.update({state:stopped.state,busy:false,error:'无法打开本地转发程序，请使用 HTTPS 并允许浏览器打开应用。'})
     return
    }
   }
   this.update({state:reply.state,busy:false})
  }catch{
   this.update({state,busy:false,error:'无法切换本地转发，请检查连接后重试。'})
  }finally{this.schedule()}
 }
}
