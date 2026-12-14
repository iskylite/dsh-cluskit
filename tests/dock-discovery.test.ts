import {it,expect} from 'vitest'
import {DatabaseSync} from 'node:sqlite'
import {discoveryCounts,discoveryReference} from '../packages/plugin-ops-ui/src/dock-discovery.ts'

it('recognizes only a complete versioned plan reference with one literal target',()=>{
 const text='请按发现计划「测试组」第 1 版核对资产 synthetic'
 expect(discoveryReference(text)).toEqual({name:'测试组',revision:1,target:'synthetic'})
 expect(discoveryReference('按发现计划「已核对 A」第2版复核资产 asset.example。')).toEqual({name:'已核对 A',revision:2,target:'asset.example'})
 expect(discoveryReference('请按发现计划「测试组」第 1 版单次核对资产 192.0.2.8')).toEqual({name:'测试组',revision:1,target:'192.0.2.8',manualOnly:true})
 expect(discoveryReference('请按发现计划「测试组」第 1 版单次核对资产 192.0.2.8,192.0.2.9')).toBeUndefined()
 for(const input of ['不要'+text,'示例：'+text,text+' 并纳管',text+'\n第二项',text+',two',text+'[1-3]',text+'/*',
  text.replace('第 1 版',''),text.replace('第 1 版','第 0 版'),text.replace('synthetic',''),text.replace('测试组','  测试组')])
  expect(discoveryReference(input)).toBeUndefined()
})

it('reports mixed dispositions only for the original receipt without disclosing identity values or free text',()=>{
 const d=new DatabaseSync(':memory:')
 try{
  d.exec('CREATE TABLE discovery_candidates(batch_id TEXT,status TEXT,primary_identity_kind TEXT,payload_json TEXT)')
  const stmt=d.prepare('INSERT INTO discovery_candidates VALUES(?,?,?,?)')
  const row={reason:'mac_review_required',observedSerial:[],observedMac:['private A','private B']}
  for(const state of ['ready','conflict','admitted'])stmt.run('a',state,'serial',JSON.stringify({observedSerial:['private serial']}))
  for(const item of [row,{...row,observedMac:['single']},{...row,deferredReason:'operator-only note'},
   {...row,reason:'unmapped'},{...row,observedSerial:['stale serial']},{}])
   stmt.run('a','deferred','ethernet_mac',JSON.stringify(item))
  stmt.run('b','deferred','ethernet_mac',JSON.stringify(row))
  expect(discoveryCounts(d,'a')).toEqual({total:9,ready:1,conflict:1,admitted:1,deferred:6,macOnly:2,multipleMac:1})
  expect(discoveryCounts(d,'missing')).toEqual({total:0,ready:0,conflict:0,admitted:0,deferred:0,macOnly:0,multipleMac:0})
 }finally{d.close()}
})

it('binds an ordered, complete one-shot list of 2–10 distinct IPv4 literals, never a range or timer',()=>{
 const start='请按发现计划「测试组」第 1 版单次核对资产 '
 const pair='192.0.2.8、192.0.2.9'
 expect(discoveryReference(start+pair+'。')).toEqual({name:'测试组',revision:1,target:pair,targets:pair.split('、'),manualOnly:true})
 const ten=Array.from({length:10},(_,i)=>'192.0.2.'+(i+1))
 expect(discoveryReference(start+ten.join('、'))?.targets).toEqual(ten)
 expect(discoveryReference(start.replace('单次','')+pair)).toBeUndefined()
 for(const suffix of ['192.0.2.8、192.0.2.8',ten.join('、')+'、192.0.2.11','192.0.2.8-192.0.2.9','192.0.2.8/24',
  '192.0.2.8、192.0.2.*','192.0.2.8、192.0.2.999','host、192.0.2.9','192.0.2.8、192.0.2.09',pair+' 并纳管',pair+'、'])
  expect(discoveryReference(start+suffix)).toBeUndefined()
})
