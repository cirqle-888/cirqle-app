import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { invalidateReference } from '@/lib/supabase/reference-cache'
import { isReferenceTable } from '@/lib/supabase/reference-rules'

/**
 * "I just changed this reference table from the browser" — empties the
 * server's cached copy of it (see lib/supabase/reference-report.ts).
 *
 * It reads and writes no data. The worst a signed-in person can do with it is
 * make the next page read a list from the database instead of from the cache,
 * which is what every page did before the cache existed.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  if (!data?.claims?.sub) return NextResponse.json({ ok: false }, { status: 401 })

  const body = await request.json().catch(() => null) as { table?: unknown } | null
  const table = typeof body?.table === 'string' ? body.table : null
  if (!isReferenceTable(table)) return NextResponse.json({ ok: false }, { status: 400 })

  invalidateReference(table)
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
}
