import {randomUUID} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import {DEFAULT_STAGING_ROOT,sanitizeStagingFilename,type SftpStageAdapter,type StageLocalFileResult,type StageProgressFrame} from '@cluskit/plugin-ops-mcp'
import {resolveUiChangeBus} from './ui-change-bus.ts'

export interface ExecuteStageArtifactOptions{
 stagingRoot?:string
 signal?:AbortSignal
 adapterOverride?:SftpStageAdapter
 onProgress?:(frame:StageProgressFrame)=>void
}

export interface ExecuteStageArtifactResult{
 ok:boolean
 stageId:string
 artifactId?:string
 connectionId?:string
 status:'ready'|'dedup_hit'|'failed'|'cancelled'
 remotePath?:string
 stagingRoot?:string
 sha256?:string
 sizeBytes?:number
 dedupHit:boolean
 errorCode?:string
 errorDetail?:string
}

type StagedRow={
 stage_id:string
 artifact_id:string|null
 connection_id:string
 task_id:string|null
 local_path:string|null
 filename:string
 size_bytes:number
 sha256:string
 remote_path:string|null
 staging_root:string
 status:string
}

type AttachmentRow={
 artifact_id:string
 native_attachment_id:string
 session_id:string
 filename:string
 mime_type:string
 size_bytes:number
 sha256:string
}

/**
 * Authoritative host runner that executes a staged file transfer via `opsMcp.stageArtifact(...)`
 * (backed by `stageLocalFile()` in `@cluskit/plugin-ops-mcp`), persists status/milestones, and
 * emits throttled progress frames to the UI change bus.
 */
export async function executeStageArtifact(
 ctx:Context,
 stageId:string,
 opts:ExecuteStageArtifactOptions={},
):Promise<ExecuteStageArtifactResult>{
 const store=ctx.cluskitDb
 const bus=resolveUiChangeBus(ctx)
 const row=store.readTx(d=>d.prepare('SELECT * FROM mcp_staged_artifacts WHERE stage_id=?').get(stageId) as StagedRow|undefined)
 if(!row){
  return {ok:false,stageId,status:'failed',dedupHit:false,errorCode:'stage_not_found',errorDetail:'未找到对应的投递记录。'}
 }

 const stagingRoot=(opts.stagingRoot||row.staging_root||DEFAULT_STAGING_ROOT).replace(/\/+$/,'')||DEFAULT_STAGING_ROOT
 if(!stagingRoot.startsWith('/')||stagingRoot.includes('..')||/[\u0000-\u001f]/.test(stagingRoot)){
  return {ok:false,stageId,status:'failed',dedupHit:false,errorCode:'invalid_staging_root',errorDetail:'远端暂存目录必须是安全的绝对路径。'}
 }

 const attachment=row.artifact_id
  ?store.readTx(d=>d.prepare('SELECT artifact_id,native_attachment_id,session_id,filename,mime_type,size_bytes,sha256 FROM assistant_attachments WHERE artifact_id=?').get(row.artifact_id!) as AttachmentRow|undefined)
  :undefined
 const taskSessionRow=row.task_id
  ?store.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(row.task_id!) as {session_id?:string}|undefined)
  :undefined
 const sessionId=attachment?.session_id??taskSessionRow?.session_id??null

 let localFilePath=row.local_path&&row.local_path.trim()?row.local_path:undefined
 if(!localFilePath&&attachment){
  const attachmentsSvc=ctx.get('attachments') as {fileHostPath?:(ref:{attachmentId:string;name?:string;mimeType?:string;bytes?:number})=>string|undefined}|undefined
  localFilePath=attachmentsSvc?.fileHostPath?.({
   attachmentId:String(attachment.native_attachment_id),
   name:String(attachment.filename),
   mimeType:String(attachment.mime_type),
   bytes:Number(attachment.size_bytes),
  })
 }

 const recordFailure=(errorCode:string,errorDetail:string):ExecuteStageArtifactResult=>{
  const now=Date.now()
  store.writeTx(d=>{
   d.prepare("UPDATE mcp_staged_artifacts SET status='failed',staging_root=?,error_code=?,error_detail=?,updated_at=? WHERE stage_id=?")
    .run(stagingRoot,errorCode,errorDetail,now,stageId)
   if(row.artifact_id){
    d.prepare("UPDATE assistant_attachments SET status='failed' WHERE artifact_id=? AND status='staging'").run(row.artifact_id)
   }
   if(sessionId){
    d.prepare(`INSERT INTO assistant_file_milestones
     (milestone_id,session_id,task_id,artifact_id,stage_id,module,kind,status,summary,metrics_json,created_at)
     VALUES(?,?,?,?,?,'stage','failed','失败',?,?,?)`).run(
     'ms_'+randomUUID(),sessionId,row.task_id,row.artifact_id,stageId,
     `投递失败：${row.filename}（${errorCode}）`,
     JSON.stringify({errorCode,errorDetail,stagingRoot}),now,
    )
   }
  })
  bus.emit({domains:['all'],...(row.task_id?{taskIds:[row.task_id]}:{}),...(sessionId?{sessionIds:[sessionId]}:{})})
  return {
   ok:false,
   stageId,
   ...(row.artifact_id?{artifactId:row.artifact_id}:{}),
   connectionId:row.connection_id,
   status:'failed',
   stagingRoot,
   sha256:row.sha256,
   sizeBytes:Number(row.size_bytes),
   dedupHit:false,
   errorCode,
   errorDetail,
  }
 }

 if(!localFilePath){
  return recordFailure('artifact_host_path_unavailable','无法解析本地文件路径，无法启动远端投递。')
 }

 const opsMcp=ctx.get('opsMcp') as {
  stageArtifact?:(input:{
   connectionId:string
   localFilePath:string
   meta:{stageId:string;artifactId?:string;connectionId:string;filename?:string;stagingRoot?:string;expectedSha256?:string}
   signal?:AbortSignal
   onProgress?:(frame:StageProgressFrame)=>void
   adapterOverride?:SftpStageAdapter
  })=>Promise<StageLocalFileResult>
 }|undefined
 if(!opsMcp?.stageArtifact){
  return recordFailure('mcp_staging_unavailable','MCP 网关未提供 stageArtifact 投递能力。')
 }

 const startAt=Date.now()
 store.writeTx(d=>{
  d.prepare("UPDATE mcp_staged_artifacts SET local_path=COALESCE(local_path,?),staging_root=?,status='staging',error_code=NULL,error_detail=NULL,updated_at=? WHERE stage_id=?")
   .run(localFilePath,stagingRoot,startAt,stageId)
 })

 const safeName=sanitizeStagingFilename(row.filename||localFilePath)
 const expectedSha256=row.sha256&&/^[0-9a-f]{64}$/i.test(row.sha256)?row.sha256:undefined
 let res:StageLocalFileResult
 try{
  res=await opsMcp.stageArtifact({
   connectionId:row.connection_id,
   localFilePath,
   meta:{
    stageId,
    ...(row.artifact_id?{artifactId:row.artifact_id}:{}),
    connectionId:row.connection_id,
    filename:safeName,
    stagingRoot,
    ...(expectedSha256?{expectedSha256}:{}),
   },
   ...(opts.signal?{signal:opts.signal}:{}),
   ...(opts.adapterOverride?{adapterOverride:opts.adapterOverride}:{}),
   onProgress:(frame)=>{
    bus.emitProgress({
     key:stageId,
     ...(row.task_id?{taskId:row.task_id}:{}),
     ...(row.artifact_id?{artifactId:row.artifact_id}:{}),
     stageId,
     step:frame.step,
     transferredBytes:frame.transferredBytes,
     totalBytes:frame.totalBytes,
     percent:frame.percent,
     speedBps:frame.speedBps,
     etaSec:frame.etaSec,
     at:frame.at,
    })
    opts.onProgress?.(frame)
   },
  })
 }catch(err){
  const code=(err as {code?:string})?.code||'sftp_stage_failed'
  const detail=err instanceof Error?err.message:String(err)
  return recordFailure(code,detail)
 }

 const doneAt=Date.now()
 const statusLabel=res.status==='ready'?'成功':res.status==='dedup_hit'?'秒传命中':res.status==='cancelled'?'已取消':'失败'
 store.writeTx(d=>{
  d.prepare(`UPDATE mcp_staged_artifacts
   SET status=?,remote_path=COALESCE(?,remote_path),staging_root=?,sha256=COALESCE(NULLIF(?,''),sha256),size_bytes=?,error_code=?,error_detail=?,updated_at=?
   WHERE stage_id=?`).run(
   res.status,
   res.remotePath??null,
   res.stagingRoot||stagingRoot,
   res.sha256,
   res.sizeBytes>0?res.sizeBytes:Number(row.size_bytes),
   res.errorCode??null,
   res.errorDetail??null,
   doneAt,
   stageId,
  )
  if(row.artifact_id){
   const nextAttStatus=res.status==='ready'||res.status==='dedup_hit'?'staged':res.status==='cancelled'?'registered':'failed'
   d.prepare('UPDATE assistant_attachments SET status=? WHERE artifact_id=?').run(nextAttStatus,row.artifact_id)
  }
  if(sessionId){
   d.prepare(`INSERT INTO assistant_file_milestones
    (milestone_id,session_id,task_id,artifact_id,stage_id,module,kind,status,summary,metrics_json,created_at)
    VALUES(?,?,?,?,?,'stage',?,?,?,?,?)`).run(
    'ms_'+randomUUID(),sessionId,row.task_id,row.artifact_id,stageId,
    res.status==='dedup_hit'?'dedup_hit':res.status==='ready'?'staged':res.status,
    statusLabel,
    `投递${statusLabel}：${safeName}${res.remotePath?` → ${res.remotePath}`:''}`,
    JSON.stringify({sha256:res.sha256,sizeBytes:res.sizeBytes,dedupHit:res.dedupHit,durationMs:res.durationMs,errorCode:res.errorCode??null}),
    doneAt,
   )
  }
 })
 bus.emit({domains:['all'],...(row.task_id?{taskIds:[row.task_id]}:{}),...(sessionId?{sessionIds:[sessionId]}:{})})
 return {
  ok:res.ok,
  stageId,
  ...(row.artifact_id?{artifactId:row.artifact_id}:{}),
  connectionId:row.connection_id,
  status:res.status,
  ...(res.remotePath?{remotePath:res.remotePath}:{}),
  stagingRoot:res.stagingRoot||stagingRoot,
  sha256:res.sha256,
  sizeBytes:res.sizeBytes,
  dedupHit:res.dedupHit,
  ...(res.errorCode?{errorCode:res.errorCode}:{}),
  ...(res.errorDetail?{errorDetail:res.errorDetail}:{}),
 }
}
