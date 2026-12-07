import type {OpsStore} from '@clusclaw/plugin-ops-store'
type Tx=Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export interface ParserBinding {benchmark:string;parserVersion:string}
export interface SkillDependencyInput {skillId:string;version:number;objectRefs:readonly string[];parsers:readonly ParserBinding[]}
const id=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:@/+\-]{0,249}$/u.test(s)
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0
export function parserBindings(p:readonly ParserBinding[]):ParserBinding[]{
 if(!Array.isArray(p)||p.length>128)throw Error('invalid_rsi_parser_bindings')
 const found=new Set<string>()
 const pairs=p.map(r=>{
  if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==2||!id(r.benchmark)||!id(r.parserVersion))
   throw Error('invalid_rsi_parser_bindings')
  const benchmark=r.benchmark.toLowerCase(),key=[benchmark,r.parserVersion].join('\0')
  if(found.has(key))throw Error('duplicate_rsi_parser_binding')
  found.add(key)
  return {benchmark,parserVersion:r.parserVersion}
 })
 return pairs.sort((a,b)=>cmp(a.benchmark,b.benchmark)||cmp(a.parserVersion,b.parserVersion))
}
/** Use actual inspected object refs and parser facts from trusted proposal/candidate proof,
 * in the same transaction that signs the exact skill version. No on-disk script is loaded. */
export function attachSkillDependencies(tx:Tx,input:SkillDependencyInput):void{
 if(!input||!id(input.skillId)||!Number.isSafeInteger(input.version)||input.version<1||
  !Array.isArray(input.objectRefs)||input.objectRefs.length>128||!input.objectRefs.every(id)||new Set(input.objectRefs).size!==input.objectRefs.length)
   throw Error('invalid_skill_dependencies')
 const {skillId,version}=input,parsers=parserBindings(input.parsers)
 const s=tx.prepare("SELECT review_state FROM skill_bundles WHERE skill_id=? AND version=?").get(skillId,version)
 if(!s||!['draft','active'].includes(String(s.review_state)))throw Error('skill_version_not_eligible_for_binding')
 const entities=tx.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref=?")
 for(const ref of input.objectRefs){
  const a=entities.get(ref)
  if(!a||a.lifecycle_state==='retired'||a.lifecycle_state==='pending_admission')throw Error('skill_dependency_unavailable')
 }
 const link=tx.prepare('INSERT INTO rsi_skill_entity_links VALUES(?,?,?)')
 for(const ref of input.objectRefs.slice().sort())link.run(skillId,version,ref)
 const pin=tx.prepare('INSERT INTO rsi_skill_parser_links VALUES(?,?,?,?)')
 for(const p of parsers)pin.run(skillId,version,p.benchmark,p.parserVersion)
}
