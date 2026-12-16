import {expect,it} from 'vitest'
import {reviewedDiscoverySource,discoveryPlanRequest,type DiscoveryDraft} from '../packages/plugin-ops-ui/client/settings-discovery.tsx'
import {builtinReview} from '../packages/plugin-ops-ui/client/settings-mcp-model.ts'
import type {ConnectionRow,ToolRow} from '../packages/plugin-ops-ui/client/settings-mcp-model.ts'

const tool=(toolName:string,digest:string):ToolRow=>({toolName,digest,description:'fixture',inputSchema:{},readOnlyHint:true,destructiveHint:false,
 semanticEffect:'read',schemaError:null,authorized:false,mode:null,ordinary:false})
const valid:ConnectionRow={connectionId:'local',revision:2,name:'测试 Cluskit2',config:{transport:'stdio',command:'/private/fixture/clusconf',args:['mcp'],env:[]},
 enabled:true,exposeToNormalSession:false,handshakeState:'healthy',hasPassword:false,hasPrivateKey:false,hasPassphrase:false,hasBearer:false,
 tools:[tool('discover','1'.repeat(64)),tool('task_status','2'.repeat(64)),tool('task_stream','3'.repeat(64))]}
const draft:DiscoveryDraft={name:'类目核验',connectionId:'local',sourceKind:'mcp_source',rangeMode:'targets',range:'node-a\nnode-b',
 bmcRange:'',bmcMap:'node-a=198.51.100.8:443',cronExpr:'0 3 * * *',timezone:'UTC',misfirePolicy:'skip',enabled:false}

it('admits a new connection only after all built-in reviews',()=>{
 const tools:ToolRow[]=valid.tools.map(t=>({...t,semanticEffect:null,authorized:true,mode:'read_only'}))
 for(const t of tools){expect(reviewedDiscoverySource({...valid,tools})).toBeNull();expect(builtinReview(t)).toBe('read');t.semanticEffect='read'}
 expect(reviewedDiscoverySource({...valid,tools})).toEqual(reviewedDiscoverySource(valid))
})
it('pins three current capability digests across reviewed transports without broad agent grants and refuses unknown or drifted capabilities',()=>{
 expect(reviewedDiscoverySource(valid)).toEqual({revision:2,discoverDigest:'1'.repeat(64),statusDigest:'2'.repeat(64),streamDigest:'3'.repeat(64)})
 expect(reviewedDiscoverySource({...valid,handshakeState:'drifted'})).toBeNull()
 expect(reviewedDiscoverySource({...valid,tools:valid.tools.slice(0,2)})).toBeNull()
 expect(reviewedDiscoverySource({...valid,tools:[{...valid.tools[0]!,readOnlyHint:null},...valid.tools.slice(1)]})).toBeNull()
 expect(reviewedDiscoverySource({...valid,tools:[{...valid.tools[0]!,destructiveHint:true},...valid.tools.slice(1)]})).toBeNull()
 expect(reviewedDiscoverySource({...valid,config:{transport:'streamable_http',url:'https://example.test/mcp'}})).toEqual(reviewedDiscoverySource(valid))
})
it('rejects read hints when any required tool lacks current owner-reviewed read semantics',()=>{
 for(const untrusted of valid.tools)for(const semanticEffect of [null,'device_write','local_write'] as const){
  const connection={...valid,tools:valid.tools.map(row=>row===untrusted?{...row,semanticEffect}:row)}
  expect(reviewedDiscoverySource(connection)).toBeNull()
  expect(()=>discoveryPlanRequest(draft,connection)).toThrow('source_unavailable')
 }
})
it('builds only a bounded canonical scope, explicit IANA time zone, zero default dispatch and typed edit revision',()=>{
 expect(discoveryPlanRequest({...draft,planId:'p',revision:7},valid)).toEqual({...Object.fromEntries(
  ['name','connectionId','sourceKind','cronExpr','timezone','misfirePolicy','enabled'].map(k=>[k,draft[k as keyof typeof draft]])),
  planId:'p',revision:7,scope:{targets:['node-a','node-b'],bmcMap:{'node-a':'198.51.100.8:443'}},review:reviewedDiscoverySource(valid)})
 for(const [value,err] of [
  [{...draft,range:''},'invalid_discovery_scope'],
  [{...draft,range:'node-a; hostname'},'invalid_discovery_targets'],
  [{...draft,range:'node-a node-a'},'duplicate_discovery_scope'],
  [{...draft,timezone:'Invalid/Timezone'},'invalid_discovery_timezone'],
  [{...draft,rangeMode:'ipRange',range:'192.0.2.0/16'},'discovery_scope_too_large'],
  [{...draft,rangeMode:'ipRange',range:'192.0.2.0/27',bmcRange:'192.0.2.1-192.0.2.2'},'overlapping_discovery_range'],
 ] as const)expect(()=>discoveryPlanRequest(value,valid)).toThrow(err)
 expect(()=>discoveryPlanRequest(draft,{...valid,revision:3,handshakeState:'pending'})).toThrow('source_unavailable')
})
