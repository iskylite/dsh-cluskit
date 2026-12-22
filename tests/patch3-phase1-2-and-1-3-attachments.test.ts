import {describe,expect,it} from 'vitest'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {classifyAttachmentExtension} from '../packages/plugin-ops-ui/src/assistant-attachments.ts'
import {detectColumnMapping,parseAssetTableFile} from '../packages/plugin-ops-ui/src/asset-table-parser.ts'
import {capabilityToolDecision,officeSkillAllowed} from '../packages/plugin-ops-ui/src/assistant-workers.ts'

describe('Patch 3 Phase 1.2: migration 057, tiered classification & asset table parser',()=>{
 it('applies migration 057 with metadata-only assistant_attachments, mcp_staged_artifacts, and milestones',()=>{
  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('assistant_attachments','mcp_staged_artifacts','assistant_file_milestones')").all().map((r:any)=>r.name)
   expect(tables.sort()).toEqual(['assistant_attachments','assistant_file_milestones','mcp_staged_artifacts'])
   const cols=db.prepare('PRAGMA table_info(assistant_attachments)').all().map((r:any)=>r.name)
   expect(cols).not.toContain('body')
   expect(cols).not.toContain('content_blob')
   expect(cols).toContain('native_attachment_id')
   expect(cols).toContain('sha256')
  }finally{db.close()}
 })

 it('classifies text materials vs spreadsheets, documents, and binary artifacts',()=>{
  expect(classifyAttachmentExtension('notes.md').route).toBe('text_material')
  expect(classifyAttachmentExtension('sn-ip.xlsx')).toMatchObject({route:'artifact',kind:'table',extension:'.xlsx'})
  expect(classifyAttachmentExtension('report.docx')).toMatchObject({route:'artifact',kind:'document',extension:'.docx'})
  expect(classifyAttachmentExtension('deck.pptx')).toMatchObject({route:'artifact',kind:'document',extension:'.pptx'})
  expect(classifyAttachmentExtension('bmc-fw.bin')).toMatchObject({route:'artifact',kind:'binary',extension:'.bin'})
  expect(classifyAttachmentExtension('driver.tar.gz')).toMatchObject({route:'artifact',kind:'binary',extension:'.tar.gz'})
  expect(classifyAttachmentExtension('malware.exe').route).toBe('unsupported')
 })

 it('auto-detects Chinese/English asset columns, validates IPs, deduplicates SNs, and diffs against ops_assets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-p12-'))
  try{
   const csvPath=join(dir,'sn-ip.csv')
   await writeFile(csvPath,[
    '序列号,主机名,带内 IP,带外 IP,POD,机柜,机型',
    'SN001,node-01,10.0.0.1,172.16.0.1,Pod-A,R01,H100',
    'SN002,node-02,10.0.0.2,172.16.0.2,Pod-A,R01,H100',
    'SN001,node-01-dup,10.0.0.9,172.16.0.9,Pod-A,R01,H100',
    'SN003,node-bad,not-an-ip,172.16.0.3,Pod-A,R02,H100',
   ].join('\n'),'utf8')
   const res=await parseAssetTableFile({
    filePath:csvPath,
    filename:'sn-ip.csv',
    existingAssets:[
     {object_ref:'node:1',display_name:'node-01',physical_key:'SN001',attributes_json:JSON.stringify({inband_ip:'10.0.0.1',bmc_ip:'172.16.0.99',rack:'R01',model:'H100'})},
    ],
   })
   expect(res.needsColumnClarification).toBe(false)
   expect(res.stats).toEqual({
    totalRows:4,
    validRows:2,
    newCount:1,
    updatedCount:1,
    unchangedCount:0,
    duplicateCount:1,
    invalidCount:1,
   })
   expect(res.anomalies.map(a=>a.field)).toEqual(['sn','inbandIp'])
   expect(res.diffs.find(d=>d.key==='SN001')?.changedFields).toEqual(['bmcIp'])
  }finally{
   await rm(dir,{recursive:true,force:true})
  }
 })

 it('supports mocked officeKit conversion for .xlsx files and detects multi-sheet clarification',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-p12-xlsx-'))
  try{
   const xlsxPath=join(dir,'sn-ip.xlsx')
   await writeFile(xlsxPath,'fake-xlsx-bytes')
   const convertedCsv=join(dir,'out.csv')
   await writeFile(convertedCsv,'SN,hostname,SSH IP,BMC IP\nSN100,gpu-1,10.1.0.1,172.17.0.1\n','utf8')
   const res=await parseAssetTableFile({
    filePath:xlsxPath,
    filename:'sn-ip.xlsx',
    officeKit:{
     convertToCsv:async()=>({csvPath:convertedCsv,sheets:['Servers','Switches'],sheetName:'Servers'}),
    },
   })
   expect(res.format).toBe('xlsx')
   expect(res.needsColumnClarification).toBe(true)
   expect(res.stats.validRows).toBe(1)
   expect(res.stats.newCount).toBe(1)
  }finally{
   await rm(dir,{recursive:true,force:true})
  }
 })

 it('flags ambiguous or missing identity headers for clarification',()=>{
  const det=detectColumnMapping(['备注','颜色','价格'])
  expect(det.ambiguous).toBe(true)
 })
})

describe('Patch 3 Phase 1.3: Office read-only extraReadRoots & skill(office) guard',()=>{
 it('allows read/grep on extraReadRoots but denies write/edit outside task workspace',async()=>{
  const ws=await mkdtemp(join(tmpdir(),'cluskit-ws-'))
  const artDir=await mkdtemp(join(tmpdir(),'cluskit-art-'))
  try{
   const artFile=join(artDir,'sn-ip.xlsx')
   await writeFile(artFile,'data')
   const plan={mode:'workspace-write',domain:'discovery',softNudge:false,clusterMcpEnabled:false,mcpTools:[]} as any
   const readDecision=capabilityToolDecision({name:'read',arguments:{file_path:artFile}},plan,{bashNudgeShown:false},ws,{readTx:()=>null},[artFile])
   expect(readDecision).toBeUndefined()
   const writeDecision=capabilityToolDecision({name:'write',arguments:{file_path:artFile}},plan,{bashNudgeShown:false},ws,{readTx:()=>null},[artFile])
   expect(writeDecision?.kind).toBe('deny')
   const editDecision=capabilityToolDecision({name:'edit',arguments:{file_path:artFile}},plan,{bashNudgeShown:false},ws,{readTx:()=>null},[artFile])
   expect(editDecision?.kind).toBe('deny')
  }finally{
   await rm(ws,{recursive:true,force:true})
   await rm(artDir,{recursive:true,force:true})
  }
 })

 it('restricts non-general domains to the office skill only',()=>{
  expect(officeSkillAllowed('discovery','skill',{skill:'office'})).toBeUndefined()
  expect(officeSkillAllowed('discovery','skill',{skill:'something-else'})?.kind).toBe('deny')
  expect(officeSkillAllowed('general','skill',{skill:'anything'})).toBeUndefined()
 })
})
