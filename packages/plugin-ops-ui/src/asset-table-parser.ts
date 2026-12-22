import {createReadStream} from 'node:fs'
import {isIP} from 'node:net'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {extname,join,posix} from 'node:path'
import {tmpdir} from 'node:os'
import {inflateRawSync} from 'node:zlib'

const execFileAsync=promisify(execFile)

export type CanonicalAssetField='sn'|'hostname'|'inbandIp'|'bmcIp'|'pod'|'rack'|'model'|'role'

const COLUMN_PATTERNS:Record<CanonicalAssetField,RegExp>={
 sn:/^(?:sn|serial|serial_?number|序列号|主板\s*sn|资产编号)$/iu,
 hostname:/^(?:hostname|host|host_?name|node|node_?name|主机名|节点名|节点|设备名)$/iu,
 inbandIp:/^(?:inband_?ip|mgmt_?ip|management_?ip|ssh_?ip|ipv4(?:_?addr(?:ess)?)?|ip_?addr(?:ess)?|ip|业务\s*ip|管理\s*ip|带内\s*ip|主机\s*ip|ip地址)$/iu,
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
 headerRow:number
 autoDetectedHeaderRow:boolean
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

/**
 * Pick the effective header row from raw table rows.
 * Supports explicit 1-based override or automatic multi-row/merged-group header detection
 * across the first 10 rows (e.g. row 1 merged category + row 2 actual column names).
 */
export function selectHeaderRow(allRows:readonly string[][],explicitHeaderRow?:number):{
 headers:string[]
 records:string[][]
 headerRow:number
 autoDetected:boolean
}{
 if(!allRows.length)return {headers:[],records:[],headerRow:1,autoDetected:false}
 if(explicitHeaderRow!==undefined&&Number.isInteger(explicitHeaderRow)&&explicitHeaderRow>=1){
  const clamped=Math.min(explicitHeaderRow,allRows.length)
  const idx=clamped-1
  return {headers:allRows[idx]!,records:allRows.slice(idx+1),headerRow:clamped,autoDetected:false}
 }
 const scoreRow=(row:readonly string[])=>{
  const d=detectColumnMapping(row)
  const fieldCount=Object.keys(d.mapping).length
  const hasIdentity=Boolean(d.mapping.sn||d.mapping.hostname||d.mapping.inbandIp||d.mapping.bmcIp)
  const score=fieldCount*10+(hasIdentity?100:0)+(!d.ambiguous&&fieldCount>0?5:0)
  return {fieldCount,hasIdentity,score}
 }
 const firstScore=scoreRow(allRows[0]!)
 let bestIdx=0
 let bestScore=firstScore.score
 const scanLimit=Math.min(allRows.length,10)
 for(let i=1;i<scanLimit;i++){
  const s=scoreRow(allRows[i]!)
  if(firstScore.fieldCount===0){
   if(s.hasIdentity||s.fieldCount>0){
    if(bestIdx===0||s.score>bestScore){bestIdx=i;bestScore=s.score}
   }
  }else if(s.fieldCount>firstScore.fieldCount&&s.score>bestScore){
   bestIdx=i
   bestScore=s.score
  }
 }
 return {
  headers:allRows[bestIdx]!,
  records:allRows.slice(bestIdx+1),
  headerRow:bestIdx+1,
  autoDetected:bestIdx>0,
 }
}

export async function readCsvFileAllRows(filePath:string,delimiter:','|'\t'):Promise<string[][]>{
 const stream=createReadStream(filePath,{encoding:'utf8'})
 let carry=''
 const rows:string[][]=[]
 for await(const chunk of stream){
  carry+=String(chunk)
  const lines=carry.split(/\r?\n/)
  carry=lines.pop()??''
  for(const raw of lines){
   const line=rows.length===0?raw.replace(/^\ufeff/,''):raw
   if(!line.trim())continue
   rows.push(parseDelimitedLine(line,delimiter))
  }
 }
 if(carry.trim()){
  const line=rows.length===0?carry.replace(/^\ufeff/,''):carry
  rows.push(parseDelimitedLine(line,delimiter))
 }
 return rows
}

export async function readCsvFileRows(filePath:string,delimiter:','|'\t',headerRow?:number):Promise<{headers:string[];records:string[][];headerRow:number;autoDetected:boolean}>{
 const allRows=await readCsvFileAllRows(filePath,delimiter)
 return selectHeaderRow(allRows,headerRow)
}

function decodeXmlEntities(text:string):string{
 return text
  .replace(/&#x([0-9a-fA-F]+);/g,(_,h)=>String.fromCodePoint(parseInt(h,16)))
  .replace(/&#(\d+);/g,(_,d)=>String.fromCodePoint(parseInt(d,10)))
  .replace(/&lt;/g,'<')
  .replace(/&gt;/g,'>')
  .replace(/&quot;/g,'"')
  .replace(/&apos;/g,"'")
  .replace(/&amp;/g,'&')
}

function xmlAttr(tag:string,name:string):string|undefined{
 const re=new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`,'i')
 const m=re.exec(tag)
 if(!m)return undefined
 return decodeXmlEntities(m[2]??m[3]??'')
}

function extractZipEntries(buf:Buffer):Map<string,Buffer>{
 // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail.
 const minEocdOffset=Math.max(0,buf.length-65557)
 let eocdOffset=-1
 for(let i=buf.length-22;i>=minEocdOffset;i--){
  if(buf.readUInt32LE(i)===0x06054b50){eocdOffset=i;break}
 }
 if(eocdOffset<0)throw new Error('xlsx_invalid_zip: missing end of central directory')
 const totalEntries=buf.readUInt16LE(eocdOffset+10)
 const cdOffset=buf.readUInt32LE(eocdOffset+16)
 if(totalEntries===0xffff||cdOffset===0xffffffff)throw new Error('xlsx_unsupported_zip64')
 const entries=new Map<string,Buffer>()
 let pos=cdOffset
 for(let i=0;i<totalEntries;i++){
  if(pos+46>buf.length||buf.readUInt32LE(pos)!==0x02014b50)break
  const method=buf.readUInt16LE(pos+10)
  const compressedSize=buf.readUInt32LE(pos+20)
  const nameLen=buf.readUInt16LE(pos+28)
  const extraLen=buf.readUInt16LE(pos+30)
  const commentLen=buf.readUInt16LE(pos+32)
  const localHeaderOffset=buf.readUInt32LE(pos+42)
  const name=buf.subarray(pos+46,pos+46+nameLen).toString('utf8')
  pos+=46+nameLen+extraLen+commentLen
  if(name.endsWith('/'))continue
  if(localHeaderOffset+30>buf.length||buf.readUInt32LE(localHeaderOffset)!==0x04034b50)continue
  const lNameLen=buf.readUInt16LE(localHeaderOffset+26)
  const lExtraLen=buf.readUInt16LE(localHeaderOffset+28)
  const dataStart=localHeaderOffset+30+lNameLen+lExtraLen
  const dataEnd=dataStart+compressedSize
  if(dataEnd>buf.length)continue
  const slice=buf.subarray(dataStart,dataEnd)
  if(method===0)entries.set(name,Buffer.from(slice))
  else if(method===8)entries.set(name,inflateRawSync(slice))
 }
 return entries
}

function columnRefToIndex(ref:string):number{
 let col=0
 for(let i=0;i<ref.length;i++){
  const code=ref.charCodeAt(i)
  if(code>=65&&code<=90)col=col*26+(code-64)
  else if(code>=97&&code<=122)col=col*26+(code-96)
  else break
 }
 return col>0?col-1:-1
}

function parseSharedStringsXml(xml:string):string[]{
 const out:string[]=[]
 const siRe=/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g
 let si:RegExpExecArray|null
 while((si=siRe.exec(xml))!==null){
  const body=si[1]??''
  const parts:string[]=[]
  const tRe=/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g
  let t:RegExpExecArray|null
  while((t=tRe.exec(body))!==null){
   parts.push(decodeXmlEntities(t[1]??''))
  }
  out.push(parts.join(''))
 }
 return out
}

function parseWorksheetRows(xml:string,sharedStrings:readonly string[]):string[][]{
 const rows:string[][]=[]
 const rowRe=/<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g
 let rm:RegExpExecArray|null
 while((rm=rowRe.exec(xml))!==null){
  const rowBody=rm[1]??''
  const cells:string[]=[]
  let nextCol=0
  const cellRe=/<(?:\w+:)?c(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g
  let cm:RegExpExecArray|null
  while((cm=cellRe.exec(rowBody))!==null){
   const attrs=cm[1]??''
   const cellBody=cm[2]??''
   const rAttr=xmlAttr(attrs,'r')
   const colIdx=rAttr?columnRefToIndex(rAttr):nextCol
   const resolvedCol=colIdx>=0?colIdx:nextCol
   nextCol=resolvedCol+1
   const cellType=xmlAttr(attrs,'t')??''
   let val=''
   if(cellType==='inlineStr'){
    const parts:string[]=[]
    const tRe=/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g
    let t:RegExpExecArray|null
    while((t=tRe.exec(cellBody))!==null)parts.push(decodeXmlEntities(t[1]??''))
    val=parts.join('')
   }else{
    const vMatch=/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(cellBody)
    if(vMatch){
     const raw=decodeXmlEntities(vMatch[1]??'')
     if(cellType==='s'){
      const idx=Number(raw)
      val=Number.isInteger(idx)&&idx>=0&&idx<sharedStrings.length?sharedStrings[idx]!:''
     }else if(cellType==='b'){
      val=raw==='1'?'TRUE':raw==='0'?'FALSE':raw
     }else{
      val=raw
     }
    }
   }
   while(cells.length<resolvedCol)cells.push('')
   cells[resolvedCol]=val
  }
  if(cells.some(c=>c.trim()!==''))rows.push(cells)
 }
 return rows
}

function resolveZipTarget(baseDir:string,target:string):string{
 const normalized=target.replace(/\\/g,'/')
 if(normalized.startsWith('/'))return normalized.slice(1)
 return posix.normalize(posix.join(baseDir,normalized))
}

export async function readXlsxFileRows(filePath:string,sheetName?:string,headerRow?:number):Promise<{headers:string[];records:string[][];sheets:string[];sheetName:string;headerRow:number;autoDetected:boolean}>{
 const buf=await readFile(filePath)
 const entries=extractZipEntries(buf)
 const wbEntry=entries.get('xl/workbook.xml')
 if(!wbEntry)throw new Error('xlsx_invalid_structure: missing xl/workbook.xml')
 const wbXml=wbEntry.toString('utf8')
 const relsXml=entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8')??''
 const rels=new Map<string,string>()
 const relRe=/<(?:\w+:)?Relationship(\s[^>]*)\/?>/g
 let relm:RegExpExecArray|null
 while((relm=relRe.exec(relsXml))!==null){
  const attrs=relm[1]??''
  const id=xmlAttr(attrs,'Id')
  const target=xmlAttr(attrs,'Target')
  if(id&&target)rels.set(id,resolveZipTarget('xl',target))
 }
 const sheetEntries:{name:string;target:string}[]=[]
 const sheetRe=/<(?:\w+:)?sheet(\s[^>]*)\/?>/g
 let sm:RegExpExecArray|null
 while((sm=sheetRe.exec(wbXml))!==null){
  const attrs=sm[1]??''
  const name=xmlAttr(attrs,'name')??''
  const rid=xmlAttr(attrs,'r:id')??xmlAttr(attrs,'id')??''
  const target=rels.get(rid)??(name?`xl/worksheets/sheet${sheetEntries.length+1}.xml`:'')
  if(name&&target)sheetEntries.push({name,target})
 }
 if(!sheetEntries.length)throw new Error('xlsx_invalid_structure: no sheets found')
 const sheets=sheetEntries.map(s=>s.name)
 const chosen=sheetName?sheetEntries.find(s=>s.name===sheetName):sheetEntries[0]
 if(!chosen)throw new Error(`xlsx_sheet_not_found: ${sheetName}`)
 const wsEntry=entries.get(chosen.target)
 if(!wsEntry)throw new Error(`xlsx_invalid_structure: missing worksheet ${chosen.target}`)
 const ssEntry=entries.get('xl/sharedStrings.xml')
 const sharedStrings=ssEntry?parseSharedStringsXml(ssEntry.toString('utf8')):[]
 const allRows=parseWorksheetRows(wsEntry.toString('utf8'),sharedStrings)
 const selected=selectHeaderRow(allRows,headerRow)
 return {headers:selected.headers,records:selected.records,sheets,sheetName:chosen.name,headerRow:selected.headerRow,autoDetected:selected.autoDetected}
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
 headerRow?:number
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
 let headerRow=1
 let autoDetectedHeaderRow=false
 let sheets:string[]|undefined
 let sheetName:string|undefined=input.sheetName

 if(format==='csv'||format==='tsv'){
  const parsed=await readCsvFileRows(input.filePath,delimiter,input.headerRow)
  headers=parsed.headers
  records=parsed.records
  headerRow=parsed.headerRow
  autoDetectedHeaderRow=parsed.autoDetected
 }else{
  let loaded=false
  if(input.officeKit?.convertToCsv){
   const tmp=await mkdtemp(join(tmpdir(),'cluskit-asset-table-'))
   try{
    const res=await input.officeKit.convertToCsv(input.filePath,tmp,input.sheetName)
    const content=await readFile(res.csvPath,'utf8')
    if(!content.trim()){
     headers=[];records=[];headerRow=1;autoDetectedHeaderRow=false
    }else{
     const parsed=await readCsvFileRows(res.csvPath,',',input.headerRow)
     headers=parsed.headers
     records=parsed.records
     headerRow=parsed.headerRow
     autoDetectedHeaderRow=parsed.autoDetected
    }
    sheets=res.sheets
    sheetName=res.sheetName??sheetName
    loaded=true
   }catch{
    // Fall back to pure-Node OOXML parser or Python converter.
   }finally{
    await rm(tmp,{recursive:true,force:true}).catch(()=>{})
   }
  }
  if(!loaded&&format==='xlsx'){
   try{
    const parsed=await readXlsxFileRows(input.filePath,input.sheetName,input.headerRow)
    headers=parsed.headers
    records=parsed.records
    headerRow=parsed.headerRow
    autoDetectedHeaderRow=parsed.autoDetected
    sheets=parsed.sheets
    sheetName=parsed.sheetName
    loaded=true
   }catch(err){
    const msg=err instanceof Error?err.message:String(err)
    if(msg.startsWith('xlsx_sheet_not_found:'))throw err
    // Fall back to Python converter for exotic/unsupported xlsx encodings.
   }
  }
  if(!loaded){
   const tmp=await mkdtemp(join(tmpdir(),'cluskit-asset-table-'))
   try{
    const csvPath=join(tmp,'converted.csv')
    const res=await convertSpreadsheetViaPython(input.filePath,csvPath,input.sheetName)
    sheets=res.sheets
    sheetName=res.sheetName
    const content=await readFile(csvPath,'utf8')
    if(!content.trim()){
     headers=[];records=[];headerRow=1;autoDetectedHeaderRow=false
    }else{
     const parsed=await readCsvFileRows(csvPath,',',input.headerRow)
     headers=parsed.headers
     records=parsed.records
     headerRow=parsed.headerRow
     autoDetectedHeaderRow=parsed.autoDetected
    }
   }finally{
    await rm(tmp,{recursive:true,force:true}).catch(()=>{})
   }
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
  const rowNumber=i+headerRow+1 // 1-indexed source row including any merged/preamble header rows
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
  headerRow,
  autoDetectedHeaderRow,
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
