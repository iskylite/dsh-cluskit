import {readdirSync,readFileSync} from 'node:fs'
import {join,relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import ts from 'typescript'
import {expect,it} from 'vitest'

const client=fileURLToPath(new URL('../packages/plugin-ops-ui/client/',import.meta.url))

it('first-party select and disclosure surfaces use reusable host controls, not raw DOM controls',()=>{
 const blocked=new Set(['select','option','optgroup','details','summary'])
 const errors:string[]=[]
 const sources=readdirSync(client,{recursive:true,encoding:'utf8'}).filter(name=>/\.[cm]?tsx?$/u.test(name))
 expect(sources).toContain('index.tsx')
 expect(sources).toContain('settings.tsx')
 expect(sources).toContain('dock-pages.tsx')
 for(const name of sources){
  const path=join(client,name)
  const file=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true)
  const visit=(node:ts.Node)=>{
   if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
    const tag=node.tagName.getText(file)
    if(blocked.has(tag)){
     const {line}=file.getLineAndCharacterOfPosition(node.getStart(file))
     errors.push(`${relative(client,path)}:${line+1}: <${tag}>`)
    }
   }
   ts.forEachChild(node,visit)
  }
  visit(file)
 }
 expect(errors).toEqual([])
})
