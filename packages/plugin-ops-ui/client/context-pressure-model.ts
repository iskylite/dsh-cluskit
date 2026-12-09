import type {OpsContextPressure} from '../../plugin-rsi-eval/src/context-budget.ts'
const percent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1})
export function pressureReading(ratio:number){
 const rounded=percent.format(ratio)
 if(rounded==='100%'&&ratio!==1)return ratio>1?'>100%':'<100%'
 return rounded
}

export function pressureLimitText(p:Pick<OpsContextPressure,'exceeded'|'limiting'>){
 const limits={tokens:'Token',bytes:'字节'}
 const over=p.exceeded.map(side=>limits[side]).join('、')
 return {over,description:over?'已超出'+over+'上限。':'当前更接近上限的是'+limits[p.limiting]+'。'}
}
