import {createReadStream,lstatSync} from 'node:fs'
import {pipeline} from 'node:stream/promises'
import type {Context} from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'

const files=['darwin-universal.zip','windows-amd64.exe','windows-arm64.exe','linux-amd64.run','linux-arm64.run']
export function registerInstallers(ctx:Context){
 const downloads=files.map(suffix=>{
  const name='ops-ai-relay-'+suffix
  const file=new URL('../../../deploy/relay/'+name,import.meta.url)
  return {name,file,stat:lstatSync(file,{throwIfNoEntry:false})}
 })
 if(!downloads.every(d=>d.stat?.isFile()&&d.stat.size>0))return
 const remove=downloads.map(({name,file,stat})=>ctx.webServer.register({
  kind:'exact',auth:'required',path:'/ops-ai-relay/download/'+name,
  async handler(req,res,peer){
   if(peer?.principal.kind!=='owner'){res.writeHead(403).end();return}
   if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405).end();return}
   res.writeHead(200,{'content-type':'application/octet-stream','content-length':stat!.size,
    'content-disposition':'attachment; filename="'+name+'"','cache-control':'private, no-store','x-content-type-options':'nosniff'})
   if(req.method==='HEAD'){res.end();return}
   await pipeline(createReadStream(file),res)
  },
 }))
 return ()=>remove.forEach(dispose=>dispose())
}
