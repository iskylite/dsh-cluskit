import type { BigIntStats } from 'node:fs'
import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, writeSync, fsyncSync, realpathSync } from 'node:fs'
import { dirname, join, basename, sep } from 'node:path'

export const roots=['sessions','uploads','workspace','attachments/v1','cluskit/workspaces'] as const
export const stat=(p:string)=>lstatSync(p,{throwIfNoEntry:false})
export const fail=(message:string):never=>{throw new Error(message)}
export const mkdir=(p:string)=>mkdirSync(p,{recursive:true,mode:0o700})
export interface Entry {path:string;kind:'file'|'dir';sha256?:string;size?:number;executable?:boolean}
export interface Seal {entries:Entry[]; identities:string[]}
const stamp=(s:BigIntStats)=>[s.dev,s.ino,s.size,s.ctimeNs].join(':')
export function syncDir(path:string){const fd=openSync(path,'r');try{fsyncSync(fd)}finally{closeSync(fd)}}
export function disjoint(home:string,archive:string,exists:boolean){
 const h=stat(home)?realpathSync(home):join(realpathSync(dirname(home)),basename(home)), a=exists?realpathSync(archive):join(realpathSync(dirname(archive)),basename(archive))
 if(a===h||a.startsWith(h+sep)||h.startsWith(a+sep)||stat(home)?.isSymbolicLink()||stat(archive)?.isSymbolicLink())fail('archive and home must be distinct, non-nested directories')
 return a
}
function safeName(n:string){
 // Do not silently omit user data. Known system credential material inside a managed root makes this backup unsafe.
 if(/^(?:instance\.key|\.credentials\.ya?ml|\.env(?:\..+)?|id_(?:rsa|dsa|ed25519|ecdsa))$/i.test(n))fail('credential-like file inside managed archive root')
 if(!n||n==='.'||n==='..'||/[\\\x00-\x1f]/u.test(n))fail('unsafe archive path')}
export function plainAncestors(base:string, rel:string){
 let p=base
 for(const c of rel.split('/').slice(0,-1)){safeName(c);p=join(p,c);if(stat(p)&&!stat(p)!.isDirectory())fail('not a plain directory: '+p)}
}
export const volatileReceiptRoots = new Set(['workspace/cluskit-mcp-receipts'])
function scan(base:string, paths:readonly string[], dest?:string, exclude:ReadonlySet<string>=new Set()){
 const seal:Seal={entries:[],identities:[]}
 function item(rel:string){
  if(exclude.has(rel))return
  for(const c of rel.split('/'))safeName(c)
  plainAncestors(base,rel)
  const p=join(base,rel),s=lstatSync(p,{bigint:true}), before=stamp(s)
  if(s.isDirectory()){
   seal.entries.push({path:rel,kind:'dir'});seal.identities.push(before)
   if(dest)mkdir(join(dest,rel))
   for(const n of readdirSync(p).sort())item(rel+'/'+n)
   if(stamp(lstatSync(p,{bigint:true}))!==before)fail('directory changed: '+rel)
   if(dest)syncDir(join(dest,rel))
  }else if(s.isFile()&&s.nlink===1n){
   const fd=openSync(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);let out:number|undefined
   try{
    if(stamp(fstatSync(fd,{bigint:true}))!==before)fail('file replaced: '+rel)
    if(dest){const t=join(dest,rel);mkdir(dirname(t));out=openSync(t,'wx',Number(s.mode&0o100n)?0o700:0o600)}
    const h=createHash('sha256'),buf=Buffer.allocUnsafe(128*1024);let n:number,bytes=0
    while((n=readSync(fd,buf,0,buf.length,null))>0){const chunk=buf.subarray(0,n);h.update(chunk);bytes+=n;if(out!==undefined)for(let at=0;at<n;)at+=writeSync(out,chunk,at,n-at)}
    if(stamp(fstatSync(fd,{bigint:true}))!==before||stamp(lstatSync(p,{bigint:true}))!==before||BigInt(bytes)!==s.size)fail('file changed: '+rel)
    if(out!==undefined)fsyncSync(out)
    seal.entries.push({path:rel,kind:'file',sha256:h.digest('hex'),size:bytes,executable:Boolean(s.mode&0o100n)});seal.identities.push(before)
   }finally{closeSync(fd);if(out!==undefined)closeSync(out)}
  }else fail('non-regular entry or hardlink: '+rel)
 }
 for(const rel of paths){plainAncestors(base,rel);if(stat(join(base,rel)))item(rel)}
 return seal
}
export const managedFiles=(home:string,dest?:string,options?:{excludeVolatileReceipts?:boolean})=>scan(home,roots,dest,options?.excludeVolatileReceipts?volatileReceiptRoots:undefined)
export function archiveFiles(dir:string,dest?:string){
 if(!lstatSync(dir).isDirectory())fail('not a directory archive')
 const names=readdirSync(dir).filter(x=>x!=='manifest.json').sort()
 if(!names.includes('cluskit')||names.some(n=>!['sessions','uploads','workspace','attachments','cluskit'].includes(n)))fail('unexpected or missing archive root')
 if(!lstatSync(join(dir,'cluskit')).isDirectory())fail('unexpected archive content: cluskit')
 const cluskit=readdirSync(join(dir,'cluskit'))
 if(!cluskit.includes('ops.db')||cluskit.some(name=>name!=='ops.db'&&name!=='workspaces')||
  cluskit.includes('workspaces')&&!lstatSync(join(dir,'cluskit','workspaces')).isDirectory())fail('unexpected archive content: cluskit')
 if(names.includes('attachments')&&(!lstatSync(join(dir,'attachments')).isDirectory()||readdirSync(join(dir,'attachments')).join()!=='v1'))fail('unexpected archive content: attachments')
 const scanned=scan(dir,names,dest)
 if(!scanned.entries.some(e=>e.path==='cluskit/ops.db'&&e.kind==='file'))fail('missing database file')
 for(const root of roots){const e=scanned.entries.find(x=>x.path===root);if(e&&e.kind!=='dir')fail('expected managed directory: '+root)}
 return scanned
}
export function same(a:unknown,b:unknown,why:string){if(JSON.stringify(a)!==JSON.stringify(b))fail(why)}
