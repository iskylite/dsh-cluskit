import {createRequire} from 'node:module'
import {expect,it,vi} from 'vitest'
import {McpSchema,McpDebugPreview} from '../packages/plugin-ops-ui/client/settings-mcp.tsx'
import {Preview,SkillSource,SkillComparison} from '../packages/plugin-ops-ui/client/settings-skills.tsx'

// Render the actual pinned browser primitives, not the server package (its root is a no-op).
// No browser, network or real clipboard; test the native copy hook against a fake clipboard.
const {clipboard,network,click}=vi.hoisted(()=>({clipboard:vi.fn(),network:vi.fn(),click:{copy:():void=>{throw Error('copy unavailable')}}}))
vi.mock('../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js',async()=>{
 const {createRequire}=await import('node:module'),{readFileSync}=await import('node:fs'),{runInNewContext}=await import('node:vm')
 const req=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
 type Face={chunk?:string;factory:(resolve:(id:string)=>unknown)=>Record<string,unknown>}
 const modules=new Map<string,Face>()
 runInNewContext(readFileSync(req.resolve('@deepseek-ai/dsh-client-ui-primitives/client'),'utf8'),{
  TextEncoder,TextDecoder,URL,AbortController,queueMicrotask,setTimeout,clearTimeout,fetch:network,
  navigator:{clipboard:{writeText:clipboard}},
  document:{createElement:(tag:string)=>{if(tag!=='i')throw Error(tag);return {}}},
  window:{addEventListener(){},setTimeout,clearTimeout,fetch:network,__ModuleLoader__:{load:(row:Face)=>modules.set(row.chunk?'./'+row.chunk:'main',row)}}
 })
 const resolve=(id:string):Record<string,unknown>=>modules.get(id)?.factory(resolve)??(id==='@deepseek-ai/dsh-client-store'?{}:req(id))
 const client=resolve('main')
 return {...client,useClipboardCopy:(text:string)=>{
  const copy=(client.useClipboardCopy as (value:string)=>{onCopy:()=>void})(text)
  click.copy=copy.onCopy
  return copy
 }}
})
const req=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
const {createElement}=req('react'),{renderToStaticMarkup}=req('react-dom/server')
function render(component:unknown,props:object):string{
 const html=renderToStaticMarkup(createElement(component,props))
 expect(html).not.toMatch(/<(?:img|script|iframe|a|link|object|video|audio|embed|form|input)\b/iu)
 expect(network).not.toHaveBeenCalled()
 return html
}
const unsafe='<img src="https://invalid.example/x"><script>alert(1)</script>'
it('renders a real, copyable JSON tree for schema objects, without the JsonBlock 20k cutoff',()=>{
 const data={type:'object',description:unsafe,tail:'z'.repeat(20100)+'END'}
 const html=render(McpSchema,{schema:data})
 expect(html).toContain('role="tree"')
 expect(html).toContain('aria-label="工具参数定义"')
 expect(html).toContain('END')
 expect(html).toContain('&lt;img')
 expect(render(McpSchema,{schema:false})).toContain('<code>false</code>')
 expect(render(McpSchema,{schema:undefined})).toBe('')
})
it.each(['{"n":9007199254740993,"n":123}\n\n','bad JSON \r\n[REDACTED:value]\n',unsafe,'','a'.repeat(20040)+'END\n'])(
 'preserves the exact redacted debug reply and clipboard value, sample %#',text=>{
  const html=render(McpDebugPreview,{result:{preview:text,truncated:true}})
  expect(html).toContain('aria-label="已脱敏试调结果"')
  expect(html).toContain('只展示脱敏后的预览')
  expect(html).toContain('data-code-block-content')
  expect(html).toContain('<code>'+text.replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</code>')
  click.copy()
  expect(clipboard).toHaveBeenLastCalledWith(text)
 })
it('keeps Skill markdown, references and fenced code inert with no image, SVG, link or telemetry',()=>{
 const html=render(Preview,{source:['---','name: secret-metadata','---','# 主文档',unsafe,'<svg onload="void 0"/>',
  '![net](https://invalid.example/p)','[ref](file:///tmp/file)','https://invalid.example','~~~html',unsafe,'~~~'].join('\n')})
 expect(html).not.toMatch(/secret-metadata|<svg\b/iu)
 expect(html).toContain('![net](https://invalid.example/p)')
 expect(html).toContain('&lt;svg')
 expect(html).toContain('data-code-block-content')
})
it('preserves exact Skill source outside the copy button including final LF and whitespace',()=>{
 const text='  #!/bin/sh\n# archive only\r\n \n\n'
 const html=render(SkillSource,{content:text})
 expect(html).toContain('data-testid="cluskit-skill-source"')
 expect(html).toContain('<code>'+text+'</code>')
 click.copy()
 expect(clipboard).toHaveBeenLastCalledWith(text)
})
it('only renders native diff on two actual text versions of the main document; preserves terminator distinctions',()=>{
 const file={path:'SKILL.md',encoding:'utf-8',content:'after\n'}
 const props={file,version:2,previous:1}
 for(const prior of [null,{...file,path:'x.sh'},{...file,encoding:'base64'},file]){
  expect(render(SkillComparison,{...props,prior})).not.toContain('data-diff=')
 }
 const html=render(SkillComparison,{...props,prior:{...file,content:'before\n'}})
 expect(html).toContain('data-diff=')
 expect(html).toContain('before');expect(html).toContain('after')
 expect(render(SkillComparison,{...props,prior:{...file,content:'after'}})).toContain('末尾换行')
})
