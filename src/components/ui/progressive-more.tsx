'use client'

/**
 * The foot of a list drawn a part at a time (lib/hooks/use-progressive-list).
 *
 * Says how much is on screen, offers the rest in one click, and carries the
 * marker that draws more rows as the reader nears the end: an invisible strip
 * reaching 600px above this line, so the next rows are there before the last
 * one is reached.
 */
export function ProgressiveMore({
  shown, total, sentinelRef, onShowAll, colSpan, noun = 'rows',
}: {
  shown: number
  total: number
  sentinelRef: (el: Element | null) => void | (() => void)
  onShowAll: () => void
  /** Inside a <tbody>: the number of columns to span. Omit in a plain list. */
  colSpan?: number
  noun?: string
}) {
  const body = (
    <div className="relative flex items-center justify-center gap-2 px-4 py-3 text-xs text-muted-foreground">
      <span key={shown} ref={sentinelRef} aria-hidden className="pointer-events-none absolute left-0 -top-[600px] h-[600px] w-px" />
      <span>Showing {shown.toLocaleString('en-IN')} of {total.toLocaleString('en-IN')} {noun}</span>
      <button type="button" onClick={onShowAll} className="font-medium text-primary hover:underline">Show all</button>
    </div>
  )
  if (colSpan) return <tr><td colSpan={colSpan} className="p-0">{body}</td></tr>
  return body
}
