import {expect,it} from 'vitest'
import {BenchmarkOwnerRequest,benchmarkDraftBody,benchmarkProfileChoice,type BenchmarkDraftOptions} from '../packages/plugin-ops-ui/client/benchmark-draft.tsx'
import type {BenchmarkDraftRequest} from '@cluskit/plugin-ops-store'

const options=():BenchmarkDraftOptions=>({bindingRevision:3,targets:[{objectRef:'node-A',name:'调试节点 A',kind:'node',lifecycleState:'debugging'}],profiles:{defaultProfileId:'profile-default',defaultVersion:2,versions:[{profileId:'profile-default',version:2,name:'默认基准'},{profileId:'explicit:id',version:4,name:'明确版本'}]}})

it('keeps the default choice omitted and freezes the original draft request across a lost receipt',()=>{
 let serial=0;const identity=new BenchmarkOwnerRequest<Omit<BenchmarkDraftRequest,'requestKey'>>(()=> 'draft-key-'+(++serial)),firstOptions=options()
 const first=identity.capture(benchmarkDraftBody(firstOptions,'display-B','节点验收','node-A',''))
 expect(first).toEqual({sessionId:'display-B',expectedBindingRevision:3,name:'节点验收',targetRef:'node-A',requestKey:'draft-key-1'})
 expect(first).not.toHaveProperty('profileId');expect(first).not.toHaveProperty('version')
 const changed=options();changed.bindingRevision=4;changed.profiles.defaultProfileId='another-default';changed.profiles.defaultVersion=99
 const retry=identity.capture(benchmarkDraftBody(changed,'display-B','节点验收','node-A',''))
 expect(retry).toEqual(first);expect(serial).toBe(1)
 retry.expectedBindingRevision=50
 expect(identity.request).toEqual(first)
})

it('sends only a real published explicit profile version and a real current target',()=>{
 const available=options(),choice=benchmarkProfileChoice(available.profiles.versions[1]!)
 expect(benchmarkDraftBody(available,'display-B','精确方案','node-A',choice)).toMatchObject({profileId:'explicit:id',version:4})
 expect(()=>benchmarkDraftBody(available,'display-B','名称','unlisted-node',choice)).toThrow('目标对象')
 expect(()=>benchmarkDraftBody(available,'display-B','名称','node-A',JSON.stringify(['explicit:id',5]))).toThrow('已发布')
 available.profiles.defaultProfileId=null;available.profiles.defaultVersion=null
 expect(()=>benchmarkDraftBody(available,'display-B','名称','node-A','')).toThrow('默认测试方案')
})

it('rejects invalid names before allocating a durable occurrence key',()=>{
 const available=options(),identity=new BenchmarkOwnerRequest<Omit<BenchmarkDraftRequest,'requestKey'>>(()=> 'must-not-be-used')
 for(const name of ['  ','a'.repeat(201),'bad\nname'])expect(()=>identity.capture(benchmarkDraftBody(available,'display-B',name,'node-A',''))).toThrow('事项名称')
 expect(identity.pending).toBe(false);expect(identity.request).toBeUndefined()
})

it('keeps a capability review body exact without sending client-provided schemas or a new preview digest',()=>{
 let serial=0;const identity=new BenchmarkOwnerRequest<{sessionId:string;expectedBindingRevision:number;action:string;expectedRevision:number;expectedPreviewDigest:string}>(()=>'review-'+(++serial))
 const first=identity.capture({sessionId:'display-B',expectedBindingRevision:3,action:'benchmark.execute',expectedRevision:0,expectedPreviewDigest:'original-preview'})
 const retry=identity.capture({sessionId:'display-B',expectedBindingRevision:4,action:'benchmark.execute',expectedRevision:1,expectedPreviewDigest:'silently-rebased-preview'})
 expect(retry).toEqual(first);expect(serial).toBe(1);expect(retry).not.toHaveProperty('definition')
 identity.clear()
 expect(identity.pending).toBe(false)
})
