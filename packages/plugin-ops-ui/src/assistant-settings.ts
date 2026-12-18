import type {OpsStore} from '@cluskit/plugin-ops-store'
export class AssistantSettings {
 constructor(private db:Pick<OpsStore,'readTx'|'writeTx'>){}
 read<T>(key:string):T|undefined{
  const value=this.db.readTx(tx=>tx.prepare('SELECT value FROM assistant_settings WHERE key=?').get(key)?.value)
  return typeof value==='string'?JSON.parse(value):undefined
 }
 save(key:string,value:unknown){
  this.db.writeTx(tx=>tx.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run(key,JSON.stringify(value)))
 }
}
