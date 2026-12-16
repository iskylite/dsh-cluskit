import {availableParallelism} from 'node:os'
import {fileURLToPath} from 'node:url'
import {defineConfig} from 'vitest/config'
const plugins=['plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']
export default defineConfig({
  resolve:{alias:plugins.map(name=>({
    find:'@cluskit/'+name,replacement:fileURLToPath(new URL('./packages/'+name+'/src/index.ts',import.meta.url))
  }))},
  // Gate suites mount independent real SQLite stores and full native hosts. Bound disk contention
  // instead of increasing any test timeout or relaxing crash/authority assertions.
  test:{maxWorkers:Math.min(8,Math.max(1,availableParallelism()-2)),include:['tests/**/*.test.ts','tests/**/*.test.tsx','packages/**/*.test.ts','packages/**/*.test.tsx']}
})
