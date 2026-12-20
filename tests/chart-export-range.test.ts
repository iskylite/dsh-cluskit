import {createRequire} from 'node:module'
import {expect,it,vi} from 'vitest'
import {AssistantChartView} from '../packages/plugin-ops-ui/client/chart-plot.tsx'
import {chartCsv} from '../packages/plugin-ops-ui/client/chart-data.ts'
import type {ChartModel} from '../packages/plugin-ops-ui/client/chart-model.ts'

// Exercise the real chart's export callback, replacing only the DOM download
// and host primitives. A rendered page must not implicitly filter the data.
const {buttons,save}=vi.hoisted(()=>({buttons:new Map<string,()=>void>(),save:vi.fn()}))
vi.mock('../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js',()=>({
 Button:({children,onClick}:{children:unknown;onClick:()=>void})=>{
  if(typeof children==='string')buttons.set(children,onClick)
  return null
 },DisclosureRow:()=>null,IconChevronDownOutlineRegular:()=>null,
 IconChevronLeftOutlineRegular:()=>null,IconChevronRightOutlineRegular:()=>null,IconEllipsisOutlineRegular:()=>null,
}))
vi.mock('../packages/plugin-ops-ui/client/chart-data.ts',async original=>({
 ...await original<typeof import('../packages/plugin-ops-ui/client/chart-data.ts')>(),saveChartCsv:save,
}))
const req=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
const {createElement}=req('react'),{renderToStaticMarkup}=req('react-dom/server')
function exported(model:ChartModel,label:string){
 buttons.clear();save.mockClear()
 renderToStaticMarkup(createElement(AssistantChartView,{model}))
 buttons.get(label)!()
 expect(save).toHaveBeenCalledOnce()
 return chartCsv(save.mock.calls[0]![0]).trimEnd().split('\r\n')
}
it('exports points beyond the 128-point page, keeping source zeros and gaps',()=>{
 const points=Array.from({length:266},(_,x)=>({x,value:x===8?null:x}))
 const lines=exported({kind:'line',title:'带宽',xLabel:'轮次',yLabel:'带宽',unit:'count',xType:'number',series:[{label:'列',points}]},'导出当前 CSV')
 expect(lines).toHaveLength(267)
 expect(lines[1]).toBe('0,0')
 expect(lines[9]).toBe('8,')
 expect(lines.at(-1)).toBe('265,265')
})
it('exports every directed pair beyond the 10×8 heatmap viewport',()=>{
 const rows=Array.from({length:13},(_,i)=>'R'+i),columns=Array.from({length:11},(_,i)=>'C'+i)
 const cells=rows.map((_,i)=>columns.map((_,j)=>i*100+j))
 const lines=exported({kind:'heatmap',title:'矩阵',xLabel:'目标',yLabel:'源',unit:'count',rows,columns,cells},'导出完整矩阵 CSV')
 expect(lines).toHaveLength(14)
 expect(lines[0]!.split(',')).toHaveLength(12)
 expect(lines.at(-1)).toMatch(/^"R12",1200,.*?,1210$/u)
})
