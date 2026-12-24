import {describe,expect,it} from 'vitest'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {runInNewContext} from 'node:vm'
import {root} from '../scripts/prepare-bundle.ts'

type ClientFace={inject:readonly string[],apply:unknown}
type BrowserModule={id:string;factory(resolve:(specifier:string)=>unknown):ClientFace;meta():{stylesheets:Record<string,{text():string}>}}
const dir=join(root,'packages/plugin-ops-ui'),manifest=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'))
describe('M9 build, actual pinned loader contract',()=>{
  it('ships a lazy browser face in the host composition, with shared React and package-local styles',()=>{
    const require=createRequire(join(dir,'package.json')),rows:BrowserModule[]=[]
    const script=readFileSync(join(dir,manifest.exports['./client']),'utf8')
    expect(script).not.toMatch(/sidebar\.brand\.name|data-next-wordmark|registerSubmissionAdapter|DeepSeek Harness Next/u)
    runInNewContext(script,{TextEncoder,window:{__ModuleLoader__:{load:(row:BrowserModule)=>rows.push(row)}}})
    expect(rows).toHaveLength(1)
    const row=rows[0]!
    expect(row.id).toBe(manifest.name)
    const seen:string[]=[]
    const face=row.factory(id=>{seen.push(id);return require(id)})
    expect(face.apply).toBeTypeOf('function')
    expect(face.inject).toEqual(expect.arrayContaining(['connection','slots','sessionPanelActivities']))
    expect(seen).toEqual(expect.arrayContaining(['react','react/jsx-runtime']))
    expect(seen).not.toContain('@deepseek-ai/dsh-client-ui-primitives/client')
    const styles=row.meta().stylesheets
    expect(Object.keys(styles)).toContain('client/style.css')
    expect(styles['client/style.css']?.text()).toContain('.cluskit-')
    expect(Object.keys(styles).some(key=>key.startsWith('native/conversation/'))).toBe(false)
  })
  it('server and client are published distinctly; no experimental host workspaces used as runtime dependencies',()=>{
    const require=createRequire(join(dir,'package.json'))
    expect(require.resolve(manifest.name)).toBe(join(dir,'dist/index.js'))
    expect(require.resolve(manifest.name+'/client')).toBe(join(dir,'dist/client.js'))
    expect(manifest.dsh.client.platform).toBe('web') // Both Web and Electron use the Web composition.
    const hostVersion=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
    for(const [key,value] of Object.entries({...manifest.dependencies,...manifest.devDependencies})){
      if(key.startsWith('@deepseek-ai/dsh-'))expect(value).toBe(hostVersion)
    }
  })
})
