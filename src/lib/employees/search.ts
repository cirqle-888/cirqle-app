/**
 * Directory search and filters. Pure, so the same rules run in tests and in
 * the browser.
 *
 * The rows passed in are ALREADY scoped and projected on the server: a row the
 * viewer may not see never arrives, and a contact the viewer may not see is
 * absent from the row. So a hidden name or phone cannot match, and the counts
 * shown are counts of rows the viewer may see.
 */
import { phoneMatches } from './phone'
import type { AppAccess, Employment } from './status'

export interface DirectoryRow {
  id: string
  cqid: string
  avatarUrl: string | null
  designation: { id: string; name: string } | null
  isAdminDesignation: boolean
  categories: { id: string; name: string }[]
  services: { id: string; name: string }[]
  employment: Employment
  access: AppAccess
  warnings: string[]
  inviteExpiresAt: string | null
  attention: AttentionItem[]
  /** Present only for viewers allowed to see contact details. */
  contact?: { email: string | null; phone: string | null }
}

export type AttentionKind =
  | 'invite_expired' | 'correction_pending' | 'no_designation'
  | 'no_assignment' | 'state_conflict'

export interface AttentionItem { kind: AttentionKind; label: string }

export type ViewFilter = 'active' | 'all' | 'archived' | 'attention'

export interface DirectoryFilters {
  view: ViewFilter
  q: string
  designation?: string
  category?: string
  service?: string
  access?: AppAccess | ''
}

/** Lower-case, Unicode-normalised, single-spaced. Works for Malayalam and English. */
export function normalizeText(s: string | null | undefined): string {
  return (s ?? '').normalize('NFC').toLocaleLowerCase('en').replace(/\s+/g, ' ').trim()
}

/** "cqid 7", "CQID007", "007" and "7" all find CQID007. */
function cqidMatches(q: string, cqid: string): boolean {
  const c = cqid.toLowerCase()
  const compact = q.replace(/\s+/g, '')
  if (c.includes(compact)) return true
  const num = compact.replace(/^cqid/, '')
  if (/^\d+$/.test(num)) return Number(c.replace(/\D/g, '')) === Number(num)
  return false
}

export function rowMatchesQuery(
  row: DirectoryRow,
  rawQuery: string,
  nameOf: (cqid: string) => string,
): boolean {
  const q = normalizeText(rawQuery)
  if (!q) return true
  if (cqidMatches(q, row.cqid)) return true
  // nameOf returns the CQID for anyone whose name this viewer may not see.
  const shown = nameOf(row.cqid)
  if (shown !== row.cqid && normalizeText(shown).includes(q)) return true
  if (row.designation && normalizeText(row.designation.name).includes(q)) return true
  if (row.contact) {
    if (row.contact.email && normalizeText(row.contact.email).includes(q)) return true
    if (phoneMatches(rawQuery, row.contact.phone)) return true
  }
  return false
}

export function rowMatchesView(row: DirectoryRow, view: ViewFilter): boolean {
  switch (view) {
    case 'active': return row.employment === 'active' || row.employment === 'unknown'
    case 'archived': return row.employment === 'archived'
    case 'attention': return row.attention.length > 0
    default: return true
  }
}

export function filterDirectory(
  rows: DirectoryRow[],
  f: DirectoryFilters,
  nameOf: (cqid: string) => string,
): DirectoryRow[] {
  return rows.filter(r =>
    rowMatchesView(r, f.view)
    && (!f.designation || (f.designation === 'none' ? !r.designation : r.designation?.id === f.designation))
    && (!f.category || r.categories.some(c => c.id === f.category))
    && (!f.service || r.services.some(s => s.id === f.service))
    && (!f.access || r.access === f.access)
    && rowMatchesQuery(r, f.q, nameOf))
}

/** Counts per view, over rows the viewer may see. */
export function viewCounts(rows: DirectoryRow[]): Record<ViewFilter, number> {
  return {
    active: rows.filter(r => rowMatchesView(r, 'active')).length,
    all: rows.length,
    archived: rows.filter(r => rowMatchesView(r, 'archived')).length,
    attention: rows.filter(r => r.attention.length > 0).length,
  }
}

/** The one next step to offer on a row, given what the viewer may do. */
export type NextAction = 'review' | 'renew_invite' | 'invite' | 'finish_setup' | 'open'

export function nextActionFor(row: DirectoryRow, can: { invite: boolean; review: boolean; edit: boolean }): NextAction {
  if (can.review && row.attention.some(a => a.kind === 'correction_pending')) return 'review'
  if (row.employment === 'archived') return 'open'
  if (can.invite && row.access === 'invite_expired') return 'renew_invite'
  if (can.edit && row.attention.some(a => a.kind === 'no_designation' || a.kind === 'no_assignment')) return 'finish_setup'
  if (can.invite && row.access === 'no_login' && row.employment === 'active') return 'invite'
  return 'open'
}

export const NEXT_ACTION_LABEL: Record<NextAction, string> = {
  review: 'Review changes',
  renew_invite: 'Renew invite',
  invite: 'Invite',
  finish_setup: 'Finish setup',
  open: 'Open profile',
}
