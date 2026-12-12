/** Explicit metadata-only 205 inspection for the P3 adapter contract. Never
 * accepts an arbitrary remote command, MCP tool name, model or job request. */
import {readFileSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'

const args=process.argv.slice(2)
if(args.includes('--help')){
 console.log('Use --read-only --out <evidence.json>. Reads /opt/cluskit/bin/clusmcp version, catalog and fixed action schemas on 205. No jobs, models, installation or device writes.')
 process.exit(0)
}
const out=args[2]
if(args.length!==3||args[0]!=='--read-only'||args[1]!=='--out'||!out||out.startsWith('--')){console.error('usage: node scripts/assistant-action-catalog.mjs --read-only --out <evidence.json>');process.exit(2)}
const privateRoot=join(homedir(),'.codex/private-infra/x40')
readFileSync(join(privateRoot,'connection.md'),'utf8')
const password=readFileSync(join(privateRoot,'root-password'),'utf8').trim()
if(!password)throw Error('private authentication unavailable')
const scrub=value=>String(value).split(password).join('[REDACTED]')
const hash=raw=>createHash('sha256').update(raw).digest('hex')
const schemas=['bench_run','task_status','task_cancel','task_artifacts','task_stream','task_list','runc_exec']
const evidence={version:1,at:new Date().toISOString(),node:process.version,
 scope:'205 formal /opt/cluskit metadata only; no jobs, models, installation, load or device writes',
 metadataOnly:true,calledTools:[],requestedSchemas:schemas,status:'running'}
let client
try{
 const cli=execFileSync(join(privateRoot,'ssh205'),['/opt/cluskit/bin/clusmcp --version'],{
  encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000,
 }).trim()
 const version=/^clusmcp\s+(\S+)/u.exec(cli)?.[1]
 if(!version)throw Error('unrecognized installed CLI version')
 evidence.installedVersion=version;evidence.cli=cli
 const {openClient}=await import('../packages/plugin-ops-mcp/dist/transport.js')
 const endpoint=host=>({host,port:22,username:'root',auth:'password',hostKeyCheck:false})
 client=await openClient({transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',args:[],
  target:endpoint('10.2.209.205'),jump:endpoint('10.2.209.202')},
  {targetPassword:password,jumpPassword:password},AbortSignal.timeout(45000),()=>{})
 const tools=[],seen=new Set();let cursor
 do{
  const page=await client.request({method:'tools/list',params:cursor?{cursor}:{}},{signal:AbortSignal.timeout(12000),timeout:12000})
  tools.push(...page.tools)
  if(tools.length>4096)throw Error('catalog size ceiling exceeded')
  cursor=page.nextCursor
  if(cursor){if(seen.has(cursor)||seen.size>=256)throw Error('invalid catalog pagination');seen.add(cursor)}
 }while(cursor)
 evidence.catalog=tools.map(tool=>({name:tool.name,description:tool.description??'',inputSchema:tool.inputSchema,
  outputSchema:tool.outputSchema??null,annotations:tool.annotations??null}))
 for(const toolName of ['clus_domains','clus_tool_schema']){
  const tool=tools.find(x=>x.name===toolName)
  if(!tool||tool.annotations?.readOnlyHint!==true||tool.annotations?.destructiveHint===true)throw Error('known metadata tool contract unavailable: '+toolName)
  // These fixed Cluskit metadata semantics are independently known; annotations
  // alone are not a production ActionBinding or permission for another tool.
  const parameters=toolName==='clus_domains'?{}:{names:schemas}
  const record={name:toolName,parameters,status:'sending'};evidence.calledTools.push(record)
  const result=await client.request({method:'tools/call',params:{name:toolName,arguments:parameters}},{signal:AbortSignal.timeout(12000),timeout:12000})
  const raw=JSON.stringify(result)
  if(Buffer.byteLength(raw)>2*1024*1024)throw Error('metadata response ceiling exceeded')
  Object.assign(record,{status:result.isError===true?'tool_error':'received',bytes:Buffer.byteLength(raw),sha256:hash(raw),response:result})
  if(result.isError===true)throw Error('metadata call returned an error: '+toolName)
  if(result._meta?.['io.modelcontextprotocol/serverInfo']?.version!==version)throw Error('metadata response version mismatch')
  record.status='passed'
 }
 evidence.status='passed'
}catch(error){evidence.status='failed';evidence.error=scrub(error instanceof Error?error.message:'metadata inspection failed')}
finally{
 try{await client?.close();evidence.clientClosed=true}catch{evidence.clientClosed=false;evidence.status='failed';evidence.error='metadata connection cleanup failed'}
 evidence.finishedAt=new Date().toISOString()
 const raw=JSON.stringify(evidence,null,2)+'\n'
 if(raw.includes(password))throw Error('private value found in evidence; refusing to write')
 writeFileSync(resolve(out),raw,{mode:0o600})
 console.log(JSON.stringify({status:evidence.status,installedVersion:evidence.installedVersion,toolCount:evidence.catalog?.length,
  calledTools:evidence.calledTools.map(x=>x.name),clientClosed:evidence.clientClosed,evidence:resolve(out)}))
 if(evidence.status!=='passed')process.exitCode=1
}
