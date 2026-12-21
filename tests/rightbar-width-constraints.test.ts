import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {describe,expect,it} from 'vitest'

const clientDir=resolve(import.meta.dirname,'../packages/plugin-ops-ui/client')
const readCss=(rel:string)=>readFileSync(resolve(clientDir,rel),'utf8')

function ruleBody(css:string,selector:string):string {
 const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
 const match=css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
 if(!match)throw new Error(`Selector not found: ${selector}`)
 return match[1]!
}

function hasBareFr(track:string):boolean {
 const stripped=track.replace(/minmax\([^)]*\)/g,'')
 return /\b1fr\b/.test(stripped)
}

describe('Rightbar width constraints and overflow containment',()=>{
 it('contains horizontal overflow in .cluskit-dock-body and aligns charts to full width',()=>{
  const dock=readCss('dock.css')
  const body=ruleBody(dock,'.cluskit-dock-body')
  expect(body).toMatch(/overflow-x\s*:\s*hidden/)
  expect(body).toMatch(/overflow-y\s*:\s*auto/)
  expect(body).not.toMatch(/(?:^|;|\s)overflow\s*:\s*auto/)
  expect(ruleBody(dock,'.cluskit-dock-body .cluskit-chart')).toMatch(/max-width\s*:\s*100%/)
 })

 it('constrains trace detail grid columns and wrapping',()=>{
  const css=readCss('trace-detail-tab.css')
  const root=ruleBody(css,'.cluskit-trace-detail')
  expect(root).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  expect(root).toMatch(/min-width\s*:\s*0/)
  expect(root).toMatch(/max-width\s*:\s*100%/)
  expect(ruleBody(css,'.cluskit-trace-ai-card')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  expect(ruleBody(css,'.cluskit-trace-ai-head')).toMatch(/flex-wrap\s*:\s*wrap/)
  expect(ruleBody(css,'.cluskit-trace-stderr')).toMatch(/max-width\s*:\s*100%/)
 })

 it('gives single-column dock and activity grid containers explicit minmax(0, 1fr)',()=>{
  const dock=readCss('dock.css')
  const singleColSelectors=[
   '.cluskit-flow-dag',
   '.cluskit-flow-failure',
   '.cluskit-wp-tools,.cluskit-wp-reports',
   '.cluskit-wp-approval-body',
   '.cluskit-skill-diff-pane',
   '.cluskit-dock-fields',
   '.cluskit-dock-receipts li',
   '.cluskit-dock-form',
   '.cluskit-recovery-dock',
   '.cluskit-recovery-list',
   '.cluskit-incident-card',
   '.cluskit-dock-diagnostic-card',
   '.cluskit-dock-diagnostic-list',
   '.cluskit-dock-watchdog-card',
   '.cluskit-dock-focus-card',
   '.cluskit-dock-call-err',
   '.cluskit-discovery-stages',
   '.cluskit-worker-subagent-rows',
   '.cluskit-delegation-list',
   '.cluskit-delegation-row',
  ]
  for(const sel of singleColSelectors){
   expect(ruleBody(dock,sel),`${sel} should define minmax(0,1fr)`).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  }
  const style=readCss('style.css')
  expect(ruleBody(style,'.cluskit-activity-tree > ul')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
 })

 it('allows wrapping on narrow dock headers, footers, and replay blocks',()=>{
  const dock=readCss('dock.css')
  expect(ruleBody(dock,'.cluskit-wp-title-row')).toMatch(/flex-wrap\s*:\s*wrap/)
  const composer=ruleBody(dock,'.cluskit-wp-readonly-composer')
  expect(composer).toMatch(/flex-wrap\s*:\s*nowrap/)
  expect(composer).toMatch(/min-width\s*:\s*0/)
  expect(composer).toMatch(/overflow\s*:\s*hidden/)
  expect(ruleBody(dock,'.cluskit-wp-model-label')).toMatch(/text-overflow\s*:\s*ellipsis/)
  expect(ruleBody(dock,'.cluskit-recovery-pager')).toMatch(/flex-wrap\s*:\s*wrap/)
  expect(ruleBody(dock,'.cluskit-recovery-footer')).toMatch(/flex-wrap\s*:\s*wrap/)
  expect(ruleBody(dock,'.cluskit-dock-box header,.cluskit-dock-receipts header')).toMatch(/flex-wrap\s*:\s*wrap/)
  expect(ruleBody(dock,'.cluskit-wp-collapse pre')).toMatch(/white-space\s*:\s*pre-wrap/)
  expect(ruleBody(dock,'.cluskit-wp-collapse pre')).toMatch(/overflow-wrap\s*:\s*anywhere/)
  expect(ruleBody(dock,'.cluskit-wp-replay-list,.cluskit-wp-replay-item,.cluskit-wp-replay-detail')).toMatch(/min-width\s*:\s*0/)
 })

 it('keeps resource ledger header actions wrappable and 3-column filters within 520px',()=>{
  const css=readCss('biz-cards.css')
  expect(ruleBody(css,'.cluskit-resource-ledger .cluskit-ledger-top')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  expect(ruleBody(css,'.cluskit-resource-ledger .cluskit-ledger-batchbar')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  expect(ruleBody(css,'.cluskit-ledger-template-drawer')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  expect(ruleBody(css,'.cluskit-resource-ledger .cluskit-ledger-card')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/)
  const actions=ruleBody(css,'.cluskit-resource-ledger .cluskit-ledger-head-actions')
  expect(actions).toMatch(/flex-wrap\s*:\s*wrap/)
  expect(actions).not.toMatch(/nowrap/)

  const containerMatch=css.match(/@container\s+ledger\s*\(min-width:\s*520px\)\s*\{([\s\S]*?)\n\}/)
  expect(containerMatch).toBeTruthy()
  const filterMatch=containerMatch![1]!.match(/\.cluskit-ledger-filters\s*\{\s*grid-template-columns\s*:\s*([^;]+);/)
  expect(filterMatch).toBeTruthy()
  const mins=[...filterMatch![1]!.matchAll(/minmax\((\d+)px,/g)].map(m=>Number(m[1]))
  expect(mins.length).toBe(3)
  const totalMin=mins.reduce((a,b)=>a+b,0)+16+24
  expect(totalMin).toBeLessThanOrEqual(520)
 })

 it('uses no bare 1fr column tracks in task-detail, domain-bodies, or bench-views CSS',()=>{
  for(const file of ['task-detail/task-detail.css','domain-bodies/domain-bodies.css','bench/bench-views.css']){
   const css=readCss(file)
   const matches=[...css.matchAll(/grid-template-columns\s*:\s*([^;}\n]+)/g)]
   for(const m of matches){
    expect(hasBareFr(m[1]!),`${file} has bare 1fr in: ${m[1]}`).toBe(false)
   }
  }
 })
})
