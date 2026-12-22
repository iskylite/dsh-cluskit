import {describe,expect,it} from 'vitest'
import {DatabaseSync} from 'node:sqlite'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {calendarToCron,formatTriggerPreview,isValidCron,splitCronFields,validateTriggerSpec} from '../packages/plugin-ops-store/src/cron-utils.ts'
import {DualModeScheduleStore} from '../packages/plugin-ops-ui/src/dual-mode-schedules.ts'

function setup(){
 const db=new DatabaseSync(':memory:')
 migrate(db as any,true,latestSchemaVersion)
 const ops={readTx:<T>(fn:(d:any)=>T)=>fn(db),writeTx:<T>(fn:(d:any)=>T)=>fn(db)}
 return {db,store:new DualModeScheduleStore(ops)}
}

describe('Patch 3 Phase 2.4: cron utils, dual-mode schedules, solidify & drift fallback',()=>{
 it('splits pasted 5-field cron, converts calendar shortcuts, and renders Chinese previews',()=>{
  expect(splitCronFields('0 9 * * 1')).toEqual({minute:'0',hour:'9',day:'*',month:'*',weekday:'1'})
  expect(splitCronFields('invalid')).toBeNull()
  expect(isValidCron('0 9 * * 1')).toBe(true)
  expect(isValidCron('61 9 * * 1')).toBe(false)
  expect(calendarToCron({frequency:'daily',time:'08:30'})).toBe('30 8 * * *')
  expect(calendarToCron({frequency:'weekly',time:'09:00',weekdays:[1,5]})).toBe('0 9 * * 1,5')
  expect(calendarToCron({frequency:'monthly',time:'02:00',dayOfMonth:15})).toBe('0 2 15 * *')

  expect(formatTriggerPreview({kind:'interval',every:30,unit:'seconds',timezone:'Asia/Shanghai',misfire:'skip'})).toContain('每 30 秒')
  expect(formatTriggerPreview({kind:'cron',cron:'0 9 * * 1',timezone:'Asia/Shanghai',misfire:'skip'})).toContain('每周一 09:00')
 })

 it('enforces Mode B minimum 30s interval and rejects sub-minute intervals for AI mode',()=>{
  expect(validateTriggerSpec({kind:'interval',every:10,unit:'seconds',timezone:'Asia/Shanghai',misfire:'skip'},'deterministic').ok).toBe(false)
  expect(validateTriggerSpec({kind:'interval',every:30,unit:'seconds',timezone:'Asia/Shanghai',misfire:'skip'},'deterministic').ok).toBe(true)
  expect(validateTriggerSpec({kind:'interval',every:60,unit:'seconds',timezone:'Asia/Shanghai',misfire:'skip'},'ai').ok).toBe(false)
  expect(validateTriggerSpec({kind:'interval',every:15,unit:'minutes',timezone:'Asia/Shanghai',misfire:'skip'},'ai').ok).toBe(true)
 })

 it('persists Mode A/B schedules, solidifies A->B, auto-pauses on toolDigest drift, and falls back B->A',()=>{
  const {db,store}=setup()
  try{
   const modeA=store.save({
    name:'每日 NHC 巡检',
    executionMode:'ai',
    templateKind:'nhc',
    prompt:'执行 NHC 巡检',
    mcpConnectionIds:['conn-1','conn-2'],
    triggerSpec:{kind:'calendar',frequency:'daily',time:'09:00',timezone:'Asia/Shanghai',misfire:'skip'},
    permissionMode:'readonly',
    authStrategy:'ledger_or_keyless',
    authFailureThreshold:1,
    maxConcurrency:16,
   })
   expect(modeA.executionMode).toBe('ai')
   expect(modeA.permissionMode).toBe('readonly')

   store.markDryRunPassed(modeA.scheduleId)
   expect(store.get(modeA.scheduleId)?.lastDryRunOk).toBe(true)

   // Solidify A -> B
   const modeB=store.solidifyToDeterministic(modeA.scheduleId,{
    toolConnectionId:'conn-1',
    toolName:'nhc_check',
    toolArgs:{targets:'{{targets}}'},
    frozenToolDigest:'abc123',
    resultMapping:{strategy:'jsonpath',path:'$.status'},
   })
   expect(modeB.executionMode).toBe('deterministic')
   expect(modeB.frozenToolDigest).toBe('abc123')

   // Matching digest -> stays active
   expect(store.checkSchemaDrift(modeB.scheduleId,'abc123')).toEqual({drifted:false,paused:false})
   // Drifted digest -> auto-pauses immediately
   expect(store.checkSchemaDrift(modeB.scheduleId,'xyz999')).toEqual({drifted:true,paused:true})
   expect(store.get(modeB.scheduleId)).toMatchObject({enabled:false,pausedReason:'schema_drift'})

   // Fallback B -> A
   const backToA=store.fallbackToAi(modeB.scheduleId)
   expect(backToA.executionMode).toBe('ai')
   expect(backToA.pausedReason).toBeNull()
  }finally{db.close()}
 })

 it('tracks unattended waiting_auth skip count and auto-sleeps after 24h',()=>{
  const db=new DatabaseSync(':memory:')
  migrate(db as any,true,latestSchemaVersion)
  let clock=1_000_000
  const ops={readTx:<T>(fn:(d:any)=>T)=>fn(db),writeTx:<T>(fn:(d:any)=>T)=>fn(db)}
  const store=new DualModeScheduleStore(ops,()=>clock)
  try{
   const s=store.save({
    name:'Nightly Check',
    executionMode:'ai',
    triggerSpec:{kind:'cron',cron:'0 2 * * *',timezone:'UTC',misfire:'skip'},
   })
   expect(store.recordWaitingAuthTick(s.scheduleId)).toEqual({skipCount:1,autoSlept:false})
   clock+=3600*1000
   expect(store.recordWaitingAuthTick(s.scheduleId)).toEqual({skipCount:2,autoSlept:false})
   clock+=24*3600*1000
   expect(store.recordWaitingAuthTick(s.scheduleId)).toEqual({skipCount:3,autoSlept:true})
   expect(store.get(s.scheduleId)).toMatchObject({enabled:false,pausedReason:'waiting_auth_expired',skipCount:3})
  }finally{db.close()}
 })
})
