/**
 * How many pages an offer has, and when the task's quantity may follow it.
 *
 * A flyer is billed by its pages, and an offer's task holds them as its
 * quantity. The list already says how many there are: the highest page any
 * product is on. The task was made with quantity 1 and never told, so a
 * five-page offer read "1" in Tasks until someone counted and typed it.
 */

/** The offer's page count: the highest page a product is on. No page means page 1. */
export function offerPageCount(products: readonly { page?: number | null }[]): number {
  let pages = 1
  for (const p of products) {
    const page = typeof p.page === 'number' && Number.isFinite(p.page) ? Math.floor(p.page) : 1
    if (page > pages) pages = page
  }
  return pages
}

/**
 * The quantity the task must still hold for the offer's page count to be
 * written over it, or null to leave the task alone.
 *
 * It follows only a number the offer put there: the count the last save
 * left, or 1, what the task was made with (so an offer saved before this
 * existed catches up on its next save). Anything else was typed by a
 * person, for pages the list does not have for instance, and stays.
 */
export function quantityToReplace(o: {
  /** What the task says now. */
  quantity: number | null | undefined
  /** The offer's page count before this save; 1 on its first save. */
  pagesBefore: number
  /** The offer's page count now. */
  pagesNow: number
}): number | null {
  const quantity = Number(o.quantity ?? 1)
  if (!Number.isFinite(quantity) || quantity === o.pagesNow) return null
  if (quantity === o.pagesBefore || quantity === 1) return quantity
  return null
}
