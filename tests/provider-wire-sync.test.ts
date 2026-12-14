import {readdirSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {expect,it} from 'vitest'

const req=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const yaml=req('yaml') as {parse:(source:string)=>unknown}

it('keeps every shipped DSH web-app & bundle-cluskit patch row covered in provider-wire dshIdPkgPairs',()=>{
 const wire=readFileSync('packages/plugin-rsi-eval/src/provider-wire.ts','utf8')
 const m1=wire.match(/const dshIdPkgPairs = new Map<string,string>\(`([\s\S]*?)`/)
 const m2=wire.match(/for \(const line of `([\s\S]*?)`/)
 const s1=m1?.[1],s2=m2?.[1]
 if(!s1||!s2)throw Error('missing dshIdPkgPairs blocks')
 const known=new Map<string,string>()
 for(const id of s1.trim().split(/\s+/u))known.set(id,'@deepseek-ai/dsh-'+id)
 for(const line of s2.trim().split('\n')){
  const [id,spec]=line.trim().split(' ')
  known.set(id!,spec!)
 }

 const dirs=['node_modules/@deepseek-ai/dsh-web-app/dist','packages/bundle-cluskit/dist']
 for(const dir of dirs){
  if(!existsSync(dir))continue
  for(const file of readdirSync(dir)){
   if(!file.endsWith('.patch.yml'))continue
   const text=readFileSync(join(dir,file),'utf8').replace(/!!js\s+/g,'')
   const doc=yaml.parse(text)
   if(!Array.isArray(doc))continue
   for(const item of doc){
    const rows=Array.isArray(item?.insert)?item.insert:[item]
    for(const row of rows){
     if(typeof row?.id==='string'&&typeof row?.name==='string'){
      if(row.id==='mcp-manager'){
       expect(known.get(row.id)).toBe('@cluskit/plugin-ops-mcp')
       continue
      }
      expect(known.get(row.id),`${join(dir,file)} -> ${row.id}`).toBe(row.name)
     }
    }
   }
  }
 }
})
