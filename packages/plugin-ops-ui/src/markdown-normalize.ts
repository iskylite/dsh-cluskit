const CJK_PUNCT_BEFORE = /[。！？；：）]$/u
const CJK_CHAR_AFTER = /^[\u4e00-\u9fff]/u
const MD_BLOCK_AFTER = /^(?:[-*+] |\d+\.\s|#{1,6}\s|> |\| |```)/u

function isWindowsDrivePrefix(text: string, slashIndex: number): boolean {
  return (
    slashIndex >= 2 &&
    /[A-Za-z]/u.test(text[slashIndex - 2]!) &&
    text[slashIndex - 1] === ':' &&
    (slashIndex === 2 || !/[A-Za-z0-9_]/u.test(text[slashIndex - 3]!))
  )
}

function escapedNewlineLength(text: string, index: number): number {
  if (text[index] !== '\\') return 0
  if (text[index + 1] === 'r' && text[index + 2] === '\\' && text[index + 3] === 'n') return 4
  if (text[index + 1] === 'n') return 2
  return 0
}

function countBackslashesBefore(text: string, index: number): number {
  let count = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) count++
  return count
}

function isEscapedNewlineCandidate(text: string, index: number): number {
  const len = escapedNewlineLength(text, index)
  if (!len) return 0
  if (countBackslashesBefore(text, index) % 2 === 1) return 0
  if (isWindowsDrivePrefix(text, index)) return 0
  return len
}

function countBacktickRun(text: string, index: number): number {
  let len = 0
  while (text[index + len] === '`') len++
  return len
}

function findClosingBackticks(text: string, start: number, tickLen: number): number {
  let i = start
  while (i < text.length) {
    if (text[i] === '`') {
      const run = countBacktickRun(text, i)
      if (run === tickLen) return i
      i += run
    } else {
      i++
    }
  }
  return -1
}

function normalizeUnescapedSingleLine(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '`') {
      const run = countBacktickRun(text, i)
      if (run === 1 || run === 2) {
        const close = findClosingBackticks(text, i + run, run)
        if (close !== -1) {
          out += text.slice(i, close + run)
          i = close + run
          continue
        }
      }
      out += text.slice(i, i + run)
      i += run
      continue
    }
    const len = isEscapedNewlineCandidate(text, i)
    if (len) {
      out += '\n'
      i += len
      continue
    }
    out += text[i]
    i++
  }
  return out
}

function shouldConvertMixedNewline(text: string, start: number, firstLen: number): number {
  let runEnd = start + firstLen
  let count = 1
  for (;;) {
    const nextLen = isEscapedNewlineCandidate(text, runEnd)
    if (!nextLen) break
    runEnd += nextLen
    count++
  }
  if (count >= 2) return runEnd
  const after = text.slice(runEnd)
  if (MD_BLOCK_AFTER.test(after) || CJK_CHAR_AFTER.test(after)) return runEnd
  const before = start > 0 ? text[start - 1]! : ''
  if (before && CJK_PUNCT_BEFORE.test(before)) return runEnd
  return 0
}

function normalizeMixedLineText(segment: string): string {
  let out = ''
  let i = 0
  while (i < segment.length) {
    if (segment[i] === '`') {
      const run = countBacktickRun(segment, i)
      const close = findClosingBackticks(segment, i + run, run)
      if (close !== -1) {
        out += segment.slice(i, close + run)
        i = close + run
        continue
      }
      out += segment.slice(i, i + run)
      i += run
      continue
    }
    const len = isEscapedNewlineCandidate(segment, i)
    if (len) {
      const runEnd = shouldConvertMixedNewline(segment, i, len)
      if (runEnd > i) {
        let j = i
        while (j < runEnd) {
          const step = escapedNewlineLength(segment, j)
          out += '\n'
          j += step
        }
        i = runEnd
        continue
      }
      out += segment.slice(i, i + len)
      i += len
      continue
    }
    out += segment[i]
    i++
  }
  return out
}

function normalizeMultiline(text: string): string {
  const parts = text.match(/[^\r\n]*\r?\n|[^\r\n]+/gu)
  if (!parts) return text
  let out = ''
  let fenceChar = ''
  let fenceLen = 0
  for (const part of parts) {
    const lineMatch = part.match(/^([^\r\n]*)(\r?\n)?$/u)
    const content = lineMatch?.[1] ?? part
    const ending = lineMatch?.[2] ?? ''
    if (!fenceChar) {
      const open = content.match(/^ {0,3}(`{3,}|~{3,})/u)
      if (open && (open[1]![0] !== '`' || !content.slice(open[0].length).includes('`'))) {
        fenceChar = open[1]![0]!
        fenceLen = open[1]!.length
        out += part
        continue
      }
      out += normalizeMixedLineText(content) + ending
    } else {
      const close = content.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/u)
      if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
        fenceChar = ''
        fenceLen = 0
      }
      out += part
    }
  }
  return out
}

/**
 * Restores literal double-escaped newline sequences (`\\n`, `\\r\\n`) emitted
 * inside JSON tool arguments while preserving code spans, fenced code blocks,
 * escaped backslashes (`\\\\n`), and Windows drive paths (`C:\\new`).
 */
export function normalizeEscapedNewlines(text: string): string {
  if (!text.includes('\\n') && !text.includes('\\r')) return text
  return /[\r\n]/u.test(text) ? normalizeMultiline(text) : normalizeUnescapedSingleLine(text)
}

const MD_CURRENT_STRUCTURAL_LINE = /^ {0,3}(?:\||#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|(?:[-*_][ \t]*){3,}$|\[[^\]]+\]:)/u
const MD_NEXT_BLOCK_OR_INDENT = /^(?: {0,3}(?:\||#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|[-*+] |\d+[.)] |(?:[-*_][ \t]*){3,}$|\[[^\]]+\]:)|(?: {2,}|\t))/u

/**
 * Render-only Markdown preparation: restores escaped newlines and converts
 * soft line breaks between ordinary prose lines into GFM hard breaks (`  \n`),
 * leaving fenced code blocks, tables, lists, headings, blockquotes, and
 * explicit breaks untouched.
 */
export function formatMarkdownForDisplay(text: string): string {
  const normalized = normalizeEscapedNewlines(text)
  if (!normalized.includes('\n') && !normalized.includes('\r')) return normalized
  const parts = normalized.match(/[^\r\n]*\r?\n|[^\r\n]+/gu)
  if (!parts || parts.length < 2) return normalized
  let out = ''
  let fenceChar = ''
  let fenceLen = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    const lineMatch = part.match(/^([^\r\n]*)(\r?\n)?$/u)
    const content = lineMatch?.[1] ?? part
    const ending = lineMatch?.[2] ?? ''
    if (!fenceChar) {
      const open = content.match(/^ {0,3}(`{3,}|~{3,})/u)
      if (open && (open[1]![0] !== '`' || !content.slice(open[0].length).includes('`'))) {
        fenceChar = open[1]![0]!
        fenceLen = open[1]!.length
        out += part
        continue
      }
      if (!ending || i === parts.length - 1) {
        out += part
        continue
      }
      const nextPart = parts[i + 1]!
      const nextMatch = nextPart.match(/^([^\r\n]*)(?:\r?\n)?$/u)
      const nextContent = nextMatch?.[1] ?? nextPart
      const isBlank = !content.trim()
      const nextIsBlank = !nextContent.trim()
      const alreadyHardBreak = content.endsWith('  ') || content.endsWith('\\')
      if (
        isBlank ||
        nextIsBlank ||
        alreadyHardBreak ||
        MD_CURRENT_STRUCTURAL_LINE.test(content) ||
        MD_NEXT_BLOCK_OR_INDENT.test(nextContent)
      ) {
        out += part
      } else {
        out += content + '  ' + ending
      }
    } else {
      const close = content.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/u)
      if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
        fenceChar = ''
        fenceLen = 0
      }
      out += part
    }
  }
  return out
}
