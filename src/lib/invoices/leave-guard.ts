/**
 * Which clicks on a link take the person off a form they have started.
 *
 * The New invoice form used to notice this by replacing the browser's History
 * API. That asked "Leave without creating this invoice?" whenever the address
 * bar changed for any reason (a list filter, the router's own bookkeeping after
 * a save), and did not ask at all when a link really left the page: by the time
 * the router writes the new address the old page is already gone. It also held
 * that address back, so the bar kept showing Invoices over another page.
 *
 * A click is caught before the router acts, so the question can be asked while
 * the form is still on screen.
 */

export interface LinkClick {
  /** The link's resolved address (HTMLAnchorElement.href). */
  href: string
  target?: string | null
  download?: boolean
  /** MouseEvent.button: 0 is the main button. */
  button?: number
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

export interface Here {
  origin: string
  pathname: string
}

/**
 * The in-app address a click would open in this tab, when that is another page
 * than the one the form is on. Null when the form is not left: a new tab or
 * window, a download, another site (the browser's own "leave site?" covers
 * that), or the same page with other filters.
 */
export function leavingHref(click: LinkClick, here: Here): string | null {
  if ((click.button ?? 0) !== 0) return null
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null
  if (click.download) return null
  const target = (click.target ?? '').trim().toLowerCase()
  if (target && target !== '_self') return null

  let url: URL
  try { url = new URL(click.href, here.origin) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.origin !== here.origin) return null
  if (samePath(url.pathname, here.pathname)) return null
  return `${url.pathname}${url.search}${url.hash}`
}

function samePath(a: string, b: string): boolean {
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)
  return trim(a) === trim(b)
}
