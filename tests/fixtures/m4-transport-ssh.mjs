import {createRequire} from 'node:module'
import {createConnection} from 'node:net'
import {createHash} from 'node:crypto'
const require=createRequire(new URL('../../packages/plugin-ops-mcp/package.json',import.meta.url))
const {Server,utils}=require('ssh2')
export async function fixture(privateKey,authorizedKey,forwardPort){
 const raw=utils.parseKey(privateKey).getPublicSSH()
 const stats={accepted:0,passwords:0,execs:[],forwarded:0}
 const sockets=new Set()
 const server=new Server({hostKeys:[privateKey]},client=>{
  sockets.add(client);client.on('close',()=>sockets.delete(client)).on('error',()=>{})
  client.on('authentication',c=>{
   stats.accepted++
   if(c.username==='tester'&&c.method==='password'&&c.password==='disposable'){stats.passwords++;c.accept()}
   else if(c.username==='tester'&&c.method==='publickey'&&c.key.data.equals(authorizedKey)&&(!c.signature||utils.parseKey(c.key.data).verify(c.blob,c.signature)===true))c.accept()
   else c.reject(['publickey','password'])
  })
  client.on('tcpip', (accept,reject,info)=>{
   if(!forwardPort||info.destIP!=='127.0.0.1'||info.destPort!==forwardPort)return reject()
   stats.forwarded++;const channel=accept(),socket=createConnection(forwardPort,'127.0.0.1');channel.pipe(socket).pipe(channel)
   channel.on('close',()=>socket.destroy());socket.on('error',()=>channel.destroy())
  })
  client.on('session',accept=>accept().on('exec',(accept,_reject,info)=>{
   stats.execs.push(info.command)
   const channel=accept()
   let buf='';channel.on('data',chunk=>{buf+=chunk.toString();let p;while((p=buf.indexOf('\n'))>=0){const q=JSON.parse(buf.slice(0,p));buf=buf.slice(p+1)
    if(q.id===undefined)continue
    let result=q.method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[]}
    channel.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\n')
   }})
  }))
 })
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
 const port=server.address().port
 return {port,stats,fingerprint:'SHA256:'+createHash('sha256').update(raw).digest('base64').replace(/=+$/,''),raw,
  close:()=>new Promise(done=>{for(const c of sockets)c.end();server.close(done)})}
}
