import {readdirSync,readFileSync} from 'node:fs'
import {join,posix} from 'node:path'
import {fileURLToPath} from 'node:url'
import ts from 'typescript'
import {expect,it} from 'vitest'

const client=fileURLToPath(new URL('../packages/plugin-ops-ui/client/',import.meta.url))
const primitives='@deepseek-ai/dsh-client-ui-primitives'
const host=fileURLToPath(new URL('../third_party/deepseek-harness/packages/client/ui-primitives/src/client/',import.meta.url))
const parse=(name:string,source:string)=>ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true)

// Read only the pinned *export surface*, never lint the host's own HTML.
function publicValues(){
 const names=new Set<string>()
 const barrel=parse('index.ts',readFileSync(join(host,'index.ts'),'utf8'))
 for(const decl of barrel.statements){
  if(!ts.isExportDeclaration(decl)||decl.isTypeOnly)continue
  if(decl.exportClause&&ts.isNamedExports(decl.exportClause)){
   for(const spec of decl.exportClause.elements)if(!spec.isTypeOnly)names.add(spec.name.text)
  }else if(!decl.exportClause&&decl.moduleSpecifier&&ts.isStringLiteral(decl.moduleSpecifier)&&decl.moduleSpecifier.text==='./icons/index.tsx'){
   const icons=parse('icons/index.tsx',readFileSync(join(host,'icons/index.tsx'),'utf8'))
   for(const stmt of icons.statements)if(ts.isVariableStatement(stmt)&&stmt.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)){
    for(const d of stmt.declarationList.declarations)if(ts.isIdentifier(d.name))names.add(d.name.text)
   }
  }
 }
 return names
}
const native=publicValues()
const controls=new Set(['button','select','datalist','optgroup','option','input','details','summary','dialog','menu'])
const interactive=/^(?:button|checkbox|combobox|dialog|alertdialog|link|listbox|menu(?:bar|item(?:checkbox|radio)?)?|option|radio(?:group)?|searchbox|slider|spinbutton|switch|tab(?:list)?|textbox|tree(?:item)?)$/u
// No public multiline editor with native IME/newline handling. InlineEditor saves on Enter.
// File + owning function, never a module-wide pass. Only the shared adapter may own this element.
const multiline='multiline-field.tsx:MultilineField'
const wrappers:Record<string,readonly string[]>={
 'dsh-select.tsx:DshSelect':['Button','Menu'],
 'ops-content-controls.tsx:OpsTextArea':['MultilineField'],
 'settings-controls.tsx:SettingsTextarea':['MultilineField'],
 'ops-content-controls.tsx:OpsDisclosure':['DisclosureRow'],
 'ops-content-controls.tsx:ConfirmAction':['Button','Modal'],
 'settings-controls.tsx:SettingsDisclosure':['DisclosureRow'],
 'settings-controls.tsx:SettingsInput':['Input'],
 'chart-view.tsx:ChartViewport':['Button','Modal','IconFullscreenOutlineRegular'],
 'settings-skills.tsx:Viewer':['SegmentedControl'], // A row of pressed Buttons is not a tab switch.
 'settings-skills.tsx:Modal':['Modal'],
 'settings-mcp.tsx:Dialog':['Modal'],
 'dock-pages.tsx:Tag':['Tag'],
}
const reserved=new Set([...native,...Object.keys(wrappers).map(key=>key.slice(key.indexOf(':')+1)),'MultilineField'])
function owner(node:ts.Node):string{
 for(let n=node.parent;n;n=n.parent){
  if((ts.isFunctionDeclaration(n)||ts.isFunctionExpression(n))&&n.name)return n.name.text
  if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isArrowFunction(n.initializer))return n.name.text
 }
 return ''
}
function roleConflict(node:ts.Expression|undefined):boolean{
 if(!node||ts.isIdentifier(node)&&node.text==='undefined')return false
 if(ts.isStringLiteralLike(node))return node.text.split(/\s+/u).some(r=>interactive.test(r))
 if(ts.isConditionalExpression(node))return roleConflict(node.whenTrue)||roleConflict(node.whenFalse)
 return true // Unknown role expressions must be reviewed, not silently routed around the gate.
}

function audit(sources:Record<string,string>){
 // Bind JSX names in their lexical scope (including shadowing) without loading the project/DOM.
 const files=new Map(Object.entries(sources).map(([name,text])=>[name,parse(name,text)]))
 const options:ts.CompilerOptions={noResolve:true,noLib:true,types:[],jsx:ts.JsxEmit.Preserve}
 const program=ts.createProgram([...files.keys()],options,{
  ...ts.createCompilerHost(options),getCurrentDirectory:()=>'.',getSourceFile:name=>files.get(name),
 })
 const checker=program.getTypeChecker(),errors:string[]=[]
 for(const [name,file] of files){
  const used=new Map<string,Set<string>>()
  const fail=(node:ts.Node,message:string)=>{
   errors.push(name+':'+(file.getLineAndCharacterOfPosition(node.getStart(file)).line+1)+' '+message)
  }
  // A host import alone (or an unused JSX sample) does not fulfil an adapter contract.
  function record(node:ts.Node,scope:string,value:string){
   if(!wrappers[scope])return
   for(let p=node.parent;p;p=p.parent){
    if(ts.isReturnStatement(p)||ts.isArrowFunction(p)&&!ts.isBlock(p.body)){
     if(!used.has(scope))used.set(scope,new Set())
     used.get(scope)!.add(value)
     return
    }
    if(ts.isFunctionLike(p))return
   }
  }
  function classify(node:ts.JsxOpeningElement|ts.JsxSelfClosingElement){
   const tag=node.tagName,local=tag.getText(file),scope=name+':'+owner(node)
   const props=node.attributes.properties
   const attr=(key:string)=>props.find((p):p is ts.JsxAttribute=>ts.isJsxAttribute(p)&&p.name.getText(file)===key)
   if(/^[a-z]/u.test(local)&&!local.includes('.')){
    const area=local==='textarea'&&scope===multiline
    if(controls.has(local)||local==='textarea'&&!area)fail(node,'raw <'+local+'>')
    // No generic public Table/List or data plot. Semantic markup is fine, clickable cells are not.
    if(local==='svg'&&scope!=='context-pressure.tsx:Meter'&&scope!=='dock-pages.tsx:TopologyGraph')fail(node,'use published icon or document data drawing')
    for(const prop of props){
     if(ts.isJsxSpreadAttribute(prop)){
      if(!area||prop.expression.getText(file)!=='props')fail(prop,'unreviewed DOM spread')
      continue
     }
     const key=prop.name.getText(file),v=prop.initializer
     if(key==='role'&&roleConflict(v&&ts.isJsxExpression(v)?v.expression:v&&ts.isStringLiteral(v)?v:undefined))fail(prop,'interactive role')
     if(['contentEditable','dangerouslySetInnerHTML','aria-checked','aria-pressed','aria-haspopup'].includes(key))fail(prop,'DOM '+key)
     if(!/^on[A-Z]/u.test(key))continue
     if(local==='form'&&key==='onSubmit')continue // Native form semantics, no custom control.
     // Redirect the host's existing new-session button; this wrapper has no hit area of its own.
     if(scope==='session-navigation.tsx:installNewSessionNavigation'&&local==='div'&&key==='onClickCapture'
      &&v?.getText(file)==='{redirect}'&&attr('style')?.initializer?.getText(file).replace(/\s/g,'')==="{{display:'contents'}}")continue
     fail(prop,'DOM event '+key)
    }
    return
   }
   const ref=ts.isPropertyAccessExpression(tag)?tag.expression:tag
   const decl=checker.getSymbolAtLocation(ref)?.declarations?.[0]
   let value=local
   if(decl&&(ts.isImportSpecifier(decl)||ts.isNamespaceImport(decl))){
    const clause=ts.isNamespaceImport(decl)?decl.parent:decl.parent.parent
    const spec=clause.parent.moduleSpecifier
    if(!ts.isStringLiteral(spec))return fail(node,'unsupported import')
    const from=spec.text
    value=ts.isImportSpecifier(decl)?(decl.propertyName??decl.name).text:ts.isPropertyAccessExpression(tag)?tag.name.text:local
    if(clause.isTypeOnly||ts.isImportSpecifier(decl)&&decl.isTypeOnly)return fail(node,'type-only '+value)
    if(from===primitives){
     if(!native.has(value)||ts.isImportSpecifier(decl)&&tag!==ref)return fail(node,'not a public primitive: '+local)
     if(value==='Button'&&attr('role'))fail(node,'do not recreate a control with Button role')
     if(native.has(local)&&value!==local)fail(node,'misleading host alias '+local)
     record(node,scope,value)
     if(scope==='dsh-select.tsx:DshSelect'){
      if(value==='Button'){
       const element=ts.isJsxElement(node.parent)?node.parent:node
       const anchor=element.parent.parent
       if(!ts.isJsxAttribute(anchor)||anchor.name.getText(file)!=='anchor')fail(node,'use the host Menu anchor')
      }
      if(value==='Menu'&&!['selectedId','anchor','onSelect'].every(key=>attr(key)?.initializer))fail(node,'Menu must own selection and anchor')
     }
     return
    }
    // Chart Tooltip is data-bound to Recharts coordinates, not a static help bubble.
    if(name==='chart-plot.tsx'&&from==='recharts'&&['ResponsiveContainer','ComposedChart','CartesianGrid','XAxis','YAxis','Tooltip','Line','Scatter','Bar'].includes(value))return
    if(!from.startsWith('.'))return fail(node,'non-host component '+from+':'+value)
    const target=posix.join(posix.dirname(name),from)
    if(!files.has(target))return fail(node,'component outside audited client: '+target)
    if(target+':'+value===multiline&&(!reserved.has(local)||value===local))return record(node,scope,value)
    if(wrappers[target+':'+value]&&(!reserved.has(local)||value===local))return
   }
   if(decl&&ts.isImportClause(decl))return fail(node,'unverified default import '+local)
   if(decl&&ts.isVariableDeclaration(decl)&&decl.initializer&&ts.isStringLiteralLike(decl.initializer))fail(node,'dynamic DOM alias '+local)
   if(wrappers[name+':'+value]&&decl&&ts.isFunctionDeclaration(decl))return
   if(reserved.has(value)||reserved.has(local))
    fail(node,'unverified component '+local)
  }
  function visit(node:ts.Node){
   if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node))classify(node)
   if(ts.isCallExpression(node)){
    const call=node.expression
    const key=ts.isPropertyAccessExpression(call)?call.name.text:ts.isIdentifier(call)?call.text:''
    const decl=ts.isIdentifier(call)?checker.getSymbolAtLocation(call)?.declarations?.[0]:undefined
    const factory=decl&&ts.isImportSpecifier(decl)?decl.propertyName?.text??key:key
    if(['createElement','createElementNS','jsx','jsxs','jsxDEV'].includes(factory)){
     const arg=node.arguments[factory==='createElementNS'?1:0]
     // No UI for CSV download or injected CSS. Host fall-back renders the original turn-error slot.
     const tag=arg&&ts.isStringLiteralLike(arg)?arg.text:undefined
     const direct=call.getText(file)
     if(!(name==='chart-data.ts'&&owner(node)==='saveChartCsv'&&direct==='document.createElement'&&tag==='a')
      &&!(name==='bench/RawLogViewer.tsx'&&owner(node)==='downloadLog'&&direct==='document.createElement'&&tag==='a')
      &&!(name==='index.tsx'&&owner(node)==='apply'&&direct==='document.createElement'&&tag==='style')
      // Stable host for createPortal; the fullscreen UI remains a real DSH Modal.
      &&!(name==='chart-view.tsx'&&owner(node)==='ChartViewport'&&direct==='slot.ownerDocument.createElement'&&tag==='div')
      &&!(name==='ops-error-view.tsx'&&owner(node)==='mountOpsTurnError'&&arg&&ts.isAsExpression(arg)&&arg.expression.getText(file)==='stock.component'))
      fail(node,'element factory '+factory)
    }
   }
   ts.forEachChild(node,visit)
  }
  for(const problem of program.getSyntacticDiagnostics(file))errors.push(name+': syntax '+problem.code)
  visit(file)
  for(const [key,expected] of Object.entries(wrappers))if(key.startsWith(name+':')){
   for(const item of expected)if(!used.get(key)?.has(item))errors.push(key+' must render DSH '+item)
  }
 }
 return errors.sort()
}

it('checks all first-party ops UI controls against the pinned DSH exports',()=>{
 const names=readdirSync(client,{recursive:true,encoding:'utf8'}).filter(name=>/\.[cm]?tsx?$/u.test(name))
 expect(names).toEqual(expect.arrayContaining(['index.tsx','settings.tsx','dock-pages.tsx','dsh-select.tsx']))
 expect(audit(Object.fromEntries(names.map(name=>[name,readFileSync(join(client,name),'utf8')])))).toEqual([])
})

const selector="import {Menu as HostMenu, Button as Trigger} from '"+primitives+"';export function DshSelect(){return <HostMenu anchor={<Trigger/>} selectedId={id} onSelect={choose}/>}"
it.each([
 ['renamed native + thin wrapper',{'dsh-select.tsx':selector,'screen.tsx':"import {DshSelect as Picker} from './dsh-select.tsx'; <Picker/>"}],
 ['namespace',{'page.tsx':"import * as UI from '"+primitives+"';<UI.Button/>"}],
 ['data and status',{'data.tsx':'<table><tbody><tr><td role={failed?"alert":"status"}>B</td></tr></tbody></table>'}],
 ['multiline',{'multiline-field.tsx':'function MultilineField(){return <textarea {...props}/>}'}],
 ['pressure ring',{'context-pressure.tsx':'function Meter(){return <svg><circle/></svg>}'}],
 ['chart adapter',{'chart-plot.tsx':"import {Tooltip} from 'recharts';<Tooltip/>"}],
] as const)('allows %s',(_,sources)=>{expect(audit(sources)).toEqual([])})

it.each([
 ['native select','<select><option/></select>','raw <select>'],
 ['fake Menu','function Menu(){return <div/>};<Menu/>','unverified component Menu'],
 ['same name, wrong library',"import {Button} from 'lookalike';<Button/>",'non-host component'],
 ['shadowed import',"import {Button} from '"+primitives+"';function X(Button){return <Button/>}",'unverified component'],
 ['type-only import',"import type {Menu} from '"+primitives+"';<Menu/>",'type-only'],
 ['made-up export',"import {Dropdown} from '"+primitives+"';<Dropdown/>",'not a public primitive'],
 ['incorrect alias',"import {Input as Button} from '"+primitives+"';<Button/>",'misleading host alias'],
 ['default import',"import Widget from 'mock';<Widget/>",'unverified default import'],
 ['DOM component alias',"const Trigger='button';<Trigger/>",'dynamic DOM alias'],
 ['radio','<input type="radio"/>','raw <input>'],
 ['dialog','<dialog/>','raw <dialog>'],
 ['button','<button/>','raw <button>'],
 ['pseudo role','<div role={"listbox"}/>','interactive role'],
 ['pseudo event','<td onKeyDown={choose}/>','DOM event'],
 ['capture','<span onClickCapture={toggle}/>','DOM event'],
 ['pseudo radio',"import {Button} from '"+primitives+"';<Button role='radio'/>",'Button role'],
 ['interactive chart',"function TopologyGraph(){return <svg onClick={hit}/>}",'DOM event'],
 ['spread','<div {...props}/>','DOM spread'],
 ['custom icon','<svg/>','published icon'],
 ['other textarea','<textarea/>','raw <textarea>'],
 ['imperative DOM',"document.createElement('select')",'element factory'],
 ['aliased React factory',"import {createElement as h} from 'react';h('button')",'element factory'],
] as const)('rejects %s',(_,source,reason)=>{expect(audit({'page.tsx':source}).join('\n')).toContain(reason)})

it('checks the implementation of a local adapter rather than trusting its name or an unused import',()=>{
 expect(audit({'dsh-select.tsx':selector.replace('<HostMenu','<div')}).join('\n')).toContain('must render DSH Menu')
 expect(audit({'dsh-select.tsx':selector.replace('return <HostMenu','const unused=<HostMenu')}).join('\n')).toContain('must render DSH Menu')
 expect(audit({'dsh-select.tsx':selector.replace('selectedId','active')}).join('\n')).toContain('Menu must own selection')
})
