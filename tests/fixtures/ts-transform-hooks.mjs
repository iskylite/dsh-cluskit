// Node 26 removed --experimental-transform-types. This test-only hook runs the
// TypeScript compiler's transpile in place, so fixtures can import the current
// source (including parameter properties) without rebuilding shared dist or
// copying modules away from their import.meta.dirname-relative assets.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import ts from 'typescript'

if (typeof registerHooks !== 'function') throw new Error('registerHooks unavailable')

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !/\.(ts|tsx|mts)$/u.test(new URL(url).pathname)) return nextLoad(url, context)
    const file = fileURLToPath(url)
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        verbatimModuleSyntax: false,
        isolatedModules: true,
      },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})
