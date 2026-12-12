import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {writeFile,chmod} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'

export const offlineProvider='deepseek-official'
export const routerModel='fixture-router'
export const workerModel='fixture-worker'
export const fixtureCredential={CLUSKIT_M9_LOOPBACK_PROOF:'local-test-placeholder-only'} as const
export interface FixtureReceipt {model:string;phase:'enter'|'complete'|'interrupted'}
export interface FixturePost {model:string;bytes:number;sha256:string;output:number;tools:string[];privateSection:boolean;ordinary:boolean}
/** The constrained test peer implements only Messages on 127.0.0.1. The
 * launched app uses its real pinned native HTTP adapter and wire guard. */
export async function prepareOfflineAdapter(home:string,{workerName=workerModel,routerProposal}:{workerName?:string;routerProposal?:(messages:unknown,model:string)=>object}={}){
 const receipts:FixtureReceipt[]=[],posts:FixturePost[]=[]
 let letFirstFinish!:()=>void,firstFinished=false
 const firstGate=new Promise<void>(r=>{letFirstFinish=r})
 const server=createServer(async(req,res)=>{
  try{
   if(req.url!=='/v1/messages'||req.method!=='POST'||req.headers['x-api-key']!==fixtureCredential.CLUSKIT_M9_LOOPBACK_PROOF){
    res.writeHead(404).end();return
   }
   const chunks:Buffer[]=[]
   let length=0
   for await(const chunk of req){
    const b=Buffer.from(chunk)
    length+=b.length
    if(length>512*1024){res.writeHead(413).end();return}
    chunks.push(b)
   }
   const bytes=Buffer.concat(chunks),body=JSON.parse(bytes.toString('utf8')) as {model:string;max_tokens:number;tools?:{name:string}[];messages:unknown}
   if(![routerModel,workerModel].includes(body.model))throw Error('unexpected test model')
   const payload=JSON.stringify(body.messages)
   const title=payload.includes('Generate the session title from this JSON array of human messages:')
   const ordinary=payload.includes('M9 普通会话工具隔离检查')
   const isFirst=!title&&!ordinary&&body.model===routerModel
   if(!title)posts.push({model:body.model,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),output:body.max_tokens,
    tools:(body.tools??[]).map(t=>t.name),ordinary,privateSection:/经授权的运维上下文|内部Router批次索引/u.test(payload)})
   if(!title&&!ordinary)receipts.push({model:body.model,phase:'enter'})
   let complete=false
   res.on('close',()=>{if(!title&&!ordinary&&!complete)receipts.push({model:body.model,phase:'interrupted'})})
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
   const send=(type:string,row:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...row})+'\n\n')
   const prefix=title?'隔离 M9 标题':ordinary?'M9 普通会话回执':isFirst?'M9 本地首轮进行中':'M9 本地下回合'
   send('message_start',{message:{id:'msg_m9_loopback_'+posts.length,type:'message',role:'assistant',model:body.model,
    content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:35,output_tokens:0}}})
   if(routerProposal&&body.tools?.some(t=>t.name==='assistant_router_propose')){
    const args=routerProposal(body.messages,body.model)
    send('content_block_start',{index:0,content_block:{type:'tool_use',id:'policy-proposal-'+posts.length,name:'assistant_router_propose',input:{}}})
    if(isFirst)await firstGate
    if(res.destroyed)return
    send('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(args)}})
    send('content_block_stop',{index:0})
    send('message_delta',{delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:68}})
    send('message_stop',{})
    complete=true;receipts.push({model:body.model,phase:'complete'});res.end();return
   }
   send('content_block_start',{index:0,content_block:{type:'text',text:''}})
   send('content_block_delta',{index:0,delta:{type:'text_delta',text:prefix}})
   if(isFirst)await firstGate
   if(res.destroyed)return
   send('content_block_delta',{index:0,delta:{type:'text_delta',text:title?'':' · 回执完整'}})
   send('content_block_stop',{index:0})
   send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:18}})
   send('message_stop',{})
   complete=true
   if(!title&&!ordinary)receipts.push({model:body.model,phase:'complete'})
   res.end()
  }catch(e){res.destroy(e instanceof Error?e:Error('loopback fixture failure'))}
 })
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
 const close=async()=>{
  if(!firstFinished){firstFinished=true;letFirstFinish()}
  const done=new Promise<void>(r=>server.close(()=>r()));server.closeAllConnections();await done
 }
 try{
  const a=server.address();if(!a||typeof a==='string')throw Error('could not establish test loopback')
  const maxTokens=routerProposal?4096:128
  const patch=join(home,'profiles','cluskit-web','cordis.patch.yml')
  await writeFile(patch,JSON.stringify([{id:'llm-deepseek',config:{
    baseURL:'http://127.0.0.1:'+a.port,
    apiKeyEnv:Object.keys(fixtureCredential)[0],maxTokens,thinking:'disabled',
    models:[routerModel,workerModel].map(id=>({id,name:id===workerModel?workerName:id,contextWindow:131072,maxTokens})),
  }}]),{flag:'wx',mode:0o600})
  return {receipts:()=>[...receipts],posts:()=>[...posts],release:()=>{if(!firstFinished){firstFinished=true;letFirstFinish()}},close}
 }catch(e){await close();throw e}
}
export async function fixtureModelPolicy(home:string){
 const file=join(home,'cluskit','ops.db')
 await chmod(file,0o600)
 const db=new OpsDatabase(file,false)
 try{
  db.writeTx(d=>{
   const current=d.prepare('SELECT policy_id FROM model_routing_policies WHERE is_active_assistant=1').all()
   if(current.length!==1)throw Error('M9 test needs the unique assistant policy initialized by the real UI')
   const route=offlineProvider+'/'+routerModel,worker=offlineProvider+'/'+workerModel
   if(d.prepare("UPDATE model_routing_policies SET mode='staged_routing',router_model_ref=?,worker_model_ref=?,eval_model_ref=NULL,updated_at=? WHERE is_active_assistant=1").run(route,worker,Date.now()).changes!==1)
    throw Error('one isolated policy must be installed')
  })
 }finally{db.close()}
}
export function physicalPostReceipts(home:string){
 const db=new DatabaseSync(join(home,'cluskit','ops.db'),{readOnly:true})
 try{return db.prepare('SELECT body_bytes AS bytes,payload_sha AS sha256,output_tokens AS output FROM rsi_transport_proofs ORDER BY created_at,rowid').all()}finally{db.close()}
}
