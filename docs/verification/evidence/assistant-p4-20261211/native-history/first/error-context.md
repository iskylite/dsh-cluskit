# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: assistant-benchmark-domain.spec.ts >> native benchmark protocol 2 keeps domain provenance, separates exit from quality and never repeats an approved step
- Location: tests/e2e/assistant-benchmark-domain.spec.ts:104:1

# Error details

```
Error: P4 benchmark domain at explicit native typed command freezes a real domain draft without Start: dsh: warning: 1 entry did not activate
mcp-account (@deepseek-ai/dsh-mcp-account): pending (waiting for service: mcpManager)
dsh web: http://127.0.0.1:55135/?token=<redacted>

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
          - generic [ref=e161]:
            - navigation "Session hierarchy" [ref=e162]:
              - generic [ref=e164]: assistant
            - generic "Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed." [ref=e168]:
              - img [ref=e169]
              - text: Standard mode
          - generic [ref=e171]:
            - button "Session panel" [ref=e174] [cursor=pointer]:
              - img [ref=e177]
              - generic [ref=e179]: Session panel
            - button "More actions" [ref=e181] [cursor=pointer]:
              - img [ref=e183]
          - button "Open right sidebar" [ref=e187] [cursor=pointer]:
            - img [ref=e188]
        - generic [ref=e190]:
          - tablist [ref=e191]:
            - tab "Chat" [selected] [ref=e192] [cursor=pointer]:
              - generic [ref=e193]: Chat
            - tab "Trajectory" [ref=e194] [cursor=pointer]:
              - generic [ref=e195]: Trajectory
          - button "More conversation views" [ref=e197] [cursor=pointer]:
            - img [ref=e198]
    - generic [ref=e205]:
      - generic [ref=e214]:
        - generic [ref=e216]:
          - status [ref=e217]: Completed
          - button "Completed in 1s" [disabled] [ref=e218]:
            - generic [ref=e219]: Completed in 1s
        - paragraph [ref=e225]: 核对资源、测项和预演摘要后再应用。
        - generic [ref=e228]:
          - region "基准测试预演" [ref=e231]:
            - generic [ref=e232]:
              - generic [ref=e233]:
                - heading "基准测试预演" [level=3] [ref=e234]
                - generic [ref=e235]: 可操作
              - paragraph [ref=e236]: 核对资源、测项和预演摘要后再应用。
              - generic [ref=e237]:
                - generic [ref=e238]:
                  - term [ref=e239]: 已发布方案
                  - definition [ref=e240]: p4-quality-negative · v1
                - generic [ref=e241]:
                  - term [ref=e242]: 目标范围节点
                  - definition [ref=e243]: "1"
                - generic [ref=e244]:
                  - term [ref=e245]: 测项数量
                  - definition [ref=e246]: "1"
                - generic [ref=e247]:
                  - term [ref=e248]: 必测验收项
                  - definition [ref=e249]: "1"
              - list [ref=e250]:
                - listitem [ref=e251]:
                  - generic [ref=e252]:
                    - strong [ref=e253]: 1. hpl
                    - generic [ref=e254]: 必测
                    - generic [ref=e255]:
                      - generic [ref=e256]:
                        - term [ref=e257]: 目标
                        - definition [ref=e258]: p4-isolated-node
                      - generic [ref=e259]:
                        - term [ref=e260]: 风险
                        - definition [ref=e261]: 破坏性动作，须两次确认
                      - generic [ref=e262]:
                        - term [ref=e263]: 预期变化
                        - definition [ref=e264]: 采集该测项的真实测量结果。
                      - generic [ref=e265]:
                        - term [ref=e266]: 验证限制
                        - definition [ref=e267]: 须按原始测量证据核验，作业退出不等于质量通过。
                    - button "参数与审计" [ref=e270] [cursor=pointer]:
                      - img [ref=e272]
                      - generic [ref=e276]: 参数与审计
              - paragraph [ref=e277]: 授权后才会生成本次完整预演，尚未发送设备请求。
              - generic [ref=e278]:
                - button "查看详情" [ref=e279] [cursor=pointer]
                - button "授权并预演本次基准" [ref=e280] [cursor=pointer]
                - button "调整测试方案" [ref=e281] [cursor=pointer]
                - button "关闭卡片" [ref=e282] [cursor=pointer]
              - status [ref=e283]: 请求未获批准。请核对当前状态和授权。
          - generic [ref=e284]:
            - button "Copy" [ref=e285] [cursor=pointer]:
              - img [ref=e286]
            - generic [ref=e289]:
              - button "Good response" [ref=e290] [cursor=pointer]:
                - img [ref=e291]
              - button "Bad response" [ref=e293] [cursor=pointer]:
                - img [ref=e294]
            - button "Branch into a new conversation" [ref=e296] [cursor=pointer]:
              - img [ref=e297]
            - generic [ref=e300]: 09:29
      - generic [ref=e304]:
        - region "任务清单" [ref=e307]:
          - button "任务 1 待确认" [ref=e308] [cursor=pointer]:
            - img [ref=e309]
            - strong [ref=e311]: 任务
            - generic [ref=e312]: 1 待确认
            - img [ref=e314]
          - generic [ref=e316]:
            - button "在会话中查看" [expanded] [ref=e318] [cursor=pointer]:
              - img [ref=e320]
              - generic [ref=e324]: 在会话中查看
            - generic [ref=e325]:
              - button "新建基准任务" [ref=e326] [cursor=pointer]
              - button "审核当前基准执行端" [ref=e327] [cursor=pointer]
            - button "关联事项：发现与连接" [ref=e329] [cursor=pointer]:
              - generic [ref=e330]: 发现与连接
              - img [ref=e332]
            - button "MCP 工具审查 · P4 隔离库存协议替身" [ref=e334] [cursor=pointer]
        - generic [ref=e336]:
          - generic [ref=e337]:
            - generic [ref=e339]:
              - textbox "Message or run a task, / commands, @ files or sessions" [ref=e340]
              - generic: Message or run a task, / commands, @ files or sessions
            - generic [ref=e341]:
              - button "Add files or run commands" [ref=e343] [cursor=pointer]:
                - img [ref=e344]
              - generic [ref=e346]:
                - button "路由策略：智能路由" [ref=e351] [cursor=pointer]:
                  - img [ref=e353]
                  - generic [ref=e355]: 智能路由
                  - img [ref=e357]
                - button "Send message" [disabled] [ref=e359]:
                  - img [ref=e360]
          - button "1 turns 1 steps" [ref=e366] [cursor=pointer]:
            - img [ref=e367]
            - generic [ref=e369]: 1 turns 1 steps
```

# Test source

```ts
  253 |    const domainStep=run.steps[0].step_id as string
  254 |    expect(audit(db=>db.prepare('SELECT o.kind,o.operation_id,s.operation_id domain_operation FROM ops_operations o JOIN benchmark_steps s ON s.step_id=o.step_id WHERE s.step_id=?').all(domainStep))).toEqual([{kind:'action',operation_id:operation.operationId,domain_operation:operation.operationId}])
  255 |    expect(audit(db=>db.prepare('SELECT step_execution_id FROM benchmark_action_steps WHERE step_id=?').all(domainStep))).toEqual([{step_execution_id:operation.frozen.stepExecutionId}])
  256 |    checks.push({phase,saved,commands,run,preview,view,lost,approval,replay,repeat,operation})
  257 |    phase='original-key exit is independently observed, then original HPL bytes are parsed'
  258 |    await expect.poll(async()=>(await stateFor(saved.taskId)).operations[0]?.evidenceRefs.length,{timeout:25000}).toBeGreaterThan(0)
  259 |    let coverage:Json=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})
  260 |    await expect.poll(async()=>{coverage=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId});return typeof coverage.required.cells[0]?.historical_observation?.originalSha256==='string'},{timeout:25000}).toBe(true)
  261 |    expect(coverage.required.total).toBe(1);expect(coverage.planned.total).toBe(1)
  262 |    expect(coverage.required.cells[0].historical_observation.metrics.Rmax).toMatchObject({unit:'TFLOPS',value:0.005961})
  263 |    const observation=coverage.required.cells[0].historical_observation as Json,original=await rpc('cluskit.bench/readOriginal',{resultId:observation.resultId})
  264 |    expect(original.operationId).toBe(operation.operationId)
  265 |    expect(original.sha256).toBe(observation.originalSha256)
  266 |    expect(createHash('sha256').update(original.text).digest('hex')).toBe(original.sha256)
  267 |    expect(Buffer.byteLength(original.text)).toBe(original.size);expect(original.text).toContain('5.961e+00');expect(original.text).toContain('PASSED')
  268 |    originals.push({taskId:saved.taskId,original})
  269 |    const settled=await stateFor(saved.taskId),finalOperation=settled.operations[0] as Json,reservation=settled.reservations[0] as Json
  270 |    expect(finalOperation.state).toBe('completed');expect(finalOperation.remoteJobId).toBe(original.remoteJobId)
  271 |    expect(finalOperation.frozen.domain).toMatchObject({kind:'benchmark',runId:run.run.run_id,stepId:domainStep})
  272 |    expect(reservation.released).toBe(false)
  273 |    expect(audit(db=>db.prepare('SELECT * FROM action_hold_usage_settlements WHERE operation_id=?').all(operation.operationId))).toHaveLength(1)
  274 |    const calls=await jsonLines(join(witness.tasks,'bench-calls.jsonl')),starts=calls.filter(call=>call.name==='bench_run')
  275 |    expect(starts).toHaveLength(index+1)
  276 |    const start=starts.find(call=>call.args.idempotency_key===finalOperation.requestKey)
  277 |    expect(start).toBeTruthy();expect(start!.args).toMatchObject({nodes:'192.0.2.25',benchmark:'hpl',sync:false})
  278 |    const lookups=calls.filter(call=>call.name==='task_status'&&call.args.idempotency_key===finalOperation.requestKey)
  279 |    expect(lookups.length).toBeGreaterThan(0);expect(lookups.every(call=>call.args.tool==='bench_run'&&call.args.task_id===undefined)).toBe(true)
  280 |    let actions=await openTask(saved.taskId,scenario.name)
  281 |    const resources=actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})})
  282 |    await resources.scrollIntoViewIfNeeded()
  283 |    if(!scenario.pass){
  284 |     phase='successful exit cannot satisfy the failed immutable quality baseline'
  285 |     expect(coverage.ready).toBe(false);expect(coverage.required.passed).toBe(0)
  286 |     expect(coverage.required.cells[0].reason).toBe('threshold_not_met')
  287 |     expect(reservation.verification).toMatchObject({available:true,ready:false,evidenceRefs:[],reason:'benchmark_quality_verification_required'})
  288 |     await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeDisabled()
  289 |     const denied=await envelope('cluskit.ui/releaseActionReservation',{...await ownerCas(saved.taskId,'p4-exit-not-quality'),reservationId:reservation.reservationId,evidenceRefs:finalOperation.evidenceRefs})
  290 |     expect(denied.result?.ok).toBe(false);expect(JSON.stringify(denied)).toContain('benchmark_quality_verification_required')
  291 |     expect((await stateFor(saved.taskId)).reservations[0].released).toBe(false)
  292 |     await screenshot('negative-exited-but-quality-failed-resource-held.png')
  293 |     await page.getByRole('region',{name:'事项详情',exact:true}).getByRole('button',{name:'暂停新工作',exact:true}).click()
  294 |     await expect.poll(async()=>(await stateFor(saved.taskId)).tasks[0].control_intent).toBe('pause')
  295 |     await actions.getByRole('button',{name:'接任后续核对并释放',exact:true}).click()
  296 |     const handoff=page.getByRole('dialog',{name:'接任后续核对并释放',exact:true})
  297 |     await handoff.getByRole('textbox',{name:'接任原因',exact:true}).fill('本人接任隔离质量负例的后续核对责任；Rmax 未达原基线，不标为验收成功。')
  298 |     await handoff.getByRole('button',{name:'接任后续核对并释放',exact:true}).click();await expect(handoff).toHaveCount(0)
  299 |     await expect.poll(async()=>(await stateFor(saved.taskId)).reservations[0].released).toBe(true)
  300 |     expect((await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})).ready).toBe(false)
  301 |     expect(table('pod_deliveries')).toEqual([])
  302 |     const current=await stateFor(saved.taskId)
  303 |     await rpc('cluskit.ui/control',{sessionId,taskId:saved.taskId,intent:'stop',expectedControlRevision:current.tasks[0].control_revision,reason:'质量负例未通过；本人已明确接任未完成核对责任，停止该次计划。'})
  304 |     checks.push({phase,saved,coverage,original,settled,denied,after:await stateFor(saved.taskId)})
  305 |    }else{
  306 |     phase='real original coverage authorizes root release, then native POD acceptance'
  307 |     expect(coverage.ready).toBe(true);expect(coverage.required.passed).toBe(1);expect(coverage.planned.passed).toBe(1)
  308 |     expect(reservation.verification).toMatchObject({available:true,ready:true,evidenceRefs:['benchmark-coverage:'+coverage.basisDigest]})
  309 |     await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeEnabled()
  310 |     await screenshot('positive-original-quality-ready-resource-retained.png')
  311 |     const releaseResponse=responseFor('cluskit.ui/releaseActionReservation')
  312 |     await resources.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  313 |     const release=page.getByRole('dialog',{name:'释放已验证资源',exact:true})
  314 |     await release.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  315 |     const releaseWire=await releaseResponse,releaseEnvelope=await releaseWire.json()
  316 |     expect(releaseEnvelope.result.ok).toBe(true);expect(releaseWire.request().postDataJSON().payload.args.request.evidenceRefs).toEqual(['benchmark-coverage:'+coverage.basisDigest])
  317 |     await expect(release).toHaveCount(0);await expect.poll(async()=>(await stateFor(saved.taskId)).reservations[0].released).toBe(true)
  318 |     expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([])
  319 |     const delivery=await rpc('cluskit.ui/offerCard',{sessionId,action:'cluskit.pod.delivery_gate',taskId:saved.taskId,podRef:assets.podRef})
  320 |     const deliveryCard=page.locator('[data-action-card='+JSON.stringify(delivery.cardId)+']')
  321 |     await expect(deliveryCard.getByRole('button',{name:'签署验收',exact:true})).toBeVisible({timeout:15000})
  322 |     await deliveryCard.getByRole('button',{name:'签署验收',exact:true}).click()
  323 |     await expect.poll(()=>audit(db=>db.prepare('SELECT stage FROM pod_deliveries WHERE task_id=?').get(saved.taskId)?.stage)).toBe('accepted')
  324 |     expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.podRef})).asset.lifecycle_state).toBe('pending_delivery')
  325 |     expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})).asset.lifecycle_state).toBe('pending_delivery')
  326 |     const finalStarts=(await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')
  327 |     expect(finalStarts).toHaveLength(2)
  328 |     await screenshot('positive-native-pod-acceptance.png')
  329 |     await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click()
  330 |     actions=await openTask(saved.taskId,scenario.name)
  331 |     await actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})}).scrollIntoViewIfNeeded()
  332 |     await expect(actions.getByText('已释放',{exact:true})).toBeVisible()
  333 |     expect((await stateFor(saved.taskId)).operations[0].operationId).toBe(finalOperation.operationId)
  334 |     expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')).toEqual(finalStarts)
  335 |     expect((await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})).ready).toBe(true)
  336 |     await screenshot('positive-reloaded-resource-and-domain-receipt.png')
  337 |     checks.push({phase,saved,coverage,original,settled,releaseRequest:releaseWire.request().postDataJSON().payload.args.request,releaseEnvelope,delivery,after:await stateFor(saved.taskId)})
  338 |    }
  339 |    completed.push({taskId:saved.taskId,stepId:domainStep,operationId:finalOperation.operationId,key:finalOperation.requestKey,passed:scenario.pass})
  340 |   }
  341 |   expect(completed).toHaveLength(2);expect(pageErrors).toEqual([])
  342 |   expect(table('tasks')).toHaveLength(2);expect(table('task_runs')).toEqual([]);expect(table('run_assignments')).toEqual([])
  343 |   expect(table('run_model_charges')).toEqual([]);expect(table('router_model_charges')).toEqual([])
  344 |   expect(table('ops_operations').map(operation=>operation.kind)).toEqual(['action','action'])
  345 |   expect(table('benchmark_action_steps')).toHaveLength(2)
  346 |   expect(table('action_operation_links')).toHaveLength(2);expect(table('action_hold_usages')).toHaveLength(2);expect(table('action_hold_usage_settlements')).toHaveLength(2)
  347 |   expect(table('action_reservations')).toHaveLength(2);expect(table('action_reservation_releases')).toHaveLength(2)
  348 |   expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([])
  349 |   checks.push({phase:'final domain counts and original bytes',completed,originals})
  350 |  }catch(error){
  351 |   await mkdir(info.outputDir,{recursive:true});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{})
  352 |   await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
> 353 |   throw Error('P4 benchmark domain at '+phase+': '+(host?.logs().slice(-7000)??''),{cause:error})
      |         ^ Error: P4 benchmark domain at explicit native typed command freezes a real domain draft without Start: dsh: warning: 1 entry did not activate
  354 |  }finally{
  355 |   try{
  356 |    await Promise.allSettled([...pending])
  357 |    await evidence('http-and-public-rpc-evidence.json',{fixture:'isolated owner API and native Chrome; no model requests',phase,rpcWire,checks,pageErrors})
  358 |    await evidence('protocol-and-original-evidence.json',{fixture:'independent local inventory protocol and direct HPL witness; not site performance',phase,inventoryWire:await jsonLines(paths.wire),inventoryEffects:await jsonLines(paths.effects),benchmarkCalls:await jsonLines(join(witness.tasks,'bench-calls.jsonl'))})
  359 |    await evidence('native-layout-evidence.json',{phase,layouts})
  360 |    if(host){try{await evidence('authoritative-audit.json',{phase,tables:Object.fromEntries(['tasks','task_runs','run_assignments','run_model_charges','router_model_charges','action_owner_commands','work_mandates','action_proposals','action_mandates','action_plans','benchmark_action_adoptions','benchmark_action_steps','benchmark_action_previews','benchmark_runs','benchmark_steps','benchmark_results','benchmark_result_sources','action_operation_links','ops_operations','ops_waits','ops_effect_receipts','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','physical_holds','pod_deliveries'].map(name=>[name,table(name)]))})}catch{/* Keep the original error if schema startup failed. */}}
  361 |   }finally{await host?.close();await p.close()}
  362 |  }
  363 | })
  364 | 
```