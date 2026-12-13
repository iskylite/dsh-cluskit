import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {root} from './prepare-bundle.ts'

// Host packages and isolated Node crash tests resolve published workspace entry points, not
// Vitest aliases. Build dependencies first so a fresh checkout has the same executable graph.
export const runtimePlugins=['plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'] as const
export function buildPlugins(plugins:readonly string[]=runtimePlugins){
  execFileSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'--build','--stopBuildOnErrors',
    ...plugins.map(name=>join(root,'packages',name,'tsconfig.json'))],{stdio:'inherit'})
  if(plugins.includes('plugin-ops-ui'))execFileSync(process.execPath,[join(root,'scripts/build-ui-client.ts')],{stdio:'inherit'})
  verifyPluginBuild(root,plugins)
}
// The dev browser, Linux kit and desktop kit load dist, not the Vitest aliases.
// Check the pinned TS build's local input hashes and migration registry before
// packaging strips .tsbuildinfo. Never import a built plugin or open a database.
// Not a signature check or a replacement for rebuilding the UI client.
export function verifyPluginBuild(dir=root,plugins:readonly string[]=runtimePlugins){
  const read=(file:string)=>readFileSync(file,'utf8')
  const tsVersion=JSON.parse(read(join(dir,'package.json'))).devDependencies.typescript
  for(const name of plugins){
    const base=join(dir,'packages',name),dist=join(base,'dist')
    if(name==='plugin-ops-store'){
      const sql=readdirSync(join(base,'migrations')).filter(f=>f.endsWith('.sql')).sort()
      for(const file of ['src/migrations.ts','dist/migrations.js']){
        const code=read(join(base,file))
        const version=Number(code.match(/^export const latestSchemaVersion\s*=\s*(\d+)\s*;?$/mu)?.[1])
        if(!sql.length||version!==sql.length)throw Error(file+': schema '+version+' vs '+sql.length+' migrations')
        // This project registers each migration as a single named SQL constant.
        const pairs=[...code.matchAll(/^export const (\w+)\s*=\s*readFileSync\(new URL\('\.\.\/migrations\/([^']+\.sql)'/gmu)]
        const steps=[...code.matchAll(/^\s*\{\s*version:\s*(\d+),\s*sql:\s*(\w+),/gmu)]
        if(pairs.length!==version||steps.length!==version||sql.some((f,i)=>
          !f.startsWith(String(i+1).padStart(3,'0')+'_')||pairs[i]?.[2]!==f||
          Number(steps[i]?.[1])!==i+1||steps[i]?.[2]!==pairs[i]?.[1]))
          throw Error(file+': migration declarations or steps do not match SQL files')
      }
    }
    const info=JSON.parse(read(join(dist,'.tsbuildinfo')))
    if(info.version!==tsVersion||info.errors||info.pendingEmit)throw Error('Incomplete TypeScript build: '+name)
    const sources=readdirSync(join(base,'src'),{recursive:true,encoding:'utf8'}).filter(f=>f.endsWith('.ts'))
    if(sources.length!==info.fileNames.filter((f:string)=>f.startsWith('../src/')).length)
      throw Error('Changed TypeScript source set: '+name)
    for(const file of sources){
      const record=info.fileInfos[info.fileNames.indexOf('../src/'+file.replaceAll('\\','/'))]
      const sha=createHash('sha256').update(readFileSync(join(base,'src',file))).digest('hex')
      const js=lstatSync(join(dist,file.slice(0,-3)+'.js'),{throwIfNoEntry:false})
      if((record?.version??record)!==sha||(!file.endsWith('.d.ts')&&(!js?.isFile()||!js.size)))
        throw Error('Stale TypeScript build: '+name+'/'+file)
    }
  }
}
if(import.meta.main){
  if(process.argv.length===3&&process.argv[2]==='--check-only')verifyPluginBuild()
  else if(process.argv.length===2)buildPlugins()
  else throw Error('usage: node scripts/build-plugins.ts [--check-only]')
}
