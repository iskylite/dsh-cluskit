import {DatabaseSync} from 'node:sqlite'
import {expect,it} from 'vitest'
import {rejectionSql,rejectionText} from './src/router-rejection.ts'

it('explains only verified proposal violations without exposing model output',()=>{
 const db=new DatabaseSync(':memory:')
 try{
  db.exec(`CREATE TABLE assistant_route_batches(batch_id,session_id); INSERT INTO assistant_route_batches VALUES ('new','session');
   CREATE TABLE router_query_snapshots(snapshot_id,batch_id,session_id); INSERT INTO router_query_snapshots VALUES ('secret','old','session');
   CREATE TABLE router_proposals(batch_id,raw_text,error,stale_reason); INSERT INTO router_proposals VALUES ('new',NULL,NULL,NULL)`)
  for(const alias of ['b','f'] as const){
   const query=db.prepare(`SELECT ${rejectionSql(alias==='b'?'b.batch_id':'f.batch_id')} reason FROM assistant_route_batches ${alias}`)
   const explain=(...intents:unknown[])=>{
    db.prepare('UPDATE router_proposals SET raw_text=?').run(JSON.stringify({decisions:[{intents}]}))
    return rejectionText(query.get()?.reason)
   }
   const chat={kind:'chat',title:'secret'}
   expect(explain(chat)).toContain('标题')
   expect(explain({kind:'query',querySnapshotId:'secret'})).toContain('之前请求')
   expect(explain(chat,chat)).toBe(rejectionText(null))
   expect(explain(chat)).not.toContain('secret')
   expect(rejectionText('router_budget_exhausted')).toContain('maxTokens')
   expect(rejectionText('secret')).toContain('重试')
  }
 }finally{db.close()}
})
