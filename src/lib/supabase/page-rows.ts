/**
 * Paged reads with nothing server-only in them.
 *
 * lib/supabase/server has the fuller `fetchAll`, but it imports `next/headers`
 * and so cannot be reached from a file a client component also imports (the
 * production build refuses it). lib/finance/profit is such a file: the quote
 * planner's browser code imports its pure helpers.
 *
 * Same contract as fetchAll: rows in page order; on a failed page `error` is
 * set and `data` holds what was read before it. Order the query by a stable
 * column, or pages can repeat or skip rows.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const PAGE = 1000
const MAX_PAGES = 100

export async function pageRows(query: any): Promise<{ data: any[]; error?: any }> {
  const rows: any[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    // One page at a time: the builder is mutable, so each `.range()` replaces the last.
    const { data, error } = await query.range(page * PAGE, page * PAGE + PAGE - 1)
    if (error) return { data: rows, error }
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }
  return { data: rows }
}

/** `pageRows` for an `.in(ids)` read too long for one request: a fresh query per chunk of ids. */
export async function pageRowsIn(
  makeQuery: (idChunk: string[]) => any,
  ids: string[],
  chunkSize = 100,
): Promise<{ data: any[]; error?: any }> {
  const unique = Array.from(new Set(ids ?? []))
  const rows: any[] = []
  for (let i = 0; i < unique.length; i += chunkSize) {
    const { data, error } = await pageRows(makeQuery(unique.slice(i, i + chunkSize)))
    rows.push(...data)
    if (error) return { data: rows, error }
  }
  return { data: rows }
}
