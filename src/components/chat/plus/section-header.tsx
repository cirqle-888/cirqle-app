'use client'

import { useRef, useState } from 'react'
import { AtSign, ChevronDown, ChevronUp, ChevronsDownUp, ChevronsUpDown, EyeOff, Eye, MoreHorizontal } from 'lucide-react'
import { ActionSheet } from './action-sheet'
import { useStuck } from './use-stuck'

/**
 * A chat-list section heading that folds: tap it to collapse or expand the
 * section. The ⋯ button (on hover; on a phone the list's Sections menu does
 * this) offers the same, plus "Hide section". The heading always carries the
 * section's unread count and, apart, how many of those @mention me, so a folded
 * section still says what is waiting inside. Option/Alt-click folds or unfolds
 * every section at once (like Finder), when onToggleAll is given.
 */
export function SectionHeader({ label, count, unread = 0, mentions = 0, collapsed, onToggle, onToggleAll, onHide, sticky = false }: {
  label: string
  count: number
  unread?: number
  /** Unread messages in this section that @mention me. */
  mentions?: number
  collapsed: boolean
  onToggle: () => void
  /** Fold (true) or unfold (false) every section. */
  onToggleAll?: (collapse: boolean) => void
  onHide?: () => void
  sticky?: boolean
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const headRef = useRef<HTMLDivElement | null>(null)
  // Solid only while stuck to the top of the list, with rows passing under it.
  useStuck(headRef, sticky)
  return (
    // Quiet, like Slack or Linear: a small caps label on the list's own background,
    // set apart by space, not by a box or lines.
    <div ref={headRef} data-section-head data-sticky={sticky || undefined}
      className={`group/sec flex items-center gap-1 pb-1 pl-3 pr-2 pt-3.5 ${sticky ? 'sticky top-[var(--list-sticky-top,0px)] z-10 bg-background/95 backdrop-blur-sm data-[stuck]:bg-background' : ''}`}>
      <button type="button" aria-expanded={!collapsed}
        onClick={e => { if (e.altKey && onToggleAll) onToggleAll(!collapsed); else onToggle() }}
        title={onToggleAll ? `${collapsed ? 'Expand' : 'Collapse'} · Option-click for all sections` : undefined}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground">
        <ChevronDown aria-hidden className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-200 ${collapsed ? '-rotate-90' : ''}`} />
        <span data-section-label className="truncate text-[11.5px] font-semibold uppercase tracking-[0.07em]">{label}</span>
        <span className="text-[11.5px] tabular-nums opacity-50">{count}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1 pl-1">
          {mentions > 0 && (
            <span aria-label={`${mentions} ${mentions === 1 ? 'mention' : 'mentions'}`} title="Unread @mentions"
              className="inline-flex h-[18px] min-w-[18px] items-center justify-center gap-px rounded-full bg-red-500 px-1 text-[10px] font-semibold text-white">
              <AtSign aria-hidden className="h-2.5 w-2.5" strokeWidth={3} />{mentions > 99 ? '99+' : mentions}
            </span>
          )}
          {unread > 0 && (
            // Strong while folded (the rows are out of sight), quieter while the rows show their own.
            <span aria-label={`${unread} unread`} title="Unread messages"
              className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums ${collapsed ? 'bg-primary text-primary-foreground' : 'bg-primary/15 text-primary'}`}>{unread > 99 ? '99+' : unread}</span>
          )}
        </span>
      </button>
      {onHide && (
        <button type="button" aria-label={`${label} options`} title="Section options"
          onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left - 160, y: r.bottom + 4 }) }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/sec:opacity-100 pointer-coarse:hidden">
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      )}
      {menu && onHide && (
        <ActionSheet anchor={menu} title={label} onClose={() => setMenu(null)} items={[
          { key: 'fold', label: collapsed ? 'Expand section' : 'Collapse section', icon: collapsed ? ChevronDown : ChevronUp, onSelect: onToggle },
          ...(onToggleAll ? [
            { key: 'fold-all', label: 'Collapse all sections', icon: ChevronsDownUp, onSelect: () => onToggleAll(true) },
            { key: 'open-all', label: 'Expand all sections', icon: ChevronsUpDown, onSelect: () => onToggleAll(false) },
          ] : []),
          { key: 'hide', label: 'Hide section', icon: EyeOff, onSelect: onHide },
        ]} />
      )}
    </div>
  )
}

/** Shown under the list while any section is hidden: bring them back one by one or all at once. */
export function HiddenSectionsNote({ hidden, labelOf, onShow, onShowAll }: {
  hidden: string[]
  labelOf?: (key: string) => string
  onShow: (key: string) => void
  onShowAll: () => void
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  if (!hidden.length) return null
  const name = labelOf ?? ((k: string) => (k === 'pinned' ? 'Pinned' : k))
  return (
    <div className="px-4 py-3">
      <button type="button" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.top - 8 }) }}
        className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs text-muted-foreground hover:text-foreground">
        <EyeOff className="h-3.5 w-3.5" />
        {hidden.length === 1 ? `${name(hidden[0])} hidden` : `${hidden.length} sections hidden`} · Show
      </button>
      {menu && (
        <ActionSheet anchor={menu} title="Hidden sections" onClose={() => setMenu(null)} items={[
          ...hidden.map(k => ({ key: k, label: `Show ${name(k)}`, icon: Eye, onSelect: () => onShow(k) })),
          ...(hidden.length > 1 ? [{ key: '__all', label: 'Show all sections', icon: Eye, onSelect: onShowAll }] : []),
        ]} />
      )}
    </div>
  )
}
