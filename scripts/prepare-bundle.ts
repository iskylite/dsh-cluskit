/** Materialize the pinned, unmodified upstream Web surface with its single MCP registration and four preset-local compaction backends selected by the product. */
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import {writeGeneratedFile} from './write-generated-file.ts'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const bundle = join(root, 'packages/bundle-cluskit')
const source = join(root, 'third_party/deepseek-harness/packages/bundle/web-app')
const pins: Readonly<Record<string,string>> = {
  'cordis.patch.yml':'de124339d49f109024e597c6e0483752d47f073679e55ac2618f7691a17844d4',
  'presets/standard.patch.yml':'c218f397bd59dc25064388c06e0940d21d6bf303bb8e2575c23eda283fbb6a2a',
  'presets/ptc.patch.yml':'a87b09dd0b757a410afd149991a449e4c35c4f30c672d4e475fc87bf510a2c97',
  'presets/minimal.patch.yml':'a2a9ba1c9c392a45466708f18bc0aefbf300577f9b544dc06049f73a8a5b3267',
  'presets/cordis.patch.yml':'e746052974e7482f1c7f34bae3e3866cdd2c9e3bd7b5a9b7cc4ce0fed91c7ef4'
}
export const nativeRow = "    - id: mcp-manager\n      name: '@deepseek-ai/dsh-mcp-manager'\n      inject: [credentials]\n"
export function stripNativeManager(text: string): string {
  if (text.split(nativeRow).length !== 2) throw new Error('Pinned Web MCP registration is missing, changed or ambiguous')
  return text.replace(nativeRow,'')
}
// Web disables its root compactor. Each of the four presets has its own scoped
// service and keeps its upstream hooks, options and region implementation.
const nativeCompactionRow = "              - id: compaction-basic\n                name: '@deepseek-ai/dsh-compaction-basic'\n"
export function selectCompactionBackend(text:string):string {
  if(text.split(nativeCompactionRow).length!==2)throw Error('Pinned preset compaction registration is missing, changed or ambiguous')
  return text.replace(nativeCompactionRow,nativeCompactionRow.replace('@deepseek-ai/dsh-compaction-basic','@cluskit/plugin-rsi-eval/native-compaction'))
}
export function prepareBundle(): void {
  const manifest = JSON.parse(readFileSync(join(source,'package.json'),'utf8'))
  const paths = Object.keys(pins)
  if (manifest.version !== '0.2.3-alpha.4' || JSON.stringify(manifest.dsh.bundle.patch) !== JSON.stringify(paths.map(p=>'./'+p))) {
    throw new Error('Pinned Web bundle version or ordered layers changed')
  }
  const outputs = paths.map(path => {
    const text = readFileSync(join(source,path),'utf8')
    if (createHash('sha256').update(text).digest('hex') !== pins[path]) throw new Error('Unexpected upstream patch: '+path)
    return [join(bundle,'dist',path),path === 'cordis.patch.yml' ? stripNativeManager(text) : selectCompactionBackend(text)] as const
  })
  for (const [dest, text] of outputs) {
    mkdirSync(dirname(dest),{recursive:true})
    writeGeneratedFile(dest,text)
  }
}
if (import.meta.main) prepareBundle()
