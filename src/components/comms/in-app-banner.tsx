'use client'

import { useEffect, useRef } from 'react'
import { AtSign, Bell, BellRing, MessageCircle, Siren, X } from 'lucide-react'
import { bannerDuration, type Banner } from '@/lib/comms/banner'

/**
 * The card that says something has arrived.
 *
 * Where it sits is the point. It used to rise in the bottom-right corner on
 * every screen, which on a phone is the typing box and the Send button: a new
 * message covered the one being written. Now:
 *   · on a phone it comes down from the top, under the status bar, the place
 *     every phone puts a banner. Nothing you type in or tap to send is there.
 *   · on a computer it stays in the bottom-right, by the chat button it
 *     belongs to, clear of the page's own controls.
 *
 * It is one line of who and one of what, leaves by itself, and never takes
 * focus or blocks what is under it. Tap it to go there; swipe it up (or press
 * the cross) to send it away; holding it keeps it up while you read.
 */
export function InAppBanner({ banner, onOpen, onDismiss }: { banner: Banner; onOpen: () => void; onDismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const held = useRef(false)
  const drag = useRef<{ y: number; dy: number } | null>(null)
  const dismiss = useRef(onDismiss)
  useEffect(() => { dismiss.current = onDismiss })

  // Leaves by itself. The clock restarts when the card changes (another
  // message in the same chat) and waits while a finger or the pointer is on it.
  useEffect(() => {
    if (banner.sticky) return
    const wait = bannerDuration(banner.kind)
    let t: ReturnType<typeof setTimeout>
    const arm = (ms: number) => {
      t = setTimeout(() => { if (held.current) arm(1200); else dismiss.current() }, ms)
    }
    arm(wait)
    return () => clearTimeout(t)
  }, [banner.at, banner.kind, banner.sticky])

  const Icon = banner.kind === 'reminder' ? BellRing : banner.kind === 'urgent' ? Siren : banner.kind === 'mention' ? AtSign
    : banner.key.startsWith('chat:') ? MessageCircle : Bell
  const tone = banner.kind === 'reminder' ? 'border-amber-500/60 ring-2 ring-amber-500/25'
    : banner.kind === 'urgent' ? 'border-red-500/60'
    : banner.kind === 'mention' ? 'border-sky-500/60' : 'border-border'
  const iconTone = banner.kind === 'reminder' ? 'bg-amber-500/15 text-amber-600'
    : banner.kind === 'urgent' ? 'bg-red-500/15 text-red-600'
    : banner.kind === 'mention' ? 'bg-sky-500/15 text-sky-600' : 'bg-primary/10 text-primary'

  const slide = (dy: number, animate: boolean) => {
    const el = ref.current
    if (!el) return
    el.style.transition = animate ? 'transform 200ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease-out' : 'none'
    el.style.transform = dy ? `translate3d(0, ${dy}px, 0)` : ''
    el.style.opacity = dy ? String(Math.max(0.3, 1 + dy / 120)) : ''
  }

  return (
    <div
      ref={ref}
      role={banner.sticky ? 'alert' : 'status'}
      aria-live={banner.sticky ? 'assertive' : 'polite'}
      data-in-app-banner
      className={`pointer-events-auto fixed inset-x-3 top-[calc(env(safe-area-inset-top,0px)+0.5rem)] z-[70] mx-auto max-w-md touch-pan-x rounded-2xl border bg-card/95 shadow-lg backdrop-blur
        animate-in fade-in slide-in-from-top-4 duration-300 ease-out
        md:inset-x-auto md:bottom-24 md:right-5 md:top-auto md:mx-0 md:w-80 md:slide-in-from-top-0 md:slide-in-from-bottom-2 ${tone}`}
      onPointerEnter={e => { if (e.pointerType === 'mouse') held.current = true }}
      onPointerLeave={() => { held.current = false }}
      onTouchStart={e => { held.current = true; drag.current = { y: e.touches[0].clientY, dy: 0 } }}
      onTouchMove={e => {
        const d = drag.current
        if (!d) return
        // Up only: it came from the top, so that is the way it leaves.
        d.dy = Math.min(0, e.touches[0].clientY - d.y)
        slide(d.dy, false)
      }}
      onTouchEnd={() => {
        const d = drag.current
        drag.current = null
        held.current = false
        if (d && d.dy < -28 && !banner.sticky) { slide(-140, true); setTimeout(() => dismiss.current(), 180) }
        else slide(0, true)
      }}
      onTouchCancel={() => { drag.current = null; held.current = false; slide(0, true) }}
    >
      <div className="flex items-center gap-2.5 p-2.5">
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${iconTone}`}>
            <Icon className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold">{banner.title}</span>
              {banner.count > 1 && (
                <span className="shrink-0 rounded-full bg-primary px-1.5 text-[10px] font-bold leading-4 text-primary-foreground">{banner.count > 99 ? '99+' : banner.count}</span>
              )}
            </span>
            {banner.body && <span className="block truncate text-xs text-muted-foreground md:line-clamp-2 md:whitespace-normal">{banner.body}</span>}
          </span>
        </button>
        {banner.sticky ? (
          <button type="button" onClick={onDismiss}
            className="shrink-0 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-600 hover:bg-amber-500/25">Dismiss</button>
        ) : (
          <button type="button" onClick={onDismiss} aria-label="Dismiss"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  )
}
