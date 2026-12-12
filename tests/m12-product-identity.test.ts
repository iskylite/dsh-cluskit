import {readFileSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {expect,it} from 'vitest'

const ui=resolve('packages/plugin-ops-ui/client')
const sources=readdirSync(ui,{recursive:true,encoding:'utf8'}).filter(name=>/\.tsx?$/u.test(name))
function filesMatching(pattern:RegExp){
 return sources.filter(name=>pattern.test(readFileSync(join(ui,name),'utf8')))
}

it('limits the joined NEXT badge to the macOS sidebar name and keeps the original whale',()=>{
 expect(filesMatching(/sidebar\.brand\.name/u)).toEqual(['next-wordmark.tsx'])
 const name=readFileSync(join(ui,'next-wordmark.tsx'),'utf8')
 expect(name).toContain('if (!isDarwinDesktop()) return')
 expect(name).toContain('<BrandWordmark includeMark={false}/>')
 expect(name).toContain('fill="#F5222D"')
 expect(filesMatching(/sidebar\.brand\.mark|data-cluskit-(?:brand-mark|wordmark|version)|orca-mark-mono/u)).toEqual([])
})
it('does not rewrite the native AppFrame title or the session title suffix',()=>{
 expect(filesMatching(/document\.title\s*=|productDocumentTitle|installProductIdentity/u)).toEqual([])
})
it('keeps the assistant entry and the native input task dock independent of branding',()=>{
 const entry=readFileSync(join(ui,'index.tsx'),'utf8')
 expect(entry).toContain("slots.inject('sidebar.panellist'")
 expect(entry).toContain("label:'运维助手'")
 expect(entry).toContain("name:'conversation.input.dock',id:'cluskit-task-dock'")
})
