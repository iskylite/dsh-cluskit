import { createHash } from 'node:crypto'
import { CLUSTER_MAX_TARGETS } from './limits.ts'

export type TargetSelector =
  | { kind: 'nodeset'; expr: string; memberCount: number; memberDigest: string }
  | { kind: 'topology_scope'; parentRef: string; role?: string; memberCount: number; memberDigest: string }
  | { kind: 'explicit'; refs: string[]; memberCount: number; memberDigest: string }

export function digestTargets(refs: readonly string[]): string {
  const sorted = [...new Set(refs)].sort()
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
}

function expandBracketPart(part: string, maxExpand: number): string[] {
  const out: string[] = []
  for (const seg of part.split(',')) {
    const t = seg.trim()
    if (!t) continue
    const range = t.match(/^(\d+)-(\d+)$/)
    if (range) {
      const startStr = range[1]!
      const endStr = range[2]!
      const start = Number(startStr)
      const end = Number(endStr)
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
        throw new Error('invalid_nodeset_range')
      }
      if (out.length + (end - start + 1) > maxExpand) {
        throw new Error('nodeset_expand_limit_exceeded')
      }
      const padded = startStr.length > 1 && startStr.startsWith('0')
      const width = padded ? startStr.length : 0
      for (let i = start; i <= end; i++) {
        out.push(width > 0 ? String(i).padStart(width, '0') : String(i))
      }
    } else {
      if (out.length + 1 > maxExpand) throw new Error('nodeset_expand_limit_exceeded')
      out.push(t)
    }
  }
  return out
}

/**
 * Unfold Cluskit/cluset nodeset expressions into explicit hostnames/IPs.
 * Supports multi-dimensional comma & range syntax, e.g. `p[2,6,7]c[0-9]`,
 * `p[1-250]c[0-9]`, `node[001-032]`.
 */
export function unfoldNodeset(expr: string, maxExpand = CLUSTER_MAX_TARGETS): string[] {
  const results = new Set<string>()
  const parts = splitTopLevelCommas(expr.trim())
  for (const item of parts) {
    const token = item.trim()
    if (!token) continue
    let expanded = ['']
    let pos = 0
    while (pos < token.length) {
      const open = token.indexOf('[', pos)
      if (open === -1) {
        const tail = token.slice(pos)
        expanded = expanded.map(prefix => prefix + tail)
        break
      }
      const close = token.indexOf(']', open + 1)
      if (close === -1) throw new Error('invalid_nodeset_syntax')
      const literal = token.slice(pos, open)
      const choices = expandBracketPart(token.slice(open + 1, close), maxExpand)
      if (expanded.length * choices.length > maxExpand) {
        throw new Error('nodeset_expand_limit_exceeded')
      }
      const next: string[] = []
      for (const prefix of expanded) {
        for (const c of choices) {
          next.push(prefix + literal + c)
        }
      }
      expanded = next
      pos = close + 1
    }
    for (const h of expanded) {
      if (results.size >= maxExpand && !results.has(h)) throw new Error('nodeset_expand_limit_exceeded')
      results.add(h)
    }
  }
  return [...results]
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i))
      start = i + 1
    }
  }
  parts.push(input.slice(start))
  return parts
}

function formatNumberRanges(nums: number[], padWidth: number): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b)
  const fmt = (n: number) => (padWidth > 0 ? String(n).padStart(padWidth, '0') : String(n))
  const ranges: string[] = []
  let i = 0
  while (i < sorted.length) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1]! === sorted[j]! + 1) j++
    if (j === i) ranges.push(fmt(sorted[i]!))
    else if (j === i + 1) ranges.push(`${fmt(sorted[i]!)},${fmt(sorted[j]!)}`)
    else ranges.push(`${fmt(sorted[i]!)}-${fmt(sorted[j]!)}`)
    i = j + 1
  }
  return ranges.length === 1 && !ranges[0]!.includes('-') && !ranges[0]!.includes(',') ? ranges[0]! : `[${ranges.join(',')}]`
}

/**
 * Fold a list of node names into compact Cluskit nodeset syntax.
 * Handles 2D `p<N>c<M>` and 1D `<prefix><N><suffix>` cleanly; folds identical c-sets across p-indices.
 */
export function foldNodeset(names: readonly string[]): string {
  const unique = [...new Set(names.map(x => x.trim()).filter(Boolean))]
  if (unique.length <= 1) return unique[0] ?? ''

  // First try 2D pattern `<prefix1><num1><mid><num2><suffix>` (e.g., p2c0..p2c9, p6c0..p7c9)
  const twoD = new Map<string, { prefix1: string; mid: string; suffix: string; pad1: number; pad2: number; byFirst: Map<number, Set<number>> }>()
  const oneD = new Map<string, { prefix: string; suffix: string; pad: number; nums: number[] }>()
  const leftovers: string[] = []

  for (const name of unique) {
    const m2 = name.match(/^([a-zA-Z_-]+)(\d+)([a-zA-Z_-]+)(\d+)([a-zA-Z0-9._-]*)$/)
    if (m2) {
      const [, p1, n1s, mid, n2s, suf] = m2
      const pad1 = n1s!.length > 1 && n1s!.startsWith('0') ? n1s!.length : 0
      const pad2 = n2s!.length > 1 && n2s!.startsWith('0') ? n2s!.length : 0
      const key = `${p1}\0${mid}\0${suf}\0${pad1}\0${pad2}`
      let bucket = twoD.get(key)
      if (!bucket) {
        bucket = { prefix1: p1!, mid: mid!, suffix: suf!, pad1, pad2, byFirst: new Map() }
        twoD.set(key, bucket)
      }
      const n1 = Number(n1s)
      const n2 = Number(n2s)
      let set = bucket.byFirst.get(n1)
      if (!set) {
        set = new Set()
        bucket.byFirst.set(n1, set)
      }
      set.add(n2)
      continue
    }
    const m1 = name.match(/^(.*?)(\d+)([a-zA-Z._-]*)$/)
    if (m1 && m1[1] !== undefined) {
      const [, prefix, ns, suffix] = m1
      const pad = ns!.length > 1 && ns!.startsWith('0') ? ns!.length : 0
      const key = `${prefix}\0${suffix}\0${pad}`
      let bucket = oneD.get(key)
      if (!bucket) {
        bucket = { prefix: prefix!, suffix: suffix!, pad, nums: [] }
        oneD.set(key, bucket)
      }
      bucket.nums.push(Number(ns))
      continue
    }
    leftovers.push(name)
  }

  const parts: string[] = []
  for (const bucket of twoD.values()) {
    // Group first-indices sharing the exact same second-index expression
    const bySecondExpr = new Map<string, number[]>()
    for (const [n1, n2set] of [...bucket.byFirst.entries()].sort((a, b) => a[0] - b[0])) {
      const secondExpr = formatNumberRanges([...n2set], bucket.pad2)
      const list = bySecondExpr.get(secondExpr) ?? []
      list.push(n1)
      bySecondExpr.set(secondExpr, list)
    }
    for (const [secondExpr, n1s] of bySecondExpr) {
      const firstExpr = formatNumberRanges(n1s, bucket.pad1)
      parts.push(`${bucket.prefix1}${firstExpr}${bucket.mid}${secondExpr}${bucket.suffix}`)
    }
  }
  for (const bucket of oneD.values()) {
    parts.push(`${bucket.prefix}${formatNumberRanges(bucket.nums, bucket.pad)}${bucket.suffix}`)
  }
  parts.push(...leftovers.sort())
  return parts.join(',')
}

export function toTargetSelector(refs: readonly string[]): TargetSelector {
  const unique = [...new Set(refs)].sort()
  const digest = digestTargets(unique)
  if (unique.length <= 4) {
    return { kind: 'explicit', refs: unique, memberCount: unique.length, memberDigest: digest }
  }
  return { kind: 'nodeset', expr: foldNodeset(unique), memberCount: unique.length, memberDigest: digest }
}

export function expandTargetSelector(
  selector: TargetSelector,
  resolveScope?: (parentRef: string, role?: string) => string[],
): string[] {
  if (selector.kind === 'explicit') return [...selector.refs]
  if (selector.kind === 'nodeset') return unfoldNodeset(selector.expr)
  if (!resolveScope) throw new Error('topology_scope_resolver_required')
  return resolveScope(selector.parentRef, selector.role)
}
