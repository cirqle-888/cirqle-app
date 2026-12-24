/**
 * Pure rules for the social team's two autopilot jobs (social-team.ts):
 * planned posts left unstarted after their date, and the monthly team report.
 */
import { addDays } from './social-rules'

/** A planned post this many days past its date and still not started is flagged. */
export const STALE_AFTER_DAYS = 3

/** Request statuses that mean nobody has started the work yet. */
export const NOT_STARTED = ['submitted', 'under_review', 'approved'] as const

export interface PlannedRequestRow {
  id: string
  ref_no: number | null
  title: string | null
  status: string
  social_meta: { scheduled_date?: string | null } | null
  client?: { name?: string | null } | { name?: string | null }[] | null
}

export interface StalePost { id: string; ref: string; title: string; client: string; date: string; daysLate: number }

const clientName = (c: PlannedRequestRow['client']) => (Array.isArray(c) ? c[0]?.name : c?.name) || 'client'
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

/**
 * Planned posts (requests made from a social plan) whose post date is
 * STALE_AFTER_DAYS or more behind today and that nobody has started.
 * Oldest first.
 */
export function pickStalePosts(rows: PlannedRequestRow[], today: string): StalePost[] {
  const cutoff = addDays(today, -STALE_AFTER_DAYS)
  const out: StalePost[] = []
  for (const r of rows) {
    if (!(NOT_STARTED as readonly string[]).includes(r.status)) continue
    const date = r.social_meta?.scheduled_date
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > cutoff) continue
    out.push({
      id: r.id,
      ref: `REQ-${String(r.ref_no ?? 0).padStart(4, '0')}`,
      title: (r.title || '').trim() || 'Untitled post',
      client: clientName(r.client),
      date,
      daysLate: daysBetween(date, today),
    })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref))
}

/** One line per client: "Sea Star 12 (oldest 30 Nov)". */
export function staleSummary(posts: StalePost[], maxClients = 6): string {
  const byClient = new Map<string, StalePost[]>()
  for (const p of posts) byClient.set(p.client, [...(byClient.get(p.client) ?? []), p])
  const parts = [...byClient.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([client, list]) => `${client} ${list.length} (oldest ${list[0].date})`)
  const shown = parts.slice(0, maxClients).join(' · ')
  return parts.length > maxClients ? `${shown} · and ${parts.length - maxClients} more clients` : shown
}

/** The month the report on `today` covers: last month, and only on the 1st. */
export function monthlyReportMonth(today: string): string | null {
  if (today.slice(8, 10) !== '01') return null
  return addDays(today, -1).slice(0, 7)
}
