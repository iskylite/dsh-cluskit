import {fileURLToPath} from 'node:url'
import {defineConfig} from 'vitest/config'
const plugins=['plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops']
export default defineConfig({
  resolve:{alias:plugins.map(name=>({
    find:'@clusclaw/'+name,replacement:fileURLToPath(new URL('./packages/'+name+'/src/index.ts',import.meta.url))
  }))},
  test:{include:['tests/**/*.test.ts','packages/**/*.test.ts']}
})
