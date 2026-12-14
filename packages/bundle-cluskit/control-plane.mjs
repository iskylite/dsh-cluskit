#!/usr/bin/env node
// A DSH cognition host is opt-in; without it this process sends no model requests.
import {isAbsolute,resolve} from 'node:path'
import {openRuntimeStore,releaseQuarantine,TaskControl,TaskRuntime,ActionAuthority,AssistantIdentity,acquireRuntimeOwner,startRuntimeHealth,startAssistantSchedules,createAssistantRuntime} from '@cluskit/plugin-ops-store'
import {Gateway} from '@cluskit/plugin-ops-mcp'
import {Ledger} from '@cluskit/plugin-cluster-ledger'
import {CluskitOps} from '@cluskit/plugin-cluskit-ops'
import {bindExperienceOwner,registerSkillActionGuard,startExperienceConsumer} from '@cluskit/plugin-rsi-eval'
import {startCognition} from './cognition.mjs'

export async function serve(home,stop,desktop){
  // Root display turns remain exclusively owned by the desktop.
  const {db,controlPlane,close}=openRuntimeStore(home,'daemon',()=>{})
  let owner,gateway,ledger,ops,health,contextGuard,cognition,schedules,experience
  try{
    owner=acquireRuntimeOwner(home,controlPlane.role)
    if(desktop)desktop.beforeStart(db,controlPlane,owner,TaskControl.stoppedLocalWaitsIn)
    const store={controlPlane,readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),onWriteCommit:db.onWriteCommit.bind(db),getRuntimeState:db.getRuntimeState.bind(db),
      ...createAssistantRuntime(db,owner),runtime:new TaskRuntime(db,owner),actionAuthority:new ActionAuthority(db,owner),assistantIdentity:new AssistantIdentity(db),
      tasks:new TaskControl(db),releaseQuarantine:(generation,note,approval)=>releaseQuarantine(db,generation,note,approval,home)}
    gateway=new Gateway(store,home);ledger=new Ledger(store,gateway);ops=new CluskitOps(store,{},gateway)
    bindExperienceOwner(store,owner)
    cognition=await startCognition(home,store,controlPlane.cognition,ops.revisions,gateway,desktop)
    if(desktop&&!cognition.enabled)throw Error('desktop_companion_'+cognition.reason)
    const warn=message=>console.error(message)
    if(!cognition.enabled){
      contextGuard=registerSkillActionGuard(store)
      experience=startExperienceConsumer(db,owner,()=>warn('经验草案未入账，将按原凭据重试'))
    }
    ledger.discovery.start(()=>warn('资产发现定时核对未完成；下次按原凭据核对'))
    ops.start(warn)
    schedules=startAssistantSchedules(db,owner,()=>warn('定时观测未入账，将按原计划重试'))
    health=startRuntimeHealth(home,db,owner,()=>warn('Runtime health projection is unavailable'),undefined,
      !desktop&&controlPlane.cognition?.profile==='cluskit-web'?cognition.enabled:undefined)
    console.log(JSON.stringify({state:'ready',role:'daemon',...desktop?{build:desktop.build}: {},pid:process.pid,benchmarkConfigured:controlPlane.benchmark!==undefined,actionConsumerInstalled:ops.actions!==null,cognitionEnabled:cognition.enabled,cognitionReason:cognition.reason,home}))
    // Service timers intentionally unref in DSH. Own a referenced handle here even when there is no UI/transport.
    const keepAlive=setInterval(()=>{},3600000)
    try{if(!stop.aborted)await new Promise(done=>stop.addEventListener('abort',done,{once:true}))}finally{clearInterval(keepAlive)}
  }finally{
    await drainServices({schedules,experience,cognition,ledger,ops,gateway,health,contextGuard,owner,close})
  }
}
/** Attempt every shutdown stage, retaining the owner until all native work has drained. */
export async function drainServices({schedules,experience,cognition,ledger,ops,gateway,health,contextGuard,owner,close}){
 const errors=[]
 const attempt=async run=>{try{await run()}catch(e){errors.push(e)}}
 await attempt(()=>experience?.close())
 await attempt(()=>schedules?.close())
 await attempt(()=>cognition?.stop())
 await Promise.all([attempt(()=>ledger?.discovery.close()),attempt(()=>ops?.close())])
 await attempt(()=>gateway?.close())
 // Keep the RSI final Action validator alive until operation/gateway drain completes.
 await attempt(()=>cognition?.close())
 await attempt(()=>health?.close())
 await attempt(()=>contextGuard?.())
 await attempt(()=>owner?.close())
 await attempt(()=>close())
 if(errors.length)throw new AggregateError(errors,'control_plane_shutdown_failed')
}
// Node resolves symlinks in import.meta.url, unlike argv[1] (e.g. macOS /var → /private/var).
if(import.meta.main){
  const args=process.argv.slice(2)
  if(args.length===1&&args[0]==='--help')console.log('Usage: node control-plane.mjs --home <absolute DSH home>\nRequires an owner-only cluskit-control-plane.json in that home; SIGTERM/SIGINT performs a draining shutdown.')
  else if(args.length!==2||args[0]!=='--home'||!isAbsolute(args[1])){console.error('Usage: node control-plane.mjs --home <absolute DSH home>');process.exitCode=2}
  else{
    const stop=new AbortController(),end=()=>stop.abort()
    process.on('SIGTERM',end);process.on('SIGINT',end)
    try{await serve(resolve(args[1]),stop.signal)}catch(e){console.error('控制面无法运行：',e.message);process.exitCode=1}
    finally{process.off('SIGTERM',end);process.off('SIGINT',end)}
  }
}
