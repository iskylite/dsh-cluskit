import {describe,expect,it} from 'vitest'
import {pickOrdinaryWorkspace,type WorkspaceRow} from '../packages/plugin-ops-ui/client/session-navigation.tsx'

const row=(id:string,path:string,sessionIds:readonly string[],time='2026-12-08T00:00:00Z'):WorkspaceRow=>
 ({workspaceId:id as WorkspaceRow['workspaceId'],path,createdAt:time,sessionIds})

describe('ordinary sidebar New Session target',()=>{
 it('keeps the current ordinary workspace, and otherwise follows the most recent ordinary one',()=>{
  const primary=row('primary','/work/one',['normal-1'])
  const recent=row('recent','/work/two',['normal-2'])
  const assistant=row('assistant','/isolated/cluskit/workspaces/assistant',['session-cluskit-a'])
  const sessions={
   'normal-1':{id:'normal-1',updatedAt:10},'normal-2':{id:'normal-2',updatedAt:20},
   'session-cluskit-a':{id:'session-cluskit-a',updatedAt:30},
  }
  expect(pickOrdinaryWorkspace([assistant,primary,recent],sessions,sessions['normal-1'],'session-cluskit-a')).toBe('primary')
  expect(pickOrdinaryWorkspace([assistant,primary,recent],sessions,sessions['session-cluskit-a'],'session-cluskit-a')).toBe('recent')
 })
 it('excludes canonical private paths, reserved identities, and a legacy workspace carrying the authority',()=>{
  const rows=[
   row('private','/home/test/cluskit/workspaces/assistant/',[]),
   row('old','/work/legacy',['legacy-auth']),
   row('reserved','/somewhere/without/the/standard/path',['session-cluskit-pending']),
  ]
  expect(pickOrdinaryWorkspace(rows,{},undefined,'legacy-auth')).toBeUndefined()
  expect(pickOrdinaryWorkspace(rows.slice(0,1),{},undefined,null)).toBeUndefined()
  expect(pickOrdinaryWorkspace(rows.slice(2),{},undefined,null)).toBeUndefined()
 })
 it('uses workspace creation time before any session exists, in registry order when tied',()=>{
  const early=row('early','/work/early',[])
  const late=row('late','/work/late',[],'2026-12-08T01:00:00Z')
  const tied=row('tied','/work/tied',[],'2026-12-08T01:00:00Z')
  expect(pickOrdinaryWorkspace([early,late,tied],{},undefined,null)).toBe('late')
 })
})
