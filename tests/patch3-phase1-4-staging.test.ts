import {describe,expect,it,vi} from 'vitest'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {stageLocalFile,computeLocalFileSha256,type SftpStageAdapter,type StageProgressFrame} from '../packages/plugin-ops-mcp/src/staging.ts'
import {UiChangeBus} from '../packages/plugin-ops-ui/src/ui-change-bus.ts'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {activityModuleRowLabels} from '../packages/plugin-ops-ui/client/assistant-trajectory-filters.tsx'

function mockSshConfig(){
 return {
  transport:'ssh_stdio' as const,
  target:{host:'10.0.0.1',port:22,username:'ops',auth:'password' as const,hostKeyCheck:false as const},
  command:'mcp-server',
  args:[],
 }
}

function makeAdapter(overrides:Partial<SftpStageAdapter>={}):SftpStageAdapter&{calls:string[]}{
 const calls:string[]=[]
 return {
  calls,
  checkExistingSha256:vi.fn(async()=>{calls.push('check');return null}),
  freeBytes:vi.fn(async()=>{calls.push('df');return 100*1024*1024}),
  mkdirP:vi.fn(async()=>{calls.push('mkdirP')}),
  uploadFile:vi.fn(async(_local,partPath,size,_sig,onBytes)=>{calls.push(`upload:${partPath}`);onBytes(Math.floor(size/2));onBytes(size)}),
  sha256Remote:vi.fn(async()=>{calls.push('sha256Remote');return null}),
  rename:vi.fn(async(from,to)=>{calls.push(`rename:${from}->${to}`)}),
  unlink:vi.fn(async(p)=>{calls.push(`unlink:${p}`)}),
  close:vi.fn(async()=>{calls.push('close')}),
  ...overrides,
 }
}

describe('Patch 3 Phase 1.4: SFTP staging, ephemeral progress & milestones',()=>{
 it('performs df >= 2x precheck, .part upload, remote sha256 verify, and atomic rename',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-stg-'))
  try{
   const file=join(dir,'bmc-fw.bin')
   await writeFile(file,Buffer.alloc(4096,0xab))
   const {sha256}=await computeLocalFileSha256(file)
   const adapter=makeAdapter({sha256Remote:vi.fn(async()=>sha256)})
   const frames:StageProgressFrame[]=[]
   const res=await stageLocalFile({
    config:mockSshConfig(),
    localFilePath:file,
    meta:{stageId:'stg-1',connectionId:'conn-1',filename:'bmc-fw.bin'},
    onProgress:f=>frames.push(f),
    adapterOverride:adapter,
   })
   expect(res.ok).toBe(true)
   expect(res.status).toBe('ready')
   expect(res.dedupHit).toBe(false)
   expect(res.remotePath).toBe(`/var/tmp/cluskit-staging/${sha256}/bmc-fw.bin`)
   expect(adapter.calls.some(c=>c.startsWith('upload:')&&c.endsWith('.part'))).toBe(true)
   expect(adapter.calls.some(c=>c.startsWith('rename:')&&c.includes('.part->'))).toBe(true)
   expect(frames.some(f=>f.step==='ready')).toBe(true)
  }finally{await rm(dir,{recursive:true,force:true})}
 })

 it('hits instant dedup when remote already has identical sha256',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-stg-dup-'))
  try{
   const file=join(dir,'fw.bin')
   await writeFile(file,'hello-firmware')
   const {sha256}=await computeLocalFileSha256(file)
   const adapter=makeAdapter({checkExistingSha256:vi.fn(async()=>sha256)})
   const res=await stageLocalFile({
    config:mockSshConfig(),
    localFilePath:file,
    meta:{stageId:'stg-dup',connectionId:'conn-1',filename:'fw.bin'},
    adapterOverride:adapter,
   })
   expect(res.ok).toBe(true)
   expect(res.status).toBe('dedup_hit')
   expect(res.dedupHit).toBe(true)
   expect(adapter.uploadFile).not.toHaveBeenCalled()
  }finally{await rm(dir,{recursive:true,force:true})}
 })

 it('rejects when freeBytes < 2 * sizeBytes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-stg-sp-'))
  try{
   const file=join(dir,'big.bin')
   await writeFile(file,Buffer.alloc(1024,1))
   const adapter=makeAdapter({freeBytes:vi.fn(async()=>2000)}) // < 2048
   const res=await stageLocalFile({
    config:mockSshConfig(),
    localFilePath:file,
    meta:{stageId:'stg-sp',connectionId:'conn-1',filename:'big.bin'},
    adapterOverride:adapter,
   })
   expect(res.ok).toBe(false)
   expect(res.errorCode).toBe('sftp_space_insufficient')
   expect(res.freeBytesBefore).toBe(2000)
   expect(res.requiredBytes).toBe(2048)
   expect(adapter.uploadFile).not.toHaveBeenCalled()
  }finally{await rm(dir,{recursive:true,force:true})}
 })

 it('unlinks .part on remote checksum mismatch or abort',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-stg-bad-'))
  try{
   const file=join(dir,'fw.bin')
   await writeFile(file,'payload')
   const adapter=makeAdapter({sha256Remote:vi.fn(async()=>'0'.repeat(64))})
   const res=await stageLocalFile({
    config:mockSshConfig(),
    localFilePath:file,
    meta:{stageId:'stg-bad',connectionId:'conn-1',filename:'fw.bin'},
    adapterOverride:adapter,
   })
   expect(res.ok).toBe(false)
   expect(res.errorCode).toBe('sftp_checksum_mismatch')
   expect(adapter.unlink).toHaveBeenCalledTimes(1)
   expect(adapter.rename).not.toHaveBeenCalled()

   const ac=new AbortController()
   const adapter2=makeAdapter({
    uploadFile:vi.fn(async()=>{ac.abort(new Error('user_cancel'));throw new Error('aborted')}),
   })
   const cancelled=await stageLocalFile({
    config:mockSshConfig(),
    localFilePath:file,
    meta:{stageId:'stg-cxl',connectionId:'conn-1',filename:'fw.bin'},
    signal:ac.signal,
    adapterOverride:adapter2,
   })
   expect(cancelled.status).toBe('cancelled')
   expect(adapter2.unlink).toHaveBeenCalledTimes(1)
  }finally{await rm(dir,{recursive:true,force:true})}
 })

 it('guides HTTP/SSE MCPs cleanly when companion upload is unconfigured',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-stg-http-'))
  try{
   const file=join(dir,'fw.bin')
   await writeFile(file,'payload')
   const res=await stageLocalFile({
    config:{transport:'streamable_http',url:'https://mcp.example.com/rpc'},
    localFilePath:file,
    meta:{stageId:'stg-http',connectionId:'conn-http',filename:'fw.bin'},
   })
   expect(res.ok).toBe(false)
   expect(res.errorCode).toBe('mcp_staging_unsupported')
  }finally{await rm(dir,{recursive:true,force:true})}
 })

 it('streams 200ms progress frames only in memory on UiChangeBus without DB writes & uses <=4-char milestone badges',()=>{
  const bus=new UiChangeBus()
  const received:number[]=[]
  const unsub=bus.subscribeProgress(f=>received.push(f.percent))
  bus.emitProgress({key:'stg-1',taskId:'T-1',stageId:'stg-1',step:'uploading',transferredBytes:50,totalBytes:100,percent:50,speedBps:100,etaSec:1,at:Date.now()})
  unsub()
  expect(received).toEqual([50])
  expect(bus.getProgress('stg-1')?.percent).toBe(50)
  expect(bus.seq()).toBe(0) // ephemeral progress does NOT bump durable uiChangeSeq

  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   expect(db.prepare('SELECT COUNT(*) AS n FROM assistant_file_milestones').get()).toEqual({n:0})
  }finally{db.close()}

  expect(activityModuleRowLabels.file).toBe('文件')
  expect(activityModuleRowLabels.parse).toBe('解析')
  expect(activityModuleRowLabels.stage).toBe('投递')
  expect(activityModuleRowLabels.file.length).toBeLessThanOrEqual(4)
  expect(activityModuleRowLabels.parse.length).toBeLessThanOrEqual(4)
  expect(activityModuleRowLabels.stage.length).toBeLessThanOrEqual(4)
 })
})
