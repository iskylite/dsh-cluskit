import {createHash} from 'node:crypto'
import {join,isAbsolute,normalize} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-working-directory'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import type {OpsStore} from '@cluskit/plugin-ops-store'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
export interface MaterialWorkspaceSource {workspaceRelRoot:string;sourceDigest:string}
export function materialWorkspaceSourceIn(tx:Tx,material:Row):MaterialWorkspaceSource|undefined{
 const row=tx.prepare('SELECT source_json,source_digest FROM rsi_material_sources WHERE material_id=?').get(material.material_id!)
 if(!row)return undefined
 const raw=String(row.source_json),digest=createHash('sha256').update(raw).digest('hex')
 if(digest!==row.source_digest)throw Error('workspace_material_source_invalid')
 const value=JSON.parse(raw) as {sha256?:unknown;mimeType?:unknown;workspaceRelRoot?:unknown}
 if(value.sha256!==material.sha256||value.mimeType!==material.mime_type||typeof value.workspaceRelRoot!=='string')throw Error('workspace_material_source_invalid')
 const root=value.workspaceRelRoot
 if(!(root==='workspace'||root.startsWith('workspace/')||root==='cluskit/workspaces'||root.startsWith('cluskit/workspaces/'))||
  root.split('/').some(part=>!part||part==='.'||part==='..'||/[\\\x00-\x1f\x7f]/u.test(part)))throw Error('workspace_material_source_invalid')
 return {workspaceRelRoot:root,sourceDigest:digest}
}
/** A validated database witness, never an RPC path. File IO still checks every
 * directory inode, symlink, file owner, length and hash at the read boundary. */
export function materialWorkspacePath(source:MaterialWorkspaceSource){return join(resolveDshHome(),source.workspaceRelRoot)}
/** Replay the same durable cwd authority used by WorkingDirectoryService.
 * A header is only its initial value; workspace-root/change supersedes it. */
export function sessionWorkspaceRoot(saved:Pick<Awaited<ReturnType<Context['sessionQuery']['readSession']>>,'session'|'events'>,fallback?:string){
 const change=saved.events.findLast(event=>event.type==='workspace-root/change')
 // Old session logs called the remote host "environment".
 if(change?.type==='workspace-root/change'&&(change.data.host||('environment' in change.data&&change.data.environment)))throw Error('local_session_workspace_unavailable')
 const dir=change?.type==='workspace-root/change'?change.data.cwd:saved.session.cwd??fallback
 if(!dir||!isAbsolute(dir)||normalize(dir)!==dir||dir==='/')throw Error('invalid_workspace_root')
 return dir
}
