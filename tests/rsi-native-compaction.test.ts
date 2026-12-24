import {execFile} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {promisify} from 'node:util'
import {expect,it} from 'vitest'
const hostVersion=JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
const run=promisify(execFile)
it('forces genuine pinned-host compaction at 80% bytes on the same route only, rejecting copied, cross-route, title and stale permits',async()=>{
 const home=await mkdtemp(join(tmpdir(),'cluskit-native-compaction-'))
 try{
  const {stdout}=await run(process.execPath,[fileURLToPath(new URL('./fixtures/rsi-native-compaction.mjs',import.meta.url)),home],{cwd:home,timeout:18_000,env:{HOME:home,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',PATH:process.env.PATH}})
  const row=stdout.split('\n').find(x=>x.startsWith('native-compaction: '))
  expect(row).toBeDefined()
  expect(JSON.parse(row!.slice('native-compaction: '.length))).toEqual({pin:hostVersion,sent:[{provider:'fixture-local',model:'selected',purpose:'compaction'}],blocked:5,archived:1})
 }finally{await rm(home,{recursive:true,force:true})}
},25_000)
it('runs a real private tool turn, RSI wire checks and native summary; copied auxiliary, cross-route and title requests never reach the adapter',async()=>{
 const home=await mkdtemp(join(tmpdir(),'cluskit-native-fence-'))
 try{
  const {stdout}=await run(process.execPath,[fileURLToPath(new URL('./fixtures/rsi-native-compaction-fence.mjs',import.meta.url)),home],{cwd:home,timeout:18_000,env:{HOME:home,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',PATH:process.env.PATH}})
  const row=stdout.split('\n').find(x=>x.startsWith('native-fence: '))
  expect(row).toBeDefined()
  expect(JSON.parse(row!.slice('native-fence: '.length))).toEqual({route:'native-fence-fixture/selected',sends:3,summaries:1,attempts:['complete','complete'],forgedBlocked:3})
 }finally{await rm(home,{recursive:true,force:true})}
},25_000)
