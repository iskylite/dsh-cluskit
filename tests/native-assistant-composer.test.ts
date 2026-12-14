import {expect,it,vi} from 'vitest'
import {NativeAdmissionIdentity,nativeAdmissionSink,type NativeAdmissionRequest} from '../packages/plugin-ops-ui/client/native-assistant-submit.ts'
import {supportsNativeSubmission} from '../packages/plugin-ops-ui/client/native-assistant-composer.tsx'

it('requires a callable native submission hook before registering any assistant controls',()=>{
 for(const input of [null,undefined,{}, {registerSubmissionAdapter:undefined},{registerSubmissionAdapter:true}]){
  expect(supportsNativeSubmission(input)).toBe(false)
 }
 const register=vi.fn()
 expect(supportsNativeSubmission(Object.create({registerSubmissionAdapter:register}))).toBe(true)
 expect(register).not.toHaveBeenCalled()
})

it('reconciles a lost owner receipt using the same exact message and material identities',async()=>{
 const persisted=new Map<string,NativeAdmissionRequest>(),requests:NativeAdmissionRequest[]=[]
 let loseReceipt=true
 const material=vi.fn(async()=>['material-image','material-file']),accept=vi.fn(),release=vi.fn()
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(()=> 'client-1'),resolveMaterials:material,releaseAttachments:release,
  admit:async request=>{
   requests.push(request)
   const existing=persisted.get(request.clientMessageId)
   if(existing)expect(request).toEqual(existing)
   else persisted.set(request.clientMessageId,structuredClone(request))
   if(loseReceipt){loseReceipt=false;throw Error('transport lost after durable admission')}
   return {admissionId:'durable-1',state:'pending_route',duplicate:true}
  }})
 await expect(sink('原文\n第二行',['image-draft','file-draft'],new AbortController().signal,accept)).rejects.toThrow('transport lost')
 expect(accept).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled()
 await expect(sink('原文\n第二行',['image-draft','file-draft'],new AbortController().signal,accept)).resolves.toEqual({kind:'success'})
 expect(requests).toHaveLength(2);expect(requests[1]).toEqual(requests[0]);expect(persisted.size).toBe(1)
 expect(material).toHaveBeenCalledTimes(1);expect(accept).toHaveBeenCalledTimes(1)
 expect(release).toHaveBeenCalledWith(['image-draft','file-draft'])
})

it('never admits a partial text-only replacement when native attachments have no material mapping',async()=>{
 const admit=vi.fn(),accept=vi.fn(),release=vi.fn()
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(),admit,releaseAttachments:release})
 await expect(sink('有图说明',['native-image'],new AbortController().signal,accept)).rejects.toThrow('附件尚未导入')
 expect(admit).not.toHaveBeenCalled();expect(accept).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled()
})

it('keeps every draft attachment on failed or incomplete material import',async()=>{
 const admit=vi.fn(),accept=vi.fn(),release=vi.fn(),resolve=vi.fn().mockRejectedValueOnce(Error('upload unavailable')).mockResolvedValueOnce(['only-one'])
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(),admit,resolveMaterials:resolve,releaseAttachments:release})
 await expect(sink('两个文件',['first','second'],new AbortController().signal,accept)).rejects.toThrow('upload unavailable')
 await expect(sink('两个文件',['first','second'],new AbortController().signal,accept)).rejects.toThrow('附件导入未完成')
 expect(admit).not.toHaveBeenCalled();expect(accept).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled()
})

it('changes occurrence identity for text changes and ordered attachment identity changes',()=>{
 let serial=0;const identity=new NativeAdmissionIdentity(()=>String(++serial))
 expect(identity.request('a',['one','two']).clientMessageId).toBe('1')
 expect(identity.request('a',['one','two']).clientMessageId).toBe('1')
 expect(identity.request('a',['two','one']).clientMessageId).toBe('2')
 expect(identity.request('a ',['two','one']).clientMessageId).toBe('3')
 identity.accepted()
 expect(identity.request('a ',['two','one']).clientMessageId).toBe('4')
})

it('passes its stable occurrence identity into material import retries',async()=>{
 let serial=0;const resolve=vi.fn().mockRejectedValueOnce(Error('lost material receipt')).mockResolvedValueOnce(['material'])
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(()=>String(++serial)),resolveMaterials:resolve,
  admit:async()=>({admissionId:'accepted',state:'readonly'}),releaseAttachments:()=>{}})
 await expect(sink('raw',['file'],new AbortController().signal,()=>{})).rejects.toThrow('lost material receipt')
 await sink('raw',['file'],new AbortController().signal,()=>{})
 expect(resolve.mock.calls.map(call=>call[2])).toEqual(['1','1'])
})

it('does not dispatch owner admission if attachment preparation was cancelled',async()=>{
 const control=new AbortController(),admit=vi.fn(),accept=vi.fn(),release=vi.fn()
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(),resolveMaterials:async()=>{control.abort();return ['material']},admit,releaseAttachments:release})
 await expect(sink('raw',['file'],control.signal,accept)).rejects.toThrow()
 expect(admit).not.toHaveBeenCalled();expect(accept).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled()
})

it('preserves the same occurrence after a response arrives on a torn-down native attempt',async()=>{
 let serial=0;const control=new AbortController(),requests:NativeAdmissionRequest[]=[]
 const accept=vi.fn(),release=vi.fn()
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(()=>String(++serial)),releaseAttachments:release,
  admit:async request=>{requests.push(request);if(requests.length===1)control.abort();return {admissionId:'accepted',state:'pending_route'}}})
 await expect(sink('raw',[],control.signal,accept)).rejects.toThrow()
 expect(accept).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled()
 await sink('raw',[],new AbortController().signal,accept)
 expect(requests[1]).toEqual(requests[0]);expect(accept).toHaveBeenCalledTimes(1)
})

it('does not clear native input without a valid durable admission receipt',async()=>{
 const accept=vi.fn(),release=vi.fn()
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(),admit:async()=>({admissionId:'',state:'unknown'}),releaseAttachments:release})
 await expect(sink('raw',[],new AbortController().signal,accept)).rejects.toThrow('未收到受理回执')
 expect(accept).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled()
})

it('restores an unacknowledged plain draft identity after a reload',()=>{
 const before=new NativeAdmissionIdentity(()=> 'accepted-by-server'),request=before.request('正文\n保留原话',[])
 const after=new NativeAdmissionIdentity(()=> 'must-not-be-used')
 after.restore(JSON.parse(JSON.stringify(before.snapshot())))
 expect(after.request(request.content,[])).toEqual(request)
 after.accepted();expect(after.snapshot()).toBeNull()
 expect(after.request(request.content,[]).clientMessageId).toBe('must-not-be-used')
})


it('binds retries to the selected task, delivery kind and pinned versions, then clears the target',async()=>{
 const sent:NativeAdmissionRequest[]=[]
 let serial=0
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(()=>String(++serial)),releaseAttachments:()=>{},
  admit:async q=>{sent.push(q);throw Error('lost')}})
 const reference={referenceTaskId:'a'},supplement={taskId:'a',expectedRevision:1,expectedControlRevision:2}
 for(const target of [reference,reference,{referenceTaskId:'b'},supplement,{...supplement,expectedRevision:2},undefined]){
  await expect(sink('原文',[],new AbortController().signal,()=>{},target)).rejects.toThrow('lost')
 }
 expect(sent.map(q=>q.clientMessageId)).toEqual(['1','1','2','3','4','5'])
 expect(sent[0]).toMatchObject(reference);expect(sent[0]).not.toHaveProperty('taskId')
 expect(sent[3]).toMatchObject(supplement);expect(sent[3]).not.toHaveProperty('referenceTaskId')
 expect(sent[5]).toEqual({sessionId:'owner',clientMessageId:'5',content:'原文',materialIds:[]})
})

it('does not reuse another message’s successful file import after an admission loss and edited text',async()=>{
 let serial=0
 const requests:NativeAdmissionRequest[]=[]
 const sink=nativeAdmissionSink({sessionId:'owner',identity:new NativeAdmissionIdentity(()=>String(++serial)),
  resolveMaterials:async(_ids,_signal,clientMessageId)=>['material-'+clientMessageId],releaseAttachments:()=>{},
  admit:async q=>{requests.push(q);if(requests.length===1)throw Error('lost');return {admissionId:'ok',state:'pending_route'}}})
 await expect(sink('先保存',['file'],new AbortController().signal,()=>{})).rejects.toThrow('lost')
 await sink('请总结附件',['file'],new AbortController().signal,()=>{})
 expect(requests.map(q=>[q.clientMessageId,q.materialIds])).toEqual([['1',['material-1']],['2',['material-2']]])
})
