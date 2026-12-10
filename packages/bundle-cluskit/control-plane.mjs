#!/usr/bin/env node
// This process intentionally does not load DSH, UI, agent sessions or model providers.
import {isAbsolute,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openRuntimeStore,releaseQuarantine,TaskControl} from '@cluskit/plugin-ops-store'
import {Gateway} from '@cluskit/plugin-ops-mcp'
import {Ledger} from '@cluskit/plugin-cluster-ledger'
import {CluskitOps} from '@cluskit/plugin-cluskit-ops'

export async function serve(home,stop){
  // Do not replay session turns here: a live desktop owns their lifecycle.
  const {db,controlPlane,close}=openRuntimeStore(home,'daemon',()=>{})
  const store={controlPlane,readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),
    tasks:new TaskControl(db),releaseQuarantine:(generation,note)=>releaseQuarantine(db,generation,note)}
  let gateway,ledger,ops
  try{
    gateway=new Gateway(store,home);ledger=new Ledger(store,gateway);ops=new CluskitOps(store,{},gateway)
    const warn=message=>console.error(message)
    ledger.discovery.start(()=>warn('资产发现定时核对未完成；下次按原凭据核对'))
    ops.start(warn)
    console.log(JSON.stringify({state:'ready',role:'daemon',pid:process.pid,benchmarkConfigured:controlPlane.benchmark!==undefined,home}))
    // Service timers intentionally unref in DSH. Own a referenced handle here even when there is no UI/transport.
    const keepAlive=setInterval(()=>{},3600000)
    try{if(!stop.aborted)await new Promise(done=>stop.addEventListener('abort',done,{once:true}))}finally{clearInterval(keepAlive)}
  }finally{
    // Wait for every in-flight effect before yielding ownership. On a process crash the original-key protocol takes over.
    try{
      const settled=await Promise.allSettled([ledger?.discovery.close(),ops?.close()])
      const failure=settled.find(item=>item.status==='rejected');if(failure)throw failure.reason
    }finally{try{await gateway?.close()}finally{close()}}
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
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
