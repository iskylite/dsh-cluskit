/** Materialize the pinned, unmodified upstream Web surface with its single MCP registration and five preset-local compaction backends selected by the product. */
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import {writeGeneratedFile} from './write-generated-file.ts'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const bundle = join(root, 'packages/bundle-cluskit')
const source = join(root, 'third_party/deepseek-harness/packages/bundle/web-app')
const pins: Readonly<Record<string,string>> = {
  'cordis.patch.yml':'b35257903a28d7a94f44539cf0a05b4b8b8163165e52b98fab295323cb704773',
  'cua.patch.yml':'bcb1a6f3b1fffc8f476e2ca4982550e982f27a662aba35e9d4302dc86460bdb9',
  'presets/standard.patch.yml':'c218f397bd59dc25064388c06e0940d21d6bf303bb8e2575c23eda283fbb6a2a',
  'presets/chat.patch.yml':'e111a73d35aadc0d0368f1022a25dc62cfb3556a23e652c24fa075518447b836',
  'presets/ptc.patch.yml':'79beac32279a727eb87dff00d0711b0ab993bd2ce079a93c503144692b28f92a',
  'presets/minimal.patch.yml':'fe16a3f788cda556b6c03029e4310a01e666ba749a26eca657911a1e3a71afc2',
  'presets/cordis.patch.yml':'43cdb2f654f0cc19da79da62cd3940215114b3ca298321ca6b1ec33aedccd3ca'
}
export const nativeRow = "    - id: mcp-manager\n      name: '@deepseek-ai/dsh-mcp-manager'\n      inject: [credentials]\n"
export function stripNativeManager(text: string): string {
  if (text.split(nativeRow).length !== 2) throw new Error('Pinned Web MCP registration is missing, changed or ambiguous')
  return text.replace(nativeRow,'')
}
// Web disables its root compactor. Each of the five presets has its own scoped
// service and keeps its upstream hooks, options and region implementation.
const nativeCompactionRow = "              - id: compaction-basic\n                name: '@deepseek-ai/dsh-compaction-basic'\n"
export function selectCompactionBackend(text:string):string {
  if(text.split(nativeCompactionRow).length!==2)throw Error('Pinned preset compaction registration is missing, changed or ambiguous')
  return text.replace(nativeCompactionRow,nativeCompactionRow.replace('@deepseek-ai/dsh-compaction-basic','@cluskit/plugin-rsi-eval/native-compaction'))
}
export function prepareBundle(): void {
  const manifest = JSON.parse(readFileSync(join(source,'package.json'),'utf8'))
  const paths = Object.keys(pins)
  const expectedDshVersion = JSON.parse(readFileSync(join(root,'third_party/deepseek-harness/package.json'),'utf8')).version
  if (manifest.version !== expectedDshVersion || JSON.stringify(manifest.dsh.bundle.patch) !== JSON.stringify(paths.map(p=>'./'+p))) {
    throw new Error('Pinned Web bundle version or ordered layers changed')
  }
  const outputs = paths.map(path => {
    const text = readFileSync(join(source,path),'utf8')
    if (createHash('sha256').update(text).digest('hex') !== pins[path]) throw new Error('Unexpected upstream patch: '+path)
    return [join(bundle,'dist',path),path === 'cordis.patch.yml' ? stripNativeManager(text) : path === 'cua.patch.yml' ? text : selectCompactionBackend(text)] as const
  })
  for (const [dest, text] of outputs) {
    mkdirSync(dirname(dest),{recursive:true})
    writeGeneratedFile(dest,text)
  }
}
if (import.meta.main) prepareBundle()
