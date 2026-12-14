import {expect,it} from 'vitest'
import {discoveryReference} from '../packages/plugin-ops-store/src/discovery-hint.ts'

const head='请按发现计划「双节点带内只读核对」第 1 版单次核对资产 '
const pair='192.0.2.8、192.0.2.9'
const limit='，只核对这两台的带内资产，不查带外，不纳管，不改配置。'
const text=head+pair+limit

it('nominates only the same two-host one-shot review with a complete in-band restriction',()=>{
 const exact={name:'双节点带内只读核对',revision:1,target:pair,targets:pair.split('、'),manualOnly:true}
 expect(discoveryReference(head+pair)).toEqual(exact)
 expect(discoveryReference(text)).toEqual(exact)
 expect(discoveryReference(head+pair+'。仅核对这2台的带内资产，不查询带外，不纳管，不修改配置')).toEqual(exact)
 expect(discoveryReference(text.replace('第 1 版','第 2 版'))).toEqual({...exact,revision:2})
})

it.each([
 '请不要'+text,'示例：'+text,'如果可以，'+text,text+'可不可以？',text+'仅预览。',text+'不扫。',text+'不要发起。',text+'并且查 BMC。',text+'顺便纳管。',text+'改为第 2 版。',
 text.replace('不查带外','查带外'),text.replace('不查带外','再查 BMC'),text.replace('不纳管','并纳管'),
 text.replace('不改配置','改配置'),text.replace('不查带外，',''),text.replace('这两台','另外两台'),
 text.replace('单次',''),text.replace(pair,'192.0.2.8'),text.replace(pair,pair+'、192.0.2.10'),
 text.replace(pair,'192.0.2.8、192.0.2.8'),text.replace(pair,'192.0.2.8、192.0.2.*'),
 text.replace('不纳管','不纳管\n'),text.replace('不改配置','不改配置，请再核对 192.0.2.10')
])('does not reinterpret a conflict, ambiguity or changed target count as the restricted review: %s',input=>{
 expect(discoveryReference(input)).toBeUndefined()
})
