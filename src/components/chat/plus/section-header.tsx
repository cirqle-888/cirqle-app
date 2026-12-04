'use client'

import { useState } from 'react'
import { ChevronDown, ChevronUp, EyeOff, Eye, MoreHorizontal } from 'lucide-react'
import { ActionSheet } from './action-sheet'

/**
 * A chat-list section heading that folds: tap it to collapse or expand the
 * section. The ⋯ button offers the same, plus "Hide section". While collapsed
 * the heading carries the section's unread count, so nothing slips by.
 */
export function SectionHeader({ label, count, unread = 0, collapsed, onToggle, onHide, sticky = false }: {
  label: string
  count: number
  unread?: number
  collapsed: boolean
  onToggle: () => void
  onHide?: () => void
  sticky?: boolean
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  return (
    // A gentle tinted band with a hairline above it, so each group reads as its own block.
    <div data-section-head data-sticky={sticky || undefined}
      className={`group/sec mt-1.5 flex items-center gap-1 border-y border-border/50 bg-muted/50 px-2 py-1 first:mt-0 ${sticky ? 'sticky top-0 z-10 bg-muted/85 backdrop-blur' : ''}`}>
      <button type="button" onClick={onToggle} aria-expanded={!collapsed}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] font-semibold text-foreground/70 hover:text-foreground">
        <span data-section-label className="truncate">{label}</span>
        <span className="tabular-nums font-normal text-muted-foreground/60">{count}</span>
        {collapsed && unread > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">{unread > 99 ? '99+' : unread}</span>
        )}
        <span className="ml-auto text-muted-foreground/70" aria-hidden>
          {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </span>
      </button>
      {onHide && (
        <button type="button" aria-label={`${label} options`} title="Section options"
          onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left - 160, y: r.bottom + 4 }) }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 hover:bg-background hover:text-foreground md:opacity-0 md:group-hover/sec:opacity-100 md:focus-visible:opacity-100">
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      )}
      {menu && onHide && (
        <ActionSheet anchor={menu} title={label} onClose={() => setMenu(null)} items={[
          { key: 'fold', label: collapsed ? 'Expand section' : 'Collapse section', icon: collapsed ? ChevronDown : ChevronUp, onSelect: onToggle },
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
