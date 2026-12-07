// Test fixture bootstrap only: trusted initial observation and task identity.
// All admissions, calls, polling and result ingestion go through the released host.
import { createRequire } from 'node:module'
import { join } from 'node:path'
const root='/opt/clusclaw/current',home='/var/lib/clusclaw'
const req=createRequire(join(root,'package.json'))
const {openStore,TaskControl}=await import(req.resolve('@clusclaw/plugin-ops-store'))
const {AssetIdentity,Lifecycle,Topology}=await import(req.resolve('@clusclaw/plugin-cluster-ledger'))
const owner=openStore(home,()=>{})
try{
  const db=owner.db
  const sessionId=db.readTx(s=>s.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id)
  if(!sessionId)throw Error('assistant must be created in the browser before seeding')
  const ledger=new AssetIdentity(db),batchId='linux-fixture-discovery'
  ledger.recordBatch({batchId,observations:[{channel:'inband_ssh',sampledAt:Date.now(),address:'192.0.2.71',hostname:'linux-fixture-node',serial:'LINUX-FIXTURE-071',health:'healthy'}]})
  const {previewDigest}=ledger.previewBatch(batchId)
  const admitted=ledger.admitBatch({batchId,previewDigest,requestKey:'linux-approve-asset',reason:'Linux 打包演练：隔离设备夹具'})
  const objectRef=admitted.items[0]?.objectRef
  if(!objectRef||admitted.items[0].status!=='admitted')throw Error('fixture admission')
  const pod=ledger.manualRegister({requestKey:'linux-group',asset:{kind:'pod',displayName:'Linux 发布验收组'},reason:'本地确定性夹具，不连接计算节点'}).objectRef
  const topology=new Topology(db)
  const topologyChange={expectedTopologyRevision:1,changes:[{op:'upsert',category:'membership',type:'physical_parent',parentRef:pod,childRef:objectRef}]}
  topology.commit({...topologyChange,previewDigest:topology.preview(topologyChange).previewDigest})
  const current=()=>db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(pod).revision)
  const lifecycle=new Lifecycle(db)
  for(const [targetState,requestKey] of [['pending_debug','linux-review-group'],['debugging','linux-start-debug']])
    lifecycle.apply({objectRef:pod,targetState,reason:'Linux 真发行包本机验收夹具',requestKey,expectedRevision:current(),expectedGeneration:1,expectedTopologyRevision:2})
  const taskId=new TaskControl(db).createTask(sessionId,'Linux 后台 HPL 对账验收','benchmark')
  console.log(JSON.stringify({sessionId,taskId,pod,objectRef}))
}finally{owner.close()}
