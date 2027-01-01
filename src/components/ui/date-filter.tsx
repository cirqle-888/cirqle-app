'use client'

import { useBackClose } from '@/lib/mobile/back-stack'
import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { toISODate } from '@/lib/utils/local-date'

export type DateFilterValue =
  | null
  | { type: 'today' }
  | { type: 'yesterday' }
  | { type: 'last7' }
  | { type: 'last30' }
  | { type: 'thisMonth' }
  | { type: 'lastMonth' }
  | { type: 'month'; year: number; month: number }   // 0-indexed month
  | { type: 'months'; months: string[] }            // several whole months, 'YYYY-MM', sorted
  | { type: 'range'; from: string; to: string }       // ISO date strings YYYY-MM-DD
  | { type: 'day'; date: string }                     // specific single day YYYY-MM-DD

const PRESETS = [
  { key: 'today',     label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'last7',     label: 'Last 7 days' },
  { key: 'last30',    label: 'Last 30 days' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
] as const

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 'YYYY-MM' for a year and a 0-indexed month. */
export function monthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}`
}

/** Short label for a set of 'YYYY-MM' keys: "Jan, Mar 2027", "Dec 2026, Jan 2027", "5 months". */
export function monthsLabel(months: readonly string[]): string {
  const sorted = [...months].sort()
  if (sorted.length === 0) return 'All dates'
  const name = (k: string) => MONTH_NAMES[Number(k.slice(5, 7)) - 1]
  const years = [...new Set(sorted.map(k => k.slice(0, 4)))]
  if (sorted.length > 3) return `${sorted.length} months`
  if (years.length === 1) return `${sorted.map(name).join(', ')} ${years[0]}`
  return sorted.map(k => `${name(k)} ${k.slice(0, 4)}`).join(', ')
}

export function getDateFilterLabel(filter: DateFilterValue): string {
  if (!filter) return 'All dates'
  switch (filter.type) {
    case 'today':     return 'Today'
    case 'yesterday': return 'Yesterday'
    case 'last7':     return 'Last 7 days'
    case 'last30':    return 'Last 30 days'
    case 'thisMonth': return 'This month'
    case 'lastMonth': return 'Last month'
    case 'month':     return `${MONTH_NAMES[filter.month]} ${filter.year}`
    case 'months':    return monthsLabel(filter.months)
    case 'range':
      if (filter.from === filter.to) return filter.from
      return `${filter.from} → ${filter.to}`
    case 'day':       return filter.date
  }
}

/** Returns true if taskDate (YYYY-MM-DD string) matches the active date filter */
export function matchesDateFilter(taskDate: string | null | undefined, filter: DateFilterValue): boolean {
  if (!filter || !taskDate) return true

  const today = new Date(); today.setHours(0, 0, 0, 0)
  const d = new Date(taskDate); d.setHours(12, 0, 0, 0) // noon to avoid tz issues

  switch (filter.type) {
    case 'today': {
      const t = new Date(today); t.setHours(12, 0, 0, 0)
      return d.toDateString() === t.toDateString()
    }
    case 'yesterday': {
      const y = new Date(today); y.setDate(y.getDate() - 1); y.setHours(12, 0, 0, 0)
      return d.toDateString() === y.toDateString()
    }
    case 'last7': {
      const from = new Date(today); from.setDate(from.getDate() - 6)
      return d >= from && d <= new Date(today.getTime() + 86400000)
    }
    case 'last30': {
      const from = new Date(today); from.setDate(from.getDate() - 29)
      return d >= from && d <= new Date(today.getTime() + 86400000)
    }
    case 'thisMonth':
      return d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth()
    case 'lastMonth': {
      const lm = new Date(today.getFullYear(), today.getMonth() - 1, 1)
      return d.getFullYear() === lm.getFullYear() && d.getMonth() === lm.getMonth()
    }
    case 'month':
      return d.getFullYear() === filter.year && d.getMonth() === filter.month
    case 'months':
      // Compare the calendar month as written, so no time zone can move a date
      // into the next or previous month.
      return filter.months.includes(taskDate.slice(0, 7))
    case 'range': {
      const from = new Date(filter.from); from.setHours(0, 0, 0, 0)
      const to   = new Date(filter.to);   to.setHours(23, 59, 59, 999)
      return d >= from && d <= to
    }
    case 'day': {
      const day = new Date(filter.date); day.setHours(12, 0, 0, 0)
      return d.toDateString() === day.toDateString()
    }
  }
}

interface Props {
  value: DateFilterValue
  onChange: (v: DateFilterValue) => void
  className?: string
  compact?: boolean
}

type PanelMode = 'presets' | 'month' | 'range' | 'day'

// The panel's width (w-72) and the gap it keeps from the screen's edge.
const PANEL_W = 288
const EDGE = 8

export function DateFilter({ value, onChange, className = '', compact = false }: Props) {
  const [open, setOpen] = useState(false)
  // The phone's Back button closes this before it leaves the page.
  useBackClose(open, () => setOpen(false))
  const [mode, setMode] = useState<PanelMode>('presets')
  const now = new Date()
  const [monthNav, setMonthNav] = useState({ year: now.getFullYear(), month: now.getMonth() })
  const [range, setRange] = useState({ from: '', to: '' })
  const [singleDay, setSingleDay] = useState('')
  // Months ticked in the "By month" tab, applied together with one button.
  const [pickedMonths, setPickedMonths] = useState<string[]>([])
  const ref = useRef<HTMLDivElement>(null)

  // Pre-fill inputs from active filter
  useEffect(() => {
    if (value?.type === 'range') setRange({ from: value.from, to: value.to })
    if (value?.type === 'day') setSingleDay(value.date)
  }, [value])

  // Each time the panel opens, the ticks show what is applied now: months
  // ticked and then left without "Show" are not kept.
  function togglePanel() {
    if (!open) {
      if (value?.type === 'month') setPickedMonths([monthKey(value.year, value.month)])
      else if (value?.type === 'months') setPickedMonths([...value.months])
      else setPickedMonths([])
      if (value?.type === 'month' || value?.type === 'months') setMode('month')
      // Open on the year of the latest ticked month, or this year.
      const latest = value?.type === 'month' ? value.year
        : value?.type === 'months' && value.months.length ? Number([...value.months].sort().pop()!.slice(0, 4))
        : new Date().getFullYear()
      setMonthNav(n => ({ ...n, year: latest }))
    }
    setOpen(o => !o)
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    // Escape closes the panel only. Capture phase and stopped here, so a
    // dialog behind it stays open (same handling as Combobox and Select).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      ref.current?.querySelector('button')?.focus()
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  // The panel is 288px wide and opens from the button's left edge. On a phone,
  // a button in the right half of the screen pushed it off the edge. Slide it
  // left by what would be cut off (never past the left edge).
  const [shift, setShift] = useState(0)
  useLayoutEffect(() => {
    if (!open || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    const over = r.left + PANEL_W - (document.documentElement.clientWidth - EDGE)
    setShift(over > 0 ? -Math.min(over, Math.max(0, r.left - EDGE)) : 0)
  }, [open])

  const isActive = value !== null
  const label = getDateFilterLabel(value)

  function selectPreset(type: string) {
    onChange({ type } as DateFilterValue)
    setOpen(false)
  }

  function toggleMonth(year: number, month: number) {
    const k = monthKey(year, month)
    setPickedMonths(p => (p.includes(k) ? p.filter(x => x !== k) : [...p, k].sort()))
  }

  function applyMonths() {
    if (pickedMonths.length === 0) return
    // One month stays the plain 'month' filter every page already knows.
    if (pickedMonths.length === 1) {
      const [y, m] = pickedMonths[0].split('-').map(Number)
      onChange({ type: 'month', year: y, month: m - 1 })
    } else {
      onChange({ type: 'months', months: [...pickedMonths].sort() })
    }
    setOpen(false)
  }

  function pickWholeYear(year: number) {
    const keys = MONTH_NAMES.map((_, i) => monthKey(year, i))
    const allIn = keys.every(k => pickedMonths.includes(k))
    setPickedMonths(p => (allIn ? p.filter(k => !keys.includes(k)) : [...new Set([...p, ...keys])].sort()))
  }

  function applyRange() {
    if (!range.from || !range.to) return
    const to = range.to < range.from ? range.from : range.to
    onChange({ type: 'range', from: range.from, to })
    setOpen(false)
  }

  function applyDay() {
    if (!singleDay) return
    onChange({ type: 'day', date: singleDay })
    setOpen(false)
  }

  return (
    <div ref={ref} className={`relative ${className}`}>
      {/* Trigger */}
      <button
        type="button"
        onClick={togglePanel}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`flex items-center gap-1.5 ${compact ? 'h-[30px] px-2 text-xs' : 'h-[34px] px-3 text-sm'} rounded-lg font-medium transition-colors border ${
          isActive
            ? 'bg-primary/10 border-primary/30 text-primary'
            : 'bg-secondary border-transparent text-muted-foreground hover:text-foreground hover:border-border/50'
        }`}
      >
        <Calendar className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate max-w-[110px]" title={label}>{label}</span>
        {isActive ? (
          <span
            role="button"
            tabIndex={0}
            onClick={e => { e.stopPropagation(); onChange(null) }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onChange(null) } }}
            // -m-1.5 p-1.5: a 24px target around the 12px cross, same place.
            className="shrink-0 -m-1.5 p-1.5 opacity-50 hover:opacity-100 transition-opacity cursor-pointer"
            aria-label="Clear date filter"
          >
            <X className="w-3 h-3" />
          </span>
        ) : (
          <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
        )}
      </button>

      {/* Panel */}
      {open && (
        <div role="dialog" aria-label="Date filter" style={{ left: shift }} className="menu-pop absolute top-full mt-1.5 z-50 bg-card border border-border rounded-xl shadow-2xl shadow-black/25 w-72 overflow-hidden">

          {/* Mode tabs */}
          <div className="flex items-center gap-1 p-2 border-b border-border">
            {(['presets', 'month', 'range', 'day'] as PanelMode[]).map(m => (
              <button key={m} type="button" onClick={() => setMode(m)}
                className={`flex-1 text-[11px] font-semibold py-1.5 rounded-lg transition-colors ${
                  mode === m
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary/60'
                }`}>
                {m === 'presets' ? 'Quick pick' : m === 'month' ? 'By month' : m === 'range' ? 'Date range' : 'Pick day'}
              </button>
            ))}
          </div>

          {/* Quick presets */}
          {mode === 'presets' && (
            <div className="p-2.5 grid grid-cols-2 gap-1.5">
              {PRESETS.map(p => {
                const active = value?.type === p.key
                return (
                  <button key={p.key} type="button" onClick={() => selectPreset(p.key)}
                    className={`px-3 py-2.5 rounded-xl text-sm font-medium text-left transition border ${
                      active
                        ? 'gradient-bg text-white border-transparent shadow-sm'
                        : 'bg-secondary border-transparent text-muted-foreground hover:text-foreground hover:border-border/50'
                    }`}>
                    {p.label}
                  </button>
                )
              })}
            </div>
          )}

          {/* Month picker */}
          {mode === 'month' && (
            <div className="p-3">
              <div className="flex items-center justify-between mb-3">
                <button type="button" aria-label="Previous year" onClick={() => setMonthNav(n => {
                  if (n.month === 0) return { year: n.year - 1, month: 11 }
                  // just decrement year freely
                  return { ...n, year: n.year - 1 }
                })} className="p-1.5 rounded-lg hover:bg-secondary transition-colors">
                  <ChevronLeft className="w-4 h-4 text-muted-foreground" />
                </button>
                <span className="text-sm font-bold">{monthNav.year}</span>
                <button type="button" aria-label="Next year" onClick={() => setMonthNav(n => ({ ...n, year: n.year + 1 }))}
                  className="p-1.5 rounded-lg hover:bg-secondary transition-colors">
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
              <div className="grid grid-cols-4 gap-1.5" role="group" aria-label={`Months of ${monthNav.year}`}>
                {MONTH_NAMES.map((m, i) => {
                  const isSelected = pickedMonths.includes(monthKey(monthNav.year, i))
                  const isCurrent  = now.getFullYear() === monthNav.year && now.getMonth() === i
                  return (
                    <button key={m} type="button" aria-pressed={isSelected} onClick={() => toggleMonth(monthNav.year, i)}
                      className={`py-2 rounded-xl text-xs font-semibold transition ${
                        isSelected
                          ? 'gradient-bg text-white shadow-sm'
                          : isCurrent
                            ? 'bg-primary/10 text-primary border border-primary/20'
                            : 'bg-secondary text-muted-foreground hover:text-foreground'
                      }`}>
                      {m}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center justify-between mt-2.5 text-[11px]">
                <button type="button" onClick={() => pickWholeYear(monthNav.year)}
                  className="font-semibold text-muted-foreground hover:text-foreground px-1.5 py-1 rounded-md hover:bg-secondary transition-colors">
                  {MONTH_NAMES.every((_, i) => pickedMonths.includes(monthKey(monthNav.year, i))) ? `Untick ${monthNav.year}` : `Whole ${monthNav.year}`}
                </button>
                {pickedMonths.length > 0 && (
                  <button type="button" onClick={() => setPickedMonths([])}
                    className="font-semibold text-muted-foreground hover:text-foreground px-1.5 py-1 rounded-md hover:bg-secondary transition-colors">
                    Untick all
                  </button>
                )}
              </div>
              <button type="button" onClick={applyMonths} disabled={pickedMonths.length === 0}
                className="mt-2 w-full gradient-bg text-white text-sm font-semibold py-2.5 rounded-xl hover:opacity-90 disabled:opacity-40 transition-opacity">
                {pickedMonths.length === 0
                  ? 'Tick one or more months'
                  : pickedMonths.length === 1
                    ? `Show ${monthsLabel(pickedMonths)}`
                    : `Show ${pickedMonths.length} months`}
              </button>
              {pickedMonths.length > 1 && (
                <p className="mt-1.5 text-[10px] text-muted-foreground text-center truncate" title={pickedMonths.map(k => monthsLabel([k])).join(', ')}>
                  {pickedMonths.map(k => monthsLabel([k])).join(', ')}
                </p>
              )}
            </div>
          )}

          {/* Date range */}
          {mode === 'range' && (
            <div className="p-3 space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-semibold text-muted-foreground/60 uppercase tracking-wide mb-1.5 block">From</label>
                  <input type="date" value={range.from}
                    onChange={e => setRange(r => ({ ...r, from: e.target.value }))}
                    className="w-full bg-secondary border border-border rounded-lg px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/50" />
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-muted-foreground/60 uppercase tracking-wide mb-1.5 block">To</label>
                  <input type="date" value={range.to} min={range.from}
                    onChange={e => setRange(r => ({ ...r, to: e.target.value }))}
                    className="w-full bg-secondary border border-border rounded-lg px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/50" />
                </div>
              </div>
              <button type="button" onClick={applyRange} disabled={!range.from || !range.to}
                className="w-full gradient-bg text-white text-sm font-semibold py-2.5 rounded-xl hover:opacity-90 disabled:opacity-40 transition-opacity">
                Apply Range
              </button>
            </div>
          )}

          {/* Specific day */}
          {mode === 'day' && (
            <div className="p-3 space-y-3">
              <div>
                <label className="text-[10px] font-semibold text-muted-foreground/60 uppercase tracking-wide mb-1.5 block">Choose a day</label>
                <input
                  type="date"
                  value={singleDay}
                  onChange={e => setSingleDay(e.target.value)}
                  className="w-full bg-secondary border border-border rounded-lg px-2 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
              </div>
              {/* Quick shortcuts for nearby days */}
              <div className="grid grid-cols-3 gap-1.5">
                {[-2, -1, 0].map(offset => {
                  const d = new Date(); d.setDate(d.getDate() + offset)
                  // Local calendar day, not the UTC one: toISOString() here made
                  // "Today" select yesterday between midnight and 05:30 IST,
                  // while the preset matching below compares local dates.
                  const iso = toISODate(d)
                  const label = offset === 0 ? 'Today' : offset === -1 ? 'Yesterday' : d.toLocaleDateString('en', { weekday: 'short', day: 'numeric' })
                  return (
                    <button key={offset} type="button" onClick={() => setSingleDay(iso)}
                      className={`text-[11px] font-semibold py-1.5 rounded-lg transition ${
                        singleDay === iso
                          ? 'gradient-bg text-white shadow-sm'
                          : 'bg-secondary text-muted-foreground hover:text-foreground'
                      }`}>
                      {label}
                    </button>
                  )
                })}
              </div>
              <button type="button" onClick={applyDay} disabled={!singleDay}
                className="w-full gradient-bg text-white text-sm font-semibold py-2.5 rounded-xl hover:opacity-90 disabled:opacity-40 transition-opacity">
                Show this day
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
