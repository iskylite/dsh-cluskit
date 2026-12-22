import {describe,expect,it} from 'vitest'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {deflateRawSync} from 'node:zlib'
import {DatabaseSync} from 'node:sqlite'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {classifyAttachmentExtension} from '../packages/plugin-ops-ui/src/assistant-attachments.ts'
import {detectColumnMapping,parseAssetTableFile} from '../packages/plugin-ops-ui/src/asset-table-parser.ts'
import {capabilityToolDecision,officeSkillAllowed} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {installNativeAssistantTimeline} from '../packages/plugin-ops-ui/client/assistant-timeline.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {OpsUiRemote} from '../packages/plugin-ops-ui/src/index.ts'

/** Minimal ZIP writer supporting stored (method 0) and deflate (method 8) entries for testing real .xlsx files. */
function buildZip(entries:Record<string,{data:string|Buffer;deflate?:boolean}>):Buffer{
 const localParts:Buffer[]=[]
 const cdParts:Buffer[]=[]
 let offset=0
 for(const [name,entry] of Object.entries(entries)){
  const nameBuf=Buffer.from(name,'utf8')
  const raw=Buffer.isBuffer(entry.data)?entry.data:Buffer.from(entry.data,'utf8')
  const method=entry.deflate?8:0
  const body=method===8?deflateRawSync(raw):raw
  const lh=Buffer.alloc(30)
  lh.writeUInt32LE(0x04034b50,0)
  lh.writeUInt16LE(20,4)
  lh.writeUInt16LE(method,8)
  lh.writeUInt32LE(body.length,18)
  lh.writeUInt32LE(raw.length,22)
  lh.writeUInt16LE(nameBuf.length,26)
  localParts.push(lh,nameBuf,body)
  const cd=Buffer.alloc(46)
  cd.writeUInt32LE(0x02014b50,0)
  cd.writeUInt16LE(20,4)
  cd.writeUInt16LE(20,6)
  cd.writeUInt16LE(method,10)
  cd.writeUInt32LE(body.length,20)
  cd.writeUInt32LE(raw.length,24)
  cd.writeUInt16LE(nameBuf.length,28)
  cd.writeUInt32LE(offset,42)
  cdParts.push(cd,nameBuf)
  offset+=lh.length+nameBuf.length+body.length
 }
 const cdBuf=Buffer.concat(cdParts)
 const count=Object.keys(entries).length
 const eocd=Buffer.alloc(22)
 eocd.writeUInt32LE(0x06054b50,0)
 eocd.writeUInt16LE(count,8)
 eocd.writeUInt16LE(count,10)
 eocd.writeUInt32LE(cdBuf.length,12)
 eocd.writeUInt32LE(offset,16)
 return Buffer.concat([...localParts,cdBuf,eocd])
}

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

describe('DSH attachment & table parsing regressions',()=>{
 it('parses real OOXML .xlsx with pure Node (sharedStrings, inlineStr, sparse cells, multi-sheet) and falls back if officeKit throws',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-real-xlsx-'))
  try{
   const xlsxPath=join(dir,'sn-ip.xlsx')
   const zip=buildZip({
    'xl/workbook.xml':{data:'<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Assets" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>',deflate:true},
    'xl/_rels/workbook.xml.rels':{data:'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>'},
    'xl/sharedStrings.xml':{data:'<?xml version="1.0"?><sst><si><t>序列号</t></si><si><t>主机名</t></si><si><t>带内 IP</t></si><si><t>带外 IP</t></si><si><r><t>SN</t></r><r><t>001</t></r></si><si><t>gpu-node-01</t></si></sst>',deflate:true},
    'xl/worksheets/sheet1.xml':{data:'<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" t="inlineStr"><is><t>10.0.0.10</t></is></c><c r="D2" t="inlineStr"><is><t>172.16.0.10</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>SN002</t></is></c><c r="C3" t="str"><v>10.0.0.11</v></c></row></sheetData></worksheet>',deflate:true},
    'xl/worksheets/sheet2.xml':{data:'<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>备注</t></is></c></row></sheetData></worksheet>'},
   })
   await writeFile(xlsxPath,zip)
   const res=await parseAssetTableFile({
    filePath:xlsxPath,
    filename:'sn-ip.xlsx',
    officeKit:{
     convertToCsv:async()=>{throw new Error('signal?.throwIfAborted is not a function')},
    },
   })
   expect(res.format).toBe('xlsx')
   expect(res.sheetName).toBe('Assets')
   expect(res.sheets).toEqual(['Assets','Notes'])
   expect(res.stats.totalRows).toBe(2)
   expect(res.stats.validRows).toBe(2)
   expect(res.stats.newCount).toBe(2)
   expect(res.rows[0]).toMatchObject({sn:'SN001',hostname:'gpu-node-01',inbandIp:'10.0.0.10',bmcIp:'172.16.0.10'})
   expect(res.rows[1]).toMatchObject({sn:'SN002',inbandIp:'10.0.0.11'})
   expect(res.rows[1]?.hostname).toBeUndefined()
  }finally{
   await rm(dir,{recursive:true,force:true})
  }
 })

 it('listArtifacts joins task_codes cleanly and includes trigger-referenced artifacts when task_id is NULL',()=>{
  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   const now=Date.now()
   db.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES('task-1','sess-1','discovery','Import plan','import','waiting_user','input_required',?,?)").run(now,now)
   db.prepare("INSERT INTO assistant_sources(source_id,session_id,kind,actor,enabled,created_at) VALUES('src-1','sess-1','owner_ui','owner',1,?)").run(now)
   db.prepare("INSERT INTO assistant_threads(thread_id,source_id,task_id,sequence) VALUES('thread-1','src-1',NULL,1)").run()
   db.prepare("INSERT INTO assistant_triggers(trigger_id,source_id,event_id,payload_digest,payload_json,thread_id,sequence,received_at) VALUES('trig-1','src-1','evt-1','dig-1',?,'thread-1',1,?)").run(JSON.stringify({artifactIds:['art-1']}),now)
   db.prepare("INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,task_id,state,admission_state,created_at,updated_at) VALUES('in-1','adm-1','trig-1','sess-1','task-1','handled','pending_route',?,?)").run(now,now)
   db.prepare("INSERT INTO assistant_attachments(artifact_id,session_id,native_attachment_id,receipt_id,filename,extension,mime_type,kind,size_bytes,sha256,task_id,status,role,created_at) VALUES('art-1','sess-1','sha256:abc','rcpt-1','sn-ip.xlsx','.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','table',2048,'abc',NULL,'registered','input',?)").run(now)
   db.prepare("INSERT INTO assistant_attachments(artifact_id,session_id,native_attachment_id,receipt_id,filename,extension,mime_type,kind,size_bytes,sha256,task_id,status,role,created_at) VALUES('art-2','sess-1','sha256:def','rcpt-2','bound.csv','.csv','text/csv','table',1024,'def','task-1','parsed','input',?)").run(now)
   const fakeRemote={ctx:{cluskitDb:{readTx:(fn:(tx:any)=>any)=>fn(db)}}}
   const all=OpsUiRemote.prototype.listArtifacts.call(fakeRemote,{sessionId:'sess-1'})
   expect(all.items).toHaveLength(2)
   expect(all.items.find(i=>i.artifactId==='art-2')?.taskCode).toBe('T-0001')
   const byTask=OpsUiRemote.prototype.listArtifacts.call(fakeRemote,{sessionId:'sess-1',taskId:'task-1'})
   expect(byTask.items.map(i=>i.artifactId).sort()).toEqual(['art-1','art-2'])
   const staged=OpsUiRemote.prototype.listStagedArtifacts.call(fakeRemote,{sessionId:'sess-1',taskId:'task-1'})
   expect(staged.items).toEqual([])
  }finally{db.close()}
 })

 it('projects assistant-output attachments into native ChatNode user file blocks',()=>{
  let def:any
  installNativeAssistantTimeline({uiConversation:{events:{register:(d:any)=>{def=d;return ()=>{}}}}} as any)
  const event={
   type:'plugin:cluskit/assistant-output',
   ignorable:true,
   seq:4,
   time:123456,
   data:{
    projectionId:'p-1',
    messageId:'m-1',
    inputId:'in-1',
    kind:'input',
    content:'请导入这个表格',
    attachments:[{attachmentId:'sha256:abc',name:'sn-ip.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',bytes:2055909}],
   },
  }
  const match=def.match['plugin:cluskit/assistant-output'](event)
  expect(match).toEqual({id:'m-1',role:'start'})
  const state=def.start({},{event})
  const node=def.buildViewNode({key:'k',id:'m-1',state})
  expect(node.kind).toBe('user')
  expect(node.data.content).toEqual([
   {type:'file',attachment:{attachmentId:'sha256:abc',name:'sn-ip.xlsx',bytes:2055909}},
   {type:'text',text:'请导入这个表格'},
  ])
 })

 it('suppresses discoveryDraft.needsScope when task has a pending question or attachment',()=>{
  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   const now=Date.now()
   db.prepare("INSERT INTO mcp_session_authority(singleton,assistant_session_id) VALUES(1,'sess-1')").run()
   db.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES('t-q','sess-1','discovery','Import plan','导入规划','waiting_user','input_required',?,?)").run(now,now)
   db.prepare("INSERT INTO task_revisions VALUES('t-q',1,1,'d1',?,?)").run(JSON.stringify({oneTimeDraft:true,requirements:'导入规划'}),now)
   db.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at) VALUES('r-1','t-q',1,'h-1',1,1,'admission','in-1',1,'initial','readonly_worker','waiting',1,0,?,?)").run(now,now)
   db.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES('g-1','r-1',1,'all','resume','fail','timeout')").run()
   db.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,state) VALUES('w-1','g-1','user_input','q-1',1,'open')").run()
   db.prepare("INSERT INTO run_questions(question_id,run_id,wait_id,task_id,version,contract_revision,control_revision,generation,prompt,options_json,state) VALUES('q-1','r-1','w-1','t-q',1,1,1,1,'请改传 CSV','[]','pending')").run()
   const svc=new DockDataService({readTx:(fn:(tx:any)=>any)=>fn(db)} as any)
   const ov=svc.overview({sessionId:'sess-1',taskId:'t-q'})
   expect(ov.discoveryDraft).toBeUndefined()

   db.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES('t-a','sess-1','discovery','Import plan','导入规划','waiting_user','input_required',?,?)").run(now,now)
   db.prepare("INSERT INTO task_revisions VALUES('t-a',1,1,'d2',?,?)").run(JSON.stringify({oneTimeDraft:true,requirements:'导入规划'}),now)
   db.prepare("INSERT INTO assistant_attachments(artifact_id,session_id,native_attachment_id,receipt_id,filename,extension,mime_type,kind,size_bytes,sha256,task_id,status,role,created_at) VALUES('art-a','sess-1','sha256:aaa','rcpt-a','sn-ip.xlsx','.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','table',2048,'aaa','t-a','registered','input',?)").run(now)
   expect(svc.overview({sessionId:'sess-1',taskId:'t-a'}).discoveryDraft).toBeUndefined()
  }finally{db.close()}
 })

 it('auto-detects 2-row merged category headers, maps ipv4_addr, and supports explicit headerRow override',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-multirow-'))
  try{
   const xlsxPath=join(dir,'bf3-multi-header.xlsx')
   const zip=buildZip({
    'xl/workbook.xml':{data:'<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="bf3" sheetId="1" r:id="rId1"/></sheets></workbook>',deflate:true},
    'xl/_rels/workbook.xml.rels':{data:'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'},
    'xl/worksheets/sheet1.xml':{data:'<?xml version="1.0"?><worksheet><sheetData>'+
     '<row r="1"><c r="A1" t="inlineStr"><is><t>A端</t></is></c><c r="B1" t="inlineStr"><is><t>29141</t></is></c><c r="C1" t="inlineStr"><is><t>29142</t></is></c></row>'+
     '<row r="2"><c r="A2" t="inlineStr"><is><t>hostname</t></is></c><c r="B2" t="inlineStr"><is><t>ipv4_addr</t></is></c><c r="C2" t="inlineStr"><is><t>备注</t></is></c></row>'+
     '<row r="3"><c r="A3" t="inlineStr"><is><t>bf3-01</t></is></c><c r="B3" t="inlineStr"><is><t>10.2.209.10</t></is></c><c r="C3" t="inlineStr"><is><t>ok</t></is></c></row>'+
     '<row r="4"><c r="A4" t="inlineStr"><is><t>bf3-02</t></is></c><c r="B4" t="inlineStr"><is><t>bad-ip</t></is></c><c r="C4" t="inlineStr"><is><t>err</t></is></c></row>'+
     '</sheetData></worksheet>',deflate:true},
   })
   await writeFile(xlsxPath,zip)
   const auto=await parseAssetTableFile({filePath:xlsxPath,filename:'bf3-multi-header.xlsx'})
   expect(auto.headerRow).toBe(2)
   expect(auto.autoDetectedHeaderRow).toBe(true)
   expect(auto.columnMapping).toMatchObject({hostname:'hostname',inbandIp:'ipv4_addr'})
   expect(auto.needsColumnClarification).toBe(false)
   expect(auto.stats.totalRows).toBe(2)
   expect(auto.stats.validRows).toBe(1)
   expect(auto.stats.invalidCount).toBe(1)
   expect(auto.rows[0]).toMatchObject({rowNumber:3,hostname:'bf3-01',inbandIp:'10.2.209.10'})
   expect(auto.anomalies[0]).toMatchObject({rowNumber:4,field:'inbandIp',value:'bad-ip'})

   const csvPath=join(dir,'multi.csv')
   await writeFile(csvPath,['大类A,大类B,大类C','hostname,ipv4_addr,pod','n-1,10.0.0.5,pod-1'].join('\n'),'utf8')
   const csvAuto=await parseAssetTableFile({filePath:csvPath,filename:'multi.csv'})
   expect(csvAuto.headerRow).toBe(2)
   expect(csvAuto.autoDetectedHeaderRow).toBe(true)
   expect(csvAuto.rows[0]).toMatchObject({rowNumber:3,hostname:'n-1',inbandIp:'10.0.0.5',pod:'pod-1'})

   const explicit=await parseAssetTableFile({filePath:csvPath,filename:'multi.csv',headerRow:2})
   expect(explicit.headerRow).toBe(2)
   expect(explicit.autoDetectedHeaderRow).toBe(false)
   expect(explicit.rows[0]).toMatchObject({rowNumber:3,hostname:'n-1'})
  }finally{
   await rm(dir,{recursive:true,force:true})
  }
 })
})
