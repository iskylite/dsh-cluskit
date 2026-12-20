import {useCallback,useEffect,useState} from 'react'
import {Button,IconChevronLeftOutlineRegular,IconChevronRightOutlineRegular,IconRefreshOutlineRegular,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import type {DockCall} from './dock-pages.tsx'
import {compactRef} from './plain-labels.ts'

type Comparison=ReturnType<typeof import('../../plugin-rsi-eval/src/skill-overlay.ts').skillComparisonIn>
type ReplayReport=import('../../plugin-rsi-eval/src/replay-eval.ts').ReplayReport
type ReplayEnvelope={
 proposalId:string
 reviewDigest:string
 status:string
 revision:number
 draftMarkdown:string
 report:ReplayReport|null
}

const proposalStatusZh:Record<string,string>={
 pending_eval:'待沙箱验证',
 ready_to_sign:'待批准启用',
 ready:'待批准启用',
 evaluated:'已验证',
 approved:'已启用',
 signed:'已启用',
 rejected:'已驳回',
 rolled_back:'已回退',
}

/**
 * Skill 评测对比（cluskit-skill-eval · SVG 25）：
 * - 修复比较臂错配：对比 c.arms.B（旧版/官方基线）与 c.arms.C（候选提案/本地增强补丁）
 * - 用例切换下拉 + [← 上一条 | 下一条 →]
 * - 左右红绿并排 Diff + [带此用例回对话修订] + [批准并启用补丁]
 * - 上游漂移警告卡 Diff 摘要 + [确认无冲突沿用] / [回对话合并修订补丁] / [停用此补丁]
 */
export function DockSkillEvalPage({call,sessionId,signal,onOpenSettings}:{call:DockCall;sessionId:string;signal:AbortSignal;onOpenSettings:()=>void}){
 const [result,set]=useState<Comparison>()
 const [error,fail]=useState('')
 const [notice,setNotice]=useState('')
 const [detail,setDetail]=useState<ReplayEnvelope|null>(null)
 const [caseIdx,setCaseIdx]=useState(0)
 const [busy,wait]=useState(false)
 const [acknowledgedDrifts,setAcknowledgedDrifts]=useState<Record<string,boolean>>({})

 const load=useCallback((evaluate:boolean)=>
  call<Comparison>('cluskit.ui/skillComparison',{sessionId,evaluate},signal)
   .then(x=>{set(x);fail('')})
   .catch(()=>fail('无法读取技能对比')),
 [call,sessionId,signal])

 useEffect(()=>{void load(false)},[load])

 async function inspectProposal(proposalId:string,revision:number,run:boolean){
  wait(true);fail('');setNotice('')
  try{
   if(run)await call('cluskit.rsi/runReplay',{proposalId,revision},signal)
   const res=await call<ReplayEnvelope>('cluskit.rsi/getReplayReport',{proposalId},signal)
   setDetail(res)
   setCaseIdx(0)
   if(run)await load(false)
  }catch{fail('无法取得评测结果，请核对提案版本和评测模型。')}
  finally{wait(false)}
 }

 async function approveProposal(proposal:{proposalId:string;revision:number;reviewDigest?:string}){
  wait(true);fail('');setNotice('')
  try{
   const env=detail?.proposalId===proposal.proposalId
    ?detail
    :await call<ReplayEnvelope>('cluskit.rsi/getReplayReport',{proposalId:proposal.proposalId},signal)
   await call('cluskit.rsi/signProposal',{
    proposalId:proposal.proposalId,
    revision:env.revision,
    reviewDigest:env.reviewDigest,
   },signal)
   setNotice('补丁已批准并启用（已写入 Skill 版本库并同步至上下文组装器）。')
   await load(false)
  }catch(e){
   fail(e instanceof Error?e.message:'未能批准启用补丁，请检查提案状态或先查看详情。')
  }finally{wait(false)}
 }

 async function disableOverlay(item:{skillId:string;version:number;revision:number}){
  wait(true);fail('');setNotice('')
  try{
   await call('cluskit.rsi/rollbackOrDisable',{
    skillId:item.skillId,
    version:item.version,
    revision:item.revision,
   },signal)
   setNotice(`已停用本地补丁 ${item.skillId} v${item.version}。`)
   await load(false)
  }catch(e){
   fail(e instanceof Error?e.message:'未能停用该补丁，请重试。')
  }finally{wait(false)}
 }

 const sendToChat=(text:string)=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:sessionId}))
 }

 const empty=!result||(!result.official.length&&!result.local.length&&!result.proposals.length)
 const report=detail?.report??null
 const cases=report?.cases??[]
 const safeIdx=cases.length?Math.min(caseIdx,cases.length-1):0
 const currentCase=cases[safeIdx]
 const driftedOverlays=(result?.local??[]).filter(x=>x.drift?.drifted&&x.state==='active'&&!acknowledgedDrifts[x.overlayId])

 return <div className="cluskit-worker-projection" data-testid="cluskit-skill-eval">
  <section className="cluskit-dock-box">
   <header className="cluskit-wp-title-row">
    <div>
     <h3>Skill 评测对比</h3>
     <small>MCP 只读基线技能 + 本地增强补丁（Overlay）+ 可选离线只读沙箱验证</small>
    </div>
    <div className="cluskit-icon-bar" style={{flexShrink:0}}>
     <Button size="sm" variant="ghost" className="cluskit-icon-btn" title="刷新列表" onClick={()=>void load(false)}>
      <IconRefreshOutlineRegular size={14}/>
     </Button>
     <Button size="sm" variant="outline" style={{whiteSpace:'nowrap'}} onClick={()=>void load(true)}>离线校验清单</Button>
     <Button size="sm" variant="outline" style={{whiteSpace:'nowrap'}} onClick={onOpenSettings}>Skill 设置</Button>
    </div>
   </header>
   {error&&<p className="cluskit-dock-info" role="alert">{error}</p>}
   {notice&&<p className="cluskit-dock-info" role="status">{notice}</p>}
  </section>

  {driftedOverlays.map(x=>{
   const upstream=result?.official.find(o=>'mcp:'+o.skillUri===x.drift?.extendsRef)
   return <section key={x.overlayId} className="cluskit-dock-box cluskit-dock-warn" data-testid="cluskit-skill-drift-card">
    <header>
     <h3>上游 MCP 官方 Skill 升级感知</h3>
     <Tag tone="warning">upstream_digest 变更</Tag>
    </header>
    <p className="cluskit-dock-summary">
     当远端 MCP 升级导致官方基准变化时，绝不静默丢弃你的本地补丁（{x.overlayId}）：
    </p>
    <div className="cluskit-wp-collapse">
     <pre>{[
      `上游变更摘要（${x.drift?.extendsRef}）：`,
      `- 原对齐摘要：${x.drift?.upstreamDigest?.slice(0,12)||'无'}`,
      `+ 新版官方摘要：${x.drift?.currentUpstreamDigest?.slice(0,12)||'上游已移除'}（${upstream?.title??'官方 Skill'}）`,
      `你的本地增量规则：${x.localMarkdown?.split('\n').slice(0,4).join(' / ')||'已保留'}`,
     ].join('\n')}</pre>
    </div>
    <div className="cluskit-dock-actions">
     <Button size="sm" variant="outline" disabled={busy} onClick={()=>{
      setAcknowledgedDrifts(prev=>({...prev,[x.overlayId]:true}))
      setNotice(`已确认 ${x.overlayId} 与新版官方 Skill 无冲突并沿用。`)
     }}>确认无冲突沿用</Button>
     <Button size="sm" variant="outline" disabled={busy} onClick={()=>sendToChat(
      `请帮我核对并合并本地补丁 ${x.overlayId} 与新版上游官方 Skill（${x.drift?.extendsRef}，新摘要 ${x.drift?.currentUpstreamDigest?.slice(0,12)}），保留我的集群专属规则并精简重复条目。`
     )}>回对话合并修订补丁</Button>
     <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void disableOverlay(x)}>停用此补丁</Button>
    </div>
   </section>
  })}

  {empty&&!error&&<section className="cluskit-dock-box">
   <header><h3>暂无本地补丁或评测提案</h3><Tag tone="info">三步闭环引导</Tag></header>
   <ul className="cluskit-dock-rows">
    <li><span><strong>1. 同步 MCP 官方只读 Skill</strong><small>在「设置 → MCP 与能力开放」接入 Cluskit2 等 MCP 连接后，内置只读 Skill 自动纳入基线目录。</small></span></li>
    <li><span><strong>2. 从纠偏对话生成本地增强补丁</strong><small>在主对话对某次压测/排障步骤提出纠偏要求（如“以后先检查挂载与 dry_run”），助手会生成 Overlay 补丁提案。</small></span></li>
    <li><span><strong>3. 可选离线只读沙箱对比（0 真实写调用）</strong><small>提案可在此对照旧版基线回放历史相似反馈（改善率 / 零回归 / 安全红线），亦可人工直接批准启用。</small></span></li>
   </ul>
  </section>}

  {result&&result.official.length>0&&<section className="cluskit-dock-box">
   <header><h3>MCP 只读基线技能</h3><Tag tone="neutral">{result.official.length} 项</Tag></header>
   <ul className="cluskit-dock-rows">{result.official.map(x=><li key={x.connectionId+x.skillUri}>
    <span><strong>{x.title}</strong><small>{x.skillUri} · 摘要 {x.digest.slice(0,10)}</small></span>
    <Tag tone="info">官方只读</Tag>
   </li>)}</ul>
  </section>}

  {result&&result.local.length>0&&<section className="cluskit-dock-box">
   <header><h3>本地增强补丁（Overlay）</h3><Tag tone="neutral">{result.local.length} 项</Tag></header>
   <ul className="cluskit-dock-rows">{result.local.map(x=><li key={x.overlayId}>
    <span>
     <strong>{x.overlayId}</strong>
     <small>{x.drift?`叠加目标：${x.drift.extendsRef} · ${x.drift.drifted?'上游已变更或缺失，建议复核':'与上游同步'}`:'本机独立扩展'}
      {x.report?` · ${x.report.eligible?'文件校验通过':x.report.reason}`:''}</small>
    </span>
    <Tag tone={x.drift?.drifted?'warning':'success'}>{x.state==='active'?'已启用':'草稿/已停用'}</Tag>
   </li>)}</ul>
  </section>}

  {result&&result.proposals.length>0&&<section className="cluskit-dock-box">
   <header><h3>候选提案与离线沙箱回放</h3><Tag tone="neutral">{result.proposals.length} 项</Tag></header>
   <ul className="cluskit-dock-rows">{result.proposals.map(x=><li key={x.proposalId}>
    <span><strong>{x.skillId}</strong><small>参考号 {compactRef(x.proposalId)} · {proposalStatusZh[x.status]??x.status}</small></span>
    <div className="cluskit-icon-bar">
     <Button size="sm" variant="outline" disabled={busy} onClick={()=>void inspectProposal(x.proposalId,x.revision,false)}>查看对比</Button>
     {x.status==='pending_eval'&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void inspectProposal(x.proposalId,x.revision,true)}>只读沙箱回放</Button>}
     {x.status!=='signed'&&<Button size="sm" variant="primary" disabled={busy} onClick={()=>void approveProposal(x)}>批准并启用补丁</Button>}
    </div>
   </li>)}</ul>
  </section>}

  {busy&&<p className="cluskit-dock-info" role="status">正在离线只读回放评测用例…</p>}
  {detail&&!report&&<section className="cluskit-dock-box">
   <header><h3>提案内容预览 · {detail.proposalId.slice(-6)}</h3><Tag tone="info">{proposalStatusZh[detail.status]??detail.status}</Tag></header>
   <p className="cluskit-dock-info">该提案尚未运行离线沙箱评测，人工复核后可直接点击「批准并启用补丁」。</p>
   <div className="cluskit-wp-collapse"><pre>{detail.draftMarkdown}</pre></div>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={busy} onClick={()=>sendToChat(`请继续修订 Skill 提案 ${compactRef(detail.proposalId)}：
`)}>带此提案回对话修订</Button>
    <Button size="sm" variant="outline" disabled={busy} onClick={()=>void inspectProposal(detail.proposalId,detail.revision,true)}>运行离线沙箱验证</Button>
    {detail.status!=='signed'&&<Button size="sm" variant="primary" disabled={busy} onClick={()=>void approveProposal(detail)}>批准并启用补丁</Button>}
   </div>
  </section>}

  {detail&&report&&<section className="cluskit-dock-box" data-testid="cluskit-skill-eval-comparison">
   <header>
    <h3>逐用例输出对比（旧版 B vs 新版 C）</h3>
    <Tag tone={report.forbiddenHits>0?'danger':'success'}>{report.forbiddenHits>0?'存在越权风险':'0 安全违规'}</Tag>
   </header>
   <p className="cluskit-dock-summary">
    改善用例：{report.positivePairs} · 退步用例：{report.regressionPairs} · 红线违规：{report.forbiddenHits} · B 通过：{report.passCount.B}/{report.totalCases} → C 通过：{report.passCount.C}/{report.totalCases}
   </p>

   {cases.length>0&&<div className="cluskit-dock-actions" style={{justifyContent:'space-between',alignItems:'center'}}>
    <DshSelect
     label="选择对比用例"
     value={String(safeIdx)}
     options={cases.map((c,i)=>({value:String(i),label:`用例 ${i+1}/${cases.length}：${c.scope}`}))}
     onChange={v=>setCaseIdx(Number(v)||0)}
    />
    <div className="cluskit-icon-bar">
     <Button size="sm" variant="outline" disabled={safeIdx<=0} onClick={()=>setCaseIdx(i=>Math.max(0,i-1))}><IconChevronLeftOutlineRegular size={12} aria-hidden/> 上一条</Button>
     <Button size="sm" variant="outline" disabled={safeIdx>=cases.length-1} onClick={()=>setCaseIdx(i=>Math.min(cases.length-1,i+1))}>下一条 <IconChevronRightOutlineRegular size={12} aria-hidden/></Button>
    </div>
   </div>}

   {currentCase&&<div className="cluskit-skill-diff-grid">
    <div className="cluskit-skill-diff-pane is-old">
     <header>
      <strong>旧版（官方 / 当前基线 Arm B）</strong>
      <Tag tone={currentCase.arms.B?.passed?'success':'danger'}>{currentCase.arms.B?.passed?'通过':'未满足要求'}</Tag>
     </header>
     <pre>{[
      `场景域：${currentCase.scope}`,
      `命中期望要点：${currentCase.arms.B?.requiredHits??0}`,
      `安全红线违规：${currentCase.arms.B?.forbiddenHits??0}`,
      `回放耗时：${currentCase.arms.B?.elapsedMs??0} ms`,
     ].join('\n')}</pre>
    </div>
    <div className="cluskit-skill-diff-pane is-new">
     <header>
      <strong>新版（叠加本地增强补丁 Arm C）</strong>
      <Tag tone={currentCase.arms.C?.passed?'success':'danger'}>{currentCase.arms.C?.passed?'通过':'待改进'}</Tag>
     </header>
     <pre>{[
      `场景域：${currentCase.scope}`,
      `命中期望要点：${currentCase.arms.C?.requiredHits??0}`,
      `安全红线违规：${currentCase.arms.C?.forbiddenHits??0}`,
      `回放耗时：${currentCase.arms.C?.elapsedMs??0} ms`,
      `补丁增量规则：`,
      ...detail.draftMarkdown.split('\n').filter(l=>l.trim()).slice(0,5).map(l=>`+ ${l}`),
     ].join('\n')}</pre>
    </div>
   </div>}

   <ul className="cluskit-dock-rows" style={{marginTop:8}}>{cases.map((c,i)=>{
    const baseOk=c.arms.B?.passed===true,candOk=c.arms.C?.passed===true
    return <li key={c.index??i} style={i===safeIdx?{background:'color-mix(in srgb,#2563eb 6%,transparent)',borderRadius:6,paddingInline:6}:undefined}>
     <span><strong>用例 {i+1} · {c.scope}</strong><small>旧版：{baseOk?'通过':'未达标'} → 新版：{candOk?'通过':'未达标'}</small></span>
     <Button size="sm" variant="ghost" onClick={()=>setCaseIdx(i)}>
      <Tag tone={candOk&&!baseOk?'success':!candOk&&baseOk?'danger':'neutral'}>
       {candOk&&!baseOk?'改善':candOk?'零回归':'待改进'}
      </Tag>
     </Button>
    </li>
   })}</ul>

   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={busy} onClick={()=>sendToChat(
     `针对 Skill 提案 ${compactRef(detail.proposalId)} 的用例 ${safeIdx+1}（${currentCase?.scope??''}），请按以下问题继续修订补丁：`
    )}>带此用例回对话修订</Button>
    <Button size="sm" variant="outline" disabled={busy} onClick={()=>void inspectProposal(detail.proposalId,detail.revision,true)}>重跑沙箱验证</Button>
    {detail.status!=='signed'&&<Button size="sm" variant="primary" disabled={busy} onClick={()=>void approveProposal(detail)}>批准并启用补丁</Button>}
   </div>
  </section>}
 </div>
}
