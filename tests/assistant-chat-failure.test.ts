import {expect,it} from 'vitest'
import {chatFinishFailure,safeFailureReply} from '../packages/plugin-ops-ui/src/assistant-chat-workers.ts'

it('keeps chat truncation separate from router failures and prioritizes safety',()=>{
 expect(chatFinishFailure(false,'max-tokens')).toBe('chat_worker_truncated')
 expect(chatFinishFailure(true,'max-tokens')).toBe('chat_worker_unsafe_output')
 expect(chatFinishFailure(false,'')).toBe('chat_worker_incomplete')
})

it.each([
 ['truncated','截断'],['output_budget','大小限制'],['timeout','超时'],
 ['unsafe_output','敏感信息'],['incomplete','未返回完整内容'],
])('explains chat failure %s without internal codes',(suffix,hint)=>{
 const reply=safeFailureReply('chat_worker_'+suffix)
 expect(reply).toContain(hint)
 expect(reply).not.toContain('chat_worker_')
})

it('explains ops_context_budget_exceeded without internal codes',()=>{
 const reply=safeFailureReply('ops_context_budget_exceeded')
 expect(reply).toContain('上下文')
 expect(reply).toContain('长度限制')
 expect(reply).not.toContain('ops_context_budget_exceeded')
})
