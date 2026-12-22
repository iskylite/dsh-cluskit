import {createReadStream} from 'node:fs'
import {isIP} from 'node:net'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile} from 'node:fs/promises'
import {extname,join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'

const execFileAsync=promisify(execFile)

export type CanonicalAssetField='sn'|'hostname'|'inbandIp'|'bmcIp'|'pod'|'rack'|'model'|'role'

const COLUMN_PATTERNS:Record<CanonicalAssetField,RegExp>={
 sn:/^(?:sn|serial|serial_?number|序列号|主板\s*sn|资产编号)$/iu,
 hostname:/^(?:hostname|host|host_?name|node|node_?name|主机名|节点名|节点|设备名)$/iu,
 inbandIp:/^(?:inband_?ip|mgmt_?ip|management_?ip|ssh_?ip|ip|业务\s*ip|管理\s*ip|带内\s*ip|主机\s*ip|ip地址)$/iu,
 bmcIp:/^(?:bmc_?ip|ipmi_?ip|oob_?ip|outband_?ip|redfish_?ip|带外\s*ip|bmc地址|ipmi地址)$/iu,
 pod:/^(?:pod|cluster|集群|所属\s*pod|所属集群|pod名称)$/iu,
 rack:/^(?:rack|cabinet|u_?pos|position|机柜|机位|机柜\/机位)$/iu,
 model:/^(?:model|machine_?type|sku|机型|设备型号|服务器型号)$/iu,
 role:/^(?:role|node_?role|asset_?role|角色|用途|节点角色)$/iu,
}

export interface ParsedAssetRow{
 rowNumber:number
 sn?:string
 hostname?:string
 inbandIp?:string
 bmcIp?:string
 pod?:string
 rack?:string
 model?:string
 role?:string
}

export interface AssetTableAnomaly{
 rowNumber:number
 field:string
 value:string
 reason:string
}

export interface AssetTableDiffEntry{
 key:string
 kind:'new'|'updated'|'unchanged'
 row:ParsedAssetRow
 changedFields?:string[]
}

export interface AssetTableParseResult{
 format:'csv'|'tsv'|'xlsx'|'xls'|'ods'
 sheetName?:string
 sheets?:string[]
 needsColumnClarification:boolean
 headers:string[]
 columnMapping:Partial<Record<CanonicalAssetField,string>>
 unmappedHeaders:string[]
 stats:{
  totalRows:number
  validRows:number
  newCount:number
  updatedCount:number
  unchangedCount:number
  duplicateCount:number
  invalidCount:number
 }
 anomalies:AssetTableAnomaly[]
 sampleRows:ParsedAssetRow[]
 /** Full validated rows for Stage 2 batch creation (never dumped verbatim into LLM prompts). */
 rows:ParsedAssetRow[]
 diffs:AssetTableDiffEntry[]
}

export interface ExistingAssetSnapshot{
 object_ref:string
 display_name:string
 physical_key:string|null
 attributes_json?:string|null
}

export interface OfficeConvertHook{
 convertToCsv?:(inputPath:string,outputDir:string,sheetName?:string)=>Promise<{csvPath:string;sheets?:string[];sheetName?:string}>
}

/** Detect canonical column mapping from raw header strings. */
export function detectColumnMapping(headers:readonly string[]):{
 mapping:Partial<Record<CanonicalAssetField,string>>
 unmapped:string[]
 ambiguous:boolean
}{
 const mapping:Partial<Record<CanonicalAssetField,string>>={}
 const used=new Set<string>()
 let ambiguous=false
 for(const raw of headers){
  const h=raw.replace(/^\ufeff/,'').trim()
  if(!h)continue
  const hits:CanonicalAssetField[]=[]
  for(const [field,re] of Object.entries(COLUMN_PATTERNS) as [CanonicalAssetField,RegExp][]){
   if(re.test(h))hits.push(field)
  }
  if(hits.length===1){
   const f=hits[0]!
   if(mapping[f])ambiguous=true
   else {mapping[f]=raw;used.add(raw)}
  }else if(hits.length>1){
   ambiguous=true
  }
 }
 // Need at least one identity column (sn, hostname, or inbandIp/bmcIp)
 if(!mapping.sn&&!mapping.hostname&&!mapping.inbandIp&&!mapping.bmcIp)ambiguous=true
 return {mapping,unmapped:headers.filter(h=>h.trim()&&!used.has(h)),ambiguous}
}

/** Parse RFC-4180 CSV/TSV text lines handling quotes and escaped double quotes. */
export function parseDelimitedLine(line:string,delimiter:string):string[]{
 const out:string[]=[]
 let cur='',quoted=false
 for(let i=0;i<line.length;i++){
  const ch=line[i]!
  if(quoted){
   if(ch==='"'){
    if(line[i+1]==='"'){cur+='"';i++}
    else quoted=false
   }else cur+=ch
  }else{
   if(ch==='"')quoted=true
   else if(ch===delimiter){out.push(cur);cur=''}
   else cur+=ch
  }
 }
 out.push(cur)
 return out
}

export async function readCsvFileRows(filePath:string,delimiter:','|'\t'):Promise<{headers:string[];records:string[][]}>{
 const stream=createReadStream(filePath,{encoding:'utf8'})
 let carry=''
 let headers:string[]=[]
 const records:string[][]=[]
 for await(const chunk of stream){
  carry+=String(chunk)
  const lines=carry.split(/\r?\n/)
  carry=lines.pop()??''
  for(const raw of lines){
   const line=headers.length===0?raw.replace(/^\ufeff/,''):raw
   if(!line.trim())continue
   const cols=parseDelimitedLine(line,delimiter)
   if(headers.length===0)headers=cols
   else records.push(cols)
  }
 }
 if(carry.trim()){
  const line=headers.length===0?carry.replace(/^\ufeff/,''):carry
  const cols=parseDelimitedLine(line,delimiter)
  if(headers.length===0)headers=cols
  else records.push(cols)
 }
 return {headers,records}
}

async function convertSpreadsheetViaPython(inputPath:string,outputCsv:string,sheetName?:string):Promise<{sheets:string[];sheetName:string}>{
 const script=[
  'import csv, json, sys',
  'src, dst, req_sheet = sys.argv[1], sys.argv[2], sys.argv[3]',
  'try:',
  '    import openpyxl',
  'except ImportError:',
  '    print(json.dumps({"error": "missing_openpyxl"}))',
  '    sys.exit(2)',
  'wb = openpyxl.load_workbook(src, read_only=True, data_only=True)',
  'sheets = list(wb.sheetnames)',
  'target = req_sheet if req_sheet and req_sheet in sheets else sheets[0]',
  'ws = wb[target]',
  'with open(dst, "w", encoding="utf-8", newline="") as f:',
  '    w = csv.writer(f)',
  '    for row in ws.iter_rows(values_only=True):',
  '        w.writerow(["" if v is None else str(v) for v in row])',
  'wb.close()',
  'print(json.dumps({"sheets": sheets, "sheetName": target}))',
 ].join('\n')
 const pyBin=process.env.CLUSKIT_PYTHON||'python3'
 try{
  const {stdout}=await execFileAsync(pyBin,['-c',script,inputPath,outputCsv,sheetName??''],{timeout:60_000,maxBuffer:1024*1024})
  const parsed=JSON.parse(stdout.trim()) as {sheets?:string[];sheetName?:string;error?:string}
  if(parsed.error)throw new Error(`python_dependency_missing:${parsed.error}`)
  return {sheets:parsed.sheets??[],sheetName:parsed.sheetName??''}
 }catch(err){
  const msg=err instanceof Error?err.message:String(err)
  if(msg.includes('missing_openpyxl'))throw new Error('spreadsheet_converter_missing_openpyxl: 宿主未安装 openpyxl 且未提供 officeKit 转换能力，请安装 python3-openpyxl 或改传 CSV/TSV')
  throw new Error(`spreadsheet_convert_failed: ${msg.slice(0,200)}`)
 }
}

/**
 * Deterministic asset table parser (zero new npm dependencies).
 * - `.csv`/`.tsv`: stream-parsed in Node
 * - `.xlsx`/`.xls`/`.ods`: prefers host `ctx.officeKit`, falls back to Python `openpyxl`
 * Never returns raw file text; returns compact stats, anomalies, and validated diff rows.
 */
export async function parseAssetTableFile(input:{
 filePath:string
 filename?:string
 sheetName?:string
 columnOverrides?:Partial<Record<CanonicalAssetField,string>>
 existingAssets?:readonly ExistingAssetSnapshot[]
 officeKit?:OfficeConvertHook
 maxAnomalies?:number
}):Promise<AssetTableParseResult>{
 const ext=extname(input.filename??input.filePath).toLowerCase()
 const format=(ext==='.tsv'?'tsv':ext==='.xlsx'?'xlsx':ext==='.xls'?'xls':ext==='.ods'?'ods':'csv')
 const delimiter:'\t'|','=format==='tsv'?'\t':','
 let headers:string[]=[]
 let records:string[][]=[]
 let sheets:string[]|undefined
 let sheetName:string|undefined=input.sheetName

 if(format==='csv'||format==='tsv'){
  const parsed=await readCsvFileRows(input.filePath,delimiter)
  headers=parsed.headers
  records=parsed.records
 }else{
  const tmp=await mkdtemp(join(tmpdir(),'cluskit-asset-table-'))
  try{
   let csvPath=join(tmp,'converted.csv')
   if(input.officeKit?.convertToCsv){
    const res=await input.officeKit.convertToCsv(input.filePath,tmp,input.sheetName)
    csvPath=res.csvPath
    sheets=res.sheets
    sheetName=res.sheetName??sheetName
   }else{
    const res=await convertSpreadsheetViaPython(input.filePath,csvPath,input.sheetName)
    sheets=res.sheets
    sheetName=res.sheetName
   }
   const content=await readFile(csvPath,'utf8')
   if(!content.trim()){
    headers=[];records=[]
   }else{
    const parsed=await readCsvFileRows(csvPath,',')
    headers=parsed.headers
    records=parsed.records
   }
  }finally{
   await rm(tmp,{recursive:true,force:true}).catch(()=>{})
  }
 }

 const detected=detectColumnMapping(headers)
 const mapping:Partial<Record<CanonicalAssetField,string>>={...detected.mapping,...input.columnOverrides}
 const unmappedHeaders=headers.filter(h=>h.trim()&&!Object.values(mapping).includes(h))
 const idxOf=(field:CanonicalAssetField)=>{
  const col=mapping[field]
  return col===undefined?-1:headers.indexOf(col)
 }
 const idx={
  sn:idxOf('sn'),hostname:idxOf('hostname'),inbandIp:idxOf('inbandIp'),bmcIp:idxOf('bmcIp'),
  pod:idxOf('pod'),rack:idxOf('rack'),model:idxOf('model'),role:idxOf('role'),
 }

 const existingByKey=new Map<string,ExistingAssetSnapshot>()
 const existingByName=new Map<string,ExistingAssetSnapshot>()
 for(const a of input.existingAssets??[]){
  if(a.physical_key)existingByKey.set(a.physical_key.trim().toUpperCase(),a)
  if(a.display_name)existingByName.set(a.display_name.trim().toLowerCase(),a)
 }

 const maxAnomalies=input.maxAnomalies??20
 const anomalies:AssetTableAnomaly[]=[]
 const seenSn=new Set<string>()
 const rows:ParsedAssetRow[]=[]
 const diffs:AssetTableDiffEntry[]=[]
 let duplicateCount=0
 let invalidCount=0
 let newCount=0
 let updatedCount=0
 let unchangedCount=0

 const recordAnomaly=(rowNumber:number,field:string,value:string,reason:string)=>{
  if(anomalies.length<maxAnomalies)anomalies.push({rowNumber,field,value:value.slice(0,120),reason})
 }

 for(let i=0;i<records.length;i++){
  const r=records[i]!
  const rowNumber=i+2 // 1-indexed including header row
  const pick=(colIdx:number)=>colIdx>=0?(r[colIdx]??'').trim():''
  const sn=pick(idx.sn)||undefined
  const hostname=pick(idx.hostname)||undefined
  const inbandIp=pick(idx.inbandIp)||undefined
  const bmcIp=pick(idx.bmcIp)||undefined
  const pod=pick(idx.pod)||undefined
  const rack=pick(idx.rack)||undefined
  const model=pick(idx.model)||undefined
  const role=pick(idx.role)||undefined

  if(!sn&&!hostname&&!inbandIp&&!bmcIp){
   invalidCount++
   recordAnomaly(rowNumber,'row','','缺少 SN / 主机名 / IP 任一标识字段')
   continue
  }
  let rowInvalid=false
  if(inbandIp&&isIP(inbandIp)===0){
   rowInvalid=true
   recordAnomaly(rowNumber,'inbandIp',inbandIp,'带内 IP 格式非法')
  }
  if(bmcIp&&isIP(bmcIp)===0){
   rowInvalid=true
   recordAnomaly(rowNumber,'bmcIp',bmcIp,'带外 BMC IP 格式非法')
  }
  if(rowInvalid){invalidCount++;continue}

  if(sn){
   const snKey=sn.toUpperCase()
   if(seenSn.has(snKey)){
    duplicateCount++
    recordAnomaly(rowNumber,'sn',sn,'表内 SN 重复，已跳过')
    continue
   }
   seenSn.add(snKey)
  }

  const parsedRow:ParsedAssetRow={rowNumber,...(sn?{sn}:{}),...(hostname?{hostname}:{}),...(inbandIp?{inbandIp}:{}),...(bmcIp?{bmcIp}:{}),...(pod?{pod}:{}),...(rack?{rack}:{}),...(model?{model}:{}),...(role?{role}:{})}
  rows.push(parsedRow)

  const match=(sn?existingByKey.get(sn.toUpperCase()):undefined)??(hostname?existingByName.get(hostname.toLowerCase()):undefined)
  const key=sn??hostname??inbandIp??bmcIp!
  if(!match){
   newCount++
   diffs.push({key,kind:'new',row:parsedRow})
  }else{
   let attrs:Record<string,unknown>={}
   try{if(match.attributes_json)attrs=JSON.parse(match.attributes_json) as Record<string,unknown>}catch{}
   const changedFields:string[]=[]
   if(inbandIp&&attrs.inband_ip!==inbandIp&&attrs.ip!==inbandIp)changedFields.push('inbandIp')
   if(bmcIp&&attrs.bmc_ip!==bmcIp&&attrs.outband_ip!==bmcIp)changedFields.push('bmcIp')
   if(rack&&attrs.rack!==rack)changedFields.push('rack')
   if(model&&attrs.model!==model)changedFields.push('model')
   if(changedFields.length>0){
    updatedCount++
    diffs.push({key,kind:'updated',row:parsedRow,changedFields})
   }else{
    unchangedCount++
    diffs.push({key,kind:'unchanged',row:parsedRow})
   }
  }
 }

 const needsClarification=(sheets!==undefined&&sheets.length>1&&!input.sheetName)||(detected.ambiguous&&!input.columnOverrides)
 return {
  format,
  ...(sheetName?{sheetName}:{}),
  ...(sheets?{sheets}:{}),
  needsColumnClarification:needsClarification,
  headers,
  columnMapping:mapping,
  unmappedHeaders,
  stats:{
   totalRows:records.length,
   validRows:rows.length,
   newCount,
   updatedCount,
   unchangedCount,
   duplicateCount,
   invalidCount,
  },
  anomalies,
  sampleRows:rows.slice(0,5),
  rows,
  diffs,
 }
}
