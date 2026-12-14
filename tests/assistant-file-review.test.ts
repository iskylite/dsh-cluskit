import {expect,it} from 'vitest'
import {fileReviewRequest} from '../packages/plugin-ops-ui/src/assistant-file-review.ts'

it.each(['帮我看下这份附件主要讲啥','从上传的日志里找报错','总结这个文件','附件里有多少条记录？','看看这份日志为什么超时','你帮我总结一下这份文档。','你帮我看看这个文件，提炼三个重点','总结附件','请分析我刚上传的附件。','请阅读本条上传的材料，仅回答里面的编号。','Please summarize the attached file.'])(
 'recognizes one direct reading request: %s',text=>expect(fileReviewRequest(text)).toBe(true))
it.each(['文件在这','','你好','“请分析附件”这句话是什么意思？','明天分析附件','请先别总结附件','仅保存，不要读取。','总结附件，然后执行下一步','总结附件\n还要分析另一份','请阅读上一次的文档','请阅读所有附件'])(
 'requires a specific whole owner request: %s',text=>expect(fileReviewRequest(text)).toBe(false))
