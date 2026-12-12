import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {OpsDatabase} from './db.ts'
import {fail,plainAncestors,stat} from './archive-files.ts'

const materialHash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
function materialPathParts(value:unknown):string[]{
 if(typeof value!=='string'||!value||value.startsWith('/')||/[\\\x00-\x1f\x7f]/u.test(value))return fail('native material archive path invalid')
 const parts=value.split('/')
 if(parts.some(part=>!part||part==='.'||part==='..'))fail('native material archive path invalid')
 return parts
}
/** An admitted native file must close over its exact controlled workspace path,
 * not another same-named file or an arbitrary Session cwd outside this archive. */
export function validateNativeMaterialClosure(candidate:OpsDatabase,stage:string){
 if(candidate.schemaVersion()<17)return
 const batchRows=candidate.readTx(d=>d.prepare('SELECT * FROM rsi_material_batches').all())
 const appliedIds=new Set<string>()
 const batches=batchRows.map(row=>{
  const parsed:unknown=JSON.parse(String(row.material_ids_json))
  if(!Array.isArray(parsed)||parsed.length>4||parsed.some(id=>typeof id!=='string'||!id)||new Set(parsed).size!==parsed.length||row.state==='applied'&&!parsed.length)fail('native material batch archive invalid')
  const ids=parsed as string[]
  if(row.state==='applied')for(const id of ids)appliedIds.add(id)
  return {row,ids}
 })
 const materials=candidate.readTx(d=>d.prepare('SELECT s.*,m.session_id,m.rel_path,m.mime_type,m.size_bytes,m.sha256 FROM rsi_material_sources s JOIN materials m ON m.material_id=s.material_id').all())
 const byId=new Map(materials.map(row=>[String(row.material_id),row]))
 for(const row of materials){
  if(materialHash(String(row.source_json))!==row.source_digest)fail('native material source digest mismatch')
  const source=JSON.parse(String(row.source_json)) as Record<string,unknown>
  if(!source||source.kind!=='native-file-upload'||source.sha256!==row.sha256||source.attachmentId!=='sha256:'+row.sha256||source.mimeType!==row.mime_type||typeof source.name!=='string'||typeof source.receiptId!=='string')fail('native material source archive invalid')
  const root=materialPathParts(source.workspaceRelRoot).join('/'),relative=materialPathParts(row.rel_path)
  if(!(root==='workspace'||root.startsWith('workspace/')||root==='cluskit/workspaces'||root.startsWith('cluskit/workspaces/'))||relative.length<2||relative[0]!=='materials')fail('native material workspace not archived')
  const requests=candidate.readTx(d=>d.prepare("SELECT state FROM rsi_workspace_requests WHERE action='material' AND object_id=?").all(row.material_id!))
  if(!requests.length)fail('native material import request missing')
  const path=[root,...relative].join('/');plainAncestors(stage,path)
  const file=join(stage,path),info=stat(file)
  if(!info){
   // DB preparation precedes immutable file publication. Restoring this exact
   // unresolved boundary is allowed; it never becomes an applied admission.
   if(requests.some(r=>r.state==='applied')||appliedIds.has(String(row.material_id)))fail('native material snapshot missing')
   continue
  }
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
   const before=fstatSync(fd)
   if(!before.isFile()||before.nlink!==1||before.size!==row.size_bytes||before.size<1||before.size>10*1024*1024)fail('native material snapshot size mismatch')
   const bytes=readFileSync(fd),after=fstatSync(fd),named=lstatSync(file)
   if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||after.dev!==named.dev||after.ino!==named.ino||!named.isFile()||bytes.length!==row.size_bytes||materialHash(bytes)!==row.sha256)fail('native material snapshot digest mismatch')
  }finally{closeSync(fd)}
 }
 for(const {row,ids} of batches)for(const id of ids){
  const material=byId.get(id)
  if(!material||material.session_id!==row.session_id)fail('native material batch source missing')
  if(row.state==='applied'&&!candidate.readTx(d=>d.prepare("SELECT 1 FROM rsi_workspace_requests WHERE action='material' AND object_id=? AND generation=? AND state='applied'").get(id,row.generation!)))fail('native material batch import unsettled')
 }
}
