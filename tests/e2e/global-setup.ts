import { buildPlugins } from '../../scripts/build-plugins.ts'
import { prepareBundle } from '../../scripts/prepare-bundle.ts'

/** Build the shared bundle and plugin outputs once before Playwright starts workers. */
export default async function globalSetup(): Promise<void> {
  prepareBundle()
  buildPlugins()
  process.env.CLUSKIT_SKIP_BUILD = '1'
}
