'use client'

/**
 * Select — the app's standard dropdown, used everywhere a native <select>
 * used to open the operating system's menu. It takes the same props as a
 * native select (value or defaultValue, onChange reading e.target.value,
 * disabled, name, required, and <option>/<optgroup> children), so swapping
 * one in is a rename. The open list is the panel of the Tasks page's
 * Combobox and FilterDropdown: raised and rounded, a search box for long
 * lists, the chosen row tinted violet.
 *
 * The closed box takes the className the native select had and is one
 * element with no wrapper, so a page's layout (width, flex, margins) does not
 * move. With no className it gets the app's field look.
 *
 * Keyboard: Enter, Space or an arrow key opens it; the arrows, Page Up/Down,
 * Home and End move; Enter picks; Escape closes without closing a dialog
 * behind it; typing searches a long list or jumps to the first match in a
 * short one. In a form, a hidden native select carries `name` and `required`,
 * so FormData and the browser's required check work as before.
 */
import { useBackClose } from '@/lib/mobile/back-stack'
import {
  Fragment, useCallback, useEffect, useId, useRef, useState,
  type ButtonHTMLAttributes, type ChangeEventHandler, type KeyboardEvent, type MouseEvent as ReactMouseEvent,
  type ReactNode, type SelectHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  SEARCH_FROM, changeEvent, firstUsable, matchFrom, optionsFrom, panelHeight, shownOptions, step, type SelectOption,
} from '@/lib/ui/select-options'

export interface SelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'defaultValue' | 'onChange' | 'children'> {
  value?: string | number | null
  defaultValue?: string | number
  onChange?: ChangeEventHandler<HTMLSelectElement>
  children?: ReactNode
}

/** The look of a select that brings no className of its own: the app's field. */
export const FIELD_LOOK =
  'h-9 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-sm ' +
  'focus-visible:outline-none focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/40'

const MIN_WIDTH = 180

type Place = { left: number; width: number; top?: number; bottom?: number }

/** Under the box, or above it when the list would not fit below and there is more room above; never off screen. */
function place(trigger: HTMLElement, height: number): Place {
  const r = trigger.getBoundingClientRect()
  const width = Math.min(Math.max(r.width, MIN_WIDTH), window.innerWidth - 16)
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  const below = window.innerHeight - r.bottom
  const up = below < height + 12 && r.top > below
  return up ? { left, width, bottom: window.innerHeight - r.top + 6 } : { left, width, top: r.bottom + 6 }
}

export default function Select({
  value, defaultValue, onChange, children, className, disabled, name, required, form, id, onClick, onKeyDown, ...rest
}: SelectProps) {
  // What only a native select understands stays off the button.
  const buttonProps: Record<string, unknown> = { ...rest }
  delete buttonProps.multiple
  delete buttonProps.size
  delete buttonProps.autoComplete
  const options = optionsFrom(children)
  const controlled = value !== undefined
  // Uncontrolled, as a native select: the default, else the first option that can be picked.
  const [inner, setInner] = useState(() =>
    defaultValue != null ? String(defaultValue) : (options.find(o => !o.disabled)?.value ?? ''))
  const current = controlled ? String(value ?? '') : inner
  const selected = options.find(o => o.value === current)

  const [open, setOpen] = useState(false)
  // The phone's Back button closes this before it leaves the page.
  useBackClose(open, () => setOpen(false))
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const [pos, setPos] = useState<Place | null>(null)
  // The hidden form select has focus (the browser's required check puts it there).
  const [formFocus, setFormFocus] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const listHeight = useRef(0)
  const listId = useId()

  const searchable = options.filter(o => !o.hidden).length >= SEARCH_FROM
  const shown = shownOptions(options, query)
  const ariaLabel = (rest as { 'aria-label'?: string })['aria-label']

  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    setQuery('')
    if (refocus) triggerRef.current?.focus()
  }, [])

  function openList(seed = '') {
    const trigger = triggerRef.current
    if (!trigger || disabled) return
    const q = searchable ? seed : ''
    const list = shownOptions(options, q)
    const at = list.findIndex(o => o.value === current)
    listHeight.current = panelHeight(list, searchable)
    setPos(place(trigger, listHeight.current))
    setQuery(q)
    setActive(seed && !searchable ? matchFrom(list, seed, at) : at >= 0 && !q ? at : firstUsable(list))
    setOpen(true)
  }

  function choose(o: SelectOption | undefined) {
    if (!o || o.disabled) return
    if (!controlled) setInner(o.value)
    // As a native select: onChange only when the value actually changes.
    if (o.value !== current) onChange?.(changeEvent(o.value, { name, id, index: options.indexOf(o) }))
    close(true)
  }

  // While open: close on a click outside, on Escape (before a dialog behind
  // it hears it), and follow the box when the page scrolls or resizes.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (triggerRef.current?.contains(t) || panelRef.current?.contains(t)) return
      close(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close(true)
    }
    const onMove = () => { if (triggerRef.current) setPos(place(triggerRef.current, listHeight.current)) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [open, close])

  // Keys go to the search box, or to the list when there is none. On a touch
  // screen the list takes focus instead, so the keyboard does not pop up and
  // cover it; a tap on the search box still opens it.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      const touch = window.matchMedia?.('(pointer: coarse)').matches
      ;(touch ? listRef.current : searchRef.current ?? listRef.current)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-o${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active, listId])

  // Enter and Space are the button's own click (Space clicks on key-up, so
  // opening on key-down as well would open and at once close the list).
  function onTriggerKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (open) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      openList()
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      openList(e.key)
    }
  }

  function onListKey(e: KeyboardEvent<HTMLElement>) {
    const inSearch = e.target === searchRef.current
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive(a => step(shown, a, 1)); return
      case 'ArrowUp': e.preventDefault(); setActive(a => step(shown, a, -1)); return
      case 'PageDown': e.preventDefault(); setActive(a => step(shown, a, 8)); return
      case 'PageUp': e.preventDefault(); setActive(a => step(shown, a, -8)); return
      case 'Home': if (!inSearch) { e.preventDefault(); setActive(firstUsable(shown)) } return
      case 'End': if (!inSearch) { e.preventDefault(); setActive(firstUsable(shown, true)) } return
      case 'Enter': e.preventDefault(); choose(shown[active]); return
      case 'Tab': e.preventDefault(); close(true); return
      case ' ': if (!inSearch) { e.preventDefault(); choose(shown[active]) } return
    }
    // A short list has no search box: typing jumps to the first match.
    if (!inSearch && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const text = e.timeStamp - typed.current.at < 600 ? typed.current.text + e.key : e.key
      typed.current = { text, at: e.timeStamp }
      setActive(a => matchFrom(shown, text, text.length > 1 ? a - 1 : a))
    }
  }

  const label = selected?.label
  const activeId = active >= 0 && active < shown.length ? `${listId}-o${active}` : undefined
  const grouped = !query && shown.some(o => o.group)

  return (
    <>
      <button
        {...(buttonProps as ButtonHTMLAttributes<HTMLButtonElement>)}
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        // The page's own handlers run first: one on a card stops the click
        // opening the card behind the box, and preventDefault keeps it shut.
        onClick={e => {
          onClick?.(e as unknown as ReactMouseEvent<HTMLSelectElement>)
          if (e.defaultPrevented) return
          if (open) close(true)
          else openList()
        }}
        onKeyDown={e => {
          onKeyDown?.(e as unknown as KeyboardEvent<HTMLSelectElement>)
          if (!e.defaultPrevented) onTriggerKey(e)
        }}
        className={cn(
          'cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-50',
          !className && FIELD_LOOK, className, formFocus && 'ring-2 ring-primary/40',
        )}
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          {/* The widest option sets the width, as on a native select, also in a
              table column: hidden zero-height lines in block layout (a grid, or
              overflow-hidden lines, let Chrome count them as 0 wide). Given a
              narrower box, the lines are clipped and the label truncates. */}
          <span className="block min-w-0 flex-1">
            {options.filter(o => !o.hidden || o === selected).map((o, i) => (
              <span key={i} aria-hidden="true" className="invisible block h-0 overflow-clip whitespace-nowrap">
                {o.label}
              </span>
            ))}
            <span className={cn('block truncate', label === undefined && 'text-muted-foreground')}>
              {label ?? 'Select…'}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className={cn('h-3.5 w-3.5 shrink-0 opacity-60 transition-transform', open && 'rotate-180')} />
        </span>
      </button>

      {(name || required || form) && (
        <select
          aria-hidden="true"
          tabIndex={-1}
          className="sr-only"
          name={name}
          required={required}
          form={form}
          disabled={disabled}
          value={current}
          onChange={() => {}}
          // A required check that fails focuses this select to show its
          // message beside the box. The box shows the focus meanwhile, and a
          // key opens the standard list, never the system menu.
          onFocus={() => setFormFocus(true)}
          onBlur={() => setFormFocus(false)}
          onKeyDown={e => {
            if (e.ctrlKey || e.metaKey) return
            const typed = e.key.length === 1 && e.key !== ' ' && !e.altKey
            // Only the keys that would open a native select; Tab and Shift+Tab move on as usual.
            if (!typed && !['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) return
            e.preventDefault()
            triggerRef.current?.focus()
            openList(typed ? e.key : '')
          }}
        >
          {!selected && <option value={current} />}
          {options.map((o, i) => (
            <option key={i} value={o.value} disabled={o.disabled}>{o.label}</option>
          ))}
        </select>
      )}

      {open && pos && typeof document !== 'undefined' && createPortal(
        <div
          ref={panelRef}
          data-app-select-panel="true"
          // React events bubble through portals: a dialog behind this list
          // closes on an outside mousedown, so clicks here stop here.
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
          style={{ position: 'fixed', zIndex: 1000, left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom }}
          className="overflow-hidden rounded-xl border border-foreground/15 bg-secondary shadow-2xl shadow-black/50 animate-in fade-in slide-in-from-top-1 duration-100"
        >
          {searchable && (
            <div className="border-b border-foreground/[0.06] p-2">
              <div className="flex items-center gap-2 rounded-lg border border-foreground/[0.06] bg-foreground/[0.04] px-3 py-1.5">
                <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <input
                  ref={searchRef}
                  value={query}
                  placeholder="Search…"
                  aria-label="Search the list"
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                  autoComplete="off"
                  onChange={e => { setQuery(e.target.value); setActive(firstUsable(shownOptions(options, e.target.value))) }}
                  onKeyDown={onListKey}
                  className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-muted-foreground/60 focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear the search"
                    onClick={() => { setQuery(''); setActive(firstUsable(shownOptions(options, ''))); searchRef.current?.focus() }}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-label={ariaLabel}
            aria-activedescendant={activeId}
            onKeyDown={onListKey}
            className="max-h-60 overflow-y-auto overscroll-contain py-1 focus:outline-none"
          >
            {shown.length === 0 && <p className="px-4 py-4 text-center text-xs text-muted-foreground">No results</p>}
            {shown.map((o, i) => {
              const chosen = o.value === current
              return (
                <Fragment key={i}>
                  {grouped && o.group && o.group !== shown[i - 1]?.group && (
                    <div role="presentation" className="flex items-center gap-2 bg-foreground/[0.02] px-3 py-1.5">
                      <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/50">{o.group}</span>
                      <span className="h-px flex-1 bg-border/30" />
                    </div>
                  )}
                  <div
                    id={`${listId}-o${i}`}
                    role="option"
                    aria-selected={chosen}
                    aria-disabled={o.disabled || undefined}
                    onMouseMove={() => { if (i !== active && !o.disabled) setActive(i) }}
                    onClick={() => choose(o)}
                    className={cn(
                      'flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors',
                      chosen ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300' : 'text-foreground',
                      i === active && (chosen ? 'bg-violet-500/25' : 'bg-foreground/[0.06]'),
                      o.disabled && 'cursor-not-allowed opacity-40',
                    )}
                  >
                    <span className="min-w-0 flex-1 break-words">{o.label || ' '}</span>
                    {chosen && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
                  </div>
                </Fragment>
              )
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
