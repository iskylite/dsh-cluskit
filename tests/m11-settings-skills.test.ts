import {expect,it} from 'vitest'
import {crc32} from 'node:zlib'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/index.ts'
import {SkillImports} from '../packages/plugin-rsi-eval/src/skill-import.ts'
import {skillError,prepareSkillUpload,skillSelections,skillScopes,skillDisplayBytes,skillTextBlocks,skillStateLabel,type LocalFile} from '../packages/plugin-ops-ui/client/settings-skills-model.ts'

const body=(name:string)=>'---\nname: '+name+'\ndescription: Practice check\n---\n# Procedure\nInspect node safely.\n'
function file(name:string,value:string|Buffer,webkitRelativePath=''):LocalFile{
 const data=Buffer.from(value)
 return {name,size:data.length,webkitRelativePath,async arrayBuffer(){return Uint8Array.from(data).buffer}}
}
function zip(text:string){
 const name=Buffer.from('SKILL.md'),data=Buffer.from(text),crc=crc32(data),header=Buffer.alloc(30),entry=Buffer.alloc(46),end=Buffer.alloc(22)
 header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt32LE(crc,14)
 header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(name.length,26)
 entry.writeUInt32LE(0x02014b50);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt32LE(crc,16)
 entry.writeUInt32LE(data.length,20);entry.writeUInt32LE(data.length,24);entry.writeUInt16LE(name.length,28)
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10)
 end.writeUInt32LE(entry.length+name.length,12);end.writeUInt32LE(header.length+name.length+data.length,16)
 return Buffer.concat([header,name,data,entry,name,end])
}
it('builds four native picker payloads and commits selected genuine candidates as inert drafts through the actual store',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'m11-skills-settings-')),db=new OpsDatabase(join(dir,'ops.db'),true)
 const imports=new SkillImports(db)
 try{
  const choices=await Promise.all([
   prepareSkillUpload('document',[file('SKILL.md',body('single'))]),
   prepareSkillUpload('directory',[file('SKILL.md',body('folder'),'folder/SKILL.md'),
    file('inspect.sh','#!/bin/sh\n# never execute','folder/scripts/inspect.sh'),file('.DS_Store','ignore','folder/.DS_Store')]),
   prepareSkillUpload('zip',[file('pack.zip',zip(body('zipped')))]),
   prepareSkillUpload('batch',[file('SKILL.md',body('nested'),'library/group/a/SKILL.md'),
    file('SKILL.md',body('unselected'),'library/group/b/SKILL.md'),file('.DS_Store','ignore','library/group/a/.DS_Store')]),
  ])
  for(const [i,p] of choices.entries()){
   const preview=imports.previewImport({bundlePayload:p.bundlePayload})
   const first=preview.candidates[0]!
   expect(first).not.toHaveProperty('error')
   const picked=skillSelections(preview,[first.candidatePath])
   const done=imports.commitImportDraft({bundlePayload:p.bundlePayload,selections:picked,requestKey:'form-'+i})
   expect(done.drafts).toHaveLength(1);expect(done.drafts[0]?.reviewState).toBe('draft')
  }
  const bundles=imports.listBundles()
  expect(bundles.map(x=>x.scopeLabel)).toEqual(['folder','nested','single','zipped'])
  const folder=bundles.find(x=>x.scopeLabel==='folder')!
  const payload={skillId:folder.skillId,version:folder.version,path:'scripts/inspect.sh'}
  expect(imports.readBundleFile(payload)).toMatchObject({role:'script',encoding:'utf-8',content:'#!/bin/sh\n# never execute'})
  expect(choices.map(c=>c.ignored)).toEqual([0,1,0,1])
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
it('buffers no oversize binary, detects mixed directory roots, and stops a cancelled source read',async()=>{
 let calls=0
 const huge={name:'pack.zip',size:5*1024*1024,webkitRelativePath:'',async arrayBuffer(){calls++;return new ArrayBuffer(1)}}
 await expect(prepareSkillUpload('zip',[huge])).rejects.toThrow('skill_file_size_limit')
 expect(calls).toBe(0)
 await expect(prepareSkillUpload('directory',[file('SKILL.md',body('x'),'a/SKILL.md'),file('another.txt','x','b/another.txt')])).rejects.toThrow('directory_selection')
 const c=new AbortController()
 const pending=prepareSkillUpload('document',[file('SKILL.md',body('x'))],c.signal)
 c.abort(new DOMException('picker changed','AbortError'));await expect(pending).rejects.toMatchObject({name:'AbortError'})
})
it('retains user scope for re-preview, forbids conflicting selections, and renders untrusted markup only as text blocks',()=>{
 const available={candidatePath:'one',mode:'document' as const,name:'unit',description:'Example',scopeLabel:'Scope',ignored:0,sizeBytes:10,sourceKind:'skill_md_main_document' as const,
  sourceSha256:'a'.repeat(64),previewBinding:'b'.repeat(64),expectedVersion:0,expectedRevision:0,optionalUnsupported:[],files:[],conflicts:['two']}
 const preview={sourceLabel:'dir',ignored:0,candidates:[available,{...available,candidatePath:'two',conflicts:['one']}]}
 expect(skillScopes({one:' 新作用域 '},preview)).toEqual([{candidatePath:'one',scopeLabel:'新作用域'},{candidatePath:'two',scopeLabel:'Scope'}])
 expect(()=>skillSelections(preview,['one','two'])).toThrow('duplicate_skill_selection')
 const source='---\nname: unsafe\n---\n# Title\n<script src="https://bad.invalid/x"></script>\n![load](https://bad.invalid)\n```sh\nrm -ri .\n```'
 expect(skillTextBlocks(source)).toEqual([
  {kind:'heading',level:1,text:'Title'},{kind:'paragraph',text:'<script src="https://bad.invalid/x"></script>'},
  {kind:'paragraph',text:'![load](https://bad.invalid)'},{kind:'code',text:'rm -ri .'},
 ])
 expect(skillStateLabel.stale).toBe('拓扑变更 · 待复审')
 expect(skillDisplayBytes(1024)).toBe('1.0 KiB')
})

it('distinguishes an unverified evaluation route from a lost reply without displaying provider detail',()=>{
 const hint=skillError(new Error('ops_physical_wire_unavailable:fixture-private-detail'))
 expect(hint).toContain('无法核验评测模型的发送路径')
 expect(hint).toContain('独立后台只处理问答和任务，不代发评测请求')
 expect(hint).toContain('已保存的报告仍可查看')
 expect(hint).not.toContain('fixture-private-detail')
 expect(skillError('rsi_replay_unresolved')).not.toBe(hint)
})
