// Explicit platform gate. Runs a disposable Linux systemd + Nginx host and an
// isolated real browser, without mounting the checkout, host Socket, or user data.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { request } from 'node:https'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const scripts=dirname(fileURLToPath(import.meta.url)),checkout=realpathSync(join(scripts,'..'))
const runtimeFiles=['release.json','node_modules/@deepseek-ai/dsh/package.json','profiles/cluskit-web/package.json',
  'scripts/bootstrap-profile.mjs','deploy/linux/cluskit-web.service','deploy/linux/nginx.conf']
const [input,volume,...extras]=process.argv.slice(2)
// Explicit offline preflight of an extracted first-party slice. Exit before
// Playwright, proof directories, Docker, or any released code are touched.
if(input==='--check-split-only'){
 assert(volume&&extras.length===0,'usage: node scripts/m12-linux-smoke.mjs --check-split-only /absolute/tmp/extracted-kit')
 const {checkLinuxSplit}=await import('./check-linux-split.mjs')
 const result=checkLinuxSplit(volume)
 await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(result)+'\n',err=>err?reject(err):resolve()))
 process.exit(0)
}
const { chromium, expect }=await import('@playwright/test')
let mount
if(input==='--volume'){
 assert(volume&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,96}$/u.test(volume)&&extras.length===0,'expected isolated Docker release volume name')
 mount='type=volume,source='+volume+',target=/opt/cluskit/current,readonly'
}else{
 const release=input&&realpathSync(input),within=release&&relative(checkout,release)
 assert(release&&within&&!volume&&(isAbsolute(within)||within==='..'||within.startsWith('..'+sep)), 'pass an extracted package directory outside the checkout')
 for(const path of runtimeFiles)assert(existsSync(join(release,path)), 'missing released file '+path)
 mount='type=bind,source='+release+',target=/opt/cluskit/current,readonly'
}
const image=process.env.CLUSKIT_LINUX_LAB_IMAGE??'cluskit-m12-linux-verification:local'
const docker=process.env.DOCKER_BIN??(process.platform==='darwin'?'/Applications/Docker.app/Contents/Resources/bin/docker':'docker')
const lab='dsh-m12-'+randomBytes(6).toString('hex')
const proof=process.env.CLUSKIT_LINUX_EVIDENCE_DIR?resolve(process.env.CLUSKIT_LINUX_EVIDENCE_DIR):null
if(proof)mkdirSync(proof,{mode:0o700,recursive:true})
const secret=randomBytes(24).toString('hex'),user='witness',auth='Basic '+Buffer.from(user+':'+secret).toString('base64')
const redact=value=>String(value).replace(/([?&]token=)[^\s\u001b)]+/gu,'$1<redacted>').replace(/(dsh-auth-[A-Za-z0-9_-]{43}=)[^;\s]+/gu,'$1<redacted>').replaceAll(secret,'<redacted>')
const cli=(args,{input,allow=false}={})=>{
 const result=spawnSync(docker,args,{encoding:'utf8',input,timeout:60000,maxBuffer:2*1024*1024})
 if(!allow && result.status!==0)throw Error(redact('docker '+args[0]+': '+result.stderr+' '+result.stdout+' '+(result.error??'')))
 return result.stdout??''
}
const run=(...args)=>cli(['exec',lab,...args])
const script=(body,...args)=>cli(['exec','-i',lab,'/bin/sh','-eu','-s','--',...args],{input:body})
const step=(name,details)=>console.log(JSON.stringify({gate:name,...details}))
let browser
async function waitFor(fn,ms=30000){
 const until=Date.now()+ms
 let last
 do{try{const v=await fn();if(v)return v}catch(e){last=e}await delay(250)}while(Date.now()<until)
 throw Error(last?redact(last):'verification condition timed out')
}
function testTls({port,ca,path='/',credentials,host='cluskit.test:'+port,method='GET',payload}){
 return new Promise((yes,no)=>{
  const r=request({host:'127.0.0.1',port,servername:'cluskit.test',ca,path,method,headers:{host,
    ...credentials?{Authorization:credentials}:{},...payload?{'Content-Type':'application/json'}:{}}},
    res=>{const authorized=res.socket.authorized;res.resume();res.on('end',()=>yes({status:res.statusCode,headers:res.headers,authorized}))})
  r.setTimeout(6000,()=>r.destroy(Error('TLS test timed out')))
  r.on('error',no);r.end(payload)
 })
}
async function api(page,method,request={}){
 const rpcId=randomUUID()
 // Browser fetch rather than Playwright's Node APIRequestContext: only the
 // isolated Chromium resolver maps the non-production TLS test hostname.
 const {status,envelope}=await page.evaluate(async ({method,request,rpcId})=>{
  const response=await fetch('/api/'+method,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},
   body:JSON.stringify({type:'client-request',rpcId,method,payload:{args:{request}}})})
  return {status:response.status,envelope:await response.json()}
 },{method,request,rpcId})
 if(status!==200)throw Error('released RPC HTTP '+status+' '+method)
 assert.equal(envelope.rpcId,rpcId)
 if(!envelope.result?.ok)throw Error(method+': '+JSON.stringify(envelope.result?.error??envelope))
 return envelope.result.value
}
async function witnessedJob(page){
 const panel=page.getByTestId('cluskit-todo-panel')
 const toggle=panel.getByRole('button',{name:/^任务/u}).first()
 if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click()
 const title='Linux 后台 HPL 对账验收'
 const row=panel.getByRole('listitem').filter({has:page.getByText(title,{exact:true})})
 await expect(row).toBeVisible({timeout:15000})
 await row.getByRole('button',{name:'查看详情：'+title,exact:true}).click()
 await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'作业对账',exact:true}).click()
 return page.getByRole('tabpanel',{name:'作业对账',exact:true})
}
const stateInContainer=()=>JSON.parse(run('node','--input-type=module','-e',`
 import {DatabaseSync} from 'node:sqlite';
 const d=new DatabaseSync('/var/lib/cluskit/cluskit/ops.db',{readOnly:true});
 const op=d.prepare("SELECT operation_id,request_key,remote_job_id,effect_state FROM ops_operations WHERE kind='benchmark_run'").all();
 const results=d.prepare("SELECT COUNT(*) AS n FROM benchmark_results").get().n;
 const openWait=d.prepare("SELECT COUNT(*) AS n FROM ops_waits WHERE closed_at IS NULL").get().n;
 const holds=d.prepare("SELECT COUNT(*) AS n FROM physical_holds WHERE released_at IS NULL AND holder_kind='benchmark'").get().n;
 console.log(JSON.stringify({op,results,openWait,holds}));d.close();
`))
function logs(pid){return cli(['exec',lab,'journalctl','-u','cluskit-web.service','-o','cat','-n','80','--no-pager',...pid?['_PID='+pid]:[]],{allow:true})}
function loopbackOnly(){
 const listening=run('ss','-H','-ltn','sport = :3080')
 assert.match(listening,/\b127\.0\.0\.1:3080\b/u)
 assert.doesNotMatch(listening,/0\.0\.0\.0:3080|\[::\]:3080|\*:3080/u)
}
async function boot(origin){
 run('systemctl','start','cluskit-web.service')
 return await waitFor(()=>{
   const main=run('systemctl','show','cluskit-web.service','--property=MainPID','--value').trim()
   if(!main||main==='0')return null
   const launch=logs(main).match(/dsh web: (https:\/\/[^\s\u001b]+)/gu)?.at(-1)?.slice('dsh web: '.length)
   if(!launch)return null
   loopbackOnly()
   const u=new URL(launch)
   assert.equal(u.origin,origin);assert(u.searchParams.get('token'))
   return {main,launch}
 },40000)
}
function trackSocket(page){
 const sockets=new Map(), witness=[]
 return page.context().newCDPSession(page).then(async cdp=>{
   await cdp.send('Network.enable')
   cdp.on('Network.webSocketCreated',e=>sockets.set(e.requestId,e.url))
   cdp.on('Network.webSocketHandshakeResponseReceived',e=>{
     const at=sockets.get(e.requestId)
     if(at?.endsWith('/api/remote.mux'))witness.push({url:at,status:e.response.status})
   })
   return witness
 })
}
async function view(origin,{launch,storageState,allowPreview=true}={}){
 const context=await browser.newContext({viewport:{width:1280,height:820},locale:'en-US',httpCredentials:{username:user,password:secret},storageState})
 const page=await context.newPage(),socket=await trackSocket(page)
 try{
   if(launch){
     const [sign]=await Promise.all([page.waitForResponse(r=>r.url()===launch&&r.status()===303,{timeout:25000}),
       page.goto(launch,{waitUntil:'domcontentloaded',timeout:25000})])
     const cookies=(await sign.headerValues('set-cookie')).join('; ')
     assert.match(cookies,/;\s*Secure\b/i)
     assert.match(cookies,/;\s*HttpOnly\b/i)
   }else await page.goto(origin,{waitUntil:'domcontentloaded',timeout:25000})
   const preview=page.getByRole('dialog',{name:/^preview notice$/i})
   if(allowPreview)await page.addLocatorHandler(preview,()=>preview.getByRole('button',{name:'Continue',exact:true}).click())
   const setup=page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i})
   await page.addLocatorHandler(setup,()=>setup.getByRole('button',{name:'Close',exact:true}).click())
   const enter=page.getByRole('button',{name:/^(?:运维助手|Operations Assistant)$/u})
   await expect(enter).toBeVisible({timeout:25000})
   await expect.poll(()=>socket.some(e=>e.status===101),{timeout:16000}).toBe(true)
   await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/openAssistant'&&r.request().method()==='POST'),enter.click()])
   await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:25000})
   return {context,page,socket}
 }catch(e){await context.close();throw e}
}
try{
 cli(['run','--detach','--name',lab,'--privileged','--cgroupns=private','--tmpfs','/run','--tmpfs','/tmp',
   '--mount',mount,'--publish','127.0.0.1::443',image])
 const port=Number(cli(['port',lab,'443/tcp']).trim().match(/^127\.0\.0\.1:(\d+)$/u)?.[1])
 assert(Number.isSafeInteger(port)&&port>0)
 const origin='https://cluskit.test:'+port
 await waitFor(()=>run('systemctl','show','--property=Version').includes('Version='),20000)
 if(input==='--volume')for(const file of runtimeFiles)run('test','-e','/opt/cluskit/current/'+file)
 run('test','!','-e','/opt/cluskit/current/.git')
 const sealed=JSON.parse(run('cat','/opt/cluskit/current/release.json'))
 assert.equal(sealed.host,'da0d9842537f4ce472691d53ad9467eaa5a0b0a8')
 assert.equal(sealed.platform,'linux')
 assert.equal(sealed.arch,run('node','-p','process.arch').trim())
 step('sealed-release',{host:sealed.host,arch:sealed.arch,locked:sealed.lockSha256})
 script(`# No state here belongs to the user's host or cluster.
  useradd --system --home-dir /var/lib/cluskit --shell /usr/sbin/nologin cluskit
  for dir in /var/lib/cluskit /var/lib/cluskit/profiles /var/lib/cluskit/profiles/cluskit-web \
   /var/lib/cluskit/fixture /var/lib/cluskit/fixture/install /var/lib/cluskit/fixture/install/bin \
   /var/lib/cluskit/fixture/tasks /var/lib/cluskit/fixture/logs; do
    install -d -o cluskit -g cluskit -m 0700 "$dir"
  done
  printf '{}\\n' >/var/lib/cluskit/fixture/cluskit.yaml
  chown cluskit:cluskit /var/lib/cluskit/fixture/cluskit.yaml
  chmod 0600 /var/lib/cluskit/fixture/cluskit.yaml
  install -d /etc/cluskit/tls
  openssl req -x509 -newkey rsa:2048 -days 1 -nodes -subj /CN=cluskit.test -addext 'subjectAltName=DNS:cluskit.test' \
    -keyout /etc/cluskit/tls/privkey.pem -out /etc/cluskit/tls/fullchain.pem >/dev/null 2>&1
  echo "$2" | htpasswd -ciB /etc/cluskit/htpasswd witness >/dev/null
  chown root:www-data /etc/cluskit/htpasswd && chmod 0640 /etc/cluskit/htpasswd
  printf 'CLUSKIT_PUBLIC_URL=%s\\n' "$1" >/etc/cluskit/cluskit-web.env
  install -m 0644 /opt/cluskit/current/deploy/linux/cluskit-web.service /etc/systemd/system/cluskit-web.service
  sed 's/cluskit.example.internal/cluskit.test/g' /opt/cluskit/current/deploy/linux/nginx.conf >/etc/nginx/conf.d/cluskit.conf
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemd-analyze verify /etc/systemd/system/cluskit-web.service
  systemctl daemon-reload
  systemctl restart nginx
  cat >/var/lib/cluskit/profiles/cluskit-web/cordis.patch.yml <<'PATCH'
- id: cluskit-ops-engine
  config:
    benchmark:
      cluskit_stdio:
        command: /var/lib/cluskit/fixture/install/bin/clusbench
        env:
          CLUS_ROOT: /var/lib/cluskit/fixture/install
          CLUS_TASK_DIR: /var/lib/cluskit/fixture/tasks
          CLUSKIT_LOG_DIR: /var/lib/cluskit/fixture/logs
          CLUS_CONFIG_FILE: /var/lib/cluskit/fixture/cluskit.yaml
      limits:
        revision: 1
        maxNodes: 1
        maxDevices: 0
        maxConcurrentOperations: 1
        maxParallelism: 1
        observationMaxAgeMs: 300000
PATCH
  chmod 0600 /var/lib/cluskit/profiles/cluskit-web/cordis.patch.yml
  chown cluskit:cluskit /var/lib/cluskit/profiles/cluskit-web/cordis.patch.yml
 `,origin,secret)
 for(const [file,target] of [['m12-linux-bench-peer.mjs','/var/lib/cluskit/fixture/install/bin/clusbench'],['m12-linux-seed.mjs','/var/lib/cluskit/fixture/seed.mjs']]){
   cli(['cp',join(scripts,file),lab+':'+target])
   run('chown','cluskit:cluskit',target);run('chmod','0700',target)
 }
 const ca=run('cat','/etc/cluskit/tls/fullchain.pem')
 const certificate=new X509Certificate(ca)
 const pin=createHash('sha256').update(certificate.publicKey.export({type:'spki',format:'der'})).digest('base64')
 const listener=await testTls({port,ca})
 assert.equal(listener.status,401)
 assert.equal(listener.authorized,true)
 assert.equal((await testTls({port,ca,credentials:auth,host:'foreign.invalid'})).status,421)
 const pid1=run('cat','/proc/1/comm').trim();assert.equal(pid1,'systemd')
 step('systemd-and-proxy',{pid1,nginx:script('/usr/sbin/nginx -v 2>&1').trim(),tls:'trusted exact fixture SAN',unauthorized:401,otherHost:421})

 browser=await chromium.launch({...(process.env.CLUSKIT_CHROMIUM_EXECUTABLE?{executablePath:process.env.CLUSKIT_CHROMIUM_EXECUTABLE}:{}),
   args:['--host-resolver-rules=MAP cluskit.test 127.0.0.1','--no-proxy-server','--ignore-certificate-errors-spki-list='+pin]})
 let started=await boot(origin)
 assert.equal((await testTls({port,ca,credentials:auth})).status,401,'proxy authentication must not replace DSH sign-in')
 let app=await view(origin,started)
 const originalSession=(await api(app.page,'cluskit.ui/state')).assistantSessionId
 assert(originalSession)
 await app.context.close()
 run('systemctl','stop','cluskit-web.service')
 const {sessionId,taskId,pod,objectRef}=JSON.parse(run('runuser','-u','cluskit','--','node','/var/lib/cluskit/fixture/seed.mjs'))
 assert.equal(sessionId,originalSession)
 started=await boot(origin)
 app=await view(origin,started)
 assert.equal((await api(app.page,'cluskit.ui/state')).assistantSessionId,originalSession)
 const profileId='m12-linux-profile'
 const draft=await api(app.page,'cluskit.bench/manageProfileDraft',{profileId,name:'Linux 发布验收基准',requestKey:'linux-draft',
   spec:{steps:[{id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',
     nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},
     metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}]}})
 const profile=await api(app.page,'cluskit.bench/publishProfile',{draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'linux-publish-profile'})
 const admit={taskId,targetRef:pod,profileId,version:profile.version,bindings:[{stepName:'hpl',targets:[{objectRef,deviceRefs:[]}]}]}
 const preview=await api(app.page,'cluskit.bench/previewAdmission',admit)
 await api(app.page,'cluskit.bench/admit',{...admit,snapshotDigest:preview.snapshotDigest,requestKey:'linux-admit-bench'})
 const opened=await waitFor(()=>{
   const db=stateInContainer()
   return db.op.length===1&&db.op[0].remote_job_id&&db.op[0].effect_state==='dispatched'&&db.openWait===1&&db.holds===1?db:null
 })
 assert.equal(opened.results,0)
 if(proof){
  const panel=await witnessedJob(app.page)
  await expect(panel).toContainText(opened.op[0].remote_job_id)
  await app.page.screenshot({path:join(proof,'Linux-TLS-open-benchmark-1280x820.png')})
 }
 const preservedCookie=await app.context.storageState()
 await app.context.setOffline(true)
 await app.context.close()
 run('runuser','-u','cluskit','--','touch','/var/lib/cluskit/fixture/tasks/finish-after-browser-close')
 const settled=await waitFor(()=>{
   const db=stateInContainer()
   return db.op.length===1&&db.op[0].effect_state==='completed'&&db.openWait===0&&db.holds===0&&db.results===1?db:null
 },40000)
 assert.equal(settled.op[0].operation_id,opened.op[0].operation_id)
 assert.equal(settled.op[0].remote_job_id,opened.op[0].remote_job_id)
 assert.equal(run('systemctl','show','cluskit-web.service','--property=MainPID','--value').trim(),started.main)
 const calls=run('cat','/var/lib/cluskit/fixture/tasks/calls.jsonl').trim().split('\n').map(line=>JSON.parse(line))
 assert.equal(calls.filter(c=>c.name==='bench_run').length,1)
 const lookups=calls.filter(c=>c.name==='task_status')
 assert(lookups.length>=1)
 assert(lookups.every(c=>c.args.tool==='bench_run'&&c.args.idempotency_key===opened.op[0].request_key&&!Object.hasOwn(c.args,'task_id')))
 step('no-client-required',{sameProcess:true,submits:1,origKeyLookups:lookups.length,afterCloseResults:settled.results,waits:settled.openWait,holds:settled.holds})
 const rejoined=await view(origin,{storageState:preservedCookie})
 assert.equal((await api(rejoined.page,'cluskit.ui/state')).assistantSessionId,sessionId)
 const detail=await api(rejoined.page,'cluskit.bench/runDetail',{taskId})
 assert.equal(detail.steps[0].status,'completed')
 assert.equal(detail.steps[0].evidence_state,'evidence_recorded')
 const jobPanel=await witnessedJob(rejoined.page)
 await expect(jobPanel).toContainText('远端作业已结算')
 await expect(jobPanel).toContainText(settled.op[0].remote_job_id)
 if(proof)await rejoined.page.screenshot({path:join(proof,'Linux-TLS-reconnect-settled-1280x820.png')})
 await rejoined.context.close()
 const access=run('cat','/var/log/nginx/cluskit-access.log')
 assert.doesNotMatch(access,/token=|\/\?/)
 assert.match(access,/\/api\/remote\.mux 101 /u)
 step('reconnect',{sameAssistant:true,ws:101,completed:'evidence_recorded',secretsInAccessLog:false})
}catch(error){
 console.error(redact(error instanceof Error?error.stack??error.message:error))
 console.error(redact(logs()))
 process.exitCode=1
}finally{
 await browser?.close()
 cli(['rm','--force',lab],{allow:true})
}
