import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {PRODUCT_BADGE,PRODUCT_NAME,productDocumentTitle} from '../packages/plugin-ops-ui/client/product-identity.tsx'

it('uses the OPS-HARNESS product name and badge copy',()=>{
 expect(PRODUCT_NAME).toBe('DeepSeek OPS-HARNESS')
 expect(PRODUCT_BADGE).toBe('OPS-HARNESS')
})
it('rebrands only native product titles and preserves actual session names, including the native product text inside a session title',()=>{
 expect(productDocumentTitle('DeepSeek Harness')).toBe('DeepSeek OPS-HARNESS')
 expect(productDocumentTitle('Compare DeepSeek Harness — DeepSeek Harness')).toBe('Compare DeepSeek Harness — DeepSeek OPS-HARNESS')
 expect(productDocumentTitle('Authentication')).toBe('Authentication')
 expect(productDocumentTitle('')).toBe('')
 expect(productDocumentTitle('Notes — DeepSeek OPS-HARNESS')).toBe('Notes — DeepSeek OPS-HARNESS')
})
it.each(['DSH 本地构建','DSH Local Build'])('rebrands the pinned desktop shell locale %s without touching session text or other document titles',brand=>{
 expect(productDocumentTitle(brand)).toBe('DeepSeek OPS-HARNESS')
 expect(productDocumentTitle(`My ${brand} notes — ${brand}`)).toBe(`My ${brand} notes — DeepSeek OPS-HARNESS`)
 expect(productDocumentTitle(`My ${brand} notes`)).toBe(`My ${brand} notes`)
})

const {opsWelcomeBrand,prepareWelcomeBrand,rebrandDesktopAbout}=await import(pathToFileURL(resolve('scripts/m12-desktop-package.mjs')).href)

it('renders the pinned welcome artwork as one balanced 472×40 SVG with a centered OPS badge',()=>{
 const svg:string=opsWelcomeBrand(resolve('third_party/deepseek-harness'))
 for(const tag of [/<svg\b/gu, /<\/svg>/gu, /<style>/gu, /<\/style>/gu])expect([...svg.matchAll(tag)]).toHaveLength(1)
 expect(svg.trim()).toMatch(/^<svg [^>]*viewBox="0 0 472 40"[^>]*>[\s\S]*<\/svg>$/u)
 const stack:string[]=[]
 for(const [element,closing,name] of svg.matchAll(/<(\/?)([A-Za-z][\w:-]*)\b[^>]*>/gu)){
  if(!name)throw new Error('Missing SVG element name')
  if(closing)expect(stack.pop()).toBe(name)
  else if(!element.endsWith('/>'))stack.push(name)
 }
 expect(stack).toEqual([])
 expect(svg).toContain('width="76.132"')
 expect(svg).not.toContain('width="52"')
 const dx=Number(/<g transform="translate\(([-.\d]+) 0\)">/u.exec(svg)?.[1])
 const left=145.467+dx,right=274.674+76.132+dx
 expect(left).toBeGreaterThan(0)
 expect(right).toBeLessThan(472)
 expect((left+right)/2).toBeCloseTo(236,3)
 expect(svg).not.toContain('clip0_2141_5628')
 expect(svg).toContain('clip-path="url(#clip1_2141_5628)"')
 expect(svg).toContain('<clipPath id="clip1_2141_5628">')
 const mono=readFileSync(resolve('packages/bundle-cluskit/assets/orca-mark-mono.svg'),'utf8')
 const d=/<path\b[^>]*\bd="([^"]+)"/u.exec(mono)?.[1]
 expect(d).toBeTruthy()
 const mark=svg.match(/<path d="([^"]+)" fill-rule="evenodd" clip-rule="evenodd" fill="var\(--dsw-alias-label-primary\)" transform="translate\(([-.\d]+) ([-.\d]+)\) scale\(([-.\d]+)\)"\/>/u)
 expect(mark?.[1]).toBe(d)
 const markX=Number(mark?.[2]),markY=Number(mark?.[3]),scale=Number(mark?.[4])
 expect(markX+13*scale+dx).toBeCloseTo(left,3)
 expect(98*scale).toBeCloseTo(23.16,3)
 expect(markY+64*scale).toBeCloseTo(20.5,3)
 expect(markY+22*scale).toBeGreaterThan(0)
 expect(markY+107.5*scale).toBeLessThan(40)
})

it('does not access unused source artwork or claim a new welcome asset when repackaging a signed app',()=>{
 expect(prepareWelcomeBrand(resolve('does-not-exist'),'/signed/DeepSeek OPS-HARNESS.app')).toEqual({})
})


it('rebrands only the pinned native About presentation and rejects a missing expected marker',()=>{
 const locale=readFileSync(resolve('third_party/deepseek-harness/apps/desktop/src/locale.ts'),'utf8')
 // Rollup uses double quotes for these compiled locale values.
 const fields=locale.replace(/^(\s*(?:aboutMenu|aboutProduct): )'([^']+)',/gmu,'$1"$2",')
 const native='\n  applicationName: "DeepSeek Harness",\n  attributions: "DeepSeek Harness",'
 const compiled=fields+native
 const branded=rebrandDesktopAbout(compiled)
 expect(branded).toContain('aboutMenu: "关于 DeepSeek OPS-HARNESS"')
 expect(branded).toContain('applicationName: "DeepSeek OPS-HARNESS"')
 expect(branded).toContain("quitApplication: '退出 DeepSeek Harness'")
 expect(branded).toContain('attributions: "DeepSeek Harness"')
 expect(()=>rebrandDesktopAbout(fields)).toThrow(/Pinned Desktop About marker changed/u)
})
