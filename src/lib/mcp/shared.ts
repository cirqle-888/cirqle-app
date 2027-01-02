/* eslint-disable @typescript-eslint/no-explicit-any -- rows from the untyped Supabase admin client. */
/**
 * Shared pieces of the Cirqle MCP server: the result shape, client lookup and
 * the column lists. Kept apart so the tool files can share them.
 */
import { z } from 'zod'
import type { createAdminClient } from '@/lib/supabase/server'
import { findClient } from '@/lib/ai/request-capture'

export type Admin = ReturnType<typeof createAdminClient>

export const MAX_LIMIT = 100
export const limitSchema = z.number().int().min(1).max(MAX_LIMIT).default(25).describe(`Max rows (1–${MAX_LIMIT}).`)
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD').describe('YYYY-MM-DD')

export const CLIENT_COLS = 'id, code, name, contact_name, email, phone, country, region, default_currency, billing_cycle, is_active, created_at'
export const TASK_COLS = 'id, task_number, title, status, task_date, quantity, currency, billing_amount, billing_amount_inr, billing_mode, is_billable, client:clients(name), service:services!tasks_service_id_fkey(name)'
export const INVOICE_COLS = 'id, invoice_number, status, issue_date, due_date, currency, subtotal, tax_amount, total_amount, total_amount_inr, paid_amount, paid_amount_inr, client:clients(name)'
export const REQUEST_COLS = 'id, ref_no, title, status, client_status, priority, source, due_date, created_at, submitter_name, client:clients(name), service:services!task_requests_service_id_fkey(name)'

export const inr = (n: unknown) => `₹${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`

// ── What a tool answers with ─────────────────────────────────────────────────

/**
 * Most characters of rows in one answer. Claude Code moves a text answer over
 * 50,000 characters to a file and shows the model only its start, so stay
 * under that with room for the summary.
 */
export const MAX_ROWS_TEXT = 40_000
/** Where long texts (captions, briefs, saved prompts) are cut: the first size that lets every row fit. */
const TEXT_CUTS = [Infinity, 1_000, 400, 150]
/** A text this long that the summary already holds is not sent again with the rows. */
const REPEAT_FROM = 80

export interface ResultOptions {
  /** Fields kept out of the text the AI reads, e.g. a lead's phone. They stay in structuredContent. */
  leaveOut?: readonly string[]
  /** The limit the list was read with. A list that long may not be all of it, and the AI is told so. */
  limit?: number
}

/** The data as compact JSON: empty fields dropped, long texts and long lists cut to the sizes given. */
function toJson(data: unknown, summary: string, leaveOut: readonly string[], maxText: number, maxRows = Infinity): string {
  return JSON.stringify(data, (key, value: unknown) => {
    if (value === null || value === '' || leaveOut.includes(key)) return undefined
    if (Array.isArray(value)) return value.length > maxRows ? value.slice(0, maxRows) : value
    if (typeof value !== 'string') return value
    if (value.length >= REPEAT_FROM && summary.includes(value)) return '(in the text above)'
    // The replace drops half an emoji left at the cut: some JSON readers refuse one.
    return value.length > maxText ? `${value.slice(0, maxText).replace(/[\uD800-\uDBFF]$/, '')}…` : value
  })
}

/** The rows as text, no longer than MAX_ROWS_TEXT, and what the AI must know about anything cut. */
function rowsText(data: unknown, summary: string, leaveOut: readonly string[]): { json: string; note: string } {
  for (const cut of TEXT_CUTS) {
    const json = toJson(data, summary, leaveOut, cut)
    if (json.length <= MAX_ROWS_TEXT) return { json, note: cut === Infinity ? '' : `\nTexts over ${cut} characters are cut (…).` }
  }
  // Even short texts are too many: as many rows of each list as fit. A row is
  // at least a character, so MAX_ROWS_TEXT rows never fit.
  const cut = TEXT_CUTS[TEXT_CUTS.length - 1]
  let fits = 0
  let tooMany = MAX_ROWS_TEXT
  while (tooMany - fits > 1) {
    const middle = Math.floor((fits + tooMany) / 2)
    if (toJson(data, summary, leaveOut, cut, middle).length <= MAX_ROWS_TEXT) fits = middle
    else tooMany = middle
  }
  return {
    json: toJson(data, summary, leaveOut, cut, fits),
    note: `\nOnly the first ${fits} rows of each list fit here, and texts over ${cut} characters are cut (…). Narrow the filter to see the rest.`,
  }
}

/**
 * Uniform tool result: a short summary, then the rows.
 *
 * The rows go out twice: in `structuredContent`, for apps that read it, and as
 * JSON in a text block of their own. The MCP spec asks for both, because some
 * AI apps, Claude among them, show the model only the text. With the summary
 * alone, list_requests told Claude how many requests there were and nothing
 * about any of them.
 */
export function result(text: string, data: unknown, { leaveOut = [], limit = Infinity }: ResultOptions = {}) {
  const structuredContent = (data && typeof data === 'object' && !Array.isArray(data)) ? data as Record<string, unknown> : { rows: data }
  const { json, note } = rowsText(structuredContent, text, leaveOut)
  const atLimit = Object.values(structuredContent).some(v => Array.isArray(v) && v.length >= limit)
  const more = atLimit ? `\nThe limit was ${limit}, so there may be more: do not read this as the total.` : ''
  const content = [{ type: 'text' as const, text: `${text}${more}${note}` }]
  if (json !== '{}') content.push({ type: 'text', text: json })
  return { content, structuredContent }
}

export function fail(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true }
}

/** Resolve a client by name fragment or UUID; null when nothing matches. */
export async function resolveClient(admin: Admin, ref: string | undefined) {
  const q = (ref || '').trim()
  if (!q) return null
  if (/^[0-9a-f-]{36}$/i.test(q)) {
    const { data } = await admin.from('clients').select('id, name, code').eq('id', q).maybeSingle()
    return data
  }
  return findClient(admin, q)
}

export function flatten<T extends Record<string, any>>(rows: T[] | null) {
  return (rows || []).map((r) => ({
    ...r,
    client: r.client?.name ?? null,
    service: r.service?.name ?? null,
  }))
}

