# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: assistant-health-monitor.spec.ts >> native health observation is explicitly enabled, merges investigations and resolves signals without claiming repair or service recovery
- Location: tests/e2e/assistant-health-monitor.spec.ts:81:1

# Error details

```
Error: Native health monitor at abnormal signal opens one manual investigation and recurring samples merge: dsh: warning: 1 entry did not activate
mcp-account (@deepseek-ai/dsh-mcp-account): pending (waiting for service: mcpManager)
dsh web: http://127.0.0.1:52949/?token=<redacted>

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
          - generic [ref=e205]:
            - status [ref=e206]: Completed
            - button "Completed in 1s" [disabled] [ref=e207]:
              - generic [ref=e208]: Completed in 1s
          - paragraph [ref=e214]: 核对资源、测项和预演摘要后再应用。
          - generic [ref=e217]:
            - region "基准测试预演" [ref=e220]:
              - generic [ref=e221]:
                - generic [ref=e222]:
                  - heading "基准测试预演" [level=3] [ref=e223]
                  - generic [ref=e224]: 可操作
                - paragraph [ref=e225]: 核对资源、测项和预演摘要后再应用。
                - generic [ref=e226]:
                  - generic [ref=e227]:
                    - term [ref=e228]: 已发布方案
                    - definition [ref=e229]: health-context-only · v1
                  - generic [ref=e230]:
                    - term [ref=e231]: 目标范围节点
                    - definition [ref=e232]: "1"
                  - generic [ref=e233]:
                    - term [ref=e234]: 测项数量
                    - definition [ref=e235]: "1"
                  - generic [ref=e236]:
                    - term [ref=e237]: 必测验收项
                    - definition [ref=e238]: "1"
                - list [ref=e239]:
                  - listitem [ref=e240]:
                    - generic [ref=e241]:
                      - strong [ref=e242]: 1. hpl
                      - generic [ref=e243]: 必测
                      - generic [ref=e244]:
                        - generic [ref=e245]:
                          - term [ref=e246]: 目标
                          - definition [ref=e247]: health-observation-node
                        - generic [ref=e248]:
                          - term [ref=e249]: 风险
                          - definition [ref=e250]: 破坏性动作，须两次确认
                        - generic [ref=e251]:
                          - term [ref=e252]: 预期变化
                          - definition [ref=e253]: 采集该测项的真实测量结果。
                        - generic [ref=e254]:
                          - term [ref=e255]: 验证限制
                          - definition [ref=e256]: 须保留原件并核对必需覆盖；未测与缺失项不会补成通过。
                      - button "参数与审计" [ref=e259] [cursor=pointer]:
                        - img [ref=e261]
                        - generic [ref=e265]: 参数与审计
                - heading "动作预演" [level=4] [ref=e266]
                - list [ref=e267]:
                  - listitem [ref=e268]:
                    - generic [ref=e269]:
                      - strong [ref=e270]: 1. benchmark.execute
                      - generic [ref=e271]:
                        - generic [ref=e272]:
                          - term [ref=e273]: 目标
                          - definition [ref=e274]: health-observation-node
                        - generic [ref=e275]:
                          - term [ref=e276]: 风险
                          - definition [ref=e277]: 破坏性动作，须两次确认
                        - generic [ref=e278]:
                          - term [ref=e279]: 预期变化
                          - definition [ref=e280]: 采集本次基准测量结果，按原始证据核验指标。
                        - generic [ref=e281]:
                          - term [ref=e282]: 验证限制
                          - definition [ref=e283]: 须按原始测量证据核验，作业退出不等于质量通过。
                        - generic [ref=e284]:
                          - term [ref=e285]: 恢复方式
                          - definition [ref=e286]: 当前适配器未接入自动回滚。
                      - button "参数与审计" [ref=e289] [cursor=pointer]:
                        - img [ref=e291]
                        - generic [ref=e295]: 参数与审计
                - status [ref=e296]: 本次预演包含破坏性动作；首次确认不会启动。
                - button "预演依据" [ref=e299] [cursor=pointer]:
                  - img [ref=e301]
                  - generic [ref=e305]: 预演依据
                - generic [ref=e306]:
                  - button "查看详情" [ref=e307] [cursor=pointer]
                  - button "批准这组基准动作" [ref=e308] [cursor=pointer]
                  - button "拒绝这组基准动作" [ref=e309] [cursor=pointer]
                  - button "关闭卡片" [ref=e310] [cursor=pointer]
                - status [ref=e311]: 本次基准已授权并生成预演。请核对整组动作后再决定。
            - generic [ref=e312]:
              - button "Copy" [ref=e313] [cursor=pointer]:
                - img [ref=e314]
              - generic [ref=e317]:
                - button "Good response" [ref=e318] [cursor=pointer]:
                  - img [ref=e319]
                - button "Bad response" [ref=e321] [cursor=pointer]:
                  - img [ref=e322]
              - button "Branch into a new conversation" [ref=e324] [cursor=pointer]:
                - img [ref=e325]
              - generic [ref=e328]: 15:13
        - generic [ref=e332]:
          - region "任务清单" [ref=e335]:
            - button "任务 1 待确认" [expanded] [ref=e336] [cursor=pointer]:
              - img [ref=e337]
              - strong [ref=e339]: 任务
              - generic [ref=e340]: 1 待确认
              - img [ref=e342]
            - list [ref=e345]:
              - listitem [ref=e346]:
                - generic "待确认" [ref=e347]
                - generic [ref=e348]:
                  - generic "节点健康观察设置" [ref=e349]
                  - generic [ref=e350]: "#48a400cf-2a61-42de-bdb4-8b27ca3de9f5"
                - generic [ref=e351]:
                  - button "补充" [ref=e352] [cursor=pointer]
                  - button "定位" [disabled] [ref=e353]
                  - button "查看详情" [ref=e354] [cursor=pointer]: 查看详情 ›
            - button "在会话中查看" [ref=e357] [cursor=pointer]:
              - img [ref=e359]
              - generic [ref=e363]: 在会话中查看
          - generic [ref=e365]:
            - generic [ref=e366]:
              - generic [ref=e368]:
                - textbox "Message or run a task, / commands, @ files or sessions" [ref=e369]
                - generic: Message or run a task, / commands, @ files or sessions
              - generic [ref=e370]:
                - button "Add files or run commands" [ref=e372] [cursor=pointer]:
                  - img [ref=e373]
                - generic [ref=e375]:
                  - button "路由策略：智能路由" [ref=e380] [cursor=pointer]:
                    - img [ref=e382]
                    - img [ref=e385]
                  - button "Send message" [disabled] [ref=e387]:
                    - img [ref=e388]
            - generic [ref=e394]:
              - img [ref=e395]
              - generic [ref=e397]: 1 turns 1 steps
    - generic [ref=e402]:
      - tablist [ref=e404]:
        - tab "事项详情 Close" [selected] [ref=e405] [cursor=pointer]:
          - generic "事项详情 · 48a400cf-2a61-42de-bdb4-8b27ca3de9f5" [ref=e409]: 事项详情
          - button "Close" [ref=e410]:
            - img [ref=e411]
        - button "New tab" [ref=e413] [cursor=pointer]:
          - img [ref=e414]
        - button "Split" [ref=e417] [cursor=pointer]:
          - img [ref=e418]
        - generic [ref=e420]:
          - button "Fullscreen" [ref=e421] [cursor=pointer]:
            - img [ref=e422]
          - button "Collapse right sidebar" [ref=e424] [cursor=pointer]:
            - img [ref=e425]
      - region "事项详情" [ref=e430]:
        - generic [ref=e431]:
          - heading "节点健康观察设置" [level=2] [ref=e432]
          - generic [ref=e433]: "#48a400cf-2a61-42de-bdb4-8b27ca3de9f5"
        - tablist "事项详情" [ref=e434]:
          - tab "概览" [ref=e435] [cursor=pointer]
          - tab "作业对账" [ref=e436] [cursor=pointer]
          - tab "双覆盖与证据" [selected] [ref=e437] [cursor=pointer]
          - tab "回执与资产" [ref=e438] [cursor=pointer]
        - tabpanel "双覆盖与证据" [ref=e439]:
          - generic [ref=e440]:
            - generic [ref=e441]:
              - heading "验收范围：原受理计划" [level=3] [ref=e442]
              - generic [ref=e443]: 0 / 1
            - generic [ref=e444]:
              - generic [ref=e445]:
                - strong [ref=e446]: hpl
                - generic [ref=e447]: node:e2e118f8-4ca0-4a58-a0fe-72dfee80c815 · 个体
              - generic [ref=e448]: 未能判定
          - generic [ref=e449]:
            - generic [ref=e450]:
              - heading "验收范围：当前修订计划" [level=3] [ref=e451]
              - generic [ref=e452]: 0 / 1
            - generic [ref=e453]:
              - generic [ref=e454]:
                - strong [ref=e455]: hpl
                - generic [ref=e456]: node:e2e118f8-4ca0-4a58-a0fe-72dfee80c815 · 个体
              - generic [ref=e457]: 未能判定
          - paragraph [ref=e458]: 换件、拓扑变更或证据过期都会重新核对覆盖。未测和无法判定不计入通过。
          - generic [ref=e459]:
            - generic [ref=e460]:
              - heading "独立健康复检与证据有效期" [level=3] [ref=e461]
              - generic [ref=e462]: 待核对证据
            - generic [ref=e463]:
              - generic [ref=e464]:
                - term [ref=e465]: 覆盖证据有效至
                - definition [ref=e466]: 无记录
              - generic [ref=e467]:
                - term [ref=e468]: 本次独立复检
                - definition [ref=e469]: 当前未取得新复检证据
            - generic [ref=e470]:
              - button "重跑独立健康复检" [ref=e471] [cursor=pointer]
              - button "查看完整性能曲线" [ref=e472] [cursor=pointer]
              - button "健康观察规则" [ref=e473] [cursor=pointer]
              - button "在会话中确认单节点交付" [disabled] [ref=e474]
  - dialog "健康观察规则" [ref=e478]:
    - generic [ref=e479]:
      - generic [ref=e480]:
        - heading "健康观察规则" [level=2] [ref=e481]
        - button "关闭" [ref=e482] [cursor=pointer]:
          - img [ref=e483]
      - generic [ref=e486]:
        - paragraph [ref=e487]: health-observation-node · 定时观察已启用
        - paragraph [ref=e488]: 只读取已审核的独立健康检查结果。保存草案会停用旧规则，启用前须重新核对。
        - group "健康观察参数" [ref=e489]:
          - generic [ref=e490]:
            - text: 检查间隔（秒）
            - spinbutton "检查间隔（秒）" [ref=e492]: "300"
          - generic [ref=e493]:
            - text: 连续异常次数
            - spinbutton "连续异常次数" [ref=e495]: "1"
          - generic [ref=e496]:
            - text: 连续健康次数
            - spinbutton "连续健康次数" [ref=e498]: "1"
          - generic [ref=e499]:
            - text: 恢复稳定窗口（秒）
            - spinbutton "恢复稳定窗口（秒）" [ref=e501]: "0"
        - generic [ref=e502] [cursor=pointer]:
          - generic [ref=e503]:
            - checkbox "持续异常时建立调查事项，不执行设备修复" [checked] [ref=e504]
            - generic:
              - img
          - generic [ref=e505]: 持续异常时建立调查事项，不执行设备修复
        - status [ref=e506]: 关闭规则不取消工单，也不表示设备已恢复。
        - contentinfo [ref=e507]:
          - button "关闭" [ref=e508] [cursor=pointer]
          - button "刷新现状" [ref=e509] [cursor=pointer]
          - button "保存观察草案" [ref=e510] [cursor=pointer]
          - button "检查一次" [ref=e511] [cursor=pointer]
          - button "停用定时观察" [ref=e512] [cursor=pointer]
        - generic [ref=e513]:
          - button "异常与恢复记录" [expanded] [active] [ref=e515] [cursor=pointer]:
            - img [ref=e517]
            - generic [ref=e521]: 异常与恢复记录
          - article [ref=e522]:
            - paragraph [ref=e523]: 异常调查中 · 2026/12/11 15:13:13
            - paragraph [ref=e524]: 健康恢复不自动关闭工单或恢复实际服务。
            - button "查看调查事项" [ref=e525] [cursor=pointer]
```

# Test source

```ts
  98  |  const screenshot=async(name:string)=>{const measured=await settledNativeLayout(page),dialog=await page.getByRole('dialog',{name:'健康观察规则',exact:true}).boundingBox();layouts.push({name,measured,dialog});expect(measured.settled).toBe(true);expect(measured.after.viewport).toMatchObject({width:1280,height:820,scrollX:0,scrollY:0});expect(dialog!.y).toBeGreaterThanOrEqual(0);expect(dialog!.y+dialog!.height).toBeLessThanOrEqual(measured.after.viewport.height);await page.screenshot({path:info.outputPath(name),animations:'disabled'})}
  99  |  try{
  100 |   const files=['packages/plugin-cluskit-ops/dist/health-monitor.js','packages/plugin-ops-ui/dist/client.js','tests/e2e/assistant-health-monitor.spec.ts']
  101 |   const build=await Promise.all(files.map(async file=>{const bytes=await readFile(new URL('../../'+file,import.meta.url));return {file,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length}}));checks.push({phase:'actual compiled health service/client and exact spec',build})
  102 |   await writeFile(paths.control,JSON.stringify({address:'192.0.2.25',hostname:'health-observation-node',serial:'HEALTH-OBSERVATION-001',uuid:'19b8496f-e3bf-4335-8b97-5ec02b565b16'}),{mode:0o600})
  103 |   await writeFile(join(p.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'cluskit-ops-engine',config:{benchmark:{cluskit_stdio:{command:witness.source.command,env:witness.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}}}}]),{flag:'wx',mode:0o600})
  104 |   host=await startHost(p);await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  105 |   const envelope=async(method:string,request:object)=>{const response=await page.request.post(host!.origin+'/api/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}});const value=await response.json() as Json;rpcWire.push({source:'public owner API',method,request,response:value});return value}
  106 |   const rpc:PublicCall=async<T,>(method:string,request:object):Promise<T>=>{const value=await envelope(method,request);expect(value.result?.ok,method+': '+JSON.stringify(value)).toBe(true);return value.result.value as T}
  107 |   const responseFor=(method:string,predicate:(q:Json)=>boolean=()=>true)=>page.waitForResponse(response=>response.url().endsWith('/api/'+method)&&predicate(response.request().postDataJSON()?.payload?.args?.request??{}))
  108 |   await page.getByRole('button',{name:'运维助手',exact:true}).click();await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000});sessionId=assistantIdentity(p.home)!
  109 |   const state=await rpc('cluskit.ui/assistantActions',{sessionId,limit:50}),assets=await discoverNode(rpc,sessionId,state.binding.revision,paths),topology=await rpc('cluskit.ledger/topologySnapshot',{})
  110 |   checks.push({phase,assets});expect(table('ops_assets')).toHaveLength(1);expect(table('ops_assets')[0]).toMatchObject({kind:'node',lifecycle_state:'debugging'})
  111 |   phase='explicit independent NHC source review and binding without sampling'
  112 |   const config={transport:'stdio',command:witness.nhc,args:['mcp'],env:[]},checked=await rpc('cluskit.mcp/preview',{config}),connection=await rpc('cluskit.mcp/save',{name:'隔离独立NHC来源',config:checked.config,previewDigest:checked.digest}),catalog=await rpc('cluskit.mcp/syncTools',connection),digest=catalog.tools.find((t:Json)=>t.toolName==='nhc')!.digest
  113 |   await rpc('cluskit.mcp/reviewToolSemantics',{...connection,toolName:'nhc',digest,sessionId,expectedBindingRevision:state.binding.revision,requestKey:'health-nhc-semantic-review',expectedRevision:0,effect:'read',action:'health.nhc.observe'})
  114 |   await rpc('cluskit.pod/bindNhc',{...connection,digest,requestKey:'health-nhc-binding',expectedGeneration:topology.recoveryGeneration});expect(await nhcCalls()).toEqual([])
  115 |   phase='real node benchmark draft materialized for native detail only, zero approval and Start'
  116 |   const profile=await rpc('cluskit.bench/manageProfileDraft',{profileId:'health-context-only',name:'健康观察关联事项',requestKey:'health-profile',spec:{steps:[{id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}]}})
  117 |   await rpc('cluskit.bench/publishProfile',{draftId:profile.draftId,expectedRevision:profile.revision,requestKey:'health-profile-publish'})
  118 |   const binding=await rpc('cluskit.ui/previewConfiguredBenchmarkAction',{sessionId,action:'benchmark.execute'})
  119 |   await rpc('cluskit.ui/reviewConfiguredBenchmarkAction',{sessionId,expectedBindingRevision:state.binding.revision,requestKey:'health-benchmark-binding',expectedRevision:binding.expectedRevision,action:'benchmark.execute',expectedPreviewDigest:binding.previewDigest})
  120 |   const draft=await rpc('cluskit.ui/prepareBenchmarkDraft',{sessionId,expectedBindingRevision:state.binding.revision,requestKey:'health-context-draft',name:'节点健康观察设置',targetRef:assets.node,profileId:'health-context-only',version:1}),card=await rpc('cluskit.ui/offerCard',{sessionId,action:'cluskit.benchmark.preview',draftId:draft.draftId})
  121 |   const benchmarkCard=page.locator('[data-action-card='+JSON.stringify(card.cardId)+']');await expect(benchmarkCard.getByRole('button',{name:'授权并预演本次基准',exact:true})).toBeVisible({timeout:15000})
  122 |   const authorize=responseFor('cluskit.ui/actCard',q=>q.cardId===card.cardId&&q.verb==='authorize_benchmark_work');await benchmarkCard.getByRole('button',{name:'授权并预演本次基准',exact:true}).click();expect((await(await authorize).json()).result).toMatchObject({ok:true,value:{status:'settled'}})
  123 |   expect(table('benchmark_runs')).toHaveLength(1);expect(table('ops_operations')).toEqual([]);expect(table('action_mandates')).toEqual([])
  124 |   const todo=page.getByTestId('cluskit-todo-panel'),taskToggle=todo.getByRole('button',{name:/^任务/u});if(await taskToggle.getAttribute('aria-expanded')==='false')await taskToggle.click()
  125 |   const task=todo.locator('li.cluskit-task-row').filter({hasText:draft.taskId});await expect(task).toBeVisible();await task.getByRole('button',{name:/查看详情/u}).click()
  126 |   await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与证据',exact:true}).click();await page.getByRole('region',{name:'事项详情',exact:true}).getByRole('button',{name:'健康观察规则',exact:true}).click()
  127 |   const modal=page.getByRole('dialog',{name:'健康观察规则',exact:true});await expect(modal).toBeVisible();await expect(modal.getByRole('button',{name:'保存观察草案',exact:true})).toBeEnabled()
  128 |   const verifyHealthLayout=async(label:string)=>{
  129 |    const heading=modal.getByRole('heading',{name:'健康观察规则',exact:true}),close=modal.getByRole('button',{name:'关闭',exact:true}).first(),scroller=modal.locator('.cluskit-business-modal-content')
  130 |    await heading.scrollIntoViewIfNeeded();await expect(heading).toBeInViewport();await close.scrollIntoViewIfNeeded();await close.click({trial:true})
  131 |    const measured=await modal.evaluate(dialog=>{
  132 |     const rect=(element:Element)=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}}
  133 |     const form=dialog.querySelector('[role="group"][aria-label="健康观察参数"]')!,content=dialog.querySelector('.cluskit-business-card')!,frame=dialog.querySelector('.cluskit-business-modal-content')!,style=getComputedStyle(form)
  134 |     return {dialog:rect(dialog),viewport:{height:innerHeight,width:innerWidth},scrollFrame:{rect:rect(frame),scrollTop:frame.scrollTop,clientHeight:frame.clientHeight,scrollHeight:frame.scrollHeight,clientWidth:frame.clientWidth,scrollWidth:frame.scrollWidth},content:{rect:rect(content),clientWidth:content.clientWidth,scrollWidth:content.scrollWidth},fieldsetCount:dialog.querySelectorAll('fieldset').length,
  135 |      form:{rect:rect(form),border:[style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth]},rows:[...form.querySelectorAll('label')].map(row=>({label:rect(row),input:rect(row.querySelector('input')!)}))}
  136 |    })
  137 |    expect(measured.dialog.top).toBeGreaterThanOrEqual(0);expect(measured.dialog.bottom).toBeLessThanOrEqual(measured.viewport.height)
  138 |    expect(measured.scrollFrame.scrollWidth).toBeLessThanOrEqual(measured.scrollFrame.clientWidth+1)
  139 |    expect(measured.rows).toHaveLength(4);expect(measured.fieldsetCount).toBe(0);expect(measured.form.border).toEqual(['0px','0px','0px','0px'])
  140 |    expect(measured.content.scrollWidth).toBeLessThanOrEqual(measured.content.clientWidth+1)
  141 |    for(const [index,row]of measured.rows.entries()){
  142 |     if(index)expect(row.label.top).toBeGreaterThanOrEqual(measured.rows[index-1]!.label.bottom-0.5)
  143 |     expect(row.input.left).toBeGreaterThanOrEqual(row.label.left-0.5);expect(row.input.right).toBeLessThanOrEqual(row.label.right+0.5)
  144 |    }
  145 |    const buttons=modal.locator('footer button'),reachable=[],scrollPositions:number[]=[]
  146 |    const containedAfterScroll=async()=>{const box=await modal.boundingBox();expect(box!.y).toBeGreaterThanOrEqual(0);expect(box!.y+box!.height).toBeLessThanOrEqual(measured.viewport.height);const top=await scroller.evaluate(element=>element.scrollTop);scrollPositions.push(top);return top}
  147 |    for(let index=0;index<await buttons.count();index++){
  148 |     const button=buttons.nth(index);await button.scrollIntoViewIfNeeded();await expect(button).toBeInViewport();reachable.push({name:await button.innerText(),rect:await button.boundingBox(),contentScrollTop:await containedAfterScroll()})
  149 |    }
  150 |    const episodes=modal.locator('article'),reachedEpisodes=[]
  151 |    for(let index=0;index<await episodes.count();index++){
  152 |     const episode=episodes.nth(index);await episode.scrollIntoViewIfNeeded();await expect(episode).toBeInViewport();await episode.getByRole('button',{name:'查看调查事项',exact:true}).click({trial:true});reachedEpisodes.push({text:await episode.innerText(),contentScrollTop:await containedAfterScroll()})
  153 |    }
  154 |    if(measured.scrollFrame.scrollHeight>measured.scrollFrame.clientHeight+1)expect(Math.max(...scrollPositions)).toBeGreaterThan(0)
  155 |    await heading.scrollIntoViewIfNeeded();await expect(heading).toBeInViewport();await close.scrollIntoViewIfNeeded();await close.click({trial:true});await containedAfterScroll()
  156 |    layouts.push({label,healthForm:measured,reachableFooterButtons:reachable,reachedEpisodes,scrollPositions,headerAccessibleAfterContentScroll:true})
  157 |   }
  158 |   await verifyHealthLayout('initial native form rows and operation reachability')
  159 |   phase='native health draft and preview are inert'
  160 |   await modal.getByRole('spinbutton',{name:'检查间隔（秒）',exact:true}).fill('300');await modal.getByRole('spinbutton',{name:'连续异常次数',exact:true}).fill('1');await modal.getByRole('spinbutton',{name:'连续健康次数',exact:true}).fill('1');await modal.getByRole('spinbutton',{name:'恢复稳定窗口（秒）',exact:true}).fill('0')
  161 |   await modal.getByRole('checkbox',{name:'持续异常时建立调查事项，不执行设备修复',exact:true}).check()
  162 |   const savedResponse=responseFor('cluskit.health/save');await modal.getByRole('button',{name:'保存观察草案',exact:true}).click();const saved=(await(await savedResponse).json()).result;expect(saved.ok).toBe(true);expect(saved.value).toMatchObject({enabled:false,onUnhealthy:'open_incident',unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0})
  163 |   await expect(modal.getByRole('button',{name:'核对启用预演',exact:true})).toBeEnabled();expect(await nhcCalls()).toEqual([]);expect(table('health_occurrences')).toEqual([])
  164 |   const previewResponse=responseFor('cluskit.health/preview',q=>q.ruleId===saved.value.ruleId);await modal.getByRole('button',{name:'核对启用预演',exact:true}).click();expect((await(await previewResponse).json()).result.ok).toBe(true)
  165 |   await expect(modal.getByRole('button',{name:'确认启用定时观察',exact:true})).toBeEnabled();expect(await nhcCalls()).toEqual([]);expect(table('health_occurrences')).toEqual([])
  166 |   const enabledResponse=responseFor('cluskit.health/setEnabled',q=>q.enabled===true);await modal.getByRole('button',{name:'确认启用定时观察',exact:true}).click();const enabled=(await(await enabledResponse).json()).result;expect(enabled.ok).toBe(true);expect(enabled.value.enabled).toBe(true)
  167 |   await expect(modal.getByRole('button',{name:'检查一次',exact:true})).toBeEnabled()
  168 |   const sample=async(health:'healthy'|'unhealthy')=>{
  169 |    witness.nhcMode({health});const response=responseFor('cluskit.health/sampleNow');await modal.getByRole('button',{name:'检查一次',exact:true}).click();const wire=await response,result=(await wire.json()).result;expect(result.ok).toBe(true)
  170 |    const receipt=result.value;await expect.poll(()=>audit(db=>db.prepare('SELECT state FROM health_occurrences WHERE occurrence_id=?').get(receipt.occurrenceId)?.state),{timeout:20000}).toBe('complete')
  171 |    const occurrence=audit(db=>db.prepare('SELECT * FROM health_occurrences WHERE occurrence_id=?').get(receipt.occurrenceId))!;expect(occurrence).toMatchObject({health,reason:null});expect(occurrence.evidence_id).toEqual(expect.any(String))
  172 |    const current=await rpc('cluskit.health/list',{});checks.push({phase:'real scoped NHC observation',health,request:wire.request().postDataJSON().payload.args.request,receipt,occurrence,current});return current
  173 |   }
  174 |   phase='abnormal signal opens one manual investigation and recurring samples merge'
  175 |   const first=await sample('unhealthy');expect(first.episodes).toHaveLength(1);const episode=first.episodes[0];expect(episode).toMatchObject({state:'active',previousEpisodeId:null,incidentId:expect.any(String),taskId:expect.any(String)})
  176 |   const details=await rpc('cluskit.health/episode',{episodeId:episode.episodeId});expect(details.signals.length).toBeGreaterThan(0);expect(table('incidents')).toHaveLength(1)
  177 |   expect(audit(db=>db.prepare('SELECT task_kind,status,status_reason FROM tasks WHERE id=?').get(episode.taskId))).toEqual({task_kind:'incident',status:'waiting_user',status_reason:'input_required'})
  178 |   await expect(modal.getByRole('button',{name:'刷新现状',exact:true})).toBeEnabled();await modal.getByRole('button',{name:'刷新现状',exact:true}).click();await modal.getByRole('button',{name:'异常与恢复记录',exact:true}).click();await expect(modal.getByText(/异常调查中/u)).toBeVisible();await verifyHealthLayout('enabled rule rows and operation reachability');await modal.getByRole('group',{name:'健康观察参数',exact:true}).scrollIntoViewIfNeeded();await screenshot('native-health-active-investigation.png')
  179 |   const repeated=await sample('unhealthy');expect(repeated.episodes).toHaveLength(1);expect(repeated.episodes[0].episodeId).toBe(episode.episodeId);expect(table('incidents')).toHaveLength(1)
  180 |   phase='healthy signal resolves the episode without closing the incident or restoring service'
  181 |   const healthy=await sample('healthy');expect(healthy.episodes).toHaveLength(1);expect(healthy.episodes[0]).toMatchObject({episodeId:episode.episodeId,state:'resolved',incidentId:episode.incidentId,taskId:episode.taskId})
  182 |   expect(audit(db=>db.prepare('SELECT status FROM incidents WHERE incident_id=?').get(episode.incidentId)?.status)).toBe('open');expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})).asset.lifecycle_state).toBe('debugging')
  183 |   phase='recurrence links to the prior episode and reuses the still-open investigation'
  184 |   const recurring=await sample('unhealthy');expect(recurring.episodes).toHaveLength(2);const active=recurring.episodes.find((e:Json)=>e.state==='active');expect(active).toMatchObject({previousEpisodeId:episode.episodeId,incidentId:episode.incidentId,taskId:episode.taskId});expect(active.episodeId).not.toBe(episode.episodeId);expect(table('incidents')).toHaveLength(1)
  185 |   phase='native disabling prevents any new health submission'
  186 |   const disabledResponse=responseFor('cluskit.health/setEnabled',q=>q.enabled===false);await modal.getByRole('button',{name:'停用定时观察',exact:true}).click();const disabled=(await(await disabledResponse).json()).result;expect(disabled.ok).toBe(true);expect(disabled.value).toMatchObject({enabled:false,nextDueAt:null})
  187 |   await expect(modal.getByRole('button',{name:'检查一次',exact:true})).toHaveCount(0);await expect(modal.getByRole('button',{name:'核对启用预演',exact:true})).toBeVisible()
  188 |   const count=(await nhcCalls()).length,beforeOccurrences=table('health_occurrences').length,denied=await envelope('cluskit.health/sampleNow',{ruleId:disabled.value.ruleId,expectedRevision:disabled.value.revision,expectedGeneration:topology.recoveryGeneration,requestKey:'disabled-health-must-not-sample'})
  189 |   expect(denied.result?.ok).toBe(false);expect(JSON.stringify(denied)).toContain('health_rule_changed');expect((await nhcCalls()).length).toBe(count);expect(table('health_occurrences')).toHaveLength(beforeOccurrences)
  190 |   await modal.getByRole('button',{name:'刷新现状',exact:true}).click();await expect(modal.getByText(/定时观察未启用/u)).toBeVisible();await expect(modal.getByText('健康恢复不自动关闭工单或恢复实际服务。',{exact:true})).toHaveCount(2);await verifyHealthLayout('disabled rule rows and operation reachability');await modal.getByText('健康已稳定恢复',{exact:false}).scrollIntoViewIfNeeded();await screenshot('native-health-disabled-recurrence-and-recovery.png')
  191 |   const calls=await nhcCalls();expect(calls.length).toBeGreaterThanOrEqual(4);expect(calls.every(c=>c.name==='nhc'&&c.args.nodes==='192.0.2.25'&&c.args.protocol==='ssh'&&c.args.sync===true)).toBe(true)
  192 |   expect(table('nhc_checks')).toHaveLength(calls.length);expect(table('health_occurrences').filter(o=>o.state==='complete')).toHaveLength(calls.length)
  193 |   expect(await benchCalls()).toEqual([]);expect(table('ops_operations')).toEqual([]);expect(table('action_mandates')).toEqual([]);expect(table('physical_holds')).toEqual([]);expect(table('pod_deliveries')).toEqual([])
  194 |   expect(table('task_runs')).toEqual([]);expect(table('run_assignments')).toEqual([]);expect(table('run_model_charges')).toEqual([]);expect(table('router_model_charges')).toEqual([]);expect(table('tasks')).toHaveLength(2)
  195 |   expect(rpcWire.filter(r=>/\/activate$/u.test(r.method)||(r.request?.payload?.args?.request??r.request)?.verb==='activate_in_service')).toEqual([]);expect(pageErrors).toEqual([])
  196 |   for(const item of build)expect(createHash('sha256').update(await readFile(new URL('../../'+item.file,import.meta.url))).digest('hex')).toBe(item.sha256)
  197 |   checks.push({phase:'final observation-only evidence',saved,enabled,disabled,episode,active,denied,nhcCalls:calls.length,incidentCount:table('incidents').length,taskCount:table('tasks').length})
> 198 |  }catch(error){await mkdir(info.outputDir,{recursive:true});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600});throw Error('Native health monitor at '+phase+': '+(host?.logs().slice(-5000)??''),{cause:error})}
      |                                                                                                                                                                                                                                                      ^ Error: Native health monitor at abnormal signal opens one manual investigation and recurring samples merge: dsh: warning: 1 entry did not activate
  199 |  finally{
  200 |   try{await Promise.allSettled([...pending]);await evidence('http-and-public-rpc-evidence.json',{scope:'Native health UI and independent local NHC protocol; zero model/205/benchmark/repair effects',phase,rpcWire,checks,pageErrors});await evidence('native-layout-evidence.json',{phase,layouts});await evidence('protocol-evidence.json',{phase,inventoryWire:await jsonLines(paths.wire),nhcCalls:await nhcCalls(),benchCalls:await benchCalls()});if(host)try{await evidence('authoritative-audit.json',{phase,tables:Object.fromEntries(['ops_assets','tasks','task_runs','run_assignments','run_model_charges','router_model_charges','health_rules','health_rule_actions','health_occurrences','health_states','health_episodes','incidents','incident_qualification','nhc_checks','nhc_evidences','action_mandates','ops_operations','physical_holds','pod_deliveries'].map(name=>[name,table(name)]))})}catch{}}
  201 |   finally{await host?.close();await p.close()}
  202 |  }
  203 | })
  204 | 
  205 | 
```