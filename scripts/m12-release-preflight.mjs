/** Ask the *release's* DSH CLI to materialize its effective web profile away from source. */
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync,readFileSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
const root=realpathSync(process.argv[2]),m=JSON.parse(readFileSync(join(root,'release.json'),'utf8'))
assert.equal(m.product,'dsh-cluskit')
const home=mkdtempSync(join(tmpdir(),'opeharness-sealed-'))
try{
 const env={HOME:home,DSH_HOME:home,PATH:process.env.PATH,DSH_TELEMETRY_DISABLED:'1',LANG:'C'}
 const opts={cwd:home,encoding:'utf8',env,timeout:120000}
 execFileSync(process.execPath,[join(root,'scripts/bootstrap-profile.mjs'),'clusclaw-web'],opts)
 const dsh=join(root,'node_modules/@deepseek-ai/dsh/lib/bin.js')
 const composed=execFileSync(process.execPath,[dsh,'--profile','clusclaw-web','--dump-config'],opts)
 const req=createRequire(join(root,'packages/plugin-rsi-eval/package.json'))
 // Treat the host's native !!js configuration expressions as opaque strings; never evaluate them.
 const rows=req('yaml').parse(composed,{customTags:[{tag:'tag:yaml.org,2002:js',resolve:value=>value}]})
 assert(Array.isArray(rows),'invalid Cordis patch')
 const all=[];const visit=xs=>{for(const x of xs){all.push(x);if(Array.isArray(x.config))visit(x.config);else if(Array.isArray(x.children))visit(x.children)}};visit(rows)
 const plugins=all.map(r=>r.name).filter(x=>typeof x==='string'&&x.startsWith('@clusclaw/')).sort()
 assert.deepEqual(plugins,['plugin-cluster-ledger','plugin-cluskit-ops','plugin-ops-mcp','plugin-ops-store','plugin-ops-ui','plugin-rsi-eval'].map(x=>'@clusclaw/'+x).sort())
 assert.equal(all.filter(x=>x.id==='mcp-manager').length,1)
 assert.equal(all.some(x=>x.name==='@deepseek-ai/dsh-mcp-manager'||/session-auto-resume/.test(x.id+' '+x.name)),false)
 console.log(JSON.stringify({product:'DeepSeek OpeHarness',target:[m.platform,m.arch],node:m.node,payload:m.payloadSha256,plugins,mcpManagers:1,sessionAutoResume:false,privateHome:true},null,2))
}finally{rmSync(home,{recursive:true,force:true})}
