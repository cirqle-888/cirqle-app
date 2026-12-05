'use client'

import { useEffect, useRef } from 'react'

/**
 * What the phone's Back button closes before it leaves the page.
 *
 * Android's Back (the button or the edge swipe) reaches the app as one event,
 * and all the app did with it was go back a page. So with a sheet, a picture
 * or a dialog open, Back left the page underneath and the thing on top either
 * went with it or stayed over the wrong page. Every phone app closes what is
 * on top first.
 *
 * Anything that opens over the page registers a way to close itself here
 * (useBackClose). The app shell asks closeTopLayer() first; only when nothing
 * is open does Back move through the pages. Things that never registered but
 * are marked up as dialogs still close: see dismissOpenDialog.
 *
 * Only the Android app raises the event, so on the web and the desktop app
 * registering costs one array entry and changes nothing.
 */

interface Layer { close: () => void }
const layers: Layer[] = []

/** Register something that is open. Returns the function that takes it off again. */
export function onBack(close: () => void): () => void {
  const layer: Layer = { close }
  layers.push(layer)
  return () => {
    const i = layers.indexOf(layer)
    if (i >= 0) layers.splice(i, 1)
  }
}

/**
 * Close whatever was opened last. False when nothing is open.
 * The layer is taken off before it is asked to close, so one that refuses
 * (an unanswered confirmation) can never trap Back: the next press moves on.
 */
export function closeTopLayer(): boolean {
  const top = layers.pop()
  if (!top) return false
  try { top.close() } catch { /* a broken closer must not block Back */ }
  return true
}

/** How many things are registered as open. For tests. */
export function openLayers(): number {
  return layers.length
}

/** While `open`, the phone's Back button calls `onClose` instead of leaving the page. */
export function useBackClose(open: boolean, onClose: () => void): void {
  const latest = useRef(onClose)
  useEffect(() => { latest.current = onClose })
  useEffect(() => {
    if (!open) return
    return onBack(() => latest.current())
  }, [open])
}

const DIALOGS = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"]'

/**
 * The invisible sheet a popup lays over the whole screen so that a tap
 * anywhere else closes it: fixed, edge to edge, and empty. Nothing else in the
 * app looks like that, so tapping it is always "close what is open".
 */
function clickAwayLayer(doc: Document): HTMLElement | null {
  const w = doc.documentElement.clientWidth, h = doc.documentElement.clientHeight
  const found = [...doc.querySelectorAll<HTMLElement>('div.fixed.inset-0')].filter(el => {
    if (el.childElementCount > 0 || el.textContent) return false
    const r = el.getBoundingClientRect()
    return r.width >= w - 1 && r.height >= h - 1
  })
  return found[found.length - 1] ?? null
}
let lastTried: { el: Element; at: number } | null = null

/**
 * For anything on screen that looks like a dialog or a menu but never
 * registered: press Escape for it, which is how they all close on a computer.
 * True when a dialog was there and was asked to close. One that ignores Escape
 * is asked only once: the second Back goes on to the page, so nothing can
 * leave the person stuck.
 */
export function dismissOpenDialog(doc: Document = document, now: number = Date.now()): boolean {
  const open = [...doc.querySelectorAll(DIALOGS)].filter(el => el.getClientRects().length > 0)
  const top = open[open.length - 1]
  if (!top) {
    // No dialog, but a popup with a tap-away layer under it: tap the layer.
    const layer = clickAwayLayer(doc)
    if (layer && !(lastTried && lastTried.el === layer && now - lastTried.at < 10_000)) {
      lastTried = { el: layer, at: now }
      layer.click()
      return true
    }
    lastTried = null
    return false
  }
  if (lastTried && lastTried.el === top && now - lastTried.at < 10_000) { lastTried = null; return false }
  lastTried = { el: top, at: now }
  const target = top.contains(doc.activeElement) ? doc.activeElement! : top
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  return true
}
