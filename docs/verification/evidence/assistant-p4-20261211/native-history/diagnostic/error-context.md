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
dsh web: http://127.0.0.1:56853/?token=<redacted>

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
          - button "Unpin 运维助手 from sidebar" [ref=e66] [cursor=pointer]:
            - img [ref=e67]
        - button "Plugins" [ref=e70] [cursor=pointer]:
          - img [ref=e75]
          - generic [ref=e77]: Plugins
        - generic [ref=e78]:
          - button "Automation tasks" [ref=e79] [cursor=pointer]:
            - img [ref=e84]
            - generic [ref=e86]: Automation tasks
          - button "Unpin Automation tasks from sidebar" [ref=e87] [cursor=pointer]:
            - img [ref=e88]
        - button "More" [ref=e91] [cursor=pointer]:
          - img [ref=e93]
          - generic [ref=e95]: More
      - generic [ref=e98]:
        - generic [ref=e99]:
          - generic [ref=e100]: Workspaces
          - generic [ref=e102]:
            - button "Search sessions" [ref=e103] [cursor=pointer]:
              - img [ref=e104]
            - textbox "Search session names"
          - generic [ref=e106]:
            - button "View options" [ref=e108] [cursor=pointer]:
              - img [ref=e109]
            - button "Add workspace" [ref=e111] [cursor=pointer]:
              - img [ref=e112]
        - tree "Sessions" [ref=e116]:
          - treeitem "Default workspace" [expanded] [ref=e119] [cursor=pointer]:
            - img [ref=e121]
            - generic [ref=e124]: Default workspace
    - generic [ref=e128]:
      - button "Account menu" [ref=e132] [cursor=pointer]:
        - img [ref=e133]
        - generic [ref=e135]: More
      - button "Reconnecting, reconnect now" [ref=e136] [cursor=pointer]:
        - generic [ref=e145]:
          - text: Reconnecting
          - generic [ref=e146]: ...
  - generic [ref=e151]:
    - banner [ref=e153]:
      - generic [ref=e154]:
        - generic [ref=e155]:
          - generic [ref=e156]:
            - navigation "Session hierarchy" [ref=e157]:
              - generic [ref=e159]: assistant
            - generic "Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed." [ref=e163]:
              - img [ref=e164]
              - text: Standard mode
          - generic [ref=e166]:
            - button "Session panel" [ref=e169] [cursor=pointer]:
              - img [ref=e172]
              - generic [ref=e174]: Session panel
            - button "More actions" [ref=e176] [cursor=pointer]:
              - img [ref=e178]
          - button "Open right sidebar" [ref=e182] [cursor=pointer]:
            - img [ref=e183]
        - generic [ref=e185]:
          - tablist [ref=e186]:
            - tab "Chat" [selected] [ref=e187] [cursor=pointer]:
              - generic [ref=e188]: Chat
            - tab "Trajectory" [ref=e189] [cursor=pointer]:
              - generic [ref=e190]: Trajectory
          - button "More conversation views" [ref=e192] [cursor=pointer]:
            - img [ref=e193]
    - generic [ref=e200]:
      - generic [ref=e209]:
        - generic [ref=e211]:
          - status [ref=e212]: Completed
          - button "Completed in 1s" [disabled] [ref=e213]:
            - generic [ref=e214]: Completed in 1s
        - paragraph [ref=e220]: 核对资源、测项和预演摘要后再应用。
        - generic [ref=e223]:
          - region "基准测试预演" [ref=e226]:
            - generic [ref=e227]:
              - generic [ref=e228]:
                - heading "基准测试预演" [level=3] [ref=e229]
                - generic [ref=e230]: 可操作
              - paragraph [ref=e231]: 核对资源、测项和预演摘要后再应用。
              - generic [ref=e232]:
                - generic [ref=e233]:
                  - term [ref=e234]: 已发布方案
                  - definition [ref=e235]: p4-quality-negative · v1
                - generic [ref=e236]:
                  - term [ref=e237]: 目标范围节点
                  - definition [ref=e238]: "1"
                - generic [ref=e239]:
                  - term [ref=e240]: 测项数量
                  - definition [ref=e241]: "1"
                - generic [ref=e242]:
                  - term [ref=e243]: 必测验收项
                  - definition [ref=e244]: "1"
              - list [ref=e245]:
                - listitem [ref=e246]:
                  - generic [ref=e247]:
                    - strong [ref=e248]: 1. hpl
                    - generic [ref=e249]: 必测
                    - generic [ref=e250]:
                      - generic [ref=e251]:
                        - term [ref=e252]: 目标
                        - definition [ref=e253]: p4-isolated-node
                      - generic [ref=e254]:
                        - term [ref=e255]: 风险
                        - definition [ref=e256]: 破坏性动作，须两次确认
                      - generic [ref=e257]:
                        - term [ref=e258]: 预期变化
                        - definition [ref=e259]: 采集该测项的真实测量结果。
                      - generic [ref=e260]:
                        - term [ref=e261]: 验证限制
                        - definition [ref=e262]: 须按原始测量证据核验，作业退出不等于质量通过。
                    - button "参数与审计" [ref=e265] [cursor=pointer]:
                      - img [ref=e267]
                      - generic [ref=e271]: 参数与审计
              - paragraph [ref=e272]: 授权后才会生成本次完整预演，尚未发送设备请求。
              - generic [ref=e273]:
                - button "查看详情" [ref=e274] [cursor=pointer]
                - button "授权并预演本次基准" [ref=e275] [cursor=pointer]
                - button "调整测试方案" [ref=e276] [cursor=pointer]
                - button "关闭卡片" [ref=e277] [cursor=pointer]
              - status [ref=e278]: 请求未获批准。请核对当前状态和授权。
          - generic [ref=e279]:
            - button "Copy" [ref=e280] [cursor=pointer]:
              - img [ref=e281]
            - generic [ref=e284]:
              - button "Good response" [ref=e285] [cursor=pointer]:
                - img [ref=e286]
              - button "Bad response" [ref=e288] [cursor=pointer]:
                - img [ref=e289]
            - button "Branch into a new conversation" [ref=e291] [cursor=pointer]:
              - img [ref=e292]
            - generic [ref=e295]: 09:31
      - generic [ref=e299]:
        - region "任务清单" [ref=e302]:
          - generic [ref=e303]:
            - button "在会话中查看" [expanded] [ref=e305] [cursor=pointer]:
              - img [ref=e307]
              - generic [ref=e311]: 在会话中查看
            - generic [ref=e312]:
              - button "新建基准任务" [ref=e313] [cursor=pointer]
              - button "审核当前基准执行端" [ref=e314] [cursor=pointer]
            - button "MCP 工具审查 · P4 隔离库存协议替身" [ref=e315] [cursor=pointer]
        - generic [ref=e317]:
          - generic [ref=e318]:
            - generic [ref=e320]:
              - textbox "Message or run a task, / commands, @ files or sessions" [ref=e321]
              - generic: Message or run a task, / commands, @ files or sessions
            - generic [ref=e322]:
              - button "Add files or run commands" [ref=e324] [cursor=pointer]:
                - img [ref=e325]
              - generic [ref=e327]:
                - button "路由策略：智能路由" [ref=e332] [cursor=pointer]:
                  - img [ref=e334]
                  - generic [ref=e336]: 智能路由
                  - img [ref=e338]
                - button "Send message" [disabled] [ref=e340]:
                  - img [ref=e341]
          - generic [ref=e347]:
            - img [ref=e348]
            - generic [ref=e350]: 1 turns 1 steps
```

# Test source

```ts
  266 |    const domainStep=run.steps[0].step_id as string
  267 |    expect(audit(db=>db.prepare('SELECT o.kind,o.operation_id,s.operation_id domain_operation FROM ops_operations o JOIN benchmark_steps s ON s.step_id=o.step_id WHERE s.step_id=?').all(domainStep))).toEqual([{kind:'action',operation_id:operation.operationId,domain_operation:operation.operationId}])
  268 |    expect(audit(db=>db.prepare('SELECT step_execution_id FROM benchmark_action_steps WHERE step_id=?').all(domainStep))).toEqual([{step_execution_id:operation.frozen.stepExecutionId}])
  269 |    checks.push({phase,saved,commands,run,preview,view,lost,approval,replay,repeat,operation})
  270 |    phase='original-key exit is independently observed, then original HPL bytes are parsed'
  271 |    await expect.poll(async()=>(await stateFor(saved.taskId)).operations[0]?.evidenceRefs.length,{timeout:25000}).toBeGreaterThan(0)
  272 |    let coverage:Json=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})
  273 |    await expect.poll(async()=>{coverage=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId});return typeof coverage.required.cells[0]?.historical_observation?.originalSha256==='string'},{timeout:25000}).toBe(true)
  274 |    expect(coverage.required.total).toBe(1);expect(coverage.planned.total).toBe(1)
  275 |    expect(coverage.required.cells[0].historical_observation.metrics.Rmax).toMatchObject({unit:'TFLOPS',value:0.005961})
  276 |    const observation=coverage.required.cells[0].historical_observation as Json,original=await rpc('cluskit.bench/readOriginal',{resultId:observation.resultId})
  277 |    expect(original.operationId).toBe(operation.operationId)
  278 |    expect(original.sha256).toBe(observation.originalSha256)
  279 |    expect(createHash('sha256').update(original.text).digest('hex')).toBe(original.sha256)
  280 |    expect(Buffer.byteLength(original.text)).toBe(original.size);expect(original.text).toContain('5.961e+00');expect(original.text).toContain('PASSED')
  281 |    originals.push({taskId:saved.taskId,original})
  282 |    const settled=await stateFor(saved.taskId),finalOperation=settled.operations[0] as Json,reservation=settled.reservations[0] as Json
  283 |    expect(finalOperation.state).toBe('completed');expect(finalOperation.remoteJobId).toBe(original.remoteJobId)
  284 |    expect(finalOperation.frozen.domain).toMatchObject({kind:'benchmark',runId:run.run.run_id,stepId:domainStep})
  285 |    expect(reservation.released).toBe(false)
  286 |    expect(audit(db=>db.prepare('SELECT * FROM action_hold_usage_settlements WHERE operation_id=?').all(operation.operationId))).toHaveLength(1)
  287 |    const calls=await jsonLines(join(witness.tasks,'bench-calls.jsonl')),starts=calls.filter(call=>call.name==='bench_run')
  288 |    expect(starts).toHaveLength(index+1)
  289 |    const start=starts.find(call=>call.args.idempotency_key===finalOperation.requestKey)
  290 |    expect(start).toBeTruthy();expect(start!.args).toMatchObject({nodes:'192.0.2.25',benchmark:'hpl',sync:false})
  291 |    const lookups=calls.filter(call=>call.name==='task_status'&&call.args.idempotency_key===finalOperation.requestKey)
  292 |    expect(lookups.length).toBeGreaterThan(0);expect(lookups.every(call=>call.args.tool==='bench_run'&&call.args.task_id===undefined)).toBe(true)
  293 |    let actions=await openTask(saved.taskId,scenario.name)
  294 |    const resources=actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})})
  295 |    await resources.scrollIntoViewIfNeeded()
  296 |    if(!scenario.pass){
  297 |     phase='successful exit cannot satisfy the failed immutable quality baseline'
  298 |     expect(coverage.ready).toBe(false);expect(coverage.required.passed).toBe(0)
  299 |     expect(coverage.required.cells[0].reason).toBe('threshold_not_met')
  300 |     expect(reservation.verification).toMatchObject({available:true,ready:false,evidenceRefs:[],reason:'benchmark_quality_verification_required'})
  301 |     await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeDisabled()
  302 |     const denied=await envelope('cluskit.ui/releaseActionReservation',{...await ownerCas(saved.taskId,'p4-exit-not-quality'),reservationId:reservation.reservationId,evidenceRefs:finalOperation.evidenceRefs})
  303 |     expect(denied.result?.ok).toBe(false);expect(JSON.stringify(denied)).toContain('benchmark_quality_verification_required')
  304 |     expect((await stateFor(saved.taskId)).reservations[0].released).toBe(false)
  305 |     await screenshot('negative-exited-but-quality-failed-resource-held.png')
  306 |     await page.getByRole('region',{name:'事项详情',exact:true}).getByRole('button',{name:'暂停新工作',exact:true}).click()
  307 |     await expect.poll(async()=>(await stateFor(saved.taskId)).tasks[0].control_intent).toBe('pause')
  308 |     await actions.getByRole('button',{name:'接任后续核对并释放',exact:true}).click()
  309 |     const handoff=page.getByRole('dialog',{name:'接任后续核对并释放',exact:true})
  310 |     await handoff.getByRole('textbox',{name:'接任原因',exact:true}).fill('本人接任隔离质量负例的后续核对责任；Rmax 未达原基线，不标为验收成功。')
  311 |     await handoff.getByRole('button',{name:'接任后续核对并释放',exact:true}).click();await expect(handoff).toHaveCount(0)
  312 |     await expect.poll(async()=>(await stateFor(saved.taskId)).reservations[0].released).toBe(true)
  313 |     expect((await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})).ready).toBe(false)
  314 |     expect(table('pod_deliveries')).toEqual([])
  315 |     const current=await stateFor(saved.taskId)
  316 |     await rpc('cluskit.ui/control',{sessionId,taskId:saved.taskId,intent:'stop',expectedControlRevision:current.tasks[0].control_revision,reason:'质量负例未通过；本人已明确接任未完成核对责任，停止该次计划。'})
  317 |     checks.push({phase,saved,coverage,original,settled,denied,after:await stateFor(saved.taskId)})
  318 |    }else{
  319 |     phase='real original coverage authorizes root release, then native POD acceptance'
  320 |     expect(coverage.ready).toBe(true);expect(coverage.required.passed).toBe(1);expect(coverage.planned.passed).toBe(1)
  321 |     expect(reservation.verification).toMatchObject({available:true,ready:true,evidenceRefs:['benchmark-coverage:'+coverage.basisDigest]})
  322 |     await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeEnabled()
  323 |     await screenshot('positive-original-quality-ready-resource-retained.png')
  324 |     const releaseResponse=responseFor('cluskit.ui/releaseActionReservation')
  325 |     await resources.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  326 |     const release=page.getByRole('dialog',{name:'释放已验证资源',exact:true})
  327 |     await release.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  328 |     const releaseWire=await releaseResponse,releaseEnvelope=await releaseWire.json()
  329 |     expect(releaseEnvelope.result.ok).toBe(true);expect(releaseWire.request().postDataJSON().payload.args.request.evidenceRefs).toEqual(['benchmark-coverage:'+coverage.basisDigest])
  330 |     await expect(release).toHaveCount(0);await expect.poll(async()=>(await stateFor(saved.taskId)).reservations[0].released).toBe(true)
  331 |     expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([])
  332 |     const delivery=await rpc('cluskit.ui/offerCard',{sessionId,action:'cluskit.pod.delivery_gate',taskId:saved.taskId,podRef:assets.podRef})
  333 |     const deliveryCard=page.locator('[data-action-card='+JSON.stringify(delivery.cardId)+']')
  334 |     await expect(deliveryCard.getByRole('button',{name:'签署验收',exact:true})).toBeVisible({timeout:15000})
  335 |     await deliveryCard.getByRole('button',{name:'签署验收',exact:true}).click()
  336 |     await expect.poll(()=>audit(db=>db.prepare('SELECT stage FROM pod_deliveries WHERE task_id=?').get(saved.taskId)?.stage)).toBe('accepted')
  337 |     expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.podRef})).asset.lifecycle_state).toBe('pending_delivery')
  338 |     expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})).asset.lifecycle_state).toBe('pending_delivery')
  339 |     const finalStarts=(await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')
  340 |     expect(finalStarts).toHaveLength(2)
  341 |     await screenshot('positive-native-pod-acceptance.png')
  342 |     await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click()
  343 |     actions=await openTask(saved.taskId,scenario.name)
  344 |     await actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})}).scrollIntoViewIfNeeded()
  345 |     await expect(actions.getByText('已释放',{exact:true})).toBeVisible()
  346 |     expect((await stateFor(saved.taskId)).operations[0].operationId).toBe(finalOperation.operationId)
  347 |     expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')).toEqual(finalStarts)
  348 |     expect((await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})).ready).toBe(true)
  349 |     await screenshot('positive-reloaded-resource-and-domain-receipt.png')
  350 |     checks.push({phase,saved,coverage,original,settled,releaseRequest:releaseWire.request().postDataJSON().payload.args.request,releaseEnvelope,delivery,after:await stateFor(saved.taskId)})
  351 |    }
  352 |    completed.push({taskId:saved.taskId,stepId:domainStep,operationId:finalOperation.operationId,key:finalOperation.requestKey,passed:scenario.pass})
  353 |   }
  354 |   expect(completed).toHaveLength(2);expect(pageErrors).toEqual([])
  355 |   expect(table('tasks')).toHaveLength(2);expect(table('task_runs')).toEqual([]);expect(table('run_assignments')).toEqual([])
  356 |   expect(table('run_model_charges')).toEqual([]);expect(table('router_model_charges')).toEqual([])
  357 |   expect(table('ops_operations').map(operation=>operation.kind)).toEqual(['action','action'])
  358 |   expect(table('benchmark_action_steps')).toHaveLength(2)
  359 |   expect(table('action_operation_links')).toHaveLength(2);expect(table('action_hold_usages')).toHaveLength(2);expect(table('action_hold_usage_settlements')).toHaveLength(2)
  360 |   expect(table('action_reservations')).toHaveLength(2);expect(table('action_reservation_releases')).toHaveLength(2)
  361 |   expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([])
  362 |   checks.push({phase:'final domain counts and original bytes',completed,originals})
  363 |  }catch(error){
  364 |   await mkdir(info.outputDir,{recursive:true});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{})
  365 |   await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
> 366 |   throw Error('P4 benchmark domain at '+phase+': '+(host?.logs().slice(-7000)??''),{cause:error})
      |         ^ Error: P4 benchmark domain at explicit native typed command freezes a real domain draft without Start: dsh: warning: 1 entry did not activate
  367 |  }finally{
  368 |   try{
  369 |    await Promise.allSettled([...pending])
  370 |    await evidence('http-and-public-rpc-evidence.json',{fixture:'isolated owner API and native Chrome; no model requests',phase,rpcWire,checks,pageErrors})
  371 |    await evidence('protocol-and-original-evidence.json',{fixture:'independent local inventory protocol and direct HPL witness; not site performance',phase,inventoryWire:await jsonLines(paths.wire),inventoryEffects:await jsonLines(paths.effects),benchmarkCalls:await jsonLines(join(witness.tasks,'bench-calls.jsonl'))})
  372 |    await evidence('native-layout-evidence.json',{phase,layouts})
  373 |    if(host){try{await evidence('authoritative-audit.json',{phase,tables:Object.fromEntries(['tasks','task_runs','run_assignments','run_model_charges','router_model_charges','action_owner_commands','work_mandates','action_proposals','action_mandates','action_plans','benchmark_action_adoptions','benchmark_action_steps','benchmark_action_previews','benchmark_runs','benchmark_steps','benchmark_results','benchmark_result_sources','action_operation_links','ops_operations','ops_waits','ops_effect_receipts','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','physical_holds','pod_deliveries'].map(name=>[name,table(name)]))})}catch{/* Keep the original error if schema startup failed. */}}
  374 |   }finally{await host?.close();await p.close()}
  375 |  }
  376 | })
  377 | 
```