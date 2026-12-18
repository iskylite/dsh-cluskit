import {readFileSync} from 'node:fs'
import ts from 'typescript'
import {it,expect} from 'vitest'

function controls(name:string){
 const path='packages/plugin-ops-ui/client/'+name
 const file=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true)
 const host=new Set<string>(),tags:string[]=[]
 const visit=(node:ts.Node)=>{
  if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)&&node.moduleSpecifier.text==='@deepseek-ai/dsh-client-ui-primitives'){
   const imports=node.importClause?.namedBindings
   if(imports&&ts.isNamedImports(imports))for(const item of imports.elements)host.add(item.name.text)
  }
  if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node))tags.push(node.tagName.getText(file))
  ts.forEachChild(node,visit)
 }
 visit(file)
 return {native:tags.filter(tag=>host.has(tag)),tags}
}

it('uses the native assistant shell controls and sprite instead of local buttons, badges or artwork',()=>{
 const {native,tags}=controls('index.tsx')
 expect(tags.filter(tag=>['button','Badge','svg','path'].includes(tag))).toEqual([])
 expect(native).toEqual(expect.arrayContaining(['Button','IconAgentPresetOutlineRegular','IconChevronRightOutlineRegular','IconFlatListOutlineRegular','IconWarningTriangleOutlineRegular']))
})
it('keeps the measured private ring and native detail dialog behind a host button',()=>{
 const {native,tags}=controls('context-pressure.tsx')
 expect(tags).not.toContain('button')
 expect(native).toEqual(expect.arrayContaining(['Button','Modal']))
 expect(tags.filter(tag=>tag==='circle')).toHaveLength(2)
})
