import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip, type TooltipSide } from '@deepseek-ai/dsh-client-ui-primitives'
import './overflow-tooltip.css'

const HOVER_DELAY_MS = 250
const DEFAULT_MAX_WIDTH = 360
const DEFAULT_GAP = 8
const DEFAULT_MARGIN = 12
const MAX_ANCESTOR_DEPTH = 6
const CLUSKIT_SCOPE_SELECTOR = [
  '[data-cluskit-session-ui]',
  '[data-cluskit-task-drawer]',
  '[data-cluskit-flow-drawer]',
  '[data-cluskit-panel-session]',
  '[data-testid^="cluskit-"]',
  '[data-testid^="entity-detail"]',
  '[class*="cluskit-"]',
  '[class*="ck-"]',
  '[class*="ckm-"]',
].join(', ')
const SKIP_ANCESTOR_SELECTOR = 'input, textarea, select, [contenteditable="true"], [role="tooltip"], [data-cluskit-overflow-managed]'
const STASHED_TITLE_ATTR = 'data-cluskit-stashed-title'

export type OverflowTooltipProps = {
  label: string
  side?: TooltipSide
  align?: 'center' | 'end'
  delayMs?: number
  maxWidth?: number
  disabled?: boolean
  children: ComponentProps<typeof Tooltip>['children']
}

/**
 * Reusable single-line overflow tooltip built on DSH's native `Tooltip`.
 * Renders the bubble in a portal only when the anchor or a descendant clips horizontally.
 */
export function OverflowTooltip({
  label,
  side = 'top',
  align = 'center',
  delayMs = HOVER_DELAY_MS,
  maxWidth = DEFAULT_MAX_WIDTH,
  disabled = false,
  children,
}: OverflowTooltipProps) {
  return (
    <Tooltip
      label={label}
      onlyWhenClipped
      portal
      side={side}
      align={align}
      delayMs={delayMs}
      maxWidth={maxWidth}
      disabled={disabled || !label}
    >
      {children}
    </Tooltip>
  )
}

function isElementLike(node: unknown): node is HTMLElement {
  if (typeof HTMLElement !== 'undefined') return node instanceof HTMLElement
  return Boolean(node && typeof node === 'object' && 'nodeType' in node && (node as { nodeType: number }).nodeType === 1)
}

/**
 * Whether `el` belongs to a Cluskit UI surface (or an expanded Cluskit task/flow row
 * inside DSH's native `ActivitySection`, where DSH disables its own `HoverCard`).
 */
export function isCluskitOverflowScope(el: Element): boolean {
  if (el.matches('[data-activity-text]')) {
    const row = el.closest('[data-activity-row][data-expanded="true"]')
    const id = row?.getAttribute('data-activity-row') ?? ''
    return id.startsWith('task:') || id.startsWith('flow:')
  }
  return el.closest(CLUSKIT_SCOPE_SELECTOR) !== null
}

/**
 * Walk up from an event target to find the nearest horizontally clipped Cluskit label.
 */
export function findClippedOverflowTarget(
  start: EventTarget | null,
  getStyle?: (el: Element) => CSSStyleDeclaration,
): { el: HTMLElement; label: string } | null {
  if (!isElementLike(start)) return null
  if (start.closest(SKIP_ANCESTOR_SELECTOR)) return null

  const body = typeof document !== 'undefined' ? document.body : null
  const resolveStyle = getStyle ?? (typeof window !== 'undefined' ? (el: Element) => window.getComputedStyle(el) : undefined)
  if (!resolveStyle) return null

  let current: HTMLElement | null = start
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && current && current !== body; depth += 1) {
    if (!current.hasAttribute('aria-describedby') && isCluskitOverflowScope(current)) {
      if (current.scrollWidth > current.clientWidth + 1) {
        const style = resolveStyle(current)
        const clipsHorizontally = style.textOverflow === 'ellipsis'
          || style.overflowX === 'hidden'
          || style.overflowX === 'clip'
        if (clipsHorizontally) {
          const hasExplicitLabel = current.hasAttribute('data-overflow-label')
          const compactEnough = style.textOverflow === 'ellipsis'
            || hasExplicitLabel
            || (current.childElementCount <= 4 && current.clientHeight > 0 && current.clientHeight <= 64)
          if (compactEnough) {
            const raw = current.getAttribute('data-overflow-label')
              || current.getAttribute(STASHED_TITLE_ATTR)
              || current.getAttribute('title')
              || current.textContent
              || ''
            const label = raw.replace(/\s+/gu, ' ').trim()
            if (label) return { el: current, label }
          }
        }
      }
    }
    current = current.parentElement
  }
  return null
}

/**
 * Find an icon-only Cluskit button so `OverflowTooltipHost` renders a unified
 * DSH Tooltip instead of relying on delayed native browser `title` popups.
 */
export function findIconButtonTooltipTarget(
  start: EventTarget | null,
): { el: HTMLElement; label: string } | null {
  if (!isElementLike(start)) return null
  if (start.closest(SKIP_ANCESTOR_SELECTOR)) return null
  const btn = start.closest<HTMLElement>('button')
  if (!btn) return null
  if (btn.closest(SKIP_ANCESTOR_SELECTOR)) return null
  if (btn.hasAttribute('aria-describedby')) return null
  if (!isCluskitOverflowScope(btn)) return null
  const visibleText = (btn.textContent ?? '').replace(/\s+/gu, '')
  if (visibleText !== '') return null
  const hasIcon = btn.childElementCount > 0 || (typeof btn.querySelector === 'function' && btn.querySelector('svg') !== null)
  if (!hasIcon) return null
  const raw = btn.getAttribute('data-overflow-label')
    || btn.getAttribute(STASHED_TITLE_ATTR)
    || btn.getAttribute('title')
    || btn.getAttribute('aria-label')
    || ''
  const label = raw.replace(/\s+/gu, ' ').trim()
  return label ? { el: btn, label } : null
}

export interface OverflowTipRect {
  left: number
  right: number
  top: number
  bottom: number
  width: number
}

export interface OverflowTipSize {
  width: number
  height: number
}

/**
 * Place the tooltip centered above the anchor, flipping below if the top edge would clip,
 * and clamping both axes within viewport margins.
 */
export function computeOverflowTipPosition(
  anchor: OverflowTipRect,
  bubble: OverflowTipSize,
  viewport: OverflowTipSize,
  gap = DEFAULT_GAP,
  margin = DEFAULT_MARGIN,
): { left: number; top: number; side: 'top' | 'bottom' } {
  const preferredTop = anchor.top - gap - bubble.height
  const side: 'top' | 'bottom' = preferredTop < margin ? 'bottom' : 'top'
  const rawTop = side === 'top' ? preferredTop : anchor.bottom + gap
  const rawLeft = anchor.left + anchor.width / 2 - bubble.width / 2
  const maxLeft = Math.max(margin, viewport.width - margin - bubble.width)
  const maxTop = Math.max(margin, viewport.height - margin - bubble.height)
  return {
    left: Math.min(Math.max(margin, rawLeft), maxLeft),
    top: Math.min(Math.max(margin, rawTop), maxTop),
    side,
  }
}

// Singleton host coordination so mounting in multiple persistent slots never duplicates listeners.
let activeHostOwner: symbol | null = null
const hostCandidates = new Set<() => void>()

function claimHostOwnership(owner: symbol, onPromote: () => void): boolean {
  hostCandidates.add(onPromote)
  if (activeHostOwner === null || activeHostOwner === owner) {
    activeHostOwner = owner
    return true
  }
  return false
}

function releaseHostOwnership(owner: symbol, onPromote: () => void): void {
  hostCandidates.delete(onPromote)
  if (activeHostOwner === owner) {
    activeHostOwner = null
    for (const promote of hostCandidates) {
      promote()
      break
    }
  }
}

type TipState = {
  el: HTMLElement
  label: string
}

/**
 * Delegated singleton tooltip host covering all single-line clipped text across
 * Cluskit plugin surfaces and expanded DSH ActivitySection task/flow rows.
 */
export function OverflowTooltipHost() {
  const [isOwner, setIsOwner] = useState(false)
  const [tip, setTip] = useState<TipState | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; side: 'top' | 'bottom'; measured: boolean }>({
    left: 0,
    top: 0,
    side: 'top',
    measured: false,
  })
  const bubbleRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const owner = Symbol('cluskit-overflow-tooltip-host')
    const onPromote = () => setIsOwner(true)
    if (claimHostOwnership(owner, onPromote)) setIsOwner(true)
    return () => {
      releaseHostOwnership(owner, onPromote)
    }
  }, [])

  useEffect(() => {
    if (!isOwner || typeof document === 'undefined' || typeof window === 'undefined') return

    const stashedTitles = new WeakMap<Element, string>()
    const stashedElements = new Set<Element>()
    let timer: ReturnType<typeof setTimeout> | null = null
    let pendingEl: HTMLElement | null = null
    let activeEl: HTMLElement | null = null
    let hoverActive = false
    let focusActive = false

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      pendingEl = null
    }

    const restoreTitles = () => {
      for (const el of stashedElements) {
        const original = stashedTitles.get(el)
        if (original !== undefined) {
          el.setAttribute('title', original)
          el.removeAttribute(STASHED_TITLE_ATTR)
          stashedTitles.delete(el)
        }
      }
      stashedElements.clear()
    }

    const stashTitleFor = (el: HTMLElement, label: string) => {
      const candidates: Element[] = [el]
      const control = el.closest('button, a')
      if (control && control !== el) candidates.push(control)
      for (const node of candidates) {
        if (stashedElements.has(node)) continue
        const current = node.getAttribute('title')
        if (!current) continue
        if (node === el || current.replace(/\s+/gu, ' ').trim() === label) {
          stashedTitles.set(node, current)
          node.setAttribute(STASHED_TITLE_ATTR, current)
          node.removeAttribute('title')
          stashedElements.add(node)
        }
      }
    }

    const dismiss = () => {
      clearTimer()
      hoverActive = false
      focusActive = false
      activeEl = null
      restoreTitles()
      setTip(null)
    }

    const showNow = (target: TipState) => {
      if (activeEl && activeEl !== target.el) restoreTitles()
      stashTitleFor(target.el, target.label)
      activeEl = target.el
      setPos(prev => ({ ...prev, measured: false }))
      setTip(target)
    }

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      if (typeof window.matchMedia === 'function' && !window.matchMedia('(any-hover: hover)').matches) return
      const match = findClippedOverflowTarget(event.target) ?? findIconButtonTooltipTarget(event.target)
      if (!match) {
        if (pendingEl !== null) clearTimer()
        if (hoverActive && !focusActive) {
          hoverActive = false
          activeEl = null
          restoreTitles()
          setTip(null)
        }
        return
      }
      if (match.el === activeEl || match.el === pendingEl) return
      clearTimer()
      restoreTitles()
      stashTitleFor(match.el, match.label)
      pendingEl = match.el
      hoverActive = true
      timer = setTimeout(() => {
        timer = null
        pendingEl = null
        showNow(match)
      }, HOVER_DELAY_MS)
    }

    const onPointerOut = (event: PointerEvent) => {
      const current = pendingEl ?? activeEl
      if (!current) return
      const related = event.relatedTarget as Node | null
      if (related && current.contains(related)) return
      if (pendingEl === current) clearTimer()
      hoverActive = false
      if (!focusActive) {
        activeEl = null
        restoreTitles()
        setTip(null)
      }
    }

    const onFocusIn = (event: FocusEvent) => {
      const targetEl = event.target
      if (!isElementLike(targetEl)) return
      let focusVisible = true
      try {
        focusVisible = targetEl.matches(':focus-visible')
      } catch {
        focusVisible = true
      }
      if (!focusVisible) return
      const match = findClippedOverflowTarget(targetEl) ?? findIconButtonTooltipTarget(targetEl)
      if (!match) return
      clearTimer()
      focusActive = true
      showNow(match)
    }

    const onFocusOut = () => {
      focusActive = false
      if (!hoverActive) {
        clearTimer()
        activeEl = null
        restoreTitles()
        setTip(null)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }

    const onDismiss = () => dismiss()

    document.addEventListener('pointerover', onPointerOver, true)
    document.addEventListener('pointerout', onPointerOut, true)
    document.addEventListener('pointerdown', onDismiss, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('scroll', onDismiss, true)
    window.addEventListener('blur', onDismiss)

    return () => {
      document.removeEventListener('pointerover', onPointerOver, true)
      document.removeEventListener('pointerout', onPointerOut, true)
      document.removeEventListener('pointerdown', onDismiss, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('blur', onDismiss)
      dismiss()
    }
  }, [isOwner])

  useLayoutEffect(() => {
    if (!tip || !bubbleRef.current || typeof window === 'undefined') return
    const anchorRect = tip.el.getBoundingClientRect()
    const bubbleRect = bubbleRef.current.getBoundingClientRect()
    const next = computeOverflowTipPosition(
      anchorRect,
      { width: bubbleRect.width, height: bubbleRect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setPos({ ...next, measured: true })
  }, [tip])

  if (!isOwner || !tip || typeof document === 'undefined') return null
  return createPortal(
    <span
      ref={bubbleRef}
      className="cluskit-overflow-tip"
      role="tooltip"
      data-side={pos.side}
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        visibility: pos.measured ? 'visible' : 'hidden',
      }}
    >
      {tip.label}
    </span>,
    document.body,
  )
}
