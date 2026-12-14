# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: assistant-actions.spec.ts >> native owner previews and approves one lazy MCP action, while stale previews and raw tool paths cannot write
- Location: tests/e2e/assistant-actions.spec.ts:130:1

# Error details

```
Error: P3 native actions at native delegation, explicit owner scope and Worker proposal: PAUSE_PREVIEW: dsh: warning: 1 entry did not activate
mcp-account (@deepseek-ai/dsh-mcp-account): pending (waiting for service: mcpManager)
dsh web: http://127.0.0.1:61177/?token=<redacted>

```

# Page snapshot

```yaml
- generic [ref=e1]:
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
            - generic [ref=e212]: P3_PAUSE_PREVIEW：仅在本地隔离设备 node:cd4dc00c-2e2d-4d4b-b7fc-9206d034ffe1 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及批准，最后仅报告退出证据，不宣称现场性能或设备质量。
            - generic [ref=e213]:
              - generic [ref=e214]: 07:09
              - button "Copy" [ref=e215] [cursor=pointer]:
                - img [ref=e216]
          - paragraph [ref=e223]: 已登记；动作范围与逐次批准由本人另行确认。
          - paragraph [ref=e229]: 等待用户决定：请本人在动作卡明确目标资产及 bench.cpu 范围；自由文字答复不构成设备动作批准。
        - generic [ref=e233]:
          - region "任务清单" [ref=e236]:
            - button "任务 1 待确认" [expanded] [ref=e237] [cursor=pointer]:
              - img [ref=e238]
              - strong [ref=e240]: 任务
              - generic [ref=e241]: 1 待确认
              - img [ref=e243]
            - generic [ref=e245]:
              - list [ref=e246]:
                - listitem [ref=e247]:
                  - generic "待确认" [ref=e248]
                  - generic [ref=e249]:
                    - generic "PAUSE_PREVIEW" [ref=e250]
                    - generic [ref=e251]: "#38066dc5-983e-46e0-ba4d-f5fbd266c8b7"
                  - generic [ref=e252]:
                    - button "补充" [ref=e253] [cursor=pointer]
                    - button "定位" [disabled] [ref=e254]
                    - button "查看详情" [ref=e255] [cursor=pointer]: 查看详情 ›
              - button "在会话中查看" [ref=e258] [cursor=pointer]:
                - img [ref=e260]
                - generic [ref=e264]: 在会话中查看
          - generic [ref=e267]:
            - generic [ref=e269]:
              - textbox "Message or run a task, / commands, @ files or sessions" [ref=e270]
              - generic: Message or run a task, / commands, @ files or sessions
            - generic [ref=e271]:
              - button "Add files or run commands" [ref=e273] [cursor=pointer]:
                - img [ref=e274]
              - generic [ref=e276]:
                - button "路由策略：智能路由" [ref=e281] [cursor=pointer]:
                  - img [ref=e283]
                  - img [ref=e286]
                - button "Send message" [disabled] [ref=e288]:
                  - img [ref=e289]
    - generic [ref=e295]:
      - tablist [ref=e297]:
        - tab "事项详情 Close" [selected] [ref=e298] [cursor=pointer]:
          - generic "事项详情 · 38066dc5-983e-46e0-ba4d-f5fbd266c8b7" [ref=e302]: 事项详情
          - button "Close" [ref=e303]:
            - img [ref=e304]
        - button "New tab" [ref=e306] [cursor=pointer]:
          - img [ref=e307]
        - button "Split" [ref=e310] [cursor=pointer]:
          - img [ref=e311]
        - generic [ref=e313]:
          - button "Fullscreen" [ref=e314] [cursor=pointer]:
            - img [ref=e315]
          - button "Collapse right sidebar" [ref=e317] [cursor=pointer]:
            - img [ref=e318]
      - region "事项详情" [ref=e323]:
        - generic [ref=e324]:
          - heading "PAUSE_PREVIEW" [level=2] [ref=e325]
          - generic [ref=e326]: "#38066dc5-983e-46e0-ba4d-f5fbd266c8b7"
        - tablist "事项详情" [ref=e327]:
          - tab "概览" [selected] [ref=e328] [cursor=pointer]
          - tab "作业对账" [ref=e329] [cursor=pointer]
          - tab "双覆盖与证据" [ref=e330] [cursor=pointer]
          - tab "回执与资产" [ref=e331] [cursor=pointer]
        - tabpanel "概览" [ref=e332]:
          - generic [ref=e333]:
            - generic [ref=e334]:
              - heading "事项摘要与当前阶段" [level=3] [ref=e335]
              - generic [ref=e336]: 待确认
            - generic [ref=e337]:
              - generic [ref=e338]:
                - term [ref=e339]: 事项编号
                - definition [ref=e340]:
                  - code [ref=e341]: 38066dc5-983e-46e0-ba4d-f5fbd266c8b7
              - generic [ref=e342]:
                - term [ref=e343]: 控制版本
                - definition [ref=e344]: 第 1 版
            - generic [ref=e345]:
              - button "暂停新工作" [ref=e346] [cursor=pointer]
              - button "在对话中引用续办" [ref=e347] [cursor=pointer]
              - button "定位原消息" [ref=e348] [cursor=pointer]
          - region "任务执行" [ref=e349]:
            - paragraph [ref=e350]:
              - generic [ref=e351]: 等待条件
              - text: · 等待中的条件尚未全部满足
            - form "请本人在动作卡明确目标资产及 bench.cpu 范围；自由文字答复不构成设备动作批准。" [ref=e353]:
              - heading "请本人在动作卡明确目标资产及 bench.cpu 范围；自由文字答复不构成设备动作批准。" [level=3] [ref=e355]
              - paragraph [ref=e356]:
                - text: 补充信息
                - textbox "补充信息" [ref=e357]
              - button "提交答复" [ref=e359] [cursor=pointer]
            - region "任务动作" [ref=e360]:
              - generic [ref=e362]:
                - heading "工作范围" [level=3] [ref=e364]
                - paragraph [ref=e365]: 尚未确认设备动作范围。
                - button "确认工作范围" [ref=e367] [cursor=pointer]
  - dialog "确认工作范围" [ref=e371]:
    - generic [ref=e372]:
      - generic [ref=e373]:
        - heading "确认工作范围" [level=2] [ref=e374]
        - button "关闭" [ref=e375] [cursor=pointer]:
          - img [ref=e376]
      - form "确认工作范围" [ref=e379]:
        - paragraph [ref=e380]: 这次确认会将所选范围写入任务合同。每个设备动作仍需单独预演与批准。
        - paragraph [ref=e381]:
          - button "委托原文：选择本人委托" [expanded] [ref=e383] [cursor=pointer]:
            - generic [ref=e384]: 选择本人委托
            - img [ref=e386]
        - group "目标对象" [ref=e388]:
          - generic [ref=e389]: 目标对象
          - paragraph [ref=e390]:
            - generic [ref=e391] [cursor=pointer]:
              - checkbox "p3-isolated-node" [ref=e393]
              - generic [ref=e394]: p3-isolated-node
        - group "允许的动作" [ref=e395]:
          - generic [ref=e396]: 允许的动作
          - paragraph [ref=e397]:
            - generic [ref=e398] [cursor=pointer]:
              - checkbox "bench.cpu" [ref=e400]
              - generic [ref=e401]: bench.cpu
        - contentinfo [ref=e402]:
          - button "取消" [ref=e403] [cursor=pointer]
          - button "确认工作范围" [ref=e404] [cursor=pointer]
  - menu [ref=e405]:
    - menuitem "选择本人委托" [active] [ref=e407] [cursor=pointer]:
      - generic "选择本人委托" [ref=e409]
      - img [ref=e410]
    - menuitem "P3_PAUSE_PREVIEW：仅在本地隔离设备 node:cd4dc00c-2e2d-4d4b-b7fc-9206d034ffe1 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及" [ref=e413] [cursor=pointer]:
      - generic "P3_PAUSE_PREVIEW：仅在本地隔离设备 node:cd4dc00c-2e2d-4d4b-b7fc-9206d034ffe1 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及" [ref=e415]
    - menuitem "P3_PAUSE_PREVIEW：仅在本地隔离设备 node:cd4dc00c-2e2d-4d4b-b7fc-9206d034ffe1 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及" [ref=e417] [cursor=pointer]:
      - generic "P3_PAUSE_PREVIEW：仅在本地隔离设备 node:cd4dc00c-2e2d-4d4b-b7fc-9206d034ffe1 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及" [ref=e419]
```

# Test source

```ts
  301 |      expect((await taskState(taskId)).workMandates.find(item=>item.scope.actionKinds.includes('bench.cpu'))!.revoked).toBe(true)
  302 |     }
  303 |     // Fresh CAS isolates preview/authority invalidation from a stale Task CAS.
  304 |     const stale=await envelope('cluskit.ui/decideAction',{...await ownerCas(taskId,'stale-preview-'+name),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:1})
  305 |     expect(stale.result?.ok).toBe(false)
  306 |     expect(JSON.stringify(stale)).toMatch(name==='PAUSE_PREVIEW'?/action_preview_stale|action_task_paused/u:/work_mandate_revoked/u)
  307 |     expect((await taskState(taskId)).operations).toEqual([])
  308 |     expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_decisions WHERE review_id=?').get(preview.reviewId)!.n))).toBe(0)
  309 |     expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_confirmations WHERE review_id=?').get(preview.reviewId)!.n))).toBe(0)
  310 |     expect(await jsonLines(effectsPath)).toEqual([])
  311 |     checks.push({phase,taskId,preview,stale,state:await taskState(taskId)})
  312 |     const current=(await taskState(taskId)).tasks[0]!
  313 |     await rpc('cluskit.ui/control',{sessionId,taskId,intent:'stop',expectedControlRevision:Number(current.control_revision),reason:'隔离负例已核对，停止未批准的本地计划。'})
  314 |     continue
  315 |    }
  316 |    phase='native destructive first confirmation does not dispatch'
  317 |    await screenshot('actions-native-preview.png')
  318 |    await card.getByRole('button',{name:'批准这组动作',exact:true}).click()
  319 |    await expect.poll(async()=>(await taskState(taskId)).reviews.find(item=>item.reviewId===preview.reviewId)?.confirmationPhase).toBe(1)
  320 |    expect((await taskState(taskId)).operations).toEqual([]);expect(await jsonLines(effectsPath)).toEqual([])
  321 |    const finalCard=card
  322 |    await expect(finalCard.getByRole('button',{name:'最终确认启动',exact:true})).toBeVisible()
  323 |    let lost:Json|undefined,committed:Json|undefined
  324 |    const drop='**/api/cluskit.ui/actCard'
  325 |    await page.route(drop,async route=>{
  326 |     const body=route.request().postDataJSON() as Json
  327 |     if(body.payload?.args?.request?.verb!=='confirm_action_final'||lost){await route.continue();return}
  328 |     lost=body;const response=await route.fetch();committed=await response.json()
  329 |     await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture lost committed approval receipt'})})
  330 |    })
  331 |    await finalCard.getByRole('button',{name:'最终确认启动',exact:true}).click()
  332 |    await expect.poll(()=>Boolean(lost)).toBe(true)
  333 |    await expect.poll(()=>committed?.result?.ok).toBe(true)
  334 |    await page.unroute(drop)
  335 |    expect(committed?.result?.ok).toBe(true)
  336 |    await expect(page.getByRole('button',{name:'最终确认启动',exact:true})).toHaveCount(0)
  337 |    await expect.poll(async()=>(await taskState(taskId)).operations.length,{timeout:20000}).toBe(1)
  338 |    const op=(await taskState(taskId)).operations[0]!
  339 |    expect(op.frozen.binding.capabilities.lookup.verified).toBe(false)
  340 |    expect(op.frozen.binding.verification).toBe('manual')
  341 |    const sameCard=await rpc<Json>('cluskit.ui/actCard',lost!.payload.args.request)
  342 |    expect(sameCard.status).toBe('settled')
  343 |    const differentKey=await rpc<Json>('cluskit.ui/decideAction',{...await ownerCas(taskId,'same-occurrence-new-owner-rpc-key'),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:2})
  344 |    expect(differentKey.duplicate).toBe(true);expect(differentKey.actionMandateId).toBe(op.frozen.actionMandateId)
  345 |    expect(op.frozen.stepExecutionId).toBe(preview.stepExecutionId)
  346 |    phase='independent original-key Lookup, actual local child exit and successor report'
  347 |    await expect.poll(async()=>(await taskState(taskId)).operations[0]?.evidenceRefs.length,{timeout:25000}).toBeGreaterThan(0)
  348 |    await expect(page.getByTestId('cluskit-runtime-task').getByText(report,{exact:true})).toBeVisible({timeout:25000})
  349 |    actions=page.getByTestId('cluskit-action-task');await expect(actions.getByText('已查证退出',{exact:true})).toBeVisible({timeout:12000})
  350 |    const settled=await taskState(taskId),original=settled.operations[0]!,effects=await jsonLines(effectsPath),wire=await jsonLines(wirePath)
  351 |    expect(settled.operations).toHaveLength(1);expect(effects).toEqual([{kind:'benchmark_start',id:original.remoteJobId,key:original.requestKey,nodes:'192.0.2.25',benchmark:'cpu'}])
  352 |    const starts=wire.filter(item=>item.direction==='request'&&item.name==='clus_call_action')
  353 |    expect(starts).toHaveLength(1);expect(starts[0]!.args).toEqual({tool:'bench_run',arguments:original.frozen.args})
  354 |    expect((original.frozen.args as Json).idempotency_key).toBe(original.requestKey)
  355 |    expect(original.providerId).toBe('mcp:'+connection.connectionId);expect(original.frozen.binding.connectionId).toBe(connection.connectionId)
  356 |    const lookups=wire.filter(item=>item.direction==='request'&&item.name==='task_status'&&item.args.tool==='bench_run')
  357 |    expect(lookups.length).toBeGreaterThan(0)
  358 |    expect(lookups.every(item=>item.args.idempotency_key===original.requestKey&&item.args.task_id===undefined)).toBe(true)
  359 |    const exit=wire.find(item=>item.direction==='provider_exit'&&item.jobId===original.remoteJobId)
  360 |    expect(exit?.exitGeneration).toMatch(/^[0-9a-f]{32}$/u)
  361 |    expect(settled.reservations).toHaveLength(1);expect(settled.reservations[0]!.released).toBe(false)
  362 |    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_hold_usages WHERE operation_id=?').get(original.operationId)!.n))).toBe(1)
  363 |    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_hold_usage_settlements WHERE operation_id=?').get(original.operationId)!.n))).toBe(1)
  364 |    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))).toBe(1)
  365 |    const runView=await rpc<RuntimeTaskView>('cluskit.ui/runtimeTask',{sessionId,taskId}),ready=runView.reports.find(item=>item.summary===report)!
  366 |    const premature=await envelope('cluskit.ui/acceptRuntimeReport',{sessionId,taskId,reportId:ready.reportId,expectedRevision:runView.task.revision,expectedControlRevision:runView.task.controlRevision,requestKey:'must-not-accept-before-release'})
  367 |    expect(premature.result?.ok).toBe(false);expect(JSON.stringify(premature)).toMatch(/runtime_action_reservation_unsettled/u)
  368 |    await screenshot('actions-exit-with-resource-retained.png')
  369 |    checks.push({phase,taskId,preview,lost,committed,sameCard,differentKey,settled,premature})
  370 |    phase='explicit evidence-based owner release and native report acceptance'
  371 |    await actions.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  372 |    const release=page.getByRole('dialog',{name:'释放已验证资源',exact:true})
  373 |    await release.getByRole('button',{name:'释放已验证资源',exact:true}).click();await expect(release).toHaveCount(0)
  374 |    await expect.poll(async()=>(await taskState(taskId)).reservations[0]?.released).toBe(true)
  375 |    const releaseEvidence=audit(db=>JSON.parse(String(db.prepare('SELECT body_json FROM action_reservation_releases WHERE reservation_id=?').get(settled.reservations[0]!.reservationId)!.body_json)))
  376 |    expect(releaseEvidence.evidenceRefs).toEqual([...original.evidenceRefs].sort())
  377 |    await page.getByTestId('cluskit-runtime-task').getByRole('button',{name:'验收这份报告',exact:true}).click()
  378 |    await expect.poll(async()=>(await taskState(taskId)).tasks[0]!.status).toBe('completed')
  379 |    const beforeReload=calls.length
  380 |    await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click();actions=await openTask(taskId)
  381 |    await expect(actions.getByText('已释放',{exact:true})).toBeVisible()
  382 |    await expect(page.getByTestId('cluskit-runtime-task').getByText('已验收',{exact:true})).toBeVisible()
  383 |    expect(calls).toHaveLength(beforeReload)
  384 |    expect((await taskState(taskId)).operations[0]!.operationId).toBe(original.operationId)
  385 |    expect(await jsonLines(effectsPath)).toHaveLength(1)
  386 |    await screenshot('actions-restored-released-and-accepted.png')
  387 |   }
  388 |   expect(taskIds.size).toBe(3);expect(faults).toEqual([]);expect(pageErrors).toEqual([])
  389 |   expect(calls.filter(call=>call.role==='router')).toHaveLength(3)
  390 |   for(const name of cases)expect(calls.filter(call=>call.role==='worker'&&call.task===name)).toHaveLength(name==='POSITIVE_EXECUTION'?6:4)
  391 |   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_operation_links').get()!.n))).toBe(1)
  392 |   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))).toBe(0)
  393 |   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_reservation_releases').get()!.n))).toBe(1)
  394 |   checks.push({phase:'final authoritative audit',taskIds:Object.fromEntries(taskIds),previews:Object.fromEntries(previews),
  395 |    audit:audit(db=>Object.fromEntries(['tasks','task_runs','action_review_decisions','action_operation_links','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','ops_operations','ops_waits','ops_effect_receipts'].map(table=>[table,db.prepare('SELECT * FROM '+table).all()])))})
  396 |  }catch(error){
  397 |   await mkdir(info.outputDir,{recursive:true})
  398 |   await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{})
  399 |   await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
  400 |   try{checks.push({phase:'failure audit',audit:audit(db=>Object.fromEntries(['tasks','task_runs','action_proposals','action_review_decisions','action_review_confirmations','action_operation_links','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','ops_operations','ops_waits','ops_effect_receipts'].map(table=>[table,db.prepare('SELECT * FROM '+table).all()])))})}catch{/* Preserve the failure if schema initialization itself failed. */}
> 401 |   throw Error('P3 native actions at '+phase+': '+(host?.logs().slice(-7000)??''),{cause:error})
      |         ^ Error: P3 native actions at native delegation, explicit owner scope and Worker proposal: PAUSE_PREVIEW: dsh: warning: 1 entry did not activate
  402 |  }
  403 |  finally{
  404 |   try{
  405 |    await evidence('model-wire-evidence.json',{fixture:'explicit loopback protocol peer; no external model',phase,counts:Object.fromEntries(['router','worker','title'].map(role=>[role,calls.filter(call=>call.role===role).length])),perTask:Object.fromEntries(cases.map(name=>[name,{calls:calls.filter(call=>call.task===name).length,runs:[...new Set(calls.filter(call=>call.task===name).map(call=>call.runId))],tools:calls.filter(call=>call.task===name).map(call=>call.tool)}])),calls:calls.map(({body,...rest})=>({...rest,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),request:JSON.parse(body)})),faults,pageErrors})
  406 |    await evidence('mcp-wire-evidence.json',{fixture:'isolated local stdio and bounded local child; not site hardware',phase,wire:await jsonLines(wirePath),effects:await jsonLines(effectsPath)})
  407 |    await evidence('native-layout-evidence.json',{phase,layouts})
  408 |    await Promise.allSettled([...pendingRpcEvidence])
  409 |    await evidence('public-rpc-and-audit-evidence.json',{phase,checks,rpcWire})
  410 |   }finally{await host?.close();await new Promise<void>(resolve=>{peer.close(()=>resolve());peer.closeAllConnections()});await profile.close()}
  411 |  }
  412 | })
  413 | 
```