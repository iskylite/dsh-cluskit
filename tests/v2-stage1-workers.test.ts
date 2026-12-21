import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {capabilityDomainFor} from '../packages/plugin-ops-ui/src/assistant-domains.ts'
import {capabilityToolDecision,isAffirmativeQuestionAnswer,isReadOnlyBenchRunCall,isSharedBaseTool,selectWorkerMcpTools,workerCapabilityPlan,type WorkerCapabilityPlan,type WorkerMcpTool} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {classifyShellCommand,commandPolicy,mutationPolicy,permissionModeFor,usesClusterCli,workspaceFilePolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const mcpTool=(toolName:string,domainTag:string,extra:Partial<WorkerMcpTool>={}):WorkerMcpTool=>({
 connectionId:'c1',toolName,publicName:'mcp__cluster__'+toolName,adapterProfile:'cluskit2',domainTag,
 domainSource:'builtin',sharedBase:false,sharedBaseSource:null,readOnlyHint:null,destructiveHint:null,...extra,
})

function plan(overrides:Partial<WorkerCapabilityPlan>={}):WorkerCapabilityPlan{
 const mcpTools=overrides.mcpTools??[]
 const byPublic=new Map(mcpTools.map(tool=>[tool.publicName,tool]))
 return {domain:'general',mode:'auto-review',mcpTools,clusterMcpEnabled:true,...overrides,
  byPublic:overrides.byPublic??byPublic}
}

function lifecycleStore(states:Record<string,string>){
 return {readTx:(fn:(d:any)=>any)=>fn({prepare:(sql:string)=>({all:(...values:string[])=>sql.includes('ops_assets')?values.flatMap(value=>states[value]?[{lifecycle_state:states[value]}]:[]):[]})})}
}

it('maps task kinds/business domains to the V2 Worker capability domains',()=>{
 expect(capabilityDomainFor({taskKind:'discovery'})).toBe('discovery')
 expect(capabilityDomainFor({taskKind:'benchmark'})).toBe('benchmark')
 expect(capabilityDomainFor({taskKind:'incident'})).toBe('incident')
 expect(capabilityDomainFor({taskKind:'pod_delivery'})).toBe('delivery')
 expect(capabilityDomainFor({taskKind:'general',businessDomain:'configuration'})).toBe('configuration')
 expect(capabilityDomainFor({taskKind:'general',businessDomain:'discovery'})).toBe('discovery')
 expect(capabilityDomainFor({taskKind:'general',businessDomain:'platform'})).toBe('general')
 expect(capabilityDomainFor({taskKind:'general'})).toBe('general')
})

it('keeps shared_base across domains, filters deterministic domains to own + shared_base, and opens incident/general fully',()=>{
 const rows=[
  mcpTool('run','configuration',{sharedBase:true,sharedBaseSource:'builtin'}),
  mcpTool('ping','configuration'), // cluskit2 whitelist fallback
  mcpTool('config_apply','configuration',{readOnlyHint:false}),
  mcpTool('bench_run','benchmark',{readOnlyHint:false}),
  mcpTool('discover','discovery'),
  mcpTool('deliver_pod','delivery',{readOnlyHint:false}),
  mcpTool('misc_tool','general'),
  mcpTool('setssh','configuration',{sharedBase:true}),
  mcpTool('setpwd','configuration',{sharedBase:true}),
  mcpTool('run','configuration',{connectionId:'c2',publicName:'mcp__vendor__run',adapterProfile:'generic'}),
  mcpTool('ping','general',{connectionId:'c2',publicName:'mcp__vendor__ping',adapterProfile:'generic'}),
 ]
 const names=(domain:Parameters<typeof selectWorkerMcpTools>[0])=>selectWorkerMcpTools(domain,rows).map(tool=>tool.publicName).sort()
 expect(isSharedBaseTool(rows[0]!)).toBe(true)
 expect(isSharedBaseTool(rows[1]!)).toBe(true)
 expect(isSharedBaseTool(rows[9]!)).toBe(false)
 expect(isSharedBaseTool(rows[10]!)).toBe(false)
 expect(isSharedBaseTool(rows[7]!)).toBe(false)
 expect(names('discovery')).toEqual(['mcp__cluster__discover','mcp__cluster__ping','mcp__cluster__run'])
 expect(names('configuration')).toEqual(['mcp__cluster__config_apply','mcp__cluster__ping','mcp__cluster__run','mcp__vendor__run'])
 expect(names('benchmark')).toEqual(['mcp__cluster__bench_run','mcp__cluster__ping','mcp__cluster__run'])
 expect(names('delivery')).toEqual(['mcp__cluster__deliver_pod','mcp__cluster__ping','mcp__cluster__run'])
 const full=rows.map(tool=>tool.publicName).sort()
 expect(names('incident')).toEqual(full)
 expect(names('general')).toEqual(full)
})

const readCommands=[
 'df -h',
 'dmesg 2>/dev/null',
 'echo $(date +%s)',
 'ls -la $(pwd)',
 'sudo dmidecode -t memory',
 'sudo smartctl -a /dev/sda',
 'sudo ipmitool sdr list',
 'sudo ethtool eth0',
 'cat /etc/hosts | grep -v localhost',
 'echo hi >/dev/null 2>&1',
 'ipmitool chassis power status',
 'fdisk -l',
 'systemctl status nginx',
 'sed -n 1,5p /etc/hosts',
 'ip addr show',
 'scontrol show node cn01',
 'yum list installed',
]

it('auto-review/workspace-write allow routine diagnostics, including 2>/dev/null, $() and read-only sudo',()=>{
 for(const command of readCommands){
  expect(classifyShellCommand(command).risk,command).toBe('read')
  expect(commandPolicy(command,{mode:'auto-review'}).decision,command).toBe('allow')
  expect(commandPolicy(command,{mode:'workspace-write'}).decision,command).toBe('allow')
  expect(commandPolicy(command,{mode:'read-only'}).decision,command).toBe('allow')
  expect(commandPolicy(command,{mode:'full-access'}).decision,command).toBe('allow')
 }
})

const writeCommands=[
 'rm /tmp/x',
 'mv a b',
 'sed -i s/a/b/ f',
 'echo hi | tee /etc/x',
 'chmod 600 f',
 'chown root f',
 'yum install -y jq',
 'apt-get remove -y vim',
 'systemctl restart nginx',
 'reboot',
 'mkfs.ext4 /dev/sdb',
 'dd if=/dev/zero of=/dev/sdb bs=1M',
 'umount /mnt',
 'ip addr add 10.0.0.1/24 dev eth0',
 'scontrol update NodeName=cn01 State=DRAIN',
 'echo hi > /tmp/out',
 'rm -rf /tmp/x',
 'wipefs -a /dev/sdb',
]

it('auto-review and workspace-write require confirmation for explicit writes and dangerous commands',()=>{
 for(const command of writeCommands){
  expect(commandPolicy(command,{mode:'auto-review'}).decision,command).toBe('confirm')
  expect(commandPolicy(command,{mode:'workspace-write'}).decision,command).toBe('confirm')
  expect(commandPolicy(command,{mode:'read-only'}).decision,command).toBe('deny')
 }
})

it('full-access allows routine writes but keeps irreversible destruction and in-service restarts behind a risk confirmation',()=>{
 for(const command of ['rm /tmp/x','mv a b','systemctl restart nginx','yum install -y jq','ip addr add 10.0.0.1/24 dev eth0','echo hi > /tmp/out'])
  expect(commandPolicy(command,{mode:'full-access'}).decision,command).toBe('allow')
 for(const command of ['rm -rf /tmp/x','mkfs.ext4 /dev/sdb','wipefs -a /dev/sdb','dd if=/dev/zero of=/dev/sdb','fdisk /dev/sdb','reboot','shutdown -h now','poweroff'])
  expect(commandPolicy(command,{mode:'full-access'}).decision,command).toBe('confirm')
 expect(commandPolicy('reboot',{mode:'full-access',inService:false}).decision).toBe('allow')
 expect(commandPolicy('reboot',{mode:'auto-review',inService:false}).decision).toBe('confirm')
 expect(commandPolicy('echo $(rm -rf /tmp/x)',{mode:'full-access'}).decision).toBe('confirm')
 expect(commandPolicy('echo $(rm /tmp/x)',{mode:'auto-review'}).decision).toBe('confirm')
 expect(commandPolicy('echo $(rm /tmp/x)',{mode:'full-access'}).decision).toBe('allow')
 expect(classifyShellCommand('if true; then rm -rf /tmp/x; fi').risk).toBe('destructive')
 expect(classifyShellCommand('(rm -rf /tmp/x)').risk).toBe('destructive')
 expect(classifyShellCommand('echo "rm -rf /"').risk).toBe('read')
 expect(classifyShellCommand('grep -r "systemctl restart" /var/log').risk).toBe('read')
 expect(commandPolicy('tar -xzf a.tgz',{mode:'auto-review'}).decision).toBe('confirm')
 expect(commandPolicy('tar -tzf a.tgz',{mode:'auto-review'}).decision).toBe('allow')
})

it('applies the same matrix to non-command mutations and workspace file tools',()=>{
 expect(mutationPolicy('read',{mode:'read-only'}).decision).toBe('allow')
 expect(mutationPolicy('write',{mode:'read-only'}).decision).toBe('deny')
 expect(mutationPolicy('write',{mode:'workspace-write'}).decision).toBe('confirm')
 expect(mutationPolicy('write',{mode:'auto-review'}).decision).toBe('confirm')
 expect(mutationPolicy('write',{mode:'full-access'}).decision).toBe('allow')
 expect(mutationPolicy('destructive',{mode:'full-access'}).decision).toBe('confirm')
 expect(workspaceFilePolicy('write','read-only')).toBe('deny')
 expect(workspaceFilePolicy('edit','read-only')).toBe('deny')
 expect(workspaceFilePolicy('read','read-only')).toBe('allow')
 expect(workspaceFilePolicy('write','auto-review')).toBe('allow')
 expect(permissionModeFor({get:()=>undefined} as any,'assistant')).toBe('auto-review')
 expect(permissionModeFor({get:()=>({mode:()=> 'full-access'})} as any,'assistant')).toBe('full-access')
 expect(permissionModeFor({get:()=>({mode:()=> 'invalid'})} as any,'assistant')).toBe('auto-review')
})

it('detects direct cluster CLIs while leaving harmless mentions alone',()=>{
 for(const command of ['ssh p9c0 uptime','sudo ssh p9c0 uptime','scp a p9c0:/tmp/x','ipmitool chassis power status','echo $(ssh p9c0 uptime)'])
  expect(usesClusterCli(command),command).toBe(true)
 for(const command of ['echo ssh','grep -r ssh /tmp/log','cat /etc/hosts','printf "scp\n"'])
  expect(usesClusterCli(command),command).toBe(false)
})

it('soft-nudges the first local bash ssh/scp/ipmitool when cluster MCP is enabled, then falls back through the permission matrix',()=>{
 const state={bashNudgeShown:false}
 const store=lifecycleStore({})
 const first=capabilityToolDecision({name:'bash',arguments:{command:'ssh p9c0 df -h'}},plan(),state,'/tmp/ws',store as any)
 expect(first).toMatchObject({kind:'deny',reason:expect.stringContaining('fallbackReason')})
 expect(state.bashNudgeShown).toBe(true)
 // The hint is one-shot: the next attempt reaches the normal command matrix (read-only diagnostic allowed).
 expect(capabilityToolDecision({name:'bash',arguments:{command:'ssh p9c0 df -h'}},plan(),state,'/tmp/ws',store as any)).toBeUndefined()
 // A fallbackReason skips the nudge and goes straight to the matrix; a write requires confirmation.
 const fallback=capabilityToolDecision({name:'bash',arguments:{command:'ssh p9c0 systemctl restart nginx',fallbackReason:'MCP 未封装该命令'}},plan(),{bashNudgeShown:false},'/tmp/ws',store as any)
 expect(fallback).toMatchObject({kind:'ask'})
 // Without cluster MCP there is no nudge and no forced MCP detour.
 expect(capabilityToolDecision({name:'bash',arguments:{command:'ssh p9c0 df -h'}},plan({clusterMcpEnabled:false}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 // Deterministic domains never expose local bash, and the guard denies workspace escape/read-only writes.
 const writePlan=plan({mode:'read-only'})
 expect(capabilityToolDecision({name:'write',arguments:{file_path:'/etc/passwd'}},writePlan,{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'write',arguments:{file_path:'outputs/report.md'}},writePlan,{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'write',arguments:{file_path:'outputs/report.md'}},plan({mode:'auto-review'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision({name:'read',arguments:{file_path:'../secret'}},plan(),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'read',arguments:{file_path:'outputs/a.md'}},plan(),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
})

it('routes shared_base batch commands and non-shared MCP write tools through the same permission matrix',()=>{
 const run=mcpTool('run','configuration',{sharedBase:true,readOnlyHint:false,destructiveHint:false})
 const ping=mcpTool('ping','configuration',{sharedBase:true,readOnlyHint:true})
 const copy=mcpTool('copy','configuration',{sharedBase:true,readOnlyHint:false})
 const genericWrite=mcpTool('vendor_change','general',{publicName:'mcp__vendor__change',connectionId:'c2',adapterProfile:'generic',readOnlyHint:null,destructiveHint:null})
 const genericRead=mcpTool('vendor_read','general',{publicName:'mcp__vendor__read',connectionId:'c2',adapterProfile:'generic',readOnlyHint:true})
 const mcpTools=[run,ping,copy,genericWrite,genericRead]
 const store=lifecycleStore({p9c0:'in_service',newbox:'pending_debug'})
 const exec=(name:string,args:unknown)=>({name,arguments:args})
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'df -h'}),plan({mcpTools}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 const restart=capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'systemctl restart nginx'}),plan({mcpTools}),{bashNudgeShown:false},'/tmp/ws',store as any)
 expect(restart).toMatchObject({kind:'ask'})
 expect(JSON.stringify(restart)).toContain('systemctl restart nginx')
 expect(JSON.stringify(restart)).toContain('p9c0')
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'systemctl restart nginx'}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'rm -rf /tmp/x'}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'ask'})
 // in-service production reboot stays gated even in full-access; a pending_debug new box is allowed.
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'reboot'}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'ask'})
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'newbox',command:'reboot'}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'df -h'}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp__cluster__run',{nodes:'p9c0',command:'systemctl restart nginx'}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision(exec('mcp__cluster__ping',{}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp__cluster__copy',{nodes:'p9c0',src:'a',dst:'b'}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision(exec('mcp__cluster__copy',{nodes:'p9c0',src:'a',dst:'b'}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp__vendor__read',{}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp__vendor__change',{}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision(exec('mcp__vendor__change',{}),plan({mcpTools,mode:'auto-review'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'ask'})
 expect(capabilityToolDecision(exec('mcp__vendor__change',{}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec('mcp_load_tools',{tools:['mcp__cluster__run']}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
})

it('loads shared_base and domain-tagged tools from the real 047 catalog for a task capability plan',()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-v2-workers-')))
 const db=new Ops.OpsDatabase(join(dir,'ops.db'),true)
 try{
  const tasks=new Ops.TaskControl(db)
  const taskId=tasks.createTask('assistant','discovery task','discovery')
  db.writeTx((d:any)=>{
   const insertConnection=d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at,adapter_profile) VALUES(?,?,?,?,?,?,?,?,?,?)")
   insertConnection.run('c1','cluster','stdio','{}','healthy',1,1,1,1,'cluskit2')
   insertConnection.run('c2','vendor','stdio','{}','healthy',1,1,1,1,'generic')
   const insertTool=d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error,domain_tag,shared_base,shared_base_source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
   const tool=(cid:string,name:string,digest:string,read:number|null,write:number|null,tag:string,shared:number,adapterMode='confirmed')=>insertTool.run(cid,name,'', '{}',read,write,digest,1,adapterMode,1,digest,null,tag,shared,'builtin')
   tool('c1','run','d-run',0,0,'configuration',1,'confirmed')
   tool('c1','ping','d-ping',1,0,'configuration',0,'read_only')
   tool('c1','config_apply','d-config',0,0,'configuration',0)
   tool('c1','bench_run','d-bench',0,0,'benchmark',0)
   tool('c1','discover','d-discover',1,0,'discovery',0,'read_only')
   tool('c1','setssh','d-setssh',0,0,'configuration',1)
   tool('c2','run','d-vendor-run',0,0,'configuration',0)
   tool('c2','prom_query','d-prom',1,0,'general',0,'read_only')
  })
  const ctx={get:()=>undefined}
  type PlanBusiness=NonNullable<Parameters<typeof workerCapabilityPlan>[2]['business']>
  const claim=(task:string,business?:PlanBusiness)=>({taskId:task,sourceSessionId:'assistant',...business?{business}:{}})
  const discovery=workerCapabilityPlan(db as any,ctx as any,claim(taskId))
  expect(discovery.domain).toBe('discovery')
  expect(discovery.mcpTools.map(tool=>tool.toolName).sort()).toEqual(['discover','ping','run'])
  expect(discovery.clusterMcpEnabled).toBe(true)
  expect(discovery.mode).toBe('auto-review')
  const general=workerCapabilityPlan(db as any,ctx as any,claim(taskId))
  expect(general.domain).toBe('discovery')
  const generalTask=tasks.createTask('assistant','general task','general')
  const full=workerCapabilityPlan(db as any,ctx as any,claim(generalTask))
  expect(full.domain).toBe('general')
  expect(full.mcpTools.map(tool=>tool.toolName).sort()).toEqual(['bench_run','config_apply','discover','ping','prom_query','run','run','setssh'])
  const configTask=tasks.createTask('assistant','config task','general')
  const config=workerCapabilityPlan(db as any,ctx as any,claim(configTask,{domain:'configuration',intent:'prepare',workMode:'draft'}))
  expect(config.domain).toBe('configuration')
  expect(config.mcpTools.map(tool=>tool.publicName).sort()).toEqual(['mcp__cluster__config_apply','mcp__cluster__ping','mcp__cluster__run','mcp__vendor__run'])
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

it('treats bench_run help_args as read-only and avoids classifying bench_run as irreversible destructive',()=>{
 const bench=mcpTool('bench_run','benchmark',{readOnlyHint:false,destructiveHint:true})
 const mcpTools=[bench]
 const store=lifecycleStore({p2c0:'pending_debug',p2c2:'pending_debug'})
 const exec=(args:unknown)=>({name:'mcp__cluster__bench_run',arguments:args})
 expect(isReadOnlyBenchRunCall('bench_run',{benchmark:'stream',help_args:true})).toBe(true)
 expect(isReadOnlyBenchRunCall('mcp__cluster__bench_run',{arguments:{help_args:true}})).toBe(true)
 expect(isReadOnlyBenchRunCall('bench_run',{benchmark:'stream',nodes:'p2c0,p2c2'})).toBe(false)
 expect(capabilityToolDecision(exec({benchmark:'stream',help_args:true}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec({benchmark:'stream',help_args:true}),plan({mcpTools,mode:'auto-review'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec({benchmark:'stream',device:'dcu',nodes:'p2c0,p2c2'}),plan({mcpTools,mode:'full-access'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toBeUndefined()
 expect(capabilityToolDecision(exec({benchmark:'stream',device:'dcu',nodes:'p2c0,p2c2'}),plan({mcpTools,mode:'auto-review'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'ask'})
 expect(capabilityToolDecision(exec({benchmark:'stream',device:'dcu',nodes:'p2c0,p2c2'}),plan({mcpTools,mode:'read-only'}),{bashNudgeShown:false},'/tmp/ws',store as any)).toMatchObject({kind:'deny'})
})

it('recognizes affirmative vs negative/deferred answers from assistant_worker_question',()=>{
 expect(isAffirmativeQuestionAnswer('同意执行：批准 bench_run 在 p2c0、p2c2 上跑 1 轮 dcu stream（device=dcu）')).toBe(true)
 expect(isAffirmativeQuestionAnswer('先不跑：取消本次测试')).toBe(false)
 expect(isAffirmativeQuestionAnswer('改由我另行授权后再跑')).toBe(false)
})

it('allows read and grep inside extraReadRoots (spill dir) while blocking write/edit/glob and outside paths',()=>{
 const store=lifecycleStore({})
 const cwd='/tmp/ws',spill='/tmp/dsh-spill-test/session-abc123'
 const rwPlan=plan({mode:'auto-review'})
 const state={bashNudgeShown:false}
 expect(capabilityToolDecision({name:'read',arguments:{file_path:`${spill}/result.txt`}},rwPlan,state,cwd,store as any,[spill])).toBeUndefined()
 expect(capabilityToolDecision({name:'grep',arguments:{path:`${spill}/result.txt`,pattern:'p2c0'}},rwPlan,state,cwd,store as any,[spill])).toBeUndefined()
 expect(capabilityToolDecision({name:'write',arguments:{file_path:`${spill}/result.txt`}},rwPlan,state,cwd,store as any,[spill])).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'edit',arguments:{file_path:`${spill}/result.txt`}},rwPlan,state,cwd,store as any,[spill])).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'glob',arguments:{path:spill,pattern:'*.txt'}},rwPlan,state,cwd,store as any,[spill])).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'read',arguments:{file_path:'/etc/passwd'}},rwPlan,state,cwd,store as any,[spill])).toMatchObject({kind:'deny'})
 expect(capabilityToolDecision({name:'read',arguments:{file_path:`${spill}/result.txt`}},rwPlan,state,cwd,store as any,[])).toMatchObject({kind:'deny'})
})
