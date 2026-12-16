import {expect,it,vi} from 'vitest'
import {createStreamSanitizer,stripLeadingThoughts} from '../packages/plugin-ops-ui/src/stream-sanitizer.ts'

it.each([false,true])('keeps split private channels out of preview and final text (header=%s)',requirePublicHeader=>{
 const prefix='  <think>sessionId=private</think>\n<THINK>hidden</THINK>  '
 const raw=prefix+(requirePublicHeader?'PUBLIC_REPLY\n':'')+'正文。'
 const onThinking=vi.fn(),onEmit=vi.fn()
 const stream=createStreamSanitizer({requirePublicHeader,onThinking,onEmit,onCancel:vi.fn()})
 for(const ch of raw)stream.push(ch)
 stream.flushSafe()
 expect(onThinking).toHaveBeenCalledTimes(1)
 expect(onEmit.mock.calls.flat().join('')).toBe('正文。')
 expect(stream.body).toBe('正文。')
 expect(stripLeadingThoughts(raw)).toBe(raw.slice(prefix.length))
})

it.each(['<thi','<think>private','<think><think>private</think>hidden'])('fails closed for %s',raw=>{
 const onEmit=vi.fn()
 const stream=createStreamSanitizer({onEmit,onCancel:vi.fn()})
 stream.push(raw)
 stream.flushSafe()
 expect(onEmit).not.toHaveBeenCalled()
 expect(stream.body).toBe('')
 expect(stripLeadingThoughts(raw)).toBe('')
})

it('does not preview unmarked router text',()=>{
 const onEmit=vi.fn()
 const stream=createStreamSanitizer({requirePublicHeader:true,onEmit,onCancel:vi.fn()})
 stream.push('先查一下。')
 stream.flushSafe()
 expect(onEmit).not.toHaveBeenCalled()
 expect(stream.cancelled).toBe(false)
})

it('counts maxBytes against the reply body after stripping leading thoughts',()=>{
 const onEmit=vi.fn(),onCancel=vi.fn(),onThinking=vi.fn()
 const stream=createStreamSanitizer({maxBytes:16,onThinking,onEmit,onCancel})
 stream.push('<think>'+'a'.repeat(40)+'</think>短回复。')
 stream.flushSafe()
 expect(onThinking).toHaveBeenCalledOnce()
 expect(onCancel).not.toHaveBeenCalled()
 expect(onEmit.mock.calls.flat().join('')).toBe('短回复。')
 expect(stream.body).toBe('短回复。')
})
