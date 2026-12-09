'use client'

import { isNative } from '@/lib/native'

/**
 * Opening a new window for a print document or a file, without a blank page.
 *
 * The usual trick, window.open('') then writing into it or pointing it at a
 * file, leaves about:blank as that window's first page. On an iPhone or iPad
 * (Safari, or Cirqle added to the Home Screen) the window is a browser sheet,
 * and Back from the document lands on that empty page: a white screen with
 * "Search or enter website name". There, the document is opened from its own
 * address instead, so there is no blank page to go back to.
 *
 * Everywhere else (desktop browsers, the Mac app, the Android app, which
 * catches window.open('') for its own printing) nothing changes.
 */

/** An iPhone or iPad web browser, not the native shell. iPadOS reports itself as a Mac with touch. */
export function isAppleMobileWeb(): boolean {
  if (typeof navigator === 'undefined' || isNative()) return false
  const ua = navigator.userAgent
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
}

const PRINT_SCRIPT = '<script>addEventListener("load",function(){setTimeout(function(){print()},250)})</script>'

/**
 * Show an HTML document in a new window. `print`: open the print dialog once
 * it has loaded (for documents that do not print themselves).
 */
export function openHtmlWindow(html: string, opts: { features?: string; print?: boolean } = {}): void {
  if (isAppleMobileWeb()) {
    const doc = opts.print ? (/<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${PRINT_SCRIPT}</body>`) : html + PRINT_SCRIPT) : html
    const url = URL.createObjectURL(new Blob([doc], { type: 'text/html' }))
    window.open(url, '_blank')
    // Long enough for the window to load it, and for a Back and Forward in it.
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000)
    return
  }
  const w = window.open('', '_blank', opts.features)
  if (!w) return
  w.document.write(html)
  w.document.close()
  if (opts.print) setTimeout(() => w.print(), 250)
}
