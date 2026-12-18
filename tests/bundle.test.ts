import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { bundle, nativeRow, prepareBundle, root, selectCompactionBackend, stripNativeManager } from '../scripts/prepare-bundle.ts'
import { installProfile } from '../scripts/install-profile.ts'
const dirs:string[]=[]
function temp(){const dir=mkdtempSync(join(tmpdir(),'cluskit-profile-test-')); dirs.push(dir); return dir}
afterEach(()=>{for(const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true})})
describe('pinned host profiles',()=>{
  it('preserves all six upstream layers byte-for-byte except the exact MCP and preset-local compaction registration rows',()=>{
    prepareBundle()
    const upstream=join(root,'third_party/deepseek-harness/packages/bundle/web-app')
    const manifest=JSON.parse(readFileSync(join(upstream,'package.json'),'utf8'))
    for (const path of manifest.dsh.bundle.patch as string[]) {
      const text=readFileSync(join(upstream,path),'utf8')
      expect(readFileSync(join(bundle,'dist',path),'utf8')).toBe(path==='./cordis.patch.yml'?text.replace(nativeRow,''):text.replace("name: '@deepseek-ai/dsh-compaction-basic'","name: '@cluskit/plugin-rsi-eval/native-compaction'"))
    }
  })
  it('refuses a changed or duplicated registration',()=>{
    expect(()=>stripNativeManager('')).toThrow('missing')
    expect(()=>selectCompactionBackend('')).toThrow('missing')
    expect(()=>stripNativeManager(nativeRow+nativeRow)).toThrow('ambiguous')
  })
  it('never overwrites an unrelated profile',()=>{
    const home=temp(), dir=join(home,'profiles','cluskit-web')
    mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,'package.json'),'{"private":true}')
    expect(()=>installProfile(home,'cluskit-web')).toThrow('already exists')
    expect(readFileSync(join(dir,'package.json'),'utf8')).toBe('{"private":true}')
    expect(existsSync(join(dir,'node_modules'))).toBe(false)
  })
  it('retains the private Electron host (not a second Web profile)',()=>{
    const home=temp(), path=installProfile(home,'cluskit-desktop')
    expect(path).toBe(join(home,'profiles','desktop'))
    const manifest=JSON.parse(readFileSync(join(path,'package.json'),'utf8'))
    expect(manifest.dsh.profile.bundles).toEqual(['@deepseek-ai/dsh-base','@cluskit/bundle-cluskit','@deepseek-ai/dsh-desktop-host'])
  })
  it('real dsh composes exactly one fail-closed replacement, no raw manager, and the native Web shell',()=>{
    const home=temp()
    expect(installProfile(home,'cluskit-web')).toBe(installProfile(home,'cluskit-web'))
    const dump=spawnSync(join(root,'node_modules/.bin/dsh'),['--profile','cluskit-web','--dump-config'],{env:{...process.env,DSH_HOME:home},encoding:'utf8'})
    expect(dump.status,dump.stderr).toBe(0)
    expect(dump.stderr).not.toMatch(/skipping|skipped|mismatch|not found/i)
    expect(dump.stdout.match(/^\s*- id: mcp-manager\s*$/gmu)).toHaveLength(1)
    expect(dump.stdout).toContain("id: mcp-manager\n  name: '@cluskit/plugin-ops-mcp'\n  inject:\n    - cluskitDb\n    - tools\n    - agents\n    - typert")
    expect(dump.stdout).not.toContain("name: '@deepseek-ai/dsh-mcp-manager'")
    expect(dump.stdout).toContain("name: '@deepseek-ai/dsh-web-app/startup'")
  },20_000)
})

it('keeps the complete official Web configuration and only appends six Cluskit plugins',()=>{
  const home=temp()
  const dump=(args:string[])=>{
    const result=spawnSync(join(root,'node_modules/.bin/dsh'),['--profile','web',...args,'--dump-config'],
      {env:{...process.env,DSH_HOME:home},encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
    return result.stdout
  }
  const native=dump([]),installed=dump(['--patch',join(bundle,'plugin.patch.yml')])
  expect(installed.startsWith(native)).toBe(true)
  const extra=installed.slice(native.length)
  expect(extra.match(/^- id: .+$/gmu)).toEqual([
    '- id: cluskit-ops-store','- id: cluskit-mcp-manager','- id: cluskit-ledger',
    '- id: cluskit-ops-engine','- id: cluskit-rsi-eval','- id: cluskit-ops-ui',
  ])
  expect(extra).not.toContain('standalone:')
},20_000)
