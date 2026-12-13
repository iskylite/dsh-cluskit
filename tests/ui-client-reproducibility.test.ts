import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {root} from '../scripts/prepare-bundle.ts'

// Render in separate processes without touching the live profile's watched dist.
it('renders the same DSH browser factory from different launch directories',()=>{
  const script=pathToFileURL(join(root,'scripts/build-ui-client.ts')).href
  const probe=`
    import {createHash} from 'node:crypto'
    import {renderUiClient} from ${JSON.stringify(script)}
    const factory=await renderUiClient()
    if(!factory.startsWith('window.__ModuleLoader__.load('))throw Error('Missing DSH factory')
    console.log(createHash('sha256').update(factory).digest('hex'))
  `
  const digest=(cwd:string)=>execFileSync(process.execPath,['--input-type=module','--eval',probe],{cwd,encoding:'utf8'}).trim()
  expect(digest(join(root,'tests'))).toBe(digest(root))
})
