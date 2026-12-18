import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, cpSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const mode = process.argv[2]
if (!['full','resume','quick','failed'].includes(mode)) throw Error('Unknown gate mode')
const dir = 'node_modules/.cache/cluskit-gate'
mkdirSync(dir, {recursive:true})
const state = dir + '/state.json'
const output = dir + '/e2e'
const overlap = process.env.CLUSKIT_GATE_PARALLEL === '1'
const cores = availableParallelism()
const workers = process.env.CLUSKIT_E2E_WORKERS || (overlap ? String(Math.max(1,Math.min(3,Math.floor(cores/3)))) : '')
const quick = mode === 'quick'
const failed = mode === 'failed'
const started = Date.now()
const git = (...args) => execFileSync('git',args,{encoding:'utf8',maxBuffer:32*1024*1024})
function fingerprint() {
  const hash = createHash('sha256').update(JSON.stringify([process.version,overlap,workers,process.env.CI,process.env.CLUSKIT_CHROMIUM_EXECUTABLE]))
  const files = git('ls-files','--cached','--others','--exclude-standard','-z','--','.',':(exclude).tmp').split('\0').filter(Boolean)
  for (const file of files.sort()) {
    hash.update(file+'\0')
    if (file === 'third_party/deepseek-harness') {
      const sub = (...args) => git('-C',file,...args)
      hash.update(sub('rev-parse','HEAD'))
      if (sub('status','--porcelain')) return null
    } else if (existsSync(file)) hash.update(createHash('sha256').update(readFileSync(file)).digest())
    else hash.update('deleted')
  }
  return hash.digest('hex')
}
const key = quick || failed ? null : fingerprint()
const previous = existsSync(state) && (failed || mode === 'resume') ? JSON.parse(readFileSync(state)) : {}
const reuse = failed || (key && key === previous.key)
const results = reuse ? previous.results || {} : {}
const seconds = reuse ? previous.seconds || {} : {}
if (failed && !Object.values(results).includes(false)) throw Error('没有失败阶段记录，请先运行 pnpm gate')
function save() {
  if (!quick && !failed) writeFileSync(state,JSON.stringify({key,results,seconds},null,2))
}
function needed(name) {
  return failed ? results[name] === false : results[name] !== true
}
async function run(name,args,env={}) {
  const start = Date.now()
  console.log('[gate]',name,'开始')
  const ok = await new Promise(resolve => {
    const child = spawn(process.execPath,args,{stdio:'inherit',env:{...process.env,...env}})
    child.on('error',error => { console.error(error); resolve(false) })
    child.on('exit',code => resolve(code === 0))
  })
  seconds[name] = (Date.now()-start)/1000
  console.log('[gate]',name,ok?'通过':'失败',seconds[name].toFixed(1)+'s')
  results[name] = ok
  save()
  if (!ok) process.exitCode = 1
  return ok
}
save()
const check = needed('typecheck') && run('typecheck',['node_modules/typescript/bin/tsc','--noEmit','-p','tsconfig.json','--incremental','--tsBuildInfoFile',dir+'/types.tsbuildinfo'])
function unit() {
  const report = dir+'/unit.json'
  let files = []
  if (failed && existsSync(report)) {
    files = JSON.parse(readFileSync(report)).testResults.filter(t=>t.status==='failed').map(t=>t.name)
    if (!files.every(file=>existsSync(file))) files = []
  }
  if (!quick && !failed) writeFileSync(report,'{"testResults":[]}')
  return run('unit',['node_modules/vitest/vitest.mjs','run',...files,
  ...(quick || failed ? [] : ['--reporter=default','--reporter=json','--outputFile.json='+report]),
  ...(quick ? ['--changed','HEAD','--passWithNoTests'] : []),
  ...(overlap ? ['--maxWorkers='+Math.max(1,Math.min(8,cores-Number(workers)-2))] : [])])
}
function browser() {
  const target = failed ? dir+'/retry' : output
  const last = output+'/.last-run.json'
  const filter = failed && existsSync(last) && JSON.parse(readFileSync(last)).failedTests?.length
  if (filter) {
    mkdirSync(target,{recursive:true})
    cpSync(last,target+'/.last-run.json')
  }
  return run('e2e',['node_modules/@playwright/test/cli.js','test','--output',target,...(filter?['--last-failed']:[])],
    {CLUSKIT_GATE_BUILT:'1',CLUSKIT_E2E_WORKERS:failed?'1':workers})
}
const units = needed('unit')
const e2e = !quick && needed('e2e')
if ((units || e2e || needed('build')) && await run('build',['scripts/build-plugins.ts'])) {
  const testing = units && unit()
  if (!overlap) await testing
  await Promise.all([testing,e2e && browser()])
}
await check
if (key && key !== fingerprint()) {
  writeFileSync(state,'{}')
  console.error('运行期间输入发生变化，结果已失效')
  process.exitCode = 1
}
console.log('[gate]',mode,results,((Date.now()-started)/1000).toFixed(1)+'s')
