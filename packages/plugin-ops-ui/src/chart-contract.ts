// Owner-scoped projections only. No chart scripts, user styles, remote URLs or executable formatters.
export type ChartAxis='bytes'|'size'|'progress_pct'|'round'|'category'|'none'|'epoch_ms'
export type ChartScope='node'|'device'|'pair'|'group'
export type ChartSource='result_event'|'raw_replay'|'verified_report'|'progress_event'|'event_replay'
export interface ChartBinding {
 id:string; operationId:string;benchmark:string;metric:string;unit:string;scope:ChartScope;
 targets:string[];round?:number;variant?:string;source:ChartSource;evidenceRef:string;verified:boolean
}
export interface ChartPoint {x:number;label?:string;value:number|null;evidenceRef?:string}
export interface ChartSeries extends ChartBinding {axis:ChartAxis;points:ChartPoint[]}
export interface ChartMatrix extends ChartBinding {rows:string[];columns:string[];cells:(number|null)[][]}
export interface ChartResidual {
 id:string;targets:string[];round?:number;value:number;threshold:number|null;
 verdict:'unknown'|'passed'|'failed';evidenceRef:string
}
export interface BenchmarkChartSnapshot {
 version:1;taskId:string;operationId?:string;series:ChartSeries[];matrices:ChartMatrix[];residuals:ChartResidual[];warnings:string[]
}
