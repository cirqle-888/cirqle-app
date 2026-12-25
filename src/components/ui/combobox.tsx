'use client'

import { useBackClose } from '@/lib/mobile/back-stack'
import { useState, useRef, useEffect, useCallback, useLayoutEffect, useId, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Search, X, ChevronDown, Clock, TrendingUp, Plus } from 'lucide-react'
import { readSortData, trackUsage, smartSort, type SortBadge } from '@/lib/hooks/use-smart-sort'

export interface ComboOption {
  id: string
  label: string
  sub?: string
  /** Optional section header — consecutive options sharing a group render
   *  under one divider, pinned to the TOP in the caller's order.
   *
   *  Grouping is per-option, not all-or-nothing: options WITHOUT a group fall
   *  through to the normal smart-sort below the pinned sections, keeping their
   *  Recently/Frequently Used dividers and badges. That is what lets a caller
   *  pin, say, a client's committed services first without giving up usage
   *  ordering for everything else. (Search still filters flat.) */
  group?: string
}

interface Props {
  options:      ComboOption[]
  value:        string
  onChange:     (id: string) => void
  placeholder?: string
  required?:    boolean
  className?:   string
  /** localStorage key for smart-sort (e.g. "clients", "services", "employees") */
  sortKey?:     string
  disabled?:    boolean
  /** When set, a sticky "+ Add new" button shows at the bottom of the panel.
   *  Receives the current search text so the create form can prefill the name. */
  onAddNew?:    (query: string) => void
  /** Label for the add-new button, e.g. "Add new client". */
  addNewLabel?: string
}

// ─── Badge chip ───────────────────────────────────────────────────────────────
function Badge({ badge }: { badge: SortBadge }) {
  if (!badge) return null
  if (badge === 'recent')
    return (
      <span className="inline-flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-400 border border-violet-500/20 shrink-0 font-medium">
        <Clock size={7} />recent
      </span>
    )
  return (
    <span className="inline-flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20 shrink-0 font-medium">
      <TrendingUp size={7} />used
    </span>
  )
}

// ─── Divider between sort sections ───────────────────────────────────────────
function Divider({ label }: { label: string }) {
  return (
    <div role="presentation" className="flex items-center gap-2 px-3 py-1.5 bg-foreground/[0.02]">
      <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/50">{label}</span>
      <div className="flex-1 h-px bg-border/30" />
    </div>
  )
}

/** The row the keyboard lands on from row `active` (-1 = none) in a list of
 *  `count` rows: the arrows move one row, Page Up/Down eight, and it stops at
 *  either end. Any other key leaves it where it is. */
export function moveActive(active: number, key: string, count: number): number {
  const step = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : key === 'PageDown' ? 8 : key === 'PageUp' ? -8 : 0
  if (!step) return active
  return Math.min(Math.max(active + step, step > 0 ? -1 : 0), count - 1)
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function Combobox({
  options, value, onChange, placeholder, className, sortKey, disabled, onAddNew, addNewLabel,
}: Props) {
  const [open,      setOpen]      = useState(false)
  // The phone's Back button closes this before it leaves the page.
  useBackClose(open, () => setOpen(false))
  const [query,     setQuery]     = useState('')
  // The row the keyboard is on (an index into the rows shown), -1 for none.
  const [active,    setActive]    = useState(-1)
  const listId = useId()
  const [sortData,  setSortData]  = useState<Record<string, { count: number; lastUsed: string }>>({})
  const [panelPos,  setPanelPos]  = useState<{ top: number; left: number; width: number; openUp: boolean } | null>(null)
  const ref       = useRef<HTMLDivElement>(null)
  const panelRef  = useRef<HTMLDivElement>(null)
  const inputRef  = useRef<HTMLInputElement>(null)
  const addRef    = useRef<HTMLButtonElement>(null)

  // Load sort data from localStorage on first open (client-side only)
  useEffect(() => {
    if (sortKey) setSortData(readSortData(sortKey))
  }, [sortKey])

  // Click-outside to close — uses a data-attribute on the portaled panel
  // so we don't depend on ref timing (which can be flaky with portals + state updates)
  useEffect(() => {
    function handler(e: MouseEvent) {
      const target = e.target as Element | null
      if (!target) return
      // If click landed inside the trigger wrapper, keep open
      if (ref.current && ref.current.contains(target as Node)) return
      // If click landed inside ANY combobox panel (this or another instance), keep this one open
      // — we'll only close if it's truly outside
      if (typeof target.closest === 'function' && target.closest('[data-combobox-panel="true"]')) return
      setOpen(false); setQuery('')
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // Escape closes the list only. Capture phase and stopped here, so the form's
  // ModalOverlay behind it (it listens on the document too) stays open and
  // keeps what was typed. Same handling as Select and FilterDropdown.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false); setQuery('')
      ref.current?.querySelector('button')?.focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open])

  // Compute portal panel position relative to the trigger
  const recomputePos = useCallback(() => {
    if (!ref.current) return
    const rect = ref.current.getBoundingClientRect()
    const PANEL_MAX_H = 320 // approx max-height of panel
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    const openUp = spaceBelow < PANEL_MAX_H && spaceAbove > spaceBelow
    setPanelPos({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: rect.left,
      width: rect.width,
      openUp,
    })
  }, [])

  // Position panel when opening, reposition on scroll/resize
  useLayoutEffect(() => {
    if (!open) { setPanelPos(null); return }
    recomputePos()
    const handler = () => recomputePos()
    window.addEventListener('scroll', handler, true)
    window.addEventListener('resize', handler)
    return () => {
      window.removeEventListener('scroll', handler, true)
      window.removeEventListener('resize', handler)
    }
  }, [open, recomputePos])

  const selected = options.find(o => o.id === value)

  // When searching: plain filtered list (ignore sort order)
  // When not searching + sortKey: smart-sorted list with badges
  const grouped = options.some(o => o.group)

  const displayItems = (() => {
    if (query) {
      const q = query.toLowerCase()
      return options
        .filter(o => o.label.toLowerCase().includes(q) || o.sub?.toLowerCase().includes(q))
        .map(o => ({ ...o, _badge: undefined as SortBadge, _restStart: false }))
    }
    if (!sortKey) return options.map(o => ({ ...o, _badge: undefined as SortBadge, _restStart: false }))
    if (!grouped) return smartSort(options, sortData).map(o => ({ ...o, _restStart: false }))
    // Mixed list: pinned groups keep the caller's order at the top, everything
    // ungrouped falls through to smart-sort below them. A fully-grouped list
    // leaves `rest` empty, so callers that group every option are unaffected.
    const pinned = options.filter(o => o.group)
      .map(o => ({ ...o, _badge: undefined as SortBadge, _restStart: false }))
    const rest = smartSort(options.filter(o => !o.group), sortData)
      .map((o, i) => ({ ...o, _restStart: i === 0 && pinned.length > 0 }))
    return [...pinned, ...rest]
  })()

  // Section dividers (only when showing sorted, no active search)
  const showDividers = !!sortKey && !query
  const showGroups = grouped && !query

  // Closing takes the list away, and the focus with it. Hand the focus back to
  // the field, as Escape does, so the next Tab carries on from here and not
  // from the top of the page (or of the dialog).
  function closeList() {
    setOpen(false)
    setQuery('')
    ref.current?.querySelector('button')?.focus({ preventScroll: true })
  }

  function openList() {
    // The keyboard starts on no row, so Enter picks nothing the person did
    // not type or move to, and the list opens at its top as it always did.
    setActive(-1)
    setOpen(true)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  function select(id: string) {
    if (sortKey && id) {
      trackUsage(sortKey, id)
      setSortData(readSortData(sortKey)) // refresh sort order immediately
    }
    onChange(id)
    closeList()
  }

  // Keys in the search box. The list is portaled to <body>, so Tab used to
  // leave it for wherever <body> ends, and inside a dialog the dialog's focus
  // trap pulled the focus to its first field with the list still open: the
  // keyboard could not pick an option at all. Same keys as Select: the arrows
  // and Page Up/Down move, Enter picks, Tab closes and lands on the field.
  function onSearchKey(e: ReactKeyboardEvent<HTMLInputElement>) {
    const count = displayItems.length
    const last = count - 1
    const key = e.key
    // These keys belong to the open list: a form or a row around the field
    // that listens for Enter or the arrows must not act on them as well.
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Enter'].includes(key) && !e.nativeEvent.isComposing) e.stopPropagation()
    switch (key) {
      case 'ArrowDown':
        e.preventDefault()
        // Below the last option is the "Add new" button, when there is one.
        // It takes the real focus, so no row stays marked behind it.
        if (active >= last && onAddNew) { setActive(-1); addRef.current?.focus() }
        else setActive(a => moveActive(a, key, count))
        return
      case 'ArrowUp':
      case 'PageDown':
      case 'PageUp':
        e.preventDefault()
        setActive(a => moveActive(a, key, count))
        return
      case 'Enter':
        // A keyboard that composes (Malayalam, for one) confirms its own text with Enter.
        if (e.nativeEvent.isComposing) return
        e.preventDefault()
        if (active >= 0 && active <= last) select(displayItems[active].id)
        return
    }
  }

  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-o${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active, listId])

  const activeId = open && active >= 0 && active < displayItems.length ? `${listId}-o${active}` : undefined

  // Render list rows with dividers between badge groups
  function renderRows() {
    if (displayItems.length === 0)
      return <p className="px-4 py-4 text-xs text-muted-foreground text-center">No results</p>

    const rows: React.ReactNode[] = []
    let lastBadge: SortBadge = 'placeholder' as any // force first divider
    let lastGroup: string | undefined

    displayItems.forEach((o, i) => {
      if (showGroups && o.group && o.group !== lastGroup) {
        rows.push(<Divider key={`g-${o.group}-${i}`} label={o.group} />)
        lastGroup = o.group
      }
      // First unpinned row when it carries no badge: the badge-transition
      // below can't see this boundary (undefined → undefined), so the rest of
      // the list would run straight on from the pinned section with no header.
      if (showDividers && o._restStart && !o._badge) {
        rows.push(<Divider key={`d-rest-${i}`} label="All" />)
        lastBadge = o._badge
      } else if (showDividers && o._badge !== lastBadge) {
        if (o._badge === 'recent')   rows.push(<Divider key={`d-recent-${i}`}   label="Recently Used" />)
        if (o._badge === 'frequent') rows.push(<Divider key={`d-frequent-${i}`} label="Frequently Used" />)
        if (!o._badge && (lastBadge === 'recent' || lastBadge === 'frequent'))
          rows.push(<Divider key={`d-all-${i}`} label="All" />)
        lastBadge = o._badge
      }

      rows.push(
        <button
          key={o.id || i}
          id={`${listId}-o${i}`}
          type="button"
          role="option"
          aria-selected={o.id === value}
          // Reached with the arrow keys from the search box, not with Tab.
          tabIndex={-1}
          onClick={() => select(o.id)}
          className={`w-full text-left px-3 py-2.5 text-sm transition-colors flex items-center justify-between gap-2
            ${o.id === value
              ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300'
              : 'text-foreground hover:bg-foreground/[0.06]'
            }
            ${i === active ? 'ring-1 ring-inset ring-violet-500/60 bg-foreground/[0.06]' : ''}`}
        >
          <div className="min-w-0 flex-1">
            <span className="block break-words">{o.label}</span>
            {o.sub && <span className="text-[11px] text-muted-foreground truncate block">{o.sub}</span>}
          </div>
          <Badge badge={o._badge} />
        </button>
      )
    })
    return rows
  }

  return (
    <div ref={ref} className={`relative ${className ?? ''}`}>
      {/* Trigger button — matches AppSelect style */}
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => { if (open) { setOpen(false); setQuery('') } else openList() }}
        // As Select: an arrow key opens the list. Enter and Space are the click.
        onKeyDown={e => { if (!open && !disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); openList() } }}
        className={`w-full bg-secondary border border-foreground/15 rounded-xl px-3 py-2 text-sm text-left flex items-center justify-between gap-2
          focus:outline-none focus:border-violet-500/50 focus:ring-1 focus:ring-violet-500/20
          hover:border-foreground/20 transition-colors
          ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
          ${open ? 'border-violet-500/50 ring-1 ring-violet-500/20' : ''}`}
      >
        <span className={`truncate flex-1 ${selected ? 'text-foreground' : 'text-muted-foreground'}`}>
          {selected ? selected.label : (placeholder ?? 'Select…')}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {value && !disabled && (
            <span
              onClick={e => { e.stopPropagation(); select('') }}
              className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
              title="Clear"
            >
              <X className="w-3 h-3" />
            </span>
          )}
          <ChevronDown className={`w-3.5 h-3.5 text-muted-foreground transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>

      {/* Dropdown panel — portaled to body so it escapes parent overflow clipping */}
      {open && panelPos && typeof document !== 'undefined' && createPortal(
        <div
          ref={panelRef}
          data-combobox-panel="true"
          // CRITICAL: React events bubble through the React tree (not the DOM tree)
          // even when portaled — so clicks here would bubble up to a parent ModalOverlay's
          // onMouseDown and trigger its outside-click close. Stop propagation here.
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
          onKeyDown={e => { if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeList() } }}
          style={{
            position: 'fixed',
            top: panelPos.openUp ? undefined : panelPos.top,
            bottom: panelPos.openUp ? window.innerHeight - panelPos.top : undefined,
            left: panelPos.left,
            width: panelPos.width,
            minWidth: 220,
            zIndex: 1000,
          }}
          className="bg-secondary border border-foreground/15 rounded-xl shadow-2xl shadow-black/50 overflow-hidden
            animate-in fade-in slide-in-from-top-1 duration-100"
        >
          {/* Search bar */}
          <div className="p-2 border-b border-foreground/[0.06]">
            <div className="flex items-center gap-2 bg-foreground/[0.04] rounded-lg px-3 py-1.5 border border-foreground/[0.06]">
              <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <input
                ref={inputRef}
                value={query}
                // Typing puts the keyboard on the first match, so Enter takes it.
                onChange={e => { setQuery(e.target.value); setActive(e.target.value ? 0 : -1) }}
                onKeyDown={onSearchKey}
                placeholder="Search…"
                aria-label="Search the list"
                aria-controls={listId}
                aria-activedescendant={activeId}
                autoComplete="off"
                className="flex-1 bg-transparent text-sm focus:outline-none placeholder:text-muted-foreground/60"
              />
              {query && (
                <button type="button" aria-label="Clear the search" onClick={() => { setQuery(''); setActive(-1); inputRef.current?.focus() }} className="text-muted-foreground hover:text-foreground transition-colors">
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* Options list */}
          <div id={listId} role="listbox" aria-label={placeholder ?? 'Options'} className="max-h-60 overflow-y-auto overscroll-contain">
            {renderRows()}
          </div>

          {/* Sticky "Add new" footer */}
          {onAddNew && (
            <button
              ref={addRef}
              type="button"
              onClick={() => { const q = query; setOpen(false); setQuery(''); onAddNew(q) }}
              // Arrow Down from the last option lands here; Arrow Up goes back to it.
              onKeyDown={e => { if (e.key === 'ArrowUp') { e.preventDefault(); setActive(displayItems.length - 1); inputRef.current?.focus() } }}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-sm font-medium text-violet-700 dark:text-violet-400
                border-t border-foreground/[0.08] bg-violet-500/[0.04] hover:bg-violet-500/10 transition-colors
                focus:outline-none focus-visible:bg-violet-500/15 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-violet-500/60"
            >
              <span className="inline-flex w-5 h-5 items-center justify-center rounded-full bg-violet-500/15">
                <Plus className="w-3.5 h-3.5" />
              </span>
              {query.trim()
                ? <span className="truncate">{addNewLabel || 'Add'} &ldquo;{query.trim()}&rdquo;</span>
                : (addNewLabel || 'Add new')}
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
