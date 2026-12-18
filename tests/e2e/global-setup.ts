import { buildPlugins, verifyPluginBuild } from '../../scripts/build-plugins.ts'
import { prepareBundle } from '../../scripts/prepare-bundle.ts'

/** Build the shared bundle and plugin outputs once before Playwright starts workers. */
export default async function globalSetup(): Promise<void> {
  prepareBundle()
  if (process.env.CLUSKIT_GATE_BUILT === '1') verifyPluginBuild()
  else buildPlugins()
  process.env.CLUSKIT_SKIP_BUILD = '1'
}
