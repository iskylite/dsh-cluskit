/** Runtime-only private profile bootstrap; no pnpm, network, workspace, or upstream edits. */
import {readFileSync,lstatSync,mkdirSync,symlinkSync,readlinkSync,writeFileSync,renameSync,unlinkSync} from 'node:fs'
import {dirname,join,resolve,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
const base=dirname(dirname(fileURLToPath(import.meta.url)))
const inspect=p=>lstatSync(p,{throwIfNoEntry:false})
const pkgs=['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']
const mkdir=p=>{if(inspect(p)){if(!inspect(p).isDirectory())throw Error('not a private directory: '+p)}else mkdirSync(p,{mode:0o700})}
export function bootstrap(surface,home=process.env.DSH_HOME,release=base){
 if(!['cluskit-web','cluskit-desktop','cluskit'].includes(surface))throw Error('unknown profile')
 if(!home||!isAbsolute(home)||resolve(home)==='/')throw Error('DSH_HOME must name a private absolute directory')
 const sealed=JSON.parse(readFileSync(join(release,'release.json'),'utf8'))
 if(sealed.product!=='dsh-cluskit'||sealed.host!=='da0d9842537f4ce472691d53ad9467eaa5a0b0a8'||sealed.platform!==process.platform||sealed.arch!==process.arch)throw Error('wrong target or unsealed Cluskit release')
 mkdirSync(dirname(home),{recursive:true});mkdir(home)
 const profiles=join(home,'profiles');mkdir(profiles)
 const dir=join(profiles,surface==='cluskit-desktop'?'desktop':surface);mkdir(dir)
 const template=join(release,'profiles',surface)
 const marker=join(dir,'.cluskit-release-links.json'),existing=inspect(marker)
 if(existing&&!existing.isFile())throw Error('invalid private profile link receipt')
 const prior=existing?JSON.parse(readFileSync(marker,'utf8')):null
 const linkType=process.platform==='win32'?'junction':'dir'
 const names=surface==='cluskit'?['plugin-ops-store']:pkgs
 const files=['package.json',...(surface==='cluskit'?['cordis.patch.yml']:[])],links={}
 // Refuse to replace a preexisting unmanaged/retargeted file or symlink, including dangling links.
 for(const f of files){const dest=join(dir,f),s=inspect(dest);if(s&&(!s.isFile()||!readFileSync(dest).equals(readFileSync(join(template,f)))))throw Error('existing profile differs: '+dest)}
 const modules=join(dir,'node_modules'),scope=join(modules,'@cluskit');mkdir(modules);mkdir(scope)
 for(const name of names){const link=join(scope,name),target=join(release,'node_modules','@cluskit',name),s=inspect(link)
  if(!inspect(target))throw Error('release dependency missing: '+name)
  if(s&&(!s.isSymbolicLink()||(readlinkSync(link)!==target&&readlinkSync(link)!==prior?.[name])))throw Error('foreign package in profile: '+name)
  links[name]=target
 }
 for(const name of names){const link=join(scope,name),target=links[name];if(inspect(link)){if(readlinkSync(link)===target)continue;const tmp=link+'.'+process.pid+'.tmp';symlinkSync(target,tmp,linkType);try{renameSync(tmp,link)}catch(e){unlinkSync(tmp);throw e}}else symlinkSync(target,link,linkType)}
 for(const f of files)if(!inspect(join(dir,f)))writeFileSync(join(dir,f),readFileSync(join(template,f)),{flag:'wx',mode:0o600})
 const receipt=JSON.stringify(links)+'\n'
 if(!existing||readFileSync(marker,'utf8')!==receipt){const tmp=marker+'.'+process.pid+'.tmp';writeFileSync(tmp,receipt,{flag:'wx',mode:0o600});renameSync(tmp,marker)}
 return dir
}
if(import.meta.main)console.log(bootstrap(process.argv[2]))
