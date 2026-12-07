import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {compileFunction,constants} from 'node:vm'
import {expect,it} from 'vitest'
import {isMissingAssistantTimeline} from '../packages/plugin-ops-ui/src/host.ts'

it('only treats the pinned native missing-session error as absence, across distinct host module graphs',async()=>{
 const owner=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
 const moduleUrl=pathToFileURL(owner.resolve('@deepseek-ai/dsh-session-query')).href
 // Both are the actual pinned implementation. Two Node ESM instances have
 // separate native constructors, just like embedded Desktop and plugin closure.
 const direct=compileFunction('return import(specifier)',['specifier'],{importModuleDynamically:constants.USE_MAIN_CONTEXT_DEFAULT_LOADER}) as ImportFromNode
 const first=await direct(moduleUrl)
 const second=await direct(moduleUrl+'?desktop-host')
 const code='SESSION_QUERY_SESSION_NOT_FOUND'
 const missing=new second.SessionQueryError('private native location',code)
 expect(missing).not.toBeInstanceOf(first.SessionQueryError)
 expect(isMissingAssistantTimeline(missing)).toBe(true)
 expect(isMissingAssistantTimeline(new first.SessionQueryError('local missing',code))).toBe(true)
 expect(isMissingAssistantTimeline(new second.SessionQueryError('missing', 'SESSION_QUERY_PERSISTENCE_FAILED'))).toBe(false)
 expect(isMissingAssistantTimeline(new Error(code))).toBe(false)
 expect(isMissingAssistantTimeline({name:'SessionQueryError',code})).toBe(false)
 expect(isMissingAssistantTimeline(undefined)).toBe(false)
})
type ImportFromNode=(url:string)=>Promise<{SessionQueryError: new(message:string,code:string)=>Error}>
