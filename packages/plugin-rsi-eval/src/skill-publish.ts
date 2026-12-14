import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, closeSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import {assertSkillBody} from './skill-contract.ts'

export function sha(value:string|Uint8Array){return createHash('sha256').update(value).digest('hex')}
export function requireSkillName(value:unknown):string {
  if(typeof value!=='string'||! /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)||value.length>64)throw new Error('invalid_skill_name')
  return value
}
/** A versioned native SKILL.md, inert even if independently scanned by a host. No scripts or related files are projected. */
export function publishedMarkdown(skillId:string,body:string):string {
  assertSkillBody(body)
  // Scope IDs contain a colon. Only their deterministic, non-invocable
  // projection receives a frontmatter-safe slug; SQL identity stays exact.
  const slug=/^skill:[0-9a-f]{64}$/u.test(skillId)?'import-'+skillId.slice(6,62):skillId
  return ['---',`name: ${requireSkillName(slug)}`,'description: Cluskit reviewed operational guidance','disable-model-invocation: true','user-invocable: false','---','',body,''].join('\n')
}
/** Immutable private projection of approved text. The SQL row remains the sole exposure authority. */
export class SkillProjection {
  private readonly base:string
  constructor(base:string){
    if(!isAbsolute(base)||resolve(base)!==base)throw new Error('rsi_private_path_required')
    this.base=base
  }
  async publish(skillId:string,body:string):Promise<string>{
    return this.project(publishedMarkdown(skillId,body))
  }
  async verify(skillId:string,body:string):Promise<boolean>{
    const md=publishedMarkdown(skillId,body)
    try {
      this.directory(this.base,false)
      const dir=join(this.base,sha(md))
      this.directory(dir,false)
      return this.verifyFile(join(dir,'SKILL.md'),sha(md))
    }catch {return false}
  }
  private directory(path:string,create:boolean){
    if(create)try{mkdirSync(path,{mode:0o700})}catch(e){
      if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e
    }
    const st=lstatSync(path)
    if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077)!==0||
      (process.getuid!==undefined&&st.uid!==process.getuid())||
      realpathSync(path)!==path)throw new Error('rsi_private_path_untrusted')
  }
  private verifyFile(path:string,digest:string){
    const st=lstatSync(path)
    if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077)!==0||st.size>50*1024||
      (process.getuid!==undefined&&st.uid!==process.getuid()))throw new Error('rsi_projection_untrusted')
    const fd=openSync(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW)
    try {return sha(readFileSync(fd))===digest} finally {closeSync(fd)}
  }
  private project(md:string){
    this.directory(this.base,true)
    const digest=sha(md),dir=join(this.base,digest)
    this.directory(dir,true)
    const target=join(dir,'SKILL.md'),temp=join(dir,`.pending-${randomUUID()}`)
    const fd=openSync(temp,fsConstants.O_NOFOLLOW|fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_WRONLY,0o600)
    try{
      try{writeFileSync(fd,md,'utf8');fsyncSync(fd)}finally{closeSync(fd)}
      try{linkSync(temp,target)}catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST') throw error
      }
      if(!this.verifyFile(target,digest))throw new Error('rsi_projection_content_mismatch')
      // The filename is always content-addressed, never built from a caller path.
      return digest
    }finally{unlinkSync(temp)}
  }
}
