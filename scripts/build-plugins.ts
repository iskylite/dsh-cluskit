import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {root} from './prepare-bundle.ts'

// Host packages and isolated Node crash tests resolve published workspace entry points, not
// Vitest aliases. Build dependencies first so a fresh checkout has the same executable graph.
export const runtimePlugins=['plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'] as const
export function buildPlugins(plugins:readonly string[]=runtimePlugins){
  execFileSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'--build','--stopBuildOnErrors',
    ...plugins.map(name=>join(root,'packages',name,'tsconfig.json'))],{stdio:'inherit'})
  if(plugins.includes('plugin-ops-ui'))execFileSync(process.execPath,[join(root,'scripts/build-ui-client.ts')],{stdio:'inherit'})
}
if(import.meta.main)buildPlugins()
