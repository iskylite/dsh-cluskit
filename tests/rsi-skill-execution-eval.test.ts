import {createHash} from 'node:crypto'
import {afterEach,describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {SkillImports} from '../packages/plugin-rsi-eval/src/skill-import.ts'
import {evaluateSkillDraft,type SkillEvaluationHost} from './helpers/skill-execution-eval.ts'

// This finite module has two private mutable i32 globals, no imports, start,
// memory, loops, WASI, host handles or other capabilities. Build single-byte
// length sections here so the entire allowed program is reviewable in source.
const section=(id:number,bytes:number[])=>[id,bytes.length,...bytes]
const functions=[
 ['state',[0x23,0]], // global.get 0
 ['writes',[0x23,1]],
 ['apply',[
  0x23,0,0x45,0x04,0x40, // if state == 0
  0x41,1,0x24,0,          // state = 1
  0x23,1,0x41,1,0x6a,0x24,1,0x0b, // writes += 1; end
  0x41,0,
 ]],
 ['fail',[0x41,7]], // explicit command result 7, not a simulated exception
 ['rollback',[0x41,0,0x24,0,0x41,0]],
] as const
const fixture=Buffer.from([
 0,97,115,109,1,0,0,0,
 ...section(1,[1,0x60,0,1,0x7f]), // () -> i32
 ...section(3,[functions.length,...functions.map(()=>0)]),
 ...section(6,[2,0x7f,1,0x41,0,0x0b,0x7f,1,0x41,0,0x0b]),
 ...section(7,[functions.length,...functions.flatMap(([name],i)=>[name.length,...Buffer.from(name),0,i])]),
 ...section(10,[functions.length,...functions.flatMap(([,code])=>[code.length+2,0,...code,0x0b])]),
])
const file=(path:string,bytes:Buffer|string)=>({path,dataBase64:Buffer.from(bytes).toString('base64')})
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const databases:OpsDatabase[]=[]
afterEach(()=>{for(const db of databases.splice(0))db.close()})
function setup(extra=false){
 const db=new OpsDatabase(':memory:',true);databases.push(db)
 const skills=new SkillImports(db)
 const bundlePayload={kind:'directory' as const,name:'sample',files:[
  file('SKILL.md','---\nname: local-draft\ndescription: Local validation only\n---\nRun in an isolated lab only.\n'),
  file('scripts/example.wasm',fixture),...(extra?[file('scripts/extra','unused')]:[]),
 ]}
 const candidate=skills.previewImport({bundlePayload}).candidates[0]!
 if('error' in candidate)throw Error(candidate.error)
 const {scopeLabel,candidatePath,previewBinding,sourceSha256}=candidate
 const draft=skills.commitImportDraft({bundlePayload,requestKey:'local-lab',selections:[
  {scopeLabel,candidatePath,previewBinding,expectedSourceSha256:sourceSha256},
 ]}).drafts[0]!
 const ref={skillId:draft.skillId,version:draft.version}
 const trace:string[]=[]
 const host:SkillEvaluationHost={
  pin:{...ref,scopeLabel,sourceSha256,revision:skills.bundleDetail(ref).revision,scriptSha256:sha(fixture)},
  expected:{initialState:'0',appliedState:'1',failureCode:7},
  openIsolated(bytes){
   trace.push('open')
   if(!fixture.equals(bytes))throw Error('untrusted_test_fixture')
   const module=new WebAssembly.Module(Uint8Array.from(bytes))
   expect(WebAssembly.Module.imports(module)).toEqual([])
   let instance:WebAssembly.Instance|undefined=new WebAssembly.Instance(module,{})
   function invoke(name:typeof functions[number][0]){
    const fn=instance?.exports[name]
    if(typeof fn!=='function')throw Error('invalid_lab_function')
    return fn() as number
   }
   return {
    observe:()=>({state:String(invoke('state')),writes:invoke('writes')}),
    execute(cmd){trace.push(cmd);return invoke(cmd)},
    dispose(){instance=undefined;trace.push('dispose')},
   }
  },
 }
 return {db,skills,ref,trace,host,bundlePayload}
}
describe('private executable Skill exercise (not publication, text replay or field evidence)',()=>{
 it('executes imported bytes, repeats without a second write, sees nonzero failure and restores the baseline',()=>{
  const {skills,ref,host,trace}=setup()
  const before=skills.bundleDetail(ref)
  const receipt=evaluateSkillDraft(skills,ref,host)
  expect(receipt.exitCodes).toEqual({apply:0,repeat:0,failure:7,rollback:0})
  expect(receipt.before).toEqual({state:'0',writes:0})
  expect(receipt.after).toEqual({state:'1',writes:1})
  expect(receipt.again).toEqual(receipt.after)
  expect(receipt.failed).toEqual(receipt.after)
  expect(receipt.end.state).toBe('0')
  expect(trace).toEqual(['open','apply','apply','fail','rollback','dispose'])
  expect(evaluateSkillDraft(skills,ref,host)).toEqual(receipt)
  expect(skills.bundleDetail(ref)).toEqual(before)
  expect(before.reviewState).toBe('draft')
 })
 it('does not treat a stored script as permission or open a lab for the wrong version, scope or digest',()=>{
  const {skills,ref,host,trace}=setup()
  expect(()=>evaluateSkillDraft(skills,ref)).toThrow('skill_eval_unapproved')
  expect(()=>evaluateSkillDraft(skills,{...ref,version:2},host)).toThrow('skill_eval_unapproved')
  for(const change of [{scopeLabel:'elsewhere'},{revision:-1},{sourceSha256:'0'.repeat(64)},{scriptSha256:'0'.repeat(64)}])
   expect(()=>evaluateSkillDraft(skills,ref,{...host,pin:{...host.pin,...change}})).toThrow('skill_eval_draft_mismatch')
  expect(trace).toEqual([])
 })
 it('rejects a second file beyond the reviewed entry',()=>{
  const {skills,ref,host,trace}=setup(true)
  expect(()=>evaluateSkillDraft(skills,ref,host)).toThrow('skill_eval_draft_mismatch')
  expect(trace).toEqual([])
 })
 it('blocks a superseded source even when its original version still reads as draft',()=>{
  const {skills,ref,host,trace,bundlePayload}=setup()
  bundlePayload.files.push(file('references/next.md','replacement'))
  const candidate=skills.previewImport({bundlePayload}).candidates[0]!
  if('error' in candidate)throw Error(candidate.error)
  const {scopeLabel,candidatePath,previewBinding,sourceSha256}=candidate
  skills.commitImportDraft({bundlePayload,requestKey:'new-version',selections:[
   {scopeLabel,candidatePath,previewBinding,expectedSourceSha256:sourceSha256},
  ]})
  expect(()=>evaluateSkillDraft(skills,ref,host)).toThrow('skill_eval_superseded')
  expect(trace).toEqual([])
 })
 it('rejects modified bytes before opening the lab even when the manifest is unchanged',()=>{
  const {db,skills,ref,host,trace}=setup()
  db.writeTx(d=>d.exec("UPDATE skill_bundle_files SET content=zeroblob(size_bytes) WHERE role='script'"))
  expect(()=>evaluateSkillDraft(skills,ref,host)).toThrow('skill_file_digest_mismatch')
  expect(trace).toEqual([])
 })
 it('discards observations if the reviewed draft changes during the exercise',()=>{
  const {db,skills,ref,host,trace}=setup()
  const open=host.openIsolated
  host.openIsolated=bytes=>{
   const lab=open(bytes)
   return {...lab,execute(cmd){
    if(cmd==='rollback')db.writeTx(d=>d.exec('UPDATE skill_bundles SET revision=revision+1'))
    return lab.execute(cmd)
   }}
  }
  expect(()=>evaluateSkillDraft(skills,ref,host)).toThrow('skill_eval_draft_mismatch')
  expect(trace).toEqual(['open','apply','apply','fail','rollback','dispose'])
 })
 it('requires the expected failure code rather than an arbitrary error',()=>{
  const {skills,ref,host,trace}=setup()
  expect(()=>evaluateSkillDraft(skills,ref,{...host,expected:{...host.expected,failureCode:8}})).toThrow('skill_eval_wrong_failure')
  expect(trace.at(-2)).toBe('rollback')
 })
 it('does not retry an unknown rollback and always disposes',()=>{
  const {skills,ref,host,trace}=setup()
  const open=host.openIsolated
  host.openIsolated=bytes=>{
   const lab=open(bytes)
   return {...lab,execute(cmd){
    const code=lab.execute(cmd)
    if(cmd==='rollback')throw Error('ack_lost')
    return code
   }}
  }
  expect(()=>evaluateSkillDraft(skills,ref,host)).toThrow('ack_lost')
  expect(trace).toEqual(['open','apply','apply','fail','rollback','dispose'])
 })
 it('does not accept a failed idempotence check, and unwinds and disposes the isolated instance',()=>{
  const {skills,ref,host,trace}=setup()
  const open=host.openIsolated
  host.openIsolated=bytes=>{
   const lab=open(bytes)
   return {...lab,observe:()=>({...lab.observe(),writes:trace.length})}
  }
  expect(()=>evaluateSkillDraft(skills,ref,host)).toThrow('skill_eval_not_idempotent')
  expect(trace).toEqual(['open','apply','apply','rollback','dispose'])
 })
})
