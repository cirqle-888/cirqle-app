'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, MoreHorizontal, type LucideIcon } from 'lucide-react'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useSwipeDismiss } from '@/lib/ui/use-swipe-dismiss'
import { useBackClose } from '@/lib/mobile/back-stack'

const ACTION_CONTROLS = 'button:not([disabled]), a[href], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'

function menuControls(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLElement>(ACTION_CONTROLS)].filter(control =>
    !control.matches(':disabled, [aria-disabled="true"]') &&
    !control.closest('[hidden], [inert], [aria-hidden="true"]') &&
    control.getClientRects().length > 0)
}

function focusControl(menu: HTMLElement, control: HTMLElement) {
  for (const item of menuControls(menu)) item.tabIndex = item === control ? 0 : -1
  control.focus({ preventScroll: true })
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export interface SheetItem {
  key: string
  label: string
  icon: LucideIcon
  onSelect: () => void
  danger?: boolean
  /** Shown on the right, e.g. the current setting. */
  hint?: string
  /**
   * 'top': one of the few everyday actions, drawn as a big icon tile in a row
   * at the top. 'more': a rarely used action, kept behind "More" so the menu
   * stays short. Unset: a plain row in the list.
   */
  tier?: 'top' | 'more'
}

/**
 * One menu, two shapes: a bottom sheet on a phone (thumb reach, like
 * WhatsApp's press-and-hold menu) and a small floating menu at the pointer on
 * a computer (like Slack's right-click). `header` is for the reaction row.
 */
export function ActionSheet({ items, header, title, label, floatingHeader = false, anchor, onClose }: {
  items: SheetItem[]
  header?: React.ReactNode
  title?: string
  /** Read out by a screen reader when there is no visible title. */
  label?: string
  /**
   * On a phone, float the header (the reaction pill) just above the held
   * message, apart from the sheet, the way WhatsApp does.
   */
  floatingHeader?: boolean
  /** Where the pointer was. Ignored on a phone. */
  anchor?: { x: number; y: number } | null
  onClose: () => void
}) {
  const [phone] = useState(() => typeof window !== 'undefined' && (window.innerWidth < 768 || window.matchMedia('(pointer: coarse)').matches))
  const ref = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  useScrollGuard(rootRef)
  const focusOrigin = useRef<{ trigger: HTMLElement | null; dialogs: Set<Element> } | null>(null)
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => { onCloseRef.current = onClose }, [onClose])
  useBackClose(true, onClose)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [showMore, setShowMore] = useState(false)
  const sheetRef = useRef<HTMLDivElement>(null)
  const pillRef = useRef<HTMLDivElement>(null)
  const [pillTop, setPillTop] = useState<number | null>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  // Pull the sheet down to close it; a tap on the backdrop slides it away too.
  const slideAway = useSwipeDismiss(sheetRef, onClose, { enabled: phone, fade: [backdropRef, pillRef] })

  // The finger that held a message is still down when this opens under it,
  // and on a phone the reaction pill lands right there. iOS then began
  // selecting the emoji under the finger (they are text) and put its own
  // Copy / Look Up / Translate bar on top of our menu. The message rows are
  // already unselectable on touch; the menu is too, and a selection that
  // starts inside it anyway is refused.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const refuse = (event: Event) => event.preventDefault()
    root.addEventListener('selectstart', refuse)
    return () => root.removeEventListener('selectstart', refuse)
  }, [])

  // The parent supplies inline callbacks. Keep the focus lifetime tied to the
  // menu itself so a background chat refresh does not move the user's focus.
  useEffect(() => {
    const menu = ref.current
    if (!menu) return
    if (!focusOrigin.current) focusOrigin.current = {
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      dialogs: new Set(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')),
    }
    const { trigger, dialogs: existingDialogs } = focusOrigin.current
    const controls = menuControls(menu)
    // Header content is supplied by the caller (the quick reaction buttons).
    // Give those controls the same semantics and keyboard behavior as actions.
    for (const control of controls) {
      if (!control.hasAttribute('role')) control.setAttribute('role', 'menuitem')
      control.tabIndex = -1
    }
    // A finger opened it on a phone: hold focus on the menu itself, so no
    // focus ring lands on the first reaction. Arrow keys still reach them all.
    if (controls[0] && !phone) focusControl(menu, controls[0])
    else menu.focus({ preventScroll: true })

    const onKey = (event: KeyboardEvent) => {
      if (!menu.isConnected) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'Tab'].includes(event.key)) return
      const current = menuControls(menu)
      event.preventDefault()
      event.stopPropagation()
      if (!current.length) { menu.focus({ preventScroll: true }); return }
      const index = current.indexOf(document.activeElement as HTMLElement)
      const backwards = event.key === 'ArrowUp' || event.key === 'ArrowLeft' || (event.key === 'Tab' && event.shiftKey)
      const next = event.key === 'Home' ? 0
        : event.key === 'End' ? current.length - 1
          : index < 0 ? (backwards ? current.length - 1 : 0)
            : (index + (backwards ? -1 : 1) + current.length) % current.length
      focusControl(menu, current[next])
    }
    // Capture keeps a dialog underneath this sheet from processing the same
    // Escape or Tab. The backdrop makes this a contained interaction on both
    // desktop and mobile, so Tab cycles through actions as well as reactions.
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      const heldFocus = menu.contains(document.activeElement) || document.activeElement === document.body
      requestAnimationFrame(() => {
        if (!heldFocus || menu.isConnected || !trigger?.isConnected || trigger === document.body || trigger.matches(':disabled')) return
        const active = document.activeElement
        // Rename/forward/etc. can replace this menu with another dialog in the
        // same render. Let that dialog own focus, including its deferred focus.
        if (active && active !== document.body && !menu.contains(active)) return
        if ([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(dialog => !existingDialogs.has(dialog))) return
        trigger.focus({ preventScroll: true })
      })
    }
  }, [phone])

  // Keep the floating menu inside the window.
  useLayoutEffect(() => {
    if (phone || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    const x = anchor?.x ?? window.innerWidth / 2, y = anchor?.y ?? window.innerHeight / 2
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    })
  }, [phone, anchor])

  // The floating reaction pill sits just above the finger, or just below it
  // when the message is near the top, and never under the sheet.
  const floating = phone && floatingHeader && !!header
  useLayoutEffect(() => {
    if (!floating) return
    const place = () => {
      const sheet = sheetRef.current, pill = pillRef.current
      if (!sheet || !pill) return
      // offsetTop ignores the sheet's slide-up transform: where it will rest.
      const h = pill.offsetHeight, max = sheet.offsetTop - h - 12
      const y = anchor?.y ?? max
      let top = y - h - 28
      if (top < 12) top = y + 28
      setPillTop(Math.max(12, Math.min(top, max)))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [floating, anchor, showMore])

  const run = (fn: () => void) => { onClose(); fn() }
  const tops = items.filter(it => it.tier === 'top')
  const rows = items.filter(it => !it.tier)
  const more = items.filter(it => it.tier === 'more')
  const rowClass = `flex w-full items-center gap-3 px-4 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary active:bg-muted ${phone ? 'py-3' : 'py-2'}`
  const row = (it: SheetItem) => (
    <button key={it.key} type="button" role="menuitem" tabIndex={-1} onClick={() => run(it.onSelect)}
      className={`${rowClass} ${it.danger ? 'text-red-500' : ''}`}>
      <it.icon aria-hidden="true" className="h-4 w-4 shrink-0 opacity-80" />
      <span className="flex-1">{it.label}</span>
      {it.hint && <span className="text-xs text-muted-foreground">{it.hint}</span>}
    </button>
  )
  const list = (
    <>
      {tops.length > 0 && (
        <div role="group" aria-label="Quick actions" className={`grid gap-1 ${phone ? 'px-2 pb-1 pt-3' : 'p-1.5'}`}
          style={{ gridTemplateColumns: `repeat(${tops.length}, minmax(0, 1fr))` }}>
          {tops.map(it => (
            <button key={it.key} type="button" role="menuitem" tabIndex={-1} onClick={() => run(it.onSelect)}
              className={`flex min-w-0 flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-medium outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-primary active:bg-muted ${it.danger ? 'text-red-500' : ''}`}>
              <span className={`flex items-center justify-center rounded-full bg-muted ${phone ? 'h-11 w-11' : 'h-8 w-8'}`}>
                <it.icon aria-hidden="true" className={phone ? 'h-5 w-5' : 'h-4 w-4'} />
              </span>
              <span className="max-w-full truncate">{it.label}</span>
            </button>
          ))}
        </div>
      )}
      {(rows.length > 0 || more.length > 0) && (
        <div role="group" aria-label="Actions" className={`py-1 ${tops.length ? 'border-t border-border' : ''}`}>
          {rows.map(row)}
          {more.length > 0 && (
            <button type="button" role="menuitem" tabIndex={-1} aria-expanded={showMore} onClick={() => setShowMore(v => !v)}
              className={`${rowClass} text-muted-foreground`}>
              <MoreHorizontal aria-hidden="true" className="h-4 w-4 shrink-0 opacity-80" />
              <span className="flex-1">{showMore ? 'Less' : 'More'}</span>
              <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${showMore ? 'rotate-180' : ''}`} />
            </button>
          )}
          {showMore && more.map(row)}
        </div>
      )}
    </>
  )

  return createPortal(
    // select-none: see the selectstart guard above — a menu holds nothing to select.
    <div ref={rootRef} className="fixed inset-0 z-[210] select-none [-webkit-touch-callout:none]" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
      // Android raises contextmenu for the very hold that opened this sheet, a
      // moment after it appears under the finger: closing on it made the menu
      // flash and vanish. On a phone it is only swallowed; a right-click
      // outside the floating menu on a computer still closes it.
      onContextMenu={e => { e.preventDefault(); if (!phone) onClose() }}>
      {phone ? (
        <>
          <div ref={backdropRef} className={`sheet-backdrop-in absolute inset-0 ${floating ? 'bg-black/40' : 'bg-black/50'}`} onClick={slideAway} />
          {/* One menu holds the pill and the sheet, so arrow keys reach both;
              the space between them lets a tap fall through to the backdrop. */}
          <div ref={ref} role="menu" aria-label={title ?? label ?? 'Actions'} tabIndex={-1} className="pointer-events-none absolute inset-0 outline-none">
            {floating && (
              <div ref={pillRef} role="group" aria-label="Reactions"
                style={{ top: pillTop == null ? -9999 : `max(calc(env(safe-area-inset-top) + 8px), ${pillTop}px)` }}
                className="pointer-events-auto absolute inset-x-0 flex justify-center px-2 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-primary">
                {header}
              </div>
            )}
            <div ref={sheetRef}
              className="sheet-up pointer-events-auto absolute inset-x-0 bottom-0 max-h-[70dvh] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-border bg-background pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-2xl">
              <div aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/30" />
              {title && <p className="truncate px-4 pt-3 text-xs text-muted-foreground">{title}</p>}
              {header && !floating && <div role="group" aria-label="Reactions" className="px-3 pt-3 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-primary">{header}</div>}
              {list}
            </div>
          </div>
        </>
      ) : (
        <div ref={ref} role="menu" aria-label={title ?? label ?? 'Actions'} tabIndex={-1}
          style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
          className="menu-pop absolute max-h-[calc(100dvh-1rem)] w-64 overflow-y-auto overscroll-contain rounded-xl border border-border bg-background shadow-2xl">
          {header && <div role="group" aria-label="Reactions" className="border-b border-border p-2 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-primary">{header}</div>}
          {list}
        </div>
      )}
    </div>,
    document.body,
  )
}
