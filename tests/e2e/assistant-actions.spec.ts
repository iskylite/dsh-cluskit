import {test} from '@playwright/test'
import {exerciseActions} from './action-approval-support.ts'

test('native owner previews and approves one lazy MCP action, while stale previews and raw tool paths cannot write',async({page,context},info)=>{
 test.setTimeout(210_000)
 await exerciseActions(page,context,info,'delegation')
})
