# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: assistant-actions.spec.ts >> native owner previews and approves one lazy MCP action, while stale previews and raw tool paths cannot write
- Location: tests/e2e/assistant-actions.spec.ts:130:1

# Error details

```
Error: P3 native actions at unapproved preview invalidated by PAUSE_PREVIEW: dsh: warning: 1 entry did not activate
mcp-account (@deepseek-ai/dsh-mcp-account): pending (waiting for service: mcpManager)
dsh web: http://127.0.0.1:61654/?token=<redacted>

```

# Page snapshot

```yaml
- generic [ref=e4]:
  - generic [ref=e7]:
    - generic [ref=e8]:
      - button "New session" [ref=e9] [cursor=pointer]:
        - generic [ref=e10]:
          - img [ref=e13]
          - img [ref=e17]
      - button "Collapse sidebar" [ref=e40] [cursor=pointer]:
        - img [ref=e41]
    - button "New session" [ref=e47] [cursor=pointer]:
      - generic [ref=e49]:
        - img [ref=e50]
        - generic [ref=e52]: New Session
      - generic:
        - generic:
          - generic: ⌥
          - generic: ⌘
          - generic: "N"
    - generic [ref=e54]:
      - navigation "Global panels" [ref=e55]:
        - generic [ref=e56]:
          - button "运维助手" [ref=e57] [cursor=pointer]:
            - img [ref=e63]
            - generic [ref=e65]: 运维助手
            - generic "1 项待确认" [ref=e70]: "1"
          - button "Unpin 运维助手 from sidebar" [ref=e71] [cursor=pointer]:
            - img [ref=e72]
        - button "Plugins" [ref=e75] [cursor=pointer]:
          - img [ref=e80]
          - generic [ref=e82]: Plugins
        - generic [ref=e83]:
          - button "Automation tasks" [ref=e84] [cursor=pointer]:
            - img [ref=e89]
            - generic [ref=e91]: Automation tasks
          - button "Unpin Automation tasks from sidebar" [ref=e92] [cursor=pointer]:
            - img [ref=e93]
        - button "More" [ref=e96] [cursor=pointer]:
          - img [ref=e98]
          - generic [ref=e100]: More
      - generic [ref=e103]:
        - generic [ref=e104]:
          - generic [ref=e105]: Workspaces
          - generic [ref=e107]:
            - button "Search sessions" [ref=e108] [cursor=pointer]:
              - img [ref=e109]
            - textbox "Search session names"
          - generic [ref=e111]:
            - button "View options" [ref=e113] [cursor=pointer]:
              - img [ref=e114]
            - button "Add workspace" [ref=e116] [cursor=pointer]:
              - img [ref=e117]
        - tree "Sessions" [ref=e121]:
          - treeitem "Default workspace" [expanded] [ref=e124] [cursor=pointer]:
            - img [ref=e126]
            - generic [ref=e129]: Default workspace
    - generic [ref=e133]:
      - button "Account menu" [ref=e137] [cursor=pointer]:
        - img [ref=e138]
        - generic [ref=e140]: More
      - button "Reconnecting, reconnect now" [ref=e141] [cursor=pointer]:
        - generic [ref=e150]:
          - text: Reconnecting
          - generic [ref=e151]: ...
  - generic [ref=e156]:
    - banner [ref=e158]:
      - generic [ref=e159]:
        - generic [ref=e160]:
          - navigation "Session hierarchy" [ref=e162]:
            - generic [ref=e164]: assistant
          - generic [ref=e165]:
            - button "Session panel" [ref=e168] [cursor=pointer]:
              - img [ref=e171]
              - generic [ref=e173]: Session panel
            - button "More actions" [ref=e175] [cursor=pointer]:
              - img [ref=e177]
        - generic [ref=e179]:
          - tablist [ref=e180]:
            - tab "Chat" [selected] [ref=e181] [cursor=pointer]:
              - generic [ref=e182]: Chat
            - tab "Trajectory" [ref=e183] [cursor=pointer]:
              - generic [ref=e184]: Trajectory
          - button "More conversation views" [ref=e186] [cursor=pointer]:
            - img [ref=e187]
    - generic [ref=e194]:
      - generic [ref=e203]:
        - generic [ref=e206]:
          - generic [ref=e212]: P3_PAUSE_PREVIEW：仅在本地隔离设备 node:4d01d944-84b0-4ca2-b46c-f3ad82463274 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及批准，最后仅报告退出证据，不宣称现场性能或设备质量。
          - generic [ref=e213]:
            - generic [ref=e214]: 07:10
            - button "Copy" [ref=e215] [cursor=pointer]:
              - img [ref=e216]
        - paragraph [ref=e223]: 已登记；动作范围与逐次批准由本人另行确认。
        - paragraph [ref=e229]: 等待用户决定：请本人在动作卡明确目标资产及 bench.cpu 范围；自由文字答复不构成设备动作批准。
        - paragraph [ref=e235]: 已明确接入动作规划范围，设备动作仍需逐次预演与批准。
        - paragraph [ref=e241]: 动作计划已保存，等待本人核对完整预演并批准；尚未发送设备请求。
        - generic [ref=e243]:
          - status [ref=e244]: Completed
          - button "Completed in 1s" [disabled] [ref=e245]:
            - generic [ref=e246]: Completed in 1s
        - paragraph [ref=e252]: 核对整组动作、目标和风险后逐次批准。
        - generic [ref=e255]:
          - region "动作预演与批准" [ref=e258]:
            - generic [ref=e259]:
              - generic [ref=e260]:
                - heading "动作预演与批准" [level=3] [ref=e261]
                - generic [ref=e262]: 可操作
              - paragraph [ref=e263]: 核对整组动作、目标和风险后逐次批准。
              - list [ref=e264]:
                - listitem [ref=e265]:
                  - generic [ref=e266]:
                    - strong [ref=e267]: 1. bench.cpu
                    - generic [ref=e268]:
                      - generic [ref=e269]:
                        - term [ref=e270]: 目标
                        - definition [ref=e271]: node:4d01d944-84b0-4ca2-b46c-f3ad82463274
                      - generic [ref=e272]:
                        - term [ref=e273]: 风险
                        - definition [ref=e274]: 破坏性动作，须两次确认
                      - generic [ref=e275]:
                        - term [ref=e276]: 预期变化
                        - definition [ref=e277]: "{\"kind\":\"execution_completed\"}"
                      - generic [ref=e278]:
                        - term [ref=e279]: 验证限制
                        - definition [ref=e280]: 当前适配器未验证自动验收能力；作业退出后仍需验证与释放资源。
                    - button "查看参数" [ref=e283] [cursor=pointer]:
                      - img [ref=e285]
                      - generic [ref=e289]: 查看参数
              - status [ref=e290]: 这组动作包含破坏性操作；首次确认不会启动。
              - generic [ref=e291]:
                - button "查看详情" [ref=e292] [cursor=pointer]
                - button "批准这组动作" [ref=e293] [cursor=pointer]
                - button "拒绝这组动作" [ref=e294] [cursor=pointer]
                - button "关闭卡片" [ref=e295] [cursor=pointer]
          - generic [ref=e296]:
            - button "Copy" [ref=e297] [cursor=pointer]:
              - img [ref=e298]
            - generic [ref=e301]:
              - button "Good response" [ref=e302] [cursor=pointer]:
                - img [ref=e303]
              - button "Bad response" [ref=e305] [cursor=pointer]:
                - img [ref=e306]
            - button "Branch into a new conversation" [ref=e308] [cursor=pointer]:
              - img [ref=e309]
            - generic [ref=e312]: 07:11
      - generic [ref=e316]:
        - region "任务清单" [ref=e319]:
          - button "任务 1 待确认" [expanded] [ref=e320] [cursor=pointer]:
            - img [ref=e321]
            - strong [ref=e323]: 任务
            - generic [ref=e324]: 1 待确认
            - img [ref=e326]
          - generic [ref=e328]:
            - list [ref=e329]:
              - listitem [ref=e330]:
                - generic "待确认" [ref=e331]
                - generic [ref=e332]:
                  - generic "PAUSE_PREVIEW" [ref=e333]
                  - generic [ref=e334]: "#e0decea0-a744-4313-aa4a-c4525cfdfbe9"
                - generic [ref=e335]:
                  - button "补充" [ref=e336] [cursor=pointer]
                  - button "定位" [disabled] [ref=e337]
                  - button "查看详情" [ref=e338] [cursor=pointer]: 查看详情 ›
            - button "在会话中查看" [ref=e341] [cursor=pointer]:
              - img [ref=e343]
              - generic [ref=e347]: 在会话中查看
        - generic [ref=e349]:
          - generic [ref=e350]:
            - generic [ref=e352]:
              - textbox "Message or run a task, / commands, @ files or sessions" [ref=e353]
              - generic: Message or run a task, / commands, @ files or sessions
            - generic [ref=e354]:
              - button "Add files or run commands" [ref=e356] [cursor=pointer]:
                - img [ref=e357]
              - generic [ref=e359]:
                - button "路由策略：智能路由" [ref=e364] [cursor=pointer]:
                  - img [ref=e366]
                  - img [ref=e369]
                - button "Send message" [disabled] [ref=e371]:
                  - img [ref=e372]
          - generic [ref=e378]:
            - img [ref=e379]
            - generic [ref=e381]: 1 turns 1 steps
  - generic [ref=e386]:
    - tablist [ref=e388]:
      - tab "事项详情 Close" [selected] [ref=e389] [cursor=pointer]:
        - generic "事项详情 · e0decea0-a744-4313-aa4a-c4525cfdfbe9" [ref=e393]: 事项详情
        - button "Close" [ref=e394]:
          - img [ref=e395]
      - button "New tab" [ref=e397] [cursor=pointer]:
        - img [ref=e398]
      - button "Split" [ref=e401] [cursor=pointer]:
        - img [ref=e402]
      - generic [ref=e404]:
        - button "Fullscreen" [ref=e405] [cursor=pointer]:
          - img [ref=e406]
        - button "Collapse right sidebar" [ref=e408] [cursor=pointer]:
          - img [ref=e409]
    - region "事项详情" [ref=e414]:
      - generic [ref=e415]:
        - heading "PAUSE_PREVIEW" [level=2] [ref=e416]
        - generic [ref=e417]: "#e0decea0-a744-4313-aa4a-c4525cfdfbe9"
      - tablist "事项详情" [ref=e418]:
        - tab "概览" [selected] [ref=e419] [cursor=pointer]
        - tab "作业对账" [ref=e420] [cursor=pointer]
        - tab "双覆盖与证据" [ref=e421] [cursor=pointer]
        - tab "回执与资产" [ref=e422] [cursor=pointer]
      - tabpanel "概览" [ref=e423]:
        - generic [ref=e424]:
          - generic [ref=e425]:
            - heading "事项摘要与当前阶段" [level=3] [ref=e426]
            - generic [ref=e427]: 待确认
          - generic [ref=e428]:
            - generic [ref=e429]:
              - term [ref=e430]: 事项编号
              - definition [ref=e431]:
                - code [ref=e432]: e0decea0-a744-4313-aa4a-c4525cfdfbe9
            - generic [ref=e433]:
              - term [ref=e434]: 控制版本
              - definition [ref=e435]: 第 1 版
          - generic [ref=e436]:
            - button "暂停新工作" [ref=e437] [cursor=pointer]
            - button "在对话中引用续办" [ref=e438] [cursor=pointer]
            - button "定位原消息" [ref=e439] [cursor=pointer]
          - status [ref=e440]: 未能完成此操作。请核对依据、权限和连接后再试。
        - region "任务执行" [ref=e441]:
          - paragraph [ref=e442]:
            - generic [ref=e443]: 等待条件
            - text: · 等待中的条件尚未全部满足
          - region "任务动作" [ref=e444]:
            - generic [ref=e446]:
              - heading "工作范围" [level=3] [ref=e448]
              - paragraph [ref=e449]: P3_PAUSE_PREVIEW：仅在本地隔离设备 node:4d01d944-84b0-4ca2-b46c-f3ad82463274 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及批准，最后仅报告退出证据，不宣称现场性能或设备质量。
              - paragraph [ref=e450]: p3-isolated-node · bench.cpu
              - button "撤销工作范围" [ref=e451] [cursor=pointer]
              - button "范围历史" [ref=e454] [cursor=pointer]:
                - img [ref=e456]
                - generic [ref=e460]: 范围历史
              - button "确认工作范围" [ref=e462] [cursor=pointer]
            - generic [ref=e464]:
              - generic [ref=e465]:
                - heading "动作计划" [level=3] [ref=e466]
                - generic [ref=e467]: 待预演与批准
              - list [ref=e468]:
                - listitem [ref=e469]:
                  - strong [ref=e470]: bench.cpu
                  - paragraph [ref=e471]: p3-isolated-node
              - paragraph [ref=e472]: 已冻结整组 1 个动作。预演有效期至 12/11/2026, 7:16:01 AM。
              - generic [ref=e473]:
                - button "重新生成动作预演" [ref=e474] [cursor=pointer]
                - button "在会话中查看预演" [ref=e475] [cursor=pointer]
            - status [ref=e476]:
              - text: 已保存。
              - button "重新核对" [ref=e477] [cursor=pointer]
```

# Test source

```ts
  306 |      expect((await taskState(taskId)).workMandates.find(item=>item.scope.actionKinds.includes('bench.cpu'))!.revoked).toBe(true)
  307 |     }
  308 |     // Fresh CAS isolates preview/authority invalidation from a stale Task CAS.
  309 |     const stale=await envelope('cluskit.ui/decideAction',{...await ownerCas(taskId,'stale-preview-'+name),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:1})
  310 |     expect(stale.result?.ok).toBe(false)
  311 |     expect(JSON.stringify(stale)).toMatch(name==='PAUSE_PREVIEW'?/action_preview_stale|action_task_paused/u:/work_mandate_revoked/u)
  312 |     expect((await taskState(taskId)).operations).toEqual([])
  313 |     expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_decisions WHERE review_id=?').get(preview.reviewId)!.n))).toBe(0)
  314 |     expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_confirmations WHERE review_id=?').get(preview.reviewId)!.n))).toBe(0)
  315 |     expect(await jsonLines(effectsPath)).toEqual([])
  316 |     checks.push({phase,taskId,preview,stale,state:await taskState(taskId)})
  317 |     const current=(await taskState(taskId)).tasks[0]!
  318 |     await rpc('cluskit.ui/control',{sessionId,taskId,intent:'stop',expectedControlRevision:Number(current.control_revision),reason:'隔离负例已核对，停止未批准的本地计划。'})
  319 |     continue
  320 |    }
  321 |    phase='native destructive first confirmation does not dispatch'
  322 |    await screenshot('actions-native-preview.png')
  323 |    await card.getByRole('button',{name:'批准这组动作',exact:true}).click()
  324 |    await expect.poll(async()=>(await taskState(taskId)).reviews.find(item=>item.reviewId===preview.reviewId)?.confirmationPhase).toBe(1)
  325 |    expect((await taskState(taskId)).operations).toEqual([]);expect(await jsonLines(effectsPath)).toEqual([])
  326 |    const finalCard=card
  327 |    await expect(finalCard.getByRole('button',{name:'最终确认启动',exact:true})).toBeVisible()
  328 |    let lost:Json|undefined,committed:Json|undefined
  329 |    const drop='**/api/cluskit.ui/actCard'
  330 |    await page.route(drop,async route=>{
  331 |     const body=route.request().postDataJSON() as Json
  332 |     if(body.payload?.args?.request?.verb!=='confirm_action_final'||lost){await route.continue();return}
  333 |     lost=body;const response=await route.fetch();committed=await response.json()
  334 |     await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture lost committed approval receipt'})})
  335 |    })
  336 |    await finalCard.getByRole('button',{name:'最终确认启动',exact:true}).click()
  337 |    await expect.poll(()=>Boolean(lost)).toBe(true)
  338 |    await expect.poll(()=>committed?.result?.ok).toBe(true)
  339 |    await page.unroute(drop)
  340 |    expect(committed?.result?.ok).toBe(true)
  341 |    await expect(page.getByRole('button',{name:'最终确认启动',exact:true})).toHaveCount(0)
  342 |    await expect.poll(async()=>(await taskState(taskId)).operations.length,{timeout:20000}).toBe(1)
  343 |    const op=(await taskState(taskId)).operations[0]!
  344 |    expect(op.frozen.binding.capabilities.lookup.verified).toBe(false)
  345 |    expect(op.frozen.binding.verification).toBe('manual')
  346 |    const sameCard=await rpc<Json>('cluskit.ui/actCard',lost!.payload.args.request)
  347 |    expect(sameCard.status).toBe('settled')
  348 |    const differentKey=await rpc<Json>('cluskit.ui/decideAction',{...await ownerCas(taskId,'same-occurrence-new-owner-rpc-key'),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:2})
  349 |    expect(differentKey.duplicate).toBe(true);expect(differentKey.actionMandateId).toBe(op.frozen.actionMandateId)
  350 |    expect(op.frozen.stepExecutionId).toBe(preview.stepExecutionId)
  351 |    phase='independent original-key Lookup, actual local child exit and successor report'
  352 |    await expect.poll(async()=>(await taskState(taskId)).operations[0]?.evidenceRefs.length,{timeout:25000}).toBeGreaterThan(0)
  353 |    await expect(page.getByTestId('cluskit-runtime-task').getByText(report,{exact:true})).toBeVisible({timeout:25000})
  354 |    actions=page.getByTestId('cluskit-action-task');await expect(actions.getByText('已查证退出',{exact:true})).toBeVisible({timeout:12000})
  355 |    const settled=await taskState(taskId),original=settled.operations[0]!,effects=await jsonLines(effectsPath),wire=await jsonLines(wirePath)
  356 |    expect(settled.operations).toHaveLength(1);expect(effects).toEqual([{kind:'benchmark_start',id:original.remoteJobId,key:original.requestKey,nodes:'192.0.2.25',benchmark:'cpu'}])
  357 |    const starts=wire.filter(item=>item.direction==='request'&&item.name==='clus_call_action')
  358 |    expect(starts).toHaveLength(1);expect(starts[0]!.args).toEqual({tool:'bench_run',arguments:original.frozen.args})
  359 |    expect((original.frozen.args as Json).idempotency_key).toBe(original.requestKey)
  360 |    expect(original.providerId).toBe('mcp:'+connection.connectionId);expect(original.frozen.binding.connectionId).toBe(connection.connectionId)
  361 |    const lookups=wire.filter(item=>item.direction==='request'&&item.name==='task_status'&&item.args.tool==='bench_run')
  362 |    expect(lookups.length).toBeGreaterThan(0)
  363 |    expect(lookups.every(item=>item.args.idempotency_key===original.requestKey&&item.args.task_id===undefined)).toBe(true)
  364 |    const exit=wire.find(item=>item.direction==='provider_exit'&&item.jobId===original.remoteJobId)
  365 |    expect(exit?.exitGeneration).toMatch(/^[0-9a-f]{32}$/u)
  366 |    expect(settled.reservations).toHaveLength(1);expect(settled.reservations[0]!.released).toBe(false)
  367 |    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_hold_usages WHERE operation_id=?').get(original.operationId)!.n))).toBe(1)
  368 |    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_hold_usage_settlements WHERE operation_id=?').get(original.operationId)!.n))).toBe(1)
  369 |    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))).toBe(1)
  370 |    const runView=await rpc<RuntimeTaskView>('cluskit.ui/runtimeTask',{sessionId,taskId}),ready=runView.reports.find(item=>item.summary===report)!
  371 |    const premature=await envelope('cluskit.ui/acceptRuntimeReport',{sessionId,taskId,reportId:ready.reportId,expectedRevision:runView.task.revision,expectedControlRevision:runView.task.controlRevision,requestKey:'must-not-accept-before-release'})
  372 |    expect(premature.result?.ok).toBe(false);expect(JSON.stringify(premature)).toMatch(/runtime_action_reservation_unsettled/u)
  373 |    await screenshot('actions-exit-with-resource-retained.png')
  374 |    checks.push({phase,taskId,preview,lost,committed,sameCard,differentKey,settled,premature})
  375 |    phase='explicit evidence-based owner release and native report acceptance'
  376 |    await actions.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  377 |    const release=page.getByRole('dialog',{name:'释放已验证资源',exact:true})
  378 |    await release.getByRole('button',{name:'释放已验证资源',exact:true}).click();await expect(release).toHaveCount(0)
  379 |    await expect.poll(async()=>(await taskState(taskId)).reservations[0]?.released).toBe(true)
  380 |    const releaseEvidence=audit(db=>JSON.parse(String(db.prepare('SELECT body_json FROM action_reservation_releases WHERE reservation_id=?').get(settled.reservations[0]!.reservationId)!.body_json)))
  381 |    expect(releaseEvidence.evidenceRefs).toEqual([...original.evidenceRefs].sort())
  382 |    await page.getByTestId('cluskit-runtime-task').getByRole('button',{name:'验收这份报告',exact:true}).click()
  383 |    await expect.poll(async()=>(await taskState(taskId)).tasks[0]!.status).toBe('completed')
  384 |    const beforeReload=calls.length
  385 |    await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click();actions=await openTask(taskId)
  386 |    await expect(actions.getByText('已释放',{exact:true})).toBeVisible()
  387 |    await expect(page.getByTestId('cluskit-runtime-task').getByText('已验收',{exact:true})).toBeVisible()
  388 |    expect(calls).toHaveLength(beforeReload)
  389 |    expect((await taskState(taskId)).operations[0]!.operationId).toBe(original.operationId)
  390 |    expect(await jsonLines(effectsPath)).toHaveLength(1)
  391 |    await screenshot('actions-restored-released-and-accepted.png')
  392 |   }
  393 |   expect(taskIds.size).toBe(3);expect(faults).toEqual([]);expect(pageErrors).toEqual([])
  394 |   expect(calls.filter(call=>call.role==='router')).toHaveLength(3)
  395 |   for(const name of cases)expect(calls.filter(call=>call.role==='worker'&&call.task===name)).toHaveLength(name==='POSITIVE_EXECUTION'?6:4)
  396 |   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_operation_links').get()!.n))).toBe(1)
  397 |   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))).toBe(0)
  398 |   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_reservation_releases').get()!.n))).toBe(1)
  399 |   checks.push({phase:'final authoritative audit',taskIds:Object.fromEntries(taskIds),previews:Object.fromEntries(previews),
  400 |    audit:audit(db=>Object.fromEntries(['tasks','task_runs','action_review_decisions','action_operation_links','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','ops_operations','ops_waits','ops_effect_receipts'].map(table=>[table,db.prepare('SELECT * FROM '+table).all()])))})
  401 |  }catch(error){
  402 |   await mkdir(info.outputDir,{recursive:true})
  403 |   await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{})
  404 |   await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
  405 |   try{checks.push({phase:'failure audit',audit:audit(db=>Object.fromEntries(['tasks','task_runs','action_proposals','action_review_decisions','action_review_confirmations','action_operation_links','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','ops_operations','ops_waits','ops_effect_receipts'].map(table=>[table,db.prepare('SELECT * FROM '+table).all()])))})}catch{/* Preserve the failure if schema initialization itself failed. */}
> 406 |   throw Error('P3 native actions at '+phase+': '+(host?.logs().slice(-7000)??''),{cause:error})
      |         ^ Error: P3 native actions at unapproved preview invalidated by PAUSE_PREVIEW: dsh: warning: 1 entry did not activate
  407 |  }
  408 |  finally{
  409 |   try{
  410 |    await evidence('model-wire-evidence.json',{fixture:'explicit loopback protocol peer; no external model',phase,counts:Object.fromEntries(['router','worker','title'].map(role=>[role,calls.filter(call=>call.role===role).length])),perTask:Object.fromEntries(cases.map(name=>[name,{calls:calls.filter(call=>call.task===name).length,runs:[...new Set(calls.filter(call=>call.task===name).map(call=>call.runId))],tools:calls.filter(call=>call.task===name).map(call=>call.tool)}])),calls:calls.map(({body,...rest})=>({...rest,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),request:JSON.parse(body)})),faults,pageErrors})
  411 |    await evidence('mcp-wire-evidence.json',{fixture:'isolated local stdio and bounded local child; not site hardware',phase,wire:await jsonLines(wirePath),effects:await jsonLines(effectsPath)})
  412 |    await evidence('native-layout-evidence.json',{phase,layouts})
  413 |    await Promise.allSettled([...pendingRpcEvidence])
  414 |    await evidence('public-rpc-and-audit-evidence.json',{phase,checks,rpcWire})
  415 |   }finally{await host?.close();await new Promise<void>(resolve=>{peer.close(()=>resolve());peer.closeAllConnections()});await profile.close()}
  416 |  }
  417 | })
  418 | 
```