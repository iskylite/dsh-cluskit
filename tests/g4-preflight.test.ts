import { afterEach, describe, expect, it } from 'vitest'
import { BenchmarkProfiles } from '../packages/plugin-cluskit-ops/src/profiles.ts'
import { BenchmarkRevisions } from '../packages/plugin-cluskit-ops/src/revisions.ts'
import { OpsDatabase } from '../packages/plugin-ops-store/src/db.ts'
import {
  assertFrozenBenchmarkPreflight, benchmarkTargetArguments, expandBenchmarkPlan, freezeBenchmarkPreflight,
  validateBenchmarkBusinessArguments, validateBenchmarkTargetArguments, type BenchmarkAdapterCapacity, type BenchmarkPlanItem, type BenchmarkPreflightIntent, type FrozenBenchmarkPreflight,
} from '../packages/plugin-cluskit-ops/src/preflight.ts'

const at = 10_000_000
const dbs: OpsDatabase[] = []
afterEach(() => { for (const db of dbs.splice(0)) db.close() })
const cap: BenchmarkAdapterCapacity = {providerId:'cluskit.native',revision:1,available:true,maxNodes:8,maxDevices:8,maxConcurrentOperations:2,maxParallelism:4,
  observationMaxAgeMs:10_000}
function fixture() {
  const db = new OpsDatabase(':memory:', true)
  dbs.push(db)
  db.writeTx(sql => {
    const add = sql.prepare(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at)
      VALUES(?,?,?,?,'pending_debug',?,?)`)
    for (const [ref, kind] of [['pod7', 'pod'], ['pod2', 'pod'], ['n1','node'], ['n2','node'], ['n3','node'], ['card10','accelerator'],
      ['card11','accelerator'], ['card20','accelerator'], ['card21','accelerator']]) add.run(ref!,kind!,'placeholder label '+ref,'physical:'+ref,at-721,at-721)
  })
  member(db,'pod7','n1'); member(db,'pod7','n2'); member(db,'pod2','n3')
  member(db,'n1','card10', {deviceIndex:0,deviceIdentity:'card:sn10'})
  member(db,'n1','card11', {deviceIndex:1,deviceIdentity:'card:sn11'})
  member(db,'n2','card20', {deviceIndex:0,deviceIdentity:'card:sn20'})
  member(db,'n2','card21', {deviceIndex:1,deviceIdentity:'card:sn21'})
  for (const i of [1,2,3]) {
    const ref = 'n'+i, sn = 'SERIAL0'+i
    db.writeTx(sql => sql.prepare(`INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at)
      VALUES(?,?,'serial',?,0,?)`).run(ref,ref,sn,at-700))
    observation(db, ref, ref, '192.0.2.'+i, sn, at-600)
  }
  return db
}
function member(db:OpsDatabase, p:string, c:string, metadata?:Record<string,unknown>) {
  db.writeTx(sql => sql.prepare(`INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,updated_at)
    VALUES(?,'membership',?,?,?,?,?)`).run(p+'-'+c, c.startsWith('card') ? 'physical_component' : 'physical_parent',p,c,JSON.stringify(metadata??{}),at-800))
}
function observation(db:OpsDatabase,id:string,ref:string|null,address:string,serial:string|null,sampledAt:number,
  channel='inband_ssh', more:Record<string,unknown>={}) {
  db.writeTx(sql => sql.prepare(`INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json,health)
    VALUES(?,?,?,?,?,?,?)`).run(id,ref,channel,sampledAt,at,JSON.stringify({ address,serial,...more }),null))
}
function hold(db:OpsDatabase,id:string,ref:string,key='physical:'+ref) {
  db.writeTx(sql=>sql.prepare(`INSERT INTO physical_holds VALUES(?,?,?,'maintenance','maintenance-check',1,?,NULL)`).run(id,key,ref,at))
}
function intent(over:Partial<BenchmarkPreflightIntent> = {}):BenchmarkPreflightIntent {
  return { targetRef:'pod7', scope:'pod',targets:[{objectRef:'n2',deviceRefs:['card20','card21']},{objectRef:'n1',deviceRefs:['card10','card11']}],
    nodeCount:2, deviceCount:4, concurrency:2, verification:'auto_verifiable', parserVersion:'rccl.v1', ...over }
}
const freeze = (db:OpsDatabase, plan = intent(), provider=cap, now=at) => db.readTx(sql=>freezeBenchmarkPreflight(sql,plan,provider,now))

function recordClaim(db:OpsDatabase, frozen:FrozenBenchmarkPreflight, opId:string, omitLast=false) {
  db.writeTx(sql=>{
    sql.prepare(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
      VALUES(?,'benchmark_run',1,?,?,?,'prepared',?,?)`).run(opId,frozen.providerId,opId+'-key','args-hash',at,at)
    sql.prepare('INSERT INTO ops_operation_bindings VALUES(?,?,?,?)').run(opId,'catalog-hash','input-hash',JSON.stringify(frozen))
    const holds=frozen.targets.flatMap(t=>[t,...t.devices])
    for (const t of (omitLast ? holds.slice(0,-1) : holds)) {
      const holdId=opId+'-hold-'+t.objectRef
      sql.prepare(`INSERT INTO physical_holds VALUES(?,?,?,'benchmark',?,1,?,NULL)`).run(holdId,t.physicalKey,t.objectRef,opId,at)
      sql.prepare('INSERT INTO ops_hold_members VALUES(?,?,?,?)').run(holdId,opId,t.physicalKey,t.objectRef)
    }
  })
}

describe('G4 trusted benchmark preflight', () => {
  it('preserves accepted launch order and exactly binds native targets, dcu mask and collective group size', () => {
    const db = fixture(), frozen = freeze(db)
    expect(frozen.targets.map(t=>[t.address,t.observationId])).toEqual([['192.0.2.2','n2'],['192.0.2.1','n1']])
    expect(benchmarkTargetArguments(frozen)).toEqual({nodes:'192.0.2.2,192.0.2.1',dcu:'0,1',fanout:2})
    expect(validateBenchmarkTargetArguments(frozen,{benchmark:'rccl:allreduce',mode:'mp'})).toEqual({
      nodes:'192.0.2.2,192.0.2.1',dcu:'0,1',fanout:2, benchmark:'rccl:allreduce',mode:'mp',group_size:2,device:'dcu',
    })
    expect(db.writeTx(sql=>assertFrozenBenchmarkPreflight(sql,frozen,cap,at)).map(t=>t.objectRef)).toEqual(['n2','card20','card21','n1','card10','card11'])
  })
  it('does not silently shrink resources or dispatch if the mask cannot be expressed on the production wire', () => {
    const db = fixture()
    expect(()=>freeze(db,intent({nodeCount:3}))).toThrow('benchmark_exact_scope_required')
    expect(()=>freeze(db,intent({deviceCount:40}))).toThrow('benchmark_exact_scope_required')
    expect(()=>freeze(db,intent(),{...cap,maxDevices:3})).toThrow('benchmark_insufficient_capacity')
    expect(()=>freeze(db,intent(),{...cap,maxParallelism:1})).toThrow('benchmark_insufficient_capacity')
    expect(()=>freeze(db,intent({deviceCount:2,targets:[{objectRef:'n2',deviceRefs:['card20']},{objectRef:'n1',deviceRefs:['card11']}]})))
      .toThrow('benchmark_device_mask_not_representable')
  })
  it('does not accept an OOB, manual, display-name, malformed, or stale node endpoint as evidence of in-band execution', () => {
    const db = fixture()
    db.writeTx(sql=>sql.prepare("UPDATE discovery_observations SET channel='outband_redfish' WHERE object_ref='n2'").run())
    observation(db,'manual','n2','192.0.2.9','SERIAL02',at-100,'manual')
    expect(()=>freeze(db)).toThrow('benchmark_management_endpoint_unverified')
    observation(db,'bad','n2','192.0.2.[1-99]','SERIAL02',at-99)
    expect(()=>freeze(db)).toThrow('benchmark_management_endpoint_unverified')
    observation(db,'stale','n2','192.0.2.22','SERIAL02',at-98)
    expect(()=>freeze(db,intent(),cap,at+100_000)).toThrow('benchmark_management_endpoint_unverified')
  })
  it('blocks alias mismatches, reused addressing and an unresolved competing in-band sample', () => {
    const db = fixture()
    observation(db,'reused',null,'192.0.2.2','OTHER-SERIAL',at-300)
    expect(()=>freeze(db)).toThrow('benchmark_management_endpoint_conflict')
    db.writeTx(sql=>sql.prepare("DELETE FROM discovery_observations WHERE observation_id='reused'").run())
    observation(db,'attached','n2','192.0.2.3','OTHER-SERIAL',at-200)
    expect(()=>freeze(db)).toThrow('benchmark_identity_unverified')
  })
  it('checks actual hierarchy not lexical naming and rejects multiple parents or a card from another node', () => {
    const db = fixture()
    expect(()=>freeze(db,intent({targets:[{objectRef:'n3',deviceRefs:['card20','card21']},{objectRef:'n1',deviceRefs:['card10','card11']}]})))
      .toThrow('benchmark_pod_membership_mismatch')
    expect(()=>freeze(db,intent({targets:[{objectRef:'n2',deviceRefs:['card10','card21']},{objectRef:'n1',deviceRefs:['card20','card11']}]})))
      .toThrow('benchmark_device_membership_mismatch')
    member(db,'pod2','n2')
    expect(()=>freeze(db)).toThrow('benchmark_topology_unknown')
  })
  it('requires distinct attested cards/indexes and blocks replacement until independent evidence is refreshed', () => {
    const db=fixture()
    db.writeTx(sql=>sql.prepare("UPDATE asset_topology_relations SET metadata_json='{}' WHERE child_ref='card20'").run())
    expect(()=>freeze(db)).toThrow('benchmark_device_unverified')
    db.writeTx(sql=>sql.prepare('UPDATE asset_topology_relations SET metadata_json=? WHERE child_ref=\'card20\'').run(JSON.stringify({deviceIndex:1,deviceIdentity:'card:sn20'})))
    expect(()=>freeze(db)).toThrow('benchmark_device_unverified')
    db.writeTx(sql=>sql.prepare('UPDATE asset_topology_relations SET metadata_json=? WHERE child_ref=\'card20\'').run(JSON.stringify({deviceIndex:0,deviceIdentity:'card:sn20'})))
    db.writeTx(sql=>sql.prepare("INSERT INTO asset_drift_events VALUES('drift','n2','hardware_changed','repair-card',?,?)").run(at-100,at-100))
    expect(()=>freeze(db)).toThrow('benchmark_management_endpoint_unverified')
    observation(db,'fresh','n2','192.0.2.2','SERIAL02',at-50)
    expect(()=>freeze(db)).toThrow('benchmark_device_unverified')
  })
  it('revalidates a late lock, including canonical aliases, parent POD and unselected sibling cards; rolls back the entire dispatch', () => {
    const db = fixture(), frozen = freeze(db)
    for (const [id,ref,key] of [['a','n1:alias','physical:n1'],['b','pod7','physical:pod7'],['c','card21:alias','physical:card21']]) {
      hold(db,id!,ref!,key!)
      expect(()=>db.writeTx(sql=>{
        sql.prepare("UPDATE ops_assets SET display_name='must roll back' WHERE object_ref='n1'").run()
        assertFrozenBenchmarkPreflight(sql,frozen,cap,at)
      })).toThrow('hold_conflict')
      expect(db.readTx(sql=>sql.prepare("SELECT display_name FROM ops_assets WHERE object_ref='n1'").get()?.display_name)).toBe('placeholder label n1')
      db.writeTx(sql=>sql.prepare('UPDATE physical_holds SET released_at=? WHERE hold_id=?').run(at,id!))
    }
    const cpu = intent({scope:'node',targetRef:'n2',targets:[{objectRef:'n2',deviceRefs:[]}],nodeCount:1,deviceCount:0,concurrency:1})
    hold(db,'d','card21')
    expect(()=>freeze(db,cpu)).toThrow('hold_conflict')
  })
  it('allows proof renewal for the same unchanged physical target, but rejects changed management endpoint, provider or inventory facts', () => {
    const db = fixture(), frozen = freeze(db)
    observation(db,'new-same','n2','192.0.2.2','SERIAL02',at-400)
    expect(db.writeTx(sql=>assertFrozenBenchmarkPreflight(sql,frozen,cap,at))).toHaveLength(6)
    expect(()=>db.writeTx(sql=>assertFrozenBenchmarkPreflight(sql,frozen,{...cap,revision:2},at))).toThrow('benchmark_provider_changed')
    expect(()=>freeze(db,intent(),{...cap,available:false})).toThrow('benchmark_adapter_unavailable')
    observation(db,'new-ip','n2','192.0.2.22','SERIAL02',at-300)
    expect(()=>db.writeTx(sql=>assertFrozenBenchmarkPreflight(sql,frozen,cap,at))).toThrow('benchmark_inventory_changed')
  })
  it('blocks quarantine and capacity already occupied by ambiguous or prepared prior benchmark calls', () => {
    const db = fixture()
    db.writeTx(sql=>{
      const insert = sql.prepare(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
        VALUES(?,'benchmark_run',1,?,?,?, ?,?,?)`)
      insert.run('old',cap.providerId,'old','old','unknown',at-2,at-2)
      insert.run('new',cap.providerId,'new','new','prepared',at-1,at-1)
    })
    expect(()=>freeze(db)).toThrow('benchmark_provider_capacity_busy')
    db.writeTx(sql=>sql.prepare('UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1').run())
    expect(()=>freeze(db)).toThrow('quarantine_active')
  })
  it('exempts only the exact prepared operation and still blocks other/missing claim members or another provider slot', () => {
    const db=fixture(), one={...cap,maxConcurrentOperations:1}, frozen=freeze(db,intent(),one)
    recordClaim(db,frozen,'prepared-run')
    const recheck=(id?:string)=>db.readTx(sql=>assertFrozenBenchmarkPreflight(sql,frozen,one,at,id))
    expect(()=>recheck()).toThrow('hold_conflict')
    expect(()=>recheck('not-the-claim')).toThrow('benchmark_pre_send_hold_binding')
    expect(recheck('prepared-run')).toHaveLength(6)
    db.writeTx(sql=>sql.prepare("INSERT INTO physical_holds VALUES('unbound','alias-key','n1','benchmark','prepared-run',1,?,NULL)").run(at))
    expect(()=>recheck('prepared-run')).toThrow('hold_conflict')
    db.writeTx(sql=>{
      sql.prepare("DELETE FROM physical_holds WHERE hold_id='unbound'").run()
      sql.prepare(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
        VALUES('other','benchmark_run',1,?,'other-key','args-hash','unknown',?,?)`).run(one.providerId,at,at)
    })
    expect(()=>recheck('prepared-run')).toThrow('benchmark_provider_capacity_busy')
    const less=fixture(), partial=freeze(less)
    recordClaim(less,partial,'partial-run',true)
    expect(()=>less.readTx(sql=>assertFrozenBenchmarkPreflight(sql,partial,cap,at,'partial-run'))).toThrow('benchmark_pre_send_hold_binding')
  })
  it('blocks a changed in-band address before first send even when topology revision, complete locks and cardinality are unchanged', () => {
    const db=fixture(), frozen=freeze(db)
    recordClaim(db,frozen,'network-await')
    const revision=db.getRuntimeState().topology_revision
    observation(db,'changed-after-handshake','n2','192.0.2.29','SERIAL02',at-1)
    expect(db.getRuntimeState().topology_revision).toBe(revision)
    expect(()=>db.readTx(sql=>assertFrozenBenchmarkPreflight(sql,frozen,cap,at,'network-await'))).toThrow('benchmark_inventory_changed')
    expect(db.readTx(sql=>sql.prepare("SELECT count(*) AS n FROM physical_holds WHERE released_at IS NULL").get()?.n)).toBe(6)
  })
  it('rejects switches, offline manual identities, unresolved steps, hidden target overrides and invalid HPL parameters', () => {
    const db = fixture(), frozen=freeze(db)
    expect(()=>freeze(db,intent({verification:'manual_verifiable'}))).toThrow('benchmark_manual_only')
    expect(()=>freeze(db,intent({verification:'unwired'}))).toThrow('benchmark_unwired')
    for (const key of ['hostfile','exclude','bench_configs','suite','enable_nhc','prepare_only','help_args','template','nodes','dcu','fanout','device']) {
      expect(()=>validateBenchmarkTargetArguments(frozen,{[key]:'not the frozen selection'})).toThrow('benchmark_scope_override')
    }
    expect(()=>validateBenchmarkTargetArguments(frozen,{mode:'mp',group_size:1})).toThrow('benchmark_scale_mismatch')
    expect(()=>validateBenchmarkTargetArguments(frozen,{benchmark:'hpl',percent:101})).toThrow('benchmark_invalid_hpl_percent')
    const cpu=freeze(db,intent({scope:'node',targetRef:'n2',targets:[{objectRef:'n2',deviceRefs:[]}],nodeCount:1,deviceCount:0,concurrency:1,parserVersion:'hpl.v1'}))
    expect(()=>validateBenchmarkTargetArguments(cpu,{benchmark:'rccl:allreduce'})).toThrow('benchmark_device_unverified')
    expect(validateBenchmarkTargetArguments(cpu,{benchmark:'hpl',percent:0.01})).toMatchObject({percent:0.01,device:'cpu',nodes:'192.0.2.2'})
    db.writeTx(sql=>sql.prepare("UPDATE ops_assets SET kind='switch' WHERE object_ref='n2'").run())
    expect(()=>freeze(db)).toThrow('benchmark_target_unavailable')
    db.writeTx(sql=>{
      sql.prepare("UPDATE ops_assets SET kind='node' WHERE object_ref='n2'").run()
      sql.prepare("UPDATE discovery_identity_aliases SET alias_kind='manual_id' WHERE object_ref='n2'").run()
    })
    expect(()=>freeze(db)).toThrow('benchmark_identity_unverified')
  })
  it('uses actual OSU launch paths and refuses accepted targets to be silently ignored or downgraded to non-MPI', () => {
    const db=fixture(), pair=freeze(db)
    expect(validateBenchmarkTargetArguments(pair,{benchmark:'bw',mode:'osu'})).toMatchObject({mode:'osu'})
    expect(()=>validateBenchmarkTargetArguments(pair,{benchmark:'bw',mode:'osu',alg:'bin:-1'})).toThrow('benchmark_scale_mismatch')
    expect(()=>validateBenchmarkTargetArguments(pair,{benchmark:'alltoall',alg:'fix'})).toThrow('benchmark_scale_mismatch')
    expect(validateBenchmarkTargetArguments(pair,{benchmark:'alltoall',alg:'bin:1'})).toMatchObject({alg:'bin:1'})
    expect(()=>validateBenchmarkTargetArguments(pair,{benchmark:'osu:allreduce',mode:'osu'})).toThrow('benchmark_scale_mismatch')
    expect(()=>validateBenchmarkTargetArguments(pair,{benchmark:'osu:allreduce'})).toThrow('benchmark_scale_mismatch')
    expect(validateBenchmarkTargetArguments(pair,{benchmark:'osu:allreduce',mode:'mp'})).toMatchObject({mode:'mp',group_size:2})
  })
  it('preserves the direction of implicit pairs and auto-groups but accepts independent HPL endpoint ordering',()=>{
    const db=fixture(),cpu=freeze(db,intent({deviceCount:0,targets:['n2','n1'].map(objectRef=>({objectRef,deviceRefs:[]}))}))
    for(const benchmark of ['bw','bibw','latency','mbw_mr','osu:bw','OSU:osu_latency','alltoall','hpl']){
      for(const raw of [{benchmark},{benchmark,mode:'single'}]){
        const expected=validateBenchmarkTargetArguments(cpu,raw)
        expect(validateBenchmarkBusinessArguments(cpu,raw,expected)).toEqual(expected)
        const reverse=()=>validateBenchmarkBusinessArguments(cpu,raw,{...expected,nodes:'192.0.2.1,192.0.2.2'})
        if(benchmark==='hpl')expect(reverse()).toEqual(expected)
        else expect(reverse).toThrow('benchmark_contract_mismatch')
      }
    }
  })
  it('refuses independent node cells for implicit native pairs or groups at preview and admission, not for HPL',()=>{
    const db=fixture(),profiles=new BenchmarkProfiles(db,undefined,()=>at),revisions=new BenchmarkRevisions(db,()=>cap,{now:()=>at})
    db.writeTx(d=>d.exec("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('t','s','benchmark','test','active','queued',1,1)"))
    const targets=['n2','n1'].map(objectRef=>({objectRef,deviceRefs:[]}))
    for(const benchmark of ['bw','alltoall','hpl']){
      const draft=profiles.manageProfileDraft({profileId:benchmark,name:benchmark,requestKey:'draft-'+benchmark,spec:{steps:[{
        id:'step',dependsOn:[],mandatory:true,verification:'auto_verifiable',scopeKind:'node',nodeCount:2,deviceCount:0,concurrency:2,
        parserVersion:benchmark==='hpl'?'cluskit-hpl-v1':'cluskit-osu-v1',args:benchmark==='bw'?{benchmark}:{benchmark,mode:'single'},
        metrics:{score:{unit:'count',min:1}},weight:1,acceptanceEvidenceTtlMs:10000
      }]}})
      const published=profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'publish-'+benchmark})
      const q={taskId:'t',targetRef:'pod7',...published,bindings:[{stepName:'step',targets}]}
      const admit=(snapshotDigest:string)=>revisions.admit({...q,snapshotDigest,requestKey:'admit-'+benchmark})
      if(benchmark==='hpl'){
        const preview=revisions.previewAdmission(q)
        expect(preview.required).toBe(2)
        admit(preview.snapshotDigest)
      }else{
        expect(()=>revisions.previewAdmission(q)).toThrow('benchmark_group_mode_mismatch')
        expect(()=>admit('a'.repeat(64))).toThrow('benchmark_group_mode_mismatch')
      }
      expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_plan_cells').all())).toHaveLength(benchmark==='hpl'?2:0)
    }
  })
  it('orders dependencies while retaining the original mandatory/manual/unwired distinctions and rejects non-DAG or unknown contracts', () => {
    const item = (id:string,dependsOn:string[],verification:BenchmarkPlanItem['verification']='auto_verifiable'):BenchmarkPlanItem =>
      ({id,dependsOn,mandatory:true,verification,parserVersion:'v1'})
    expect(expandBenchmarkPlan([item('collective',['single']),item('manual',['collective'],'manual_verifiable'),
      item('single',[]),item('future',['manual'],'unwired')],new Set(['v1']))).toEqual([
      item('single',[]),item('collective',['single']),item('manual',['collective'],'manual_verifiable'),item('future',['manual'],'unwired'),
    ])
    expect(()=>expandBenchmarkPlan([item('a',['b']),item('b',['a'])])).toThrow('benchmark_dependency_cycle')
    expect(()=>expandBenchmarkPlan([item('a',['a'])])).toThrow('benchmark_dependency_cycle')
    expect(()=>expandBenchmarkPlan([item('a',['b'])])).toThrow('missing_benchmark_dependency')
    expect(()=>expandBenchmarkPlan([item('a',[]),item('b',['a','a'])])).toThrow('duplicate_benchmark_dependency')
    expect(()=>expandBenchmarkPlan([item('a',[])],new Set())).toThrow('parser_unavailable')
  })
})
