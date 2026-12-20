import { MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import { formatMarkdownForDisplay } from '../src/markdown-normalize.ts'

const labels: MarkdownLabels = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '注释',
}

export function OpsMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return <MarkdownText text={formatMarkdownForDisplay(text)} streaming={streaming} labels={labels} variant="compact" omitHtml />
}
