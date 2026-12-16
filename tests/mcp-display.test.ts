import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
it('keeps model display data outside authority and skips sensitive descriptions',async()=>{
 const home=mkdtempSync(join(tmpdir(),'mcp-reviewed-cold-')),handle=openStore(home,()=>{})
 const gateway=new Gateway(handle.db,home)
 try{
  const control=join(home,'control.json'),wire=join(home,'wire.jsonl');writeFileSync(control,'{}')
  const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url)),control,wire,join(home,'provider.json'),join(home,'effects.jsonl')],env:[]}
  const connection=gateway.save({name:'Cold reviewed read',config,previewDigest:gateway.preview(config).digest})
  await gateway.syncTools(connection)
  const known=(name:string)=>name!=='read_sample'
  const row=()=>gateway.list()[0]!.tools.find(t=>!known(t.toolName))!
  const before=row()
  const generate=async(input:string)=>{
   expect(JSON.parse(input)).toEqual([{id:0,name:'read_sample',description:before.description}])
   return JSON.stringify([{id:0,summary:'读取样本',group:'示例'}])
  }
  expect(await gateway.organizeDisplay(connection,known,async()=>{throw Error('offline')})).toBe(0)
  expect(await gateway.organizeDisplay(connection,known,async()=>JSON.stringify([{id:0,summary:'样本',group:'示例',readOnlyHint:false}]))).toBe(0)
  expect(await gateway.organizeDisplay(connection,known,generate)).toBe(1)
  expect(row()).toEqual({...before,display:{digest:before.digest,summary:'读取样本',group:'示例'}})
  let sent=false
  const mark=async()=>{sent=true;return '[]'}
  await gateway.organizeDisplay(connection,known,mark)
  handle.db.writeTx(d=>d.prepare("UPDATE mcp_connection_tools SET description=?,definition_digest=? WHERE tool_name='read_sample'").run('Authorization: Bearer fake','changed'))
  expect(row().display).toBeUndefined()
  await gateway.organizeDisplay(connection,known,mark)
  expect(sent).toBe(false)
 }finally{await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
