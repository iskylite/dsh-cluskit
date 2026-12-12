import {it,expect} from 'vitest'
import {mkdtempSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'
import {SkillImports} from '../packages/plugin-rsi-eval/src/skill-import.ts'

// This gate passes when execution is UNAVAILABLE. The bogus fields below are
// rejection probes, not a proposed public setting or an execution interface.
const linux='packages/bundle-cluskit/deploy/linux'
const units=readdirSync(linux).filter(file=>file.endsWith('.service')).sort()
const claim={reviewed:true,rollback:true,resourceLimits:true}
function scratch(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'p6-release-denial-')))
 const config=(body:object)=>writeFileSync(join(root,'cluskit-control-plane.json'),JSON.stringify({version:1,...body}),{mode:0o600})
 return {root,config,close:()=>rmSync(root,{recursive:true,force:true})}
}
it('covers the three shipped Linux hosts in the negative checks',()=>{
 expect(units).toEqual(expect.arrayContaining(['cluskit-control-plane.service','cluskit-watchdog.service','cluskit-web.service']))
})
it.each(units)('rejects treating %s as an approved per-exercise sandbox before opening a store',unit=>{
 const {root,config,close}=scratch()
 try{
  const skillExecutor={...claim,unit}
  for(const kind of ['daemon','ui'] as const){
   for(const [payload,error] of [
    [{skillExecutor},'invalid_control_plane_config'],
    [{cognition:{profile:'local',skillExecutor}},'invalid_cognition_config'],
   ] as const){
    config(payload)
    let started=false
    expect(()=>openRuntimeStore(root,kind,()=>{started=true}).close()).toThrow(error)
    expect(started).toBe(false)
    expect(readdirSync(root)).toEqual(['cluskit-control-plane.json'])
   }
  }
 }finally{close()}
})
it('refuses a claimed runner on restart without promoting or losing inert imported files',()=>{
 const {root,config,close}=scratch()
 try{
  config({})
  const file=(path:string,text:string)=>({path,dataBase64:Buffer.from(text).toString('base64')})
  const bundlePayload={kind:'directory' as const,name:'local',files:[
   file('SKILL.md','---\nname: inert-lab\ndescription: Denial probe\n---\nReference only.'),
   file('scripts/entry.txt','Non-executable marker, no instructions.'),
  ]}
  const ui=openRuntimeStore(root,'ui',()=>{})
  try{
   const skills=new SkillImports(ui.db)
   const preview=skills.previewImport({bundlePayload}).candidates[0]!
   if('error' in preview)throw Error(preview.error)
   const {candidatePath,scopeLabel,previewBinding,sourceSha256}=preview
   const {skillId,version}=skills.commitImportDraft({bundlePayload,requestKey:'inert-import',selections:[
    {candidatePath,scopeLabel,previewBinding,expectedSourceSha256:sourceSha256},
   ]}).drafts[0]!
   const ref={skillId,version},before=skills.bundleDetail(ref)
   expect(before).toMatchObject({reviewState:'draft',sourceSha256})
   expect(before.files.map(f=>f.role)).toEqual(['main','script'])
   config({skillExecutor:{...claim,...ref,sourceSha256,scopeLabel,revision:before.revision}})
   expect(()=>openRuntimeStore(root,'daemon',()=>{}).close()).toThrow('invalid_control_plane_config')
   config({})
   const daemon=openRuntimeStore(root,'daemon',()=>{})
   try{
    const reader=new SkillImports(daemon.db)
    expect(reader.bundleDetail(ref)).toEqual(before)
    expect(reader.readBundleFile({...ref,path:'scripts/entry.txt'}).content).toBe('Non-executable marker, no instructions.')
    expect(daemon.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM skill_evaluation_runs').get()?.n)).toBe(0)
   }finally{daemon.close()}
  }finally{ui.close()}
 }finally{close()}
})
