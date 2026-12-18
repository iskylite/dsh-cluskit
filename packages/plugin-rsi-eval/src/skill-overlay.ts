import {createHash} from 'node:crypto'

export interface McpOfficialSkillRecord {
 skillUri:string // e.g. skill://cluskit-ops/bmc-firmware
 connectionId:string
 title:string
 markdown:string
 digest:string
 syncedAt:number
 readOnly:true
}

export interface LocalSkillOverlayRecord {
 overlayId:string
 extendsRef:string // e.g. mcp:skill://cluskit-ops/bmc-firmware
 upstreamDigest:string
 localMarkdown:string
 updatedAt:number
}

export interface SkillOverlayStatus {
 overlayId:string
 extendsRef:string
 upstreamDigest:string
 currentUpstreamDigest:string
 drifted:boolean
 reason?:string
}

export interface SkillBundleFileEntry {
 path:string
 role:'main'|'reference'|'asset'|'script'|'other'
 sizeBytes:number
}

export interface SkillEnableEligibility {
 eligible:boolean
 reason?:string
 archivedScriptCount:number
}

export function computeSkillDigest(markdown:string):string {
 return createHash('sha256').update(markdown,'utf8').digest('hex')
}

export function normalizeMcpOfficialSkill(input:{
 skillUri:string
 connectionId:string
 title:string
 markdown:string
 syncedAt?:number
}):McpOfficialSkillRecord {
 if(!input.skillUri.startsWith('skill://'))throw new Error('invalid_mcp_skill_uri')
 return {
  skillUri:input.skillUri,
  connectionId:input.connectionId,
  title:input.title.trim()||input.skillUri,
  markdown:input.markdown,
  digest:computeSkillDigest(input.markdown),
  syncedAt:input.syncedAt??Date.now(),
  readOnly:true,
 }
}

export function createLocalSkillOverlay(input:{
 overlayId:string
 official:McpOfficialSkillRecord
 localMarkdown:string
 updatedAt?:number
}):LocalSkillOverlayRecord {
 return {
  overlayId:input.overlayId,
  extendsRef:`mcp:${input.official.skillUri}`,
  upstreamDigest:input.official.digest,
  localMarkdown:input.localMarkdown,
  updatedAt:input.updatedAt??Date.now(),
 }
}

/**
 * 检测本地 RSI Overlay 相对于 MCP 官方 skill:// 原件是否发生上游漂移。
 * 上游更新时不会自动覆写本地 Overlay，而是返回 drifted=true 供人工复核。
 */
export function evaluateSkillOverlayDrift(
 overlay:LocalSkillOverlayRecord,
 currentOfficial:McpOfficialSkillRecord|null,
):SkillOverlayStatus {
 if(!currentOfficial){
  return {
   overlayId:overlay.overlayId,
   extendsRef:overlay.extendsRef,
   upstreamDigest:overlay.upstreamDigest,
   currentUpstreamDigest:'',
   drifted:true,
   reason:'upstream_skill_missing',
  }
 }
 const drifted=overlay.upstreamDigest!==currentOfficial.digest
 return {
  overlayId:overlay.overlayId,
  extendsRef:overlay.extendsRef,
  upstreamDigest:overlay.upstreamDigest,
  currentUpstreamDigest:currentOfficial.digest,
  drifted,
  ...(drifted?{reason:'upstream_digest_changed'}:{}),
 }
}

/**
 * V2 解除多文件 Skill 启用死锁：
 * 只要主文档 SKILL.md 存在且合法，附带 scripts/ 仅作为只读存档保留，不自动执行，
 * 绝不因为包内包含 scripts/ 而阻断启用 SKILL.md。
 */
export function evaluateMultiFileSkillEnablement(files:readonly SkillBundleFileEntry[]):SkillEnableEligibility {
 const mainDoc=files.find(f=>f.role==='main'||f.path==='SKILL.md')
 const archivedScriptCount=files.filter(f=>f.role==='script'||f.path.startsWith('scripts/')).length
 if(!mainDoc){
  return {eligible:false,reason:'missing_main_skill_md',archivedScriptCount}
 }
 if(mainDoc.sizeBytes>48*1024){
  return {eligible:false,reason:'main_skill_md_too_large',archivedScriptCount}
 }
 return {eligible:true,archivedScriptCount}
}

export function skillComparisonIn(tx:Parameters<Parameters<import('@cluskit/plugin-ops-store').OpsStore['readTx']>[0]>[0],evaluate:boolean){
 const official=tx.prepare("SELECT value FROM assistant_settings WHERE key LIKE 'skills:%'").all().flatMap(row=>JSON.parse(String(row.value)) as Parameters<typeof normalizeMcpOfficialSkill>[0][]).map(normalizeMcpOfficialSkill)
 const local=tx.prepare('SELECT skill_id,version,revision,instructions,review_state FROM skill_bundles ORDER BY skill_id,version DESC').all().map(row=>{
  const localMarkdown=String(row.instructions),overlayId=row.skill_id+'@'+row.version
  const extendsRef=/^extends:\s*(mcp:skill:\/\/\S+)/m.exec(localMarkdown)?.[1]
  const upstreamDigest=/^upstream_digest:\s*(\w+)/m.exec(localMarkdown)?.[1]??''
  const upstream=official.filter(x=>'mcp:'+x.skillUri===extendsRef)
  const drift=extendsRef?evaluateSkillOverlayDrift({overlayId,extendsRef,upstreamDigest,localMarkdown,updatedAt:0},upstream.length===1?upstream[0]!:null):null
  const report=evaluate?evaluateMultiFileSkillEnablement(tx.prepare('SELECT rel_path,role,size_bytes FROM skill_bundle_files WHERE skill_id=? AND version=?').all(row.skill_id!,row.version!).map(x=>({path:String(x.rel_path),role:x.role as SkillBundleFileEntry['role'],sizeBytes:Number(x.size_bytes)}))):null
  return {overlayId,skillId:String(row.skill_id),version:Number(row.version),revision:Number(row.revision),localMarkdown,drift,state:String(row.review_state),report}
 })
 const proposals=tx.prepare('SELECT p.proposal_id,p.skill_id,p.status,p.revision FROM skill_proposals p JOIN rsi_proposal_bindings b USING(proposal_id) ORDER BY p.created_at DESC').all().map(row=>({proposalId:String(row.proposal_id),skillId:String(row.skill_id),status:String(row.status),revision:Number(row.revision)}))
 return {proposals,official:official.map(({title,skillUri,digest,connectionId,markdown})=>({title,skillUri,digest,connectionId,markdown})),local}
}
