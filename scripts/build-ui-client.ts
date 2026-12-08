// Build only the project-owned browser face. DSH's immutable module table supplies React
// and Cordis (a second React singleton breaks hooks). The pinned host accepts exactly a
// named package factory plus lazy stylesheet metadata; it does not import arbitrary ESM.
import {readFileSync,mkdirSync} from 'node:fs'
import {join,relative} from 'node:path'
import {rolldown} from 'rolldown'
import {root} from './prepare-bundle.ts'
import {writeGeneratedFile} from './write-generated-file.ts'

const dir=join(root,'packages/plugin-ops-ui')
const name='@cluskit/plugin-ops-ui'
const orcaSvgId='\0cluskit-orca-mark'
const orcaSvgImport='../../bundle-cluskit/assets/orca-mark-mono.svg?raw'
const platform=new Set(['react','react/jsx-runtime','react-dom','react-dom/client','@deepseek-ai/cordis',
  'zod','@tanstack/react-virtual','@deepseek-ai/dsh-client-store','@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives','@deepseek-ai/dsh-client-ui-dockkit'])
export async function buildUiClient(){
  const manifest=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'))
  const externals=new Set<string>([...platform,...(manifest.dsh.client.external??[])])
  const styles=new Map<string,string>()
  const bundler=await rolldown({input:join(dir,'client/index.tsx'),platform:'browser',transform:{jsx:'react-jsx',define:{"process.env.NODE_ENV":JSON.stringify("production")}},
    external: id=>externals.has(id),
    plugins:[{name:'dsh-scoped-ui-assets',
      resolveId(id,importer){
        if(id===orcaSvgImport&&importer===join(dir,'client/product-identity.tsx'))return orcaSvgId
        if(id.startsWith('.') || id.startsWith('/'))return null
        if(externals.has(id))return {id,external:true}
        // Only the explicit Recharts import may add a browser library. Resolve its
        // pinned npm graph normally, but keep React/ReactDOM on the DSH singleton.
        if(id==='recharts'||importer?.replaceAll('\\','/').includes('/node_modules/.pnpm/'))return null
        throw new Error('Undeclared browser runtime dependency: '+id)},
      load(id){
        if(id===orcaSvgId){
          const svg=readFileSync(join(root,'packages/bundle-cluskit/assets/orca-mark-mono.svg'),'utf8')
          return {code:'export default '+JSON.stringify(svg),moduleType:'js'}
        }
        if(!id.endsWith('.css'))return null
        const key=relative(dir,id)
        if(!key.startsWith('client/'))throw new Error('Styles must belong to the client package')
        const css=readFileSync(id,'utf8')
        if(/@import\s|url\s*\(/iu.test(css))throw new Error('External CSS assets require explicit DSH resources')
        styles.set(key,css)
        return {code:'export {}',moduleType:'js'}
      }}]})
  try{
    const result=await bundler.generate({format:'cjs',exports:'named',codeSplitting:false})
    if(result.output.length!==1||result.output[0]?.type!=='chunk')throw Error('Unexpected browser output graph')
    // Rolldown loads CSS concurrently. Preserve a deterministic cascade: application base,
    // common settings, then feature-local sheets in bytewise path order.
    const layer=(key:string)=>key==='client/style.css'?0:key==='client/settings.css'?1:2
    const entries=[...styles].sort(([a],[b])=>layer(a)-layer(b)||(a<b?-1:a>b?1:0)).map(([key,css])=>JSON.stringify(key)+':{text:()=>'+JSON.stringify(css)+'}').join(',')
    const wrapped='window.__ModuleLoader__.load({ id:'+JSON.stringify(name)+',factory:(require)=>{\n'
      +'var module={exports:{}};var exports=module.exports;\n'+result.output[0].code+'\nreturn module.exports;},'
      +'meta:()=>({stylesheets:{'+entries+'}})});\n'
    const out=join(dir,'dist/client.js');mkdirSync(join(dir,'dist'),{recursive:true})
    // Concurrent Web/Desktop profile preparation must never expose a partial factory.
    writeGeneratedFile(out,wrapped)
  }finally{await bundler.close()}
}
if(import.meta.main)await buildUiClient()
