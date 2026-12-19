import {readFileSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {expect,it} from 'vitest'
import {nextBadgeSvg} from '../packages/plugin-ops-ui/client/next-badge.ts'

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
 expect(name).toContain('encodeURIComponent(nextBadgeSvg)')
 expect(name).toContain('<img src={badgeSource} width={188} height={24} alt="" draggable={false}')
 expect(name).not.toMatch(/<svg\b/u)
 expect(filesMatching(/sidebar\.brand\.mark|data-cluskit-(?:brand-mark|wordmark|version)|orca-mark-mono/u)).toEqual([])
})
it('retains the exact decorative plate and four NEXT outlines without an interactive control',()=>{
 expect(nextBadgeSvg).toContain('translate(155.348 5.5)')
 expect(nextBadgeSvg).toContain('fill="#F5222D"')
 expect(nextBadgeSvg.match(/<path /gu)).toHaveLength(5)
 expect(createHash('sha256').update(nextBadgeSvg).digest('hex')).toBe('14a260e7dfb0ebafe1998baf4f8e01183fadbca013794a5e897431162aaf31f7')
})
it('does not rewrite the native AppFrame title or the session title suffix',()=>{
 expect(filesMatching(/document\.title\s*=|productDocumentTitle|installProductIdentity/u)).toEqual([])
})
it('keeps the assistant sidebar entry and scoped composer task dock independent of branding',()=>{
 const entry=readFileSync(join(ui,'index.tsx'),'utf8')
 const frame=readFileSync(join(ui,'assistant-frame.tsx'),'utf8')
 expect(frame).toContain("export const assistantTitle='运维助手'")
 expect(entry).toContain("const PANEL='cluskit-assistant'")
 expect(entry).toMatch(/slots\.inject\('sidebar\.panellist',\s*\(\)=>slots\.register\(\{name:'sidebar\.panellist',id:PANEL,[^}]*label:assistantTitle/u)
 // Assistant tasks mount only in the native top-right session panel section (no duplicate header island).
 const composer=entry.match(/const assistantComposer:AssistantComposerEntry=\{[\s\S]*?renderSlot\('cluskit\.conversation\.composer\.bar'[^)]*\)/u)?.[0]??''
 expect(frame).toContain("local('conversation.composer')")
 expect(composer).toMatch(/!pendingInteraction\s*&&\s*sessionId\s*&&\s*ctx\.layout\.panelInfo\.getSnapshot\(\)\.activePanelId===PANEL\s*&&\s*store\.snapshot\(\)\.current===sessionId\s*\?\s*sessionId\s*:\s*null/u)
 expect(entry).not.toContain('cluskit-task-island')
 expect(entry).toMatch(/sessionPanelActivities\.register[\s\S]*buildSessionActivityItems\b/u)
 expect(entry).toMatch(/cluskit\.conversation\.session\.panel\.activity\.item\.content[\s\S]*<AssistantActivitySlotScope\b/u)
})
