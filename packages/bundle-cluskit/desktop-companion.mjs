// Explicit macOS companion only. Never imported from the Desktop bundle patch.
// The caller independently verifies the archive and supplies its payload digest.
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync,realpathSync,statSync,lstatSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {createRequire,registerHooks} from 'node:module'
import {dirname,isAbsolute,join,resolve,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'

const check=(ok,code)=>{if(!ok)throw Error(code)}
const get=file=>JSON.parse(readFileSync(file,'utf8'))
const failCodes=/^desktop_companion_[a-z_]+$/u
async function main(){
 const {values}=parseArgs({options:{home:{type:'string'},'payload-sha256':{type:'string'},'profile-sha256':{type:'string'},check:{type:'boolean'},start:{type:'boolean'}}})
 const home=values.home,digest=values['payload-sha256']
 check(Boolean(values.start)!==Boolean(values.check)&&typeof digest==='string'&&/^[a-f0-9]{64}$/u.test(digest),'desktop_companion_usage')
 check(typeof home==='string'&&isAbsolute(home)&&realpathSync(home)===home&&home===process.env.DSH_HOME,'desktop_companion_home')
 const dir=import.meta.dirname
 check(realpathSync(join(home,'profiles','desktop','node_modules','dsh-cluskit'))===dir,'desktop_companion_installation')
 const expected=join(dir,'companion-files.json')
 const files=get(expected)
 check(Array.isArray(files)&&files.every(f=>typeof f==='string'&&f.length&&resolve(dir,f)===dir+sep+f)&&
  new Set(files).size===files.length&&files.includes('desktop-companion.mjs')&&files.includes('control-plane.mjs')&&files.includes('cognition.mjs'),'desktop_companion_manifest')
 const hash=createHash('sha256')
 for(const file of [...files,'companion-files.json'].sort()){
  const path=join(dir,file)
  check(realpathSync(path)===path&&statSync(path).isFile(),'desktop_companion_file')
  hash.update(file+'\0').update(createHash('sha256').update(readFileSync(path)).digest())
 }
 const stamp=get(join(dir,'node_modules/@cluskit/plugin-ops-ui/dist/cluskit-build.json'))
 check(hash.digest('hex')===digest&&stamp.id===digest.slice(0,12),'desktop_companion_payload')
 check(process.platform==='darwin'&&process.versions.electron&&process.versions.node==='24.22.3'&&process.env.ELECTRON_RUN_AS_NODE==='1'&&
  !process.env.NODE_OPTIONS&&!process.env.NODE_PATH&&process.execPath==='/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness','desktop_companion_runtime')
 const asar=join(dirname(process.execPath),'../Resources/app.asar/dsh')
 const host=createRequire(join(asar,'package.json'))
 const pkg=get(join(dir,'package.json'))
 check(pkg.name==='dsh-cluskit'&&pkg.engines.dsh==='0.3.0-rc.1'&&host('@deepseek-ai/dsh/package.json').version===pkg.engines.dsh,'desktop_companion_host_version')
 // This isolated process has no Desktop plugin resolver. Resolve DSH peers
 // only from the matching official app, not from arbitrary profile plugins.
 registerHooks({resolve(specifier,context,next){
   if(!specifier.startsWith('@deepseek-ai/')||!context.parentURL?.startsWith(pathToFileURL(dir+sep).href))return next(specifier,context)
   const path=host.resolve(specifier)
   check(path.startsWith(asar+sep),'desktop_companion_peer')
   return {url:pathToFileURL(path).href,shortCircuit:true}
 }})
 for(const name of pkg.bundledDependencies){
  if(!name.startsWith('@cluskit/'))continue
  const plugin=get(join(dir,'node_modules',name,'package.json'))
  for(const [peer,version] of Object.entries(plugin.peerDependencies??{})){
   if(peer.startsWith('@deepseek-ai/'))check(host(peer+'/package.json').version===version,'desktop_companion_peer_version')
  }
 }
 const {serve}=await import('./control-plane.mjs')
 if(values.check){
  console.log(JSON.stringify({state:'dependencies_checked',build:stamp.id,host:pkg.engines.dsh,node:process.versions.node}))
  return
 }
 const approved=values['profile-sha256']
 check(typeof approved==='string'&&/^[a-f0-9]{64}$/u.test(approved),'desktop_companion_profile_digest')
 // An activation is not consent to drain outstanding work from embedded mode.
 // Validate under the existing sole owner's locks, before any service starts.
 const desktop=desktopPolicy(stamp.id,approved,{home,payload:digest})
 const stop=new AbortController(),end=()=>stop.abort()
 process.on('SIGTERM',end);process.on('SIGINT',end)
 try{await serve(home,stop.signal,desktop)}
 finally{process.off('SIGTERM',end);process.off('SIGINT',end)}
}

// The receipt is not authority: both OS locks and an independently approved
// package/profile are mandatory. Its only concession is to preserve unknown
// Router requests from this exact installation; it cannot admit fresh work.
function fileIdentity(path,immutable=false){
 const st=lstatSync(path,{bigint:true})
 check(st.isFile()&&realpathSync(path)===path,'desktop_companion_identity')
 return [st.dev,st.ino,st.birthtimeNs,...immutable?[st.mtimeNs,st.size]:[]].map(String)
}
function enrollment(home,payload,approved,generation){
 const scope=createHash('sha256').update(JSON.stringify({
  v:1,home,uid:process.getuid(),mode:'desktop/ops-cognition',generation,payload,approved,
  app:fileIdentity(process.execPath,true),store:fileIdentity(join(home,'cluskit','ops.db')),
  instance:fileIdentity(join(home,'cluskit','instance.key'),true),
  config:fileIdentity(join(home,'cluskit-control-plane.json'),true),
  profile:fileIdentity(join(home,'profiles','ops-cognition','cordis.patch.yml'),true)
 })).digest('hex')
 const file=join(home,'.cluskit-control-locks','desktop-companion.json')
 let owners=[]
 const st=lstatSync(file,{throwIfNoEntry:false})
 if(st){
  check(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&!(st.mode&0o077)&&st.size<32768,'desktop_companion_identity')
  const prior=get(file)
  if(prior?.scope===scope&&Array.isArray(prior.owners)&&prior.owners.every(k=>typeof k==='string'&&/^[0-9a-f-]{36}$/u.test(k)))owners=prior.owners
 }
 return {scope,owners,record(next){
  check(next.length<=256,'desktop_companion_reconciliation_required')
  const temp=file+'.'+randomUUID()
  try{
   writeFileSync(temp,JSON.stringify({scope,owners:next})+'\n',{flag:'wx',mode:0o600,flush:true})
   renameSync(temp,file)
  }finally{try{unlinkSync(temp)}catch{}}
 }}
}
const requireIdle=ok=>check(ok,'desktop_companion_pending_work')
function preflight(tx,owners,model,stoppedLocalWaitsIn){
 // Never infer that an unbatched input was admitted during this enrollment.
 // Stored proposals could commit new work, so only 'prepared' may be parked.
 requireIdle(!tx.prepare(`SELECT 1 WHERE
   EXISTS(SELECT 1 FROM assistant_inputs i WHERE i.state='pending_route' AND NOT EXISTS(
     SELECT 1 FROM router_deferred_inputs f WHERE f.input_id=i.input_id AND f.released_at IS NULL)
     AND NOT EXISTS(SELECT 1 FROM assistant_route_batch_inputs bi JOIN assistant_route_batches b ON b.batch_id=bi.batch_id
       WHERE bi.input_id=i.input_id AND b.state='prepared'))
   OR EXISTS(SELECT 1 FROM assistant_route_batches WHERE state='result_stored')
   OR EXISTS(SELECT 1 FROM router_owner_actions WHERE json_extract(result_json,'$.state')='queued')
   OR EXISTS(SELECT 1 FROM task_runs WHERE state IN ('queued','running','result_pending'))
   OR EXISTS(SELECT 1 FROM run_assignments WHERE state<>'ended')
   OR EXISTS(SELECT 1 FROM run_model_charges WHERE state='reserved')
   OR EXISTS(SELECT 1 FROM physical_holds WHERE released_at IS NULL)
   OR EXISTS(SELECT 1 FROM ops_outbox WHERE settled_at IS NULL)
   OR EXISTS(SELECT 1 FROM ops_operations WHERE effect_state NOT IN ('completed','failed'))
   OR EXISTS(SELECT 1 FROM discovery_scan_leases WHERE settled_at IS NULL)
   OR EXISTS(SELECT 1 FROM assistant_schedule_heads h JOIN assistant_schedule_versions v
      ON v.source_id=h.source_id AND v.revision=h.revision WHERE v.enabled=1)
   OR EXISTS(SELECT 1 FROM runtime_state WHERE recovery_quarantine<>0)`).get())
 // A passive human question or an acceptance receipt has an applied terminal
 // result and an ended reader. It is not a queued Worker and grants no work.
 const passive=tx.prepare(`SELECT t.id,t.status,t.task_kind,t.control_intent,t.status_reason,
    r.run_id,r.state,r.model_ref,a.owner_epoch,x.kind FROM tasks t
   LEFT JOIN run_results x ON x.rowid=(SELECT x2.rowid FROM run_results x2
      JOIN run_assignments a2 ON a2.assignment_id=x2.assignment_id
      WHERE a2.task_id=t.id AND x2.kind<>'progress' AND x2.applied_at IS NOT NULL
       AND x2.stale_reason IS NULL ORDER BY x2.rowid DESC LIMIT 1)
   LEFT JOIN run_assignments a ON a.assignment_id=x.assignment_id AND a.state='ended'
   LEFT JOIN task_runs r ON r.run_id=a.run_id AND r.task_id=t.id AND r.contract_revision=t.current_contract_revision
      AND r.control_revision=t.control_revision AND r.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1)
   WHERE t.status NOT IN ('completed','cancelled')`).all()
 // Earlier stop commands could leave a single unconsumed gate behind. Ignore
 // only proven, non-executable local history, never an operation or held work.
 const stopped=stoppedLocalWaitsIn?.(tx)
 const waits=tx.prepare(`SELECT g.group_id,g.origin_run_id AS run_id,w.kind,w.deadline_at,
    q.question_id,q.task_id FROM run_wait_groups g JOIN run_wait_members w ON w.group_id=g.group_id
    LEFT JOIN run_questions q ON q.wait_id=w.wait_id AND q.question_id=w.target_ref
      AND q.version=w.target_version AND q.run_id=g.origin_run_id AND q.state='pending'
    WHERE g.closed_at IS NULL AND w.state='open'`).all().filter(w=>!stopped?.has(w.group_id))
 const waiting=passive.filter(t=>t.status_reason==='input_required')
 requireIdle(waits.length===waiting.length)
 for(const t of passive){
  requireIdle(t.status==='waiting_user'&&t.task_kind==='general'&&t.control_intent==='run'&&t.run_id&&owners.includes(t.owner_epoch))
  if(t.status_reason==='acceptance_required')requireIdle(t.state==='completed'&&t.kind==='ready')
  else requireIdle(t.status_reason==='input_required'&&t.state==='waiting'&&t.kind==='waiting'&&
    waits.some(w=>w.run_id===t.run_id&&w.task_id===t.id&&w.question_id&&w.kind==='user_input'&&
      (w.deadline_at===null||w.deadline_at>Date.now()+60000)))
 }
 const rows=tx.prepare(`SELECT b.batch_id, e.owner_epoch, e.model_ref FROM assistant_route_batches b
  LEFT JOIN router_epoch_batches eb ON eb.batch_id=b.batch_id AND eb.state IN ('pending','delivered','included','unknown')
  LEFT JOIN router_epochs e ON e.epoch_id=eb.epoch_id AND e.model_ref=b.route_ref AND e.policy_revision=b.policy_revision
   AND e.generation=b.generation AND e.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1)
  WHERE b.state='prepared'`).all()
 for(const row of [...rows,...passive]){
  requireIdle(owners.includes(row.owner_epoch))
  if(model){
   requireIdle(typeof row.model_ref==='string')
   const ref=row.model_ref.startsWith('[')?JSON.parse(row.model_ref):null
   requireIdle(ref?Array.isArray(ref)&&ref.length===3&&ref[0]==='magpie'&&ref[1]===model:row.model_ref==='magpie/'+model)
  }
 }
 return [...new Set([...rows,...passive].map(row=>row.owner_epoch))]
}

export function desktopPolicy(build,approved,identity){
 let activate,modelId
 return {
  build,
  beforeStart(db,cfg,owner,stoppedLocalWaitsIn){
   check(cfg.role==='daemon'&&cfg.cognition?.profile==='ops-cognition'&&Object.keys(cfg).every(k=>k==='role'||k==='cognition'),'desktop_companion_config')
   const enrolled=identity&&enrollment(identity.home,identity.payload,approved,db.getRuntimeState().recovery_generation)
   db.readTx(tx=>preflight(tx,enrolled?.owners??[],undefined,stoppedLocalWaitsIn))
   activate=()=>{
    owner.assertActive()
    check(owner.role==='daemon'&&modelId&&enrolled,'desktop_companion_identity')
    db.writeTx(tx=>{
     const keep=preflight(tx,enrolled.owners,modelId,stoppedLocalWaitsIn)
     for(const id of keep){
      // Restrict closing physical accounting to already-admitted attempts tied to the old owner.
      // Existing RouterState.recover owns generation/fence, unknown charge and batch reconciliation.
      const pending=tx.prepare(`SELECT w.attempt_id,w.selection_id FROM router_model_charges c
       JOIN router_epochs e ON e.epoch_id=c.epoch_id
       JOIN assistant_route_batches b ON b.batch_id=c.batch_id AND b.attempt_id=c.attempt_id
       JOIN rsi_wire_attempts w ON w.attempt_id=c.wire_attempt_id
       WHERE e.owner_epoch=? AND b.state='prepared' AND c.state='reserved'
         AND (w.state='admitted' OR (w.state='indeterminate' AND w.reason='process_interrupted_after_admission'))`).all(id)
      for(const row of pending){
       tx.prepare("UPDATE rsi_wire_attempts SET state='indeterminate',reason='owner_restarted' WHERE attempt_id=? AND state='admitted'").run(row.attempt_id)
       tx.prepare("UPDATE rsi_context_selections SET state='ended',reason='owner_restarted' WHERE selection_id=? AND state='selected'").run(row.selection_id)
      }
     }
     enrolled.record([...keep,owner.epoch])
    })
   }
  },
  activate(){check(activate,'desktop_companion_identity');activate()},
  checkProfile(source,rows){
   check(createHash('sha256').update(source).digest('hex')===approved,'desktop_companion_profile_digest')
   const keys=(obj,names)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===names.split(',').length&&Object.keys(obj).sort().join()===names
   const row=rows[0],route=row?.config?.providers?.magpie,model=route?.models?.[0]
   check(rows.length===1&&keys(row,'config,id')&&row.id==='llm-pi-ai'&&keys(row.config,'providers')&&
    keys(row.config.providers,'magpie')&&route&&typeof route==='object'&&!Array.isArray(route)&&
    Object.keys(route).every(k=>['api','apiKeyEnv','baseURL','models','defaultMaxTokens','streamIdleTimeoutMs'].includes(k))&&
    route.api==='openai-completions'&&
    typeof route.apiKeyEnv==='string'&&/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/u.test(route.apiKeyEnv)&&
    typeof route.baseURL==='string'&&/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1\/?$/u.test(route.baseURL)&&new URL(route.baseURL).port&&
    Array.isArray(route.models)&&route.models.length===1&&keys(model,'contextWindow,id,input')&&
    typeof model.id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,239}$/u.test(model.id)&&
    Number.isSafeInteger(model.contextWindow)&&model.contextWindow>=4096&&JSON.stringify(model.input)==='["text"]'&&
    (!('defaultMaxTokens' in route)||(Number.isSafeInteger(route.defaultMaxTokens)&&route.defaultMaxTokens>=1&&route.defaultMaxTokens<=model.contextWindow))&&
    (!('streamIdleTimeoutMs' in route)||(Number.isSafeInteger(route.streamIdleTimeoutMs)&&route.streamIdleTimeoutMs>=1&&route.streamIdleTimeoutMs<=2147483647)),
    'desktop_companion_profile')
   modelId=model.id
  }
 }
}
if(import.meta.main)main().catch(e=>{console.error(failCodes.test(e?.message)?e.message:'desktop_companion_start_failed');process.exitCode=1})
