'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'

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
}

/**
 * One menu, two shapes: a bottom sheet on a phone (thumb reach, like
 * WhatsApp's press-and-hold menu) and a small floating menu at the pointer on
 * a computer (like Slack's right-click). `header` is for the reaction row.
 */
export function ActionSheet({ items, header, title, anchor, onClose }: {
  items: SheetItem[]
  header?: React.ReactNode
  title?: string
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
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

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
    if (controls[0]) focusControl(menu, controls[0])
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
  }, [])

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

  const run = (fn: () => void) => { onClose(); fn() }
  const list = (
    <div role="group" aria-label="Actions" className="py-1">
      {items.map(it => (
        <button key={it.key} type="button" role="menuitem" tabIndex={-1} onClick={() => run(it.onSelect)}
          className={`flex w-full items-center gap-3 px-4 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary active:bg-muted ${phone ? 'py-3' : 'py-2'} ${it.danger ? 'text-red-500' : ''}`}>
          <it.icon aria-hidden="true" className="h-4 w-4 shrink-0 opacity-80" />
          <span className="flex-1">{it.label}</span>
          {it.hint && <span className="text-xs text-muted-foreground">{it.hint}</span>}
        </button>
      ))}
    </div>
  )

  return createPortal(
    <div ref={rootRef} className="fixed inset-0 z-[210]" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
      onContextMenu={e => { e.preventDefault(); onClose() }}>
      {phone ? (
        <>
          <div className="sheet-backdrop-in absolute inset-0 bg-black/50" onClick={onClose} />
          <div ref={ref} role="menu" aria-label={title ?? 'Actions'} tabIndex={-1}
            className="sheet-up absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-border bg-background pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-2xl">
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/30" />
            {title && <p className="truncate px-4 pt-3 text-xs text-muted-foreground">{title}</p>}
            {header && <div role="group" aria-label="Reactions" className="px-3 pt-3 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-primary">{header}</div>}
            {list}
          </div>
        </>
      ) : (
        <div ref={ref} role="menu" aria-label={title ?? 'Actions'} tabIndex={-1}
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
