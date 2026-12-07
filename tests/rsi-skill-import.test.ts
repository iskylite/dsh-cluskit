import {afterEach,describe,it,expect} from 'vitest'
import {crc32,deflateRawSync} from 'node:zlib'
import {createHash} from 'node:crypto'
import {mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {SkillImports,skillImportLimits as L,type SkillPayload,type SkillPreviewCandidate,type SkillDraftSelection} from '../packages/plugin-rsi-eval/src/skill-import.ts'

const databases:OpsDatabase[]=[],dirs:string[]=[]
afterEach(()=>{for(const db of databases.splice(0))db.close();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true})})
const sha=(x:Buffer|string)=>createHash('sha256').update(x).digest('hex')
const to64=(x:string|Buffer)=>Buffer.from(x).toString('base64')
const file=(path:string,content:string|Buffer)=>({path,dataBase64:to64(content)})
const document=(name='reliable-probe',body='原始内容')=>`---\nname: ${name}\ndescription: "维护记录"\nmetadata:\n  signed-by: owner\nallowed-tools: Bash(example)\n---\n${body}\n`
const standalone=(name='reliable-probe',body?:string):SkillPayload=>({kind:'document',filename:'SKILL.md',document:document(name,body)})
function init(p=':memory:',fresh=true){const db=new OpsDatabase(p,fresh);databases.push(db);return {db,skills:new SkillImports(db)}}
const preview=(s:SkillImports,bundlePayload:SkillPayload,scopes?:{candidatePath:string;scopeLabel:string}[])=>
 s.previewImport({bundlePayload,...(scopes?{scopes}:{})})
const head=(s:SkillImports,p:SkillPayload,scopes?:{candidatePath:string;scopeLabel:string}[])=>preview(s,p,scopes).candidates[0] as SkillPreviewCandidate
const select=(x:SkillPreviewCandidate):SkillDraftSelection=>({candidatePath:x.candidatePath,scopeLabel:x.scopeLabel,previewBinding:x.previewBinding,expectedSourceSha256:x.sourceSha256})
function commit(s:SkillImports,bundlePayload:SkillPayload,candidates:SkillPreviewCandidate[],requestKey='apply'){
 return s.commitImportDraft({bundlePayload,selections:candidates.map(select),requestKey})
}
type ArchiveFile={path:string;data?:Buffer|string;method?:0|8;flags?:number;descriptor?:boolean;mode?:number;extra?:Buffer;wrongCrc?:boolean}
function archive(entries:ArchiveFile[]){
 const locals:Buffer[]=[],central:Buffer[]=[]
 let offset=0
 for(const e of entries){
   const name=Buffer.from(e.path),raw=Buffer.from(e.data??''),extra=e.extra??Buffer.alloc(0)
   const method=e.method??0,body=method===8?deflateRawSync(raw):raw,crc=crc32(raw)^(e.wrongCrc?1:0)
   const flags=(e.flags??0x0800)|(e.descriptor?8:0)
   const h=Buffer.alloc(30),c=Buffer.alloc(46)
   h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(flags,6);h.writeUInt16LE(method,8)
   if(!e.descriptor){h.writeUInt32LE(crc>>>0,14);h.writeUInt32LE(body.length,18);h.writeUInt32LE(raw.length,22)}
   h.writeUInt16LE(name.length,26);h.writeUInt16LE(extra.length,28)
   const d=Buffer.alloc(e.descriptor?16:0)
   if(e.descriptor){d.writeUInt32LE(0x08074b50,0);d.writeUInt32LE(crc>>>0,4);d.writeUInt32LE(body.length,8);d.writeUInt32LE(raw.length,12)}
   const local=Buffer.concat([h,name,extra,body,d]);locals.push(local)
   c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(0x0314,4);c.writeUInt16LE(20,6);c.writeUInt16LE(flags,8);c.writeUInt16LE(method,10)
   c.writeUInt32LE(crc>>>0,16);c.writeUInt32LE(body.length,20);c.writeUInt32LE(raw.length,24)
   c.writeUInt16LE(name.length,28);c.writeUInt16LE(extra.length,30)
   c.writeUInt32LE(((e.mode??(e.path.endsWith('/')?0o040755:0o100644))<<16)>>>0,38);c.writeUInt32LE(offset,42)
   central.push(Buffer.concat([c,name,extra]));offset+=local.length
 }
 const table=Buffer.concat(central),e=Buffer.alloc(22)
 e.writeUInt32LE(0x06054b50,0);e.writeUInt16LE(entries.length,8);e.writeUInt16LE(entries.length,10);e.writeUInt32LE(table.length,12);e.writeUInt32LE(offset,16)
 return Buffer.concat([...locals,table,e])
}
const zip=(entries:ArchiveFile[]):SkillPayload=>({kind:'zip',name:'archive.zip',archiveBase64:to64(archive(entries))})
const packaged=(...files:ReturnType<typeof file>[]):SkillPayload=>({kind:'directory',name:'root',files})
const batch=(...files:ReturnType<typeof file>[]):SkillPayload=>({kind:'batch',name:'group',files})

describe('M8 isolated offline Skill import and viewer',()=>{
 it('offline preflight returns body metadata and roles but writes no draft, scope grant or tool',()=>{
   const {db,skills}=init(),p=standalone(),x=head(skills,p)
   expect(x).toMatchObject({candidatePath:'SKILL.md',mode:'document',sourceKind:'skill_md_main_document',
     name:'reliable-probe',description:'维护记录',sourceSha256:sha(document()),optionalUnsupported:['allowed-tools','metadata']})
   expect(x.files).toEqual([{path:'SKILL.md',role:'main',sizeBytes:Buffer.byteLength(document()),sha256:sha(document())}])
   expect(x.previewBinding).toMatch(/^[0-9a-f]{64}$/u)
   expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM skill_bundles').get()?.n)).toBe(0)
 })
 it('stores original byte-accurate document only as draft and allows idempotent retry after actual reopen',()=>{
   const folder=mkdtempSync(join(tmpdir(),'rsi-skill-db-'));dirs.push(folder)
   const path=join(folder,'ops.db'),{db,skills}=init(path),bundle=standalone()
   const first=head(skills,bundle),saved=commit(skills,bundle,[first]),ref=saved.drafts[0]!
   expect(ref).toMatchObject({version:1,reviewState:'draft'})
   expect(skills.listBundles()[0]).toMatchObject({version:1,reviewState:'draft',bodySha256:sha('原始内容')})
   expect(skills.readBundleFile({skillId:ref.skillId,version:ref.version,path:'SKILL.md'})).toMatchObject({encoding:'utf-8',content:document()})
   expect(db.readTx(d=>d.prepare("SELECT count(*) n FROM skill_bundles WHERE review_state='active' OR approved_at IS NOT NULL").get()?.n)).toBe(0)
   const restarted=init(path,false).skills
   expect(commit(restarted,bundle,[first])).toEqual(saved)
   expect(()=>commit(restarted,bundle,[first],'old-preview-after-restart')).toThrow('preview_digest_mismatch')
   expect(restarted.listBundles()).toHaveLength(1)
   expect(readdirSync(folder).every(name=>/^ops\.db(?:-(?:shm|wal))?$/u.test(name))).toBe(true)
 })
 it('returns plain source, not executable URLs/mime, for script, HTML and SVG; binary stays Base64',()=>{
   const {db,skills}=init()
   const html='<b>原始文本</b>',svg='<svg xmlns="http://www.w3.org/2000/svg"></svg>',script='# inert script source',bytes=Buffer.from([0,255,10])
   const p=packaged(file('SKILL.md',document()),file('references/content.html',html),file('assets/scene.svg',svg),file('assets/data.bin',bytes),
     file('scripts/probe.sh',script),file('.DS_Store','ignored'),file('__MACOSX/._SKILL.md','ignored'))
   const x=head(skills,p),r=commit(skills,p,[x]).drafts[0]!,ref={skillId:r.skillId,version:r.version}
   expect(x.ignored).toBe(2)
   const detail=skills.bundleDetail(ref)
   expect(detail.files.map(f=>[f.path,f.role])).toEqual([['SKILL.md','main'],['assets/data.bin','asset'],['assets/scene.svg','asset'],['references/content.html','reference'],['scripts/probe.sh','script']])
   for(const [path,raw] of [['references/content.html',html],['assets/scene.svg',svg],['scripts/probe.sh',script]] as const)
     expect(skills.readBundleFile({...ref,path})).toEqual({path,role:detail.files.find(f=>f.path===path)?.role,sha256:sha(raw),sizeBytes:Buffer.byteLength(raw),encoding:'utf-8',content:raw})
   expect(skills.readBundleFile({...ref,path:'assets/data.bin'})).toMatchObject({encoding:'base64',content:to64(bytes)})
   expect(()=>skills.readBundleFile({...ref,path:'missing'})).toThrow('skill_bundle_file_not_found')
   expect(()=>skills.readBundleFile({...ref,path:'../settings.yml'})).toThrow('invalid_skill_path')
   db.writeTx(d=>d.prepare("UPDATE skill_bundle_files SET content=zeroblob(size_bytes) WHERE rel_path='assets/data.bin'").run())
   expect(()=>skills.readBundleFile({...ref,path:'assets/data.bin'})).toThrow('skill_file_digest_mismatch')
 })
 it('normalizes equivalent root and wrapper ZIPs across compression and data descriptors, with source bytes unchanged',()=>{
   const {skills}=init()
   const p=packaged(file('SKILL.md',document()),file('references/guide.md','guide'))
   const a=zip([{path:'SKILL.md',data:document(),method:8,descriptor:true},{path:'references/guide.md',data:'guide'},{path:'__MACOSX/._SKILL.md',data:'metadata'}])
   const b=zip([{path:'wrap/'},{path:'wrap/references/guide.md',data:'guide',method:8,descriptor:true},{path:'wrap/SKILL.md',data:document()}])
   const manifest=JSON.stringify([{path:'SKILL.md',size:Buffer.byteLength(document()),role:'main',sha256:sha(document())},
     {path:'references/guide.md',size:5,role:'reference',sha256:sha('guide')}])
   expect(head(skills,a).sourceSha256).toBe(sha('skill-bundle\0'+manifest))
   expect(head(skills,a).sourceSha256).toBe(head(skills,p).sourceSha256)
   expect(head(skills,b).sourceSha256).toBe(head(skills,a).sourceSha256)
   expect(head(skills,a).ignored).toBe(1)
   const draft=commit(skills,a,[head(skills,a)]).drafts[0]!
   expect(skills.readBundleFile({skillId:draft.skillId,version:1,path:'SKILL.md'}).content).toBe(document())
 })
 it('uses exact scope/content/revision/generation and leaves previous bundles unchanged across a stale or failed commit',()=>{
   const {db,skills}=init(),old=standalone(),modified=standalone('reliable-probe','新内容')
   const a=head(skills,old),b=head(skills,modified)
   expect(()=>commit(skills,modified,[a])).toThrow('preview_digest_mismatch')
   const tampered={...a,scopeLabel:'other'}
   expect(()=>commit(skills,old,[tampered])).toThrow('preview_digest_mismatch')
   commit(skills,old,[a])
   expect(()=>commit(skills,modified,[b],'competing')).toThrow('preview_digest_mismatch')
   const fresh=head(skills,modified)
   db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1,recovery_generation=2 WHERE singleton=1'))
   expect(()=>commit(skills,modified,[fresh],'restore-pending')).toThrow('recovery_quarantine')
   db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0 WHERE singleton=1'))
   expect(()=>commit(skills,modified,[fresh],'restore-pending')).toThrow('preview_digest_mismatch')
   const next=commit(skills,modified,[head(skills,modified)],'second').drafts[0]!
   expect(next.version).toBe(2)
   expect(skills.listBundles().map(x=>[x.version,x.reviewState])).toEqual([[2,'draft'],[1,'draft']])
 })
 it('scans nested directory and ZIP candidates with per-candidate errors, selective scopes and no partial import',()=>{
   const {skills}=init()
   const panel=batch(file('dept/net/first/SKILL.md',document('probe-a')),file('dept/net/first/scripts/test.sh','source'),
    file('dept/second.zip',archive([{path:'SKILL.md',data:document('probe-b')}])),file('dept/bad.zip','not a ZIP'),
    file('__MACOSX/._ignored','metadata'),file('dept/.DS_Store','metadata'))
   const layouts=preview(skills,panel,[{candidatePath:'dept/second.zip',scopeLabel:'计算节点对照'}])
   expect(layouts.ignored).toBe(2)
   expect(layouts.candidates.map(c=>c.candidatePath)).toEqual(['dept/bad.zip','dept/net/first','dept/second.zip'])
   expect(layouts.candidates[0]).toMatchObject({error:'invalid_skill_zip'})
   const only=layouts.candidates[2] as SkillPreviewCandidate
   expect(only.scopeLabel).toBe('计算节点对照')
   const changed={...panel,files:[...('files' in panel?panel.files:[]),file('extra/unselected.txt','new bytes')]} as SkillPayload
   expect(()=>commit(skills,changed,[only])).toThrow('preview_digest_mismatch')
   expect(skills.listBundles()).toHaveLength(0)
   expect(commit(skills,panel,[only]).drafts).toHaveLength(1)
   expect(skills.listBundles().map(r=>r.scopeLabel)).toEqual(['计算节点对照'])
 })
 it('rejects split selection conflicts or duplicate file bytes before writing any drafts',()=>{
   const {skills}=init()
   const duplicated=batch(file('a/SKILL.md',document()),file('b/SKILL.md',document()))
   const p=preview(skills,duplicated)
   expect(p.candidates[0]).toMatchObject({conflicts:['b']})
   const rows=p.candidates as SkillPreviewCandidate[]
   expect(()=>commit(skills,duplicated,rows)).toThrow('duplicate_skill_selection')
   expect(skills.listBundles()).toHaveLength(0)
   const renamed=preview(skills,duplicated,[{candidatePath:'b',scopeLabel:'distinct-but-identical'}]).candidates as SkillPreviewCandidate[]
   expect(()=>commit(skills,duplicated,renamed)).toThrow('duplicate_skill_selection')
   expect(commit(skills,duplicated,[renamed[1]!]).drafts[0]?.scopeLabel).toBe('distinct-but-identical')
 })
 it.each([
  ['encrypted bit',{path:'SKILL.md',data:document(),flags:1},'encrypted_skill_zip'],
  ['Unix symlink',{path:'SKILL.md',data:'member',mode:0o120777},'special_skill_zip_entry'],
  ['Unix special file',{path:'SKILL.md',data:'member',mode:0o010666},'special_skill_zip_entry'],
  ['incorrect checksum',{path:'SKILL.md',data:document(),wrongCrc:true},'invalid_skill_zip'],
  ['hidden dotfile',{path:'.env',data:'content'},'hidden_skill_entry'],
  ['traversal',{path:'../SKILL.md',data:document()},'invalid_skill_path'],
  ['absolute path',{path:'/SKILL.md',data:document()},'invalid_skill_path'],
  ['Windows separator',{path:'a\\SKILL.md',data:document()},'invalid_skill_path'],
  ['arbitrary mac metadata',{path:'__MACOSX/unexpected.txt',data:'content'},'hidden_skill_entry'],
  ['Zip64 extras',{path:'SKILL.md',data:document(),extra:Buffer.from([1,0,0,0])},'invalid_skill_zip'],
 ] as const)('rejects ZIP %s at preflight',(_,entry,error)=>{
   const {skills}=init();expect(()=>head(skills,zip([entry]))).toThrow(error)
 })
 it('rejects wrapper ambiguity, central/local path mismatch, duplicate main and case aliases',()=>{
   const {skills}=init()
   expect(()=>head(skills,zip([{path:'wrapped/SKILL.md',data:document()},{path:'outside/readme',data:'x'}]))).toThrow('skill_zip_multiple_roots')
   expect(()=>head(skills,zip([{path:'wrapped/SKILL.md',data:document()},{path:'outside/'}]))).toThrow('skill_zip_multiple_roots')
   expect(()=>head(skills,zip([{path:'SKILL.md',data:document()},{path:'inner/SKILL.md',data:document()}]))).toThrow('skill_single_main_required')
   expect(()=>head(skills,packaged(file('SKILL.md',document()),file('references/x','x'),file('References/y','y')))).toThrow('duplicate_skill_path')
   expect(()=>head(skills,packaged(file('SKILL.md',document()),file('references','one'),file('references/x','two')))).toThrow('duplicate_skill_path')
   const raw=archive([{path:'SKILL.md',data:document()}]);raw.writeUInt8(0x73,30)
   expect(()=>head(skills,{kind:'zip',name:'archive.zip',archiveBase64:to64(raw)})).toThrow('invalid_skill_zip')
 })
 it('applies candidate depth, count and declared/uncompressed budgets (including compressed archives that fail content checks)',()=>{
   const {skills}=init()
   expect(()=>head(skills,batch(file('a/b/c/d/e/f/g/h/i/SKILL.md',document())))).toThrow('skill_depth_limit')
   expect(()=>head(skills,batch(...Array.from({length:33},(_,i)=>file(`p${i}/SKILL.md`,document()))))).toThrow('skill_candidate_limit')
   expect(()=>head(skills,packaged(file('SKILL.md',document()),...Array.from({length:128},(_,i)=>file(`file${i}`,'x'))))).toThrow('skill_file_count_limit')
   expect(()=>head(skills,packaged(file('SKILL.md',document()),file('assets/large.bin',Buffer.alloc(L.fileBytes+1))))).toThrow('skill_file_size_limit')
   const compressedConcurrent=archive([{path:'SKILL.md',data:'invalid document',method:8},...
     Array.from({length:3},(_,i)=>({path:'assets/layer-'+i,data:Buffer.alloc(L.fileBytes),method:8 as const}))])
   expect(()=>head(skills,batch(...Array.from({length:11},(_,i)=>file(`p${i}.zip`,compressedConcurrent))))).toThrow('skill_batch_inflated_limit')
 })
 it('rejects ambiguous or typed YAML settings, invalid UTF-8 and noncanonical Base64; preserves actual source limit',()=>{
   const {skills}=init()
   for(const malformed of [
     '---\nname: a\nname: b\ndescription: description\n---\ntext',
     '---\nname: &n a\ndescription: *n\n---\ntext',
     '---\nname: 123\ndescription: no\n---\ntext',
     '---\nname: a\ndescription: ok\nmetadata: {nested: [a]}\n---\ntext',
     '---\nname: a\ndescription: ok\nexecution-policy: enabled\n---\ntext',
   ])expect(()=>head(skills,{kind:'document',filename:'SKILL.md',document:malformed})).toThrow('invalid_skill_frontmatter')
   expect(()=>head(skills,packaged(file('SKILL.md',Buffer.from([0xff,0xfd]))))).toThrow('invalid_skill_utf8')
   expect(()=>head(skills,{kind:'directory',name:'valid',files:[{path:'SKILL.md',dataBase64:'Zh=='}]})).toThrow('invalid_skill_base64')
   expect(()=>head(skills,standalone('full','x'.repeat(L.mainBytes)))).toThrow('skill_main_size_limit')
   expect(head(skills,standalone('full','x'.repeat(10_000))).name).toBe('full')
 })
})
