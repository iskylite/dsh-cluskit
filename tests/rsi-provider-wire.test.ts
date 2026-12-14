import {execFile} from 'node:child_process'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {expect,it} from 'vitest'

interface WireFixture {
  pin:string;nativeProfile:boolean
  posts:{path:string;method:string;bytes:number;sha256:string;guardHeader:boolean;guardField:boolean;nativeRawLog:boolean;
    baseBytes:number;baseSha256:string;inventory:boolean;historyLeaked:boolean}[]
  cases:{name:string;error:string|null;abort:string|null;nextCount:number;postCount:number;streamOutcome:string[];
    proofs:{bytes:number;sha256:string;estimatedTokens:number;maxTokens:number;sequence:number}[]}[]
  ordinary:string[]
  measuredBoundaries:number
  bridge:{row:string|null;kind:string|null;legacy:boolean;remapped:string|null;forged:string|null;diagnostics:string[]}
  piKinds:Record<string,string|null>
  standalone:{dict:string|null;row:string|null;native:string|null;legacyPi:boolean;legacyNative:boolean}
  piCases:{name:string;error:string|null;abort:string|null;entered:number;postCount:number;outcomes:string[];
    proofs:{bytes:number;sequence:number;sha256:string}[];envelope:{sha256:string}}[]
  lateRevocations:{path:string;events:{event:string;bytes:number;current:boolean}[]}[]
  piPosts: WireFixture['posts']
  ordinaryPi:string[]
  noConfiguredDefault:boolean
}

const run=promisify(execFile)
const fixture=fileURLToPath(new URL('./fixtures/rsi-provider-wire.mjs',import.meta.url))
it('checks native and Pi authorizations on rc.1 with both inventory settings, before SDK encoding',async()=>{
  const home=await mkdtemp(join(tmpdir(),'cluskit-m8-provider-wire-'))
  try {
    const result=await run(process.execPath,[fixture,home],{cwd:home,timeout:15_000,maxBuffer:64*1024,
      env:{HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(home,'agents'),DSH_TELEMETRY_DISABLED:'1',DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS:'127.0.0.1',
        ...(process.env.PATH===undefined?{}:{PATH:process.env.PATH})}})
    const record=result.stdout.split('\n').find(line=>line.startsWith('rsi-wire: '))
    expect(record,result.stderr+'\n'+result.stdout).toBeDefined()
    const report=JSON.parse(record!.slice('rsi-wire: '.length)) as WireFixture
    expect(report.pin).toBe('0.3.0-rc.2')
    expect(report.nativeProfile).toBe(true)
    expect(report.posts).toHaveLength(5)
    const selected=Object.fromEntries(report.cases.map(c=>[c.name,c]))
    expect(selected.admitted).toMatchObject({error:null,abort:null,nextCount:1,postCount:1,streamOutcome:['stop'],
      proofs:[{bytes:report.posts[0]!.bytes,sha256:report.posts[0]!.sha256,maxTokens:128,sequence:1}]})
    for(const post of report.posts)expect(post).toMatchObject({path:'/v1/messages',method:'POST',guardField:false,guardHeader:false})
    for(const post of report.posts.slice(0,2))expect(post).toMatchObject({nativeRawLog:false,inventory:false})
    for(const [index,key] of ['inventory','account'].entries()){
      const post=report.posts[index+2]!
      expect(post).toMatchObject({inventory:true,nativeRawLog:false,historyLeaked:false})
      expect(post.baseBytes).toBeLessThan(post.bytes)
      expect(post.baseSha256).not.toBe(post.sha256)
      expect(selected[key],key).toMatchObject({error:null,abort:null,nextCount:1,postCount:1,streamOutcome:['stop'],
        proofs:[{scope:'native-base',bytes:post.baseBytes,sha256:post.baseSha256,maxTokens:128,sequence:1}]})
    }
    expect(report.posts[4]).toMatchObject({inventory:true,nativeRawLog:true})
    for (const key of ['after-auth','late','inventory-revoked']) expect(selected[key]).toMatchObject({
      error:'fixture_rights_revision_changed',abort:'fixture_rights_revision_changed',nextCount:1,postCount:0,proofs:[],
    })
    expect(selected.oversized).toMatchObject({error:'ops_physical_wire_budget_exceeded',nextCount:1,postCount:0,proofs:[{bytes:expect.any(Number),maxTokens:128,sequence:1,sha256:expect.stringMatching(/^[a-f0-9]{64}$/u)}]})
    expect(selected.oversized!.proofs[0]!.bytes).toBeGreaterThan(512*1024)
    expect(selected.reserved).toMatchObject({error:'ops_physical_wire_budget_exceeded',postCount:0,proofs:[{scope:'native-base'}]})
    expect(selected.reserved!.proofs[0]!.bytes).toBeLessThan(512*1024)
    for (const key of ['unsupported','unknown-loader-id','forged-native-module']) expect(selected[key]).toMatchObject({
      error:'ops_physical_wire_unavailable',nextCount:0,postCount:0,proofs:[],
    })
    expect(selected.detached).toMatchObject({error:'ops_physical_wire_detached',abort:'ops_physical_wire_detached',nextCount:1,postCount:0,proofs:[]})
    expect(selected['test-adapter']).toMatchObject({error:null,nextCount:1,postCount:0,proofs:[],streamOutcome:['stop']})
    expect(report.ordinary).toEqual(['stop'])
    expect(report.measuredBoundaries).toBe(6) // Four transmitted requests, two measured denials.
    expect(report.bridge).toEqual({row:'pi-ai',kind:'pi-ai',legacy:false,remapped:null,forged:null,diagnostics:[expect.stringMatching(/^unverified_loader_row:[0-9a-f]{16}$/u)]})
    expect(report.piKinds).toEqual({dict:'pi-ai',row:'pi-ai',native:'native',fixture:'fixture',absent:null,opaque:null})
    expect(report.standalone).toEqual({dict:'pi-ai',row:'pi-ai',native:'native',legacyPi:false,legacyNative:false})
    expect(report.noConfiguredDefault).toBe(true)
    const pi=Object.fromEntries(report.piCases.map(c=>[c.name,c]))
    expect(report.piPosts).toHaveLength(4) // dict, standalone row, late-revocation probe, ordinary session
    for(const post of report.piPosts)expect(post).toMatchObject({model:'scnetx-apan/deepseek-v4-pro-0813',path:'/v1/chat/completions',method:'POST',guardHeader:false,guardField:false,nativeRawLog:false,inventory:false})
    for(const [index,key] of ['success','row'].entries()){
      expect(pi[key]).toMatchObject({error:null,abort:null,entered:1,postCount:1,outcomes:['stop'],
        proofs:[{...pi[key]!.envelope,scope:'dsh-envelope',sequence:1}]})
      // The DSH envelope evidence is not a claim about SDK-serialized HTTP bytes.
      expect(pi[key]!.proofs[0]!.sha256).not.toBe(report.piPosts[index]!.sha256)
    }
    // Pin-specific negative controls, NOT proof of safe delivery. No physical
    // attempt may be qualified until revocation before dispatch produces zero I/O.
    const lateNative=selected['after-encoding']!,latePi=pi['after-encoding']!
    expect(lateNative.proofs[0]!.sha256).toBe(report.posts[1]!.sha256)
    expect(latePi.proofs[0]!.sha256).not.toBe(report.piPosts[2]!.sha256)
    expect(report.lateRevocations).toHaveLength(2)
    for(const [index,[attempt,post]] of ([[lateNative,report.posts[1]!],[latePi,report.piPosts[2]!]] as const).entries()){
      expect(attempt).toMatchObject({error:null,abort:null,postCount:1,proofs:[{sequence:1}]})
      expect(report.lateRevocations[index]).toEqual({path:post.path,events:[
        {event:'guard',bytes:attempt.proofs[0]!.bytes,current:true},
        {event:'encoded',bytes:post.bytes,current:true},
        {event:'sending',bytes:post.bytes,current:false},
        {event:'received',bytes:post.bytes,current:false},
      ]})
    }
    expect(report.ordinaryPi).toEqual(['stop'])
    for(const [key,error] of Object.entries({rights:'fixture_rights_revision_changed',budget:'fixture_budget_changed',
      abort:'fixture_cancelled','missing-proof':'ops_physical_body_not_observed',
      ...Object.fromEntries(['provider','session','purpose','model'].map(k=>[k,'ops_physical_request_identity_mismatch']))})){
      expect(pi[key],key).toMatchObject({error,abort:error,entered:1,postCount:0,proofs:[]})
    }
    for(const key of ['spoof-adapter','spoof-row'])expect(pi[key]).toMatchObject({
      error:'ops_physical_wire_unavailable',entered:0,postCount:0,proofs:[]})

  } finally {await rm(home,{recursive:true,force:true})}
},20_000)

it('resolves identity-bearing modules as exact peers of the packaged desktop host',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url),'utf8'))
  // The real desktop host loads modules from app.asar; the linked Cluskit
  // plugin consumes peers from that host instead of a second physical copy.
  expect(manifest.peerDependencies?.['@deepseek-ai/cordis']).toBe('4.2.0')
  for(const name of ['llm','deepseek-llm-api-extensions','session-log-deepseek','plugin-package-inventory-deepseek',
    'llm-deepseek-api-key','llm-deepseek-account','llm-pi-ai','mcp-client','host-directory-picker-native','host-directory-picker-browse']){
    const specifier='@deepseek-ai/dsh-'+name
    expect(manifest.peerDependencies?.[specifier]).toBe('0.3.0-rc.2')
    expect(manifest.dependencies?.[specifier]).toBeUndefined()
  }
  for(const pkg of ['plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']){
    const pluginManifest=JSON.parse(await readFile(new URL(`../packages/${pkg}/package.json`,import.meta.url),'utf8'))
    const hostDeps=Object.keys(pluginManifest.dependencies??{}).filter(dep=>dep.startsWith('@deepseek-ai/'))
    expect(hostDeps,pkg).toEqual([])
  }
})
