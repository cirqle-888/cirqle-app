/**
 * In-house brand clients — pure rules.
 *
 * Each of Cirqle's own brands (Memoura, Deal Studio, …) can have ONE client
 * row that stands for it: clients.own_brand_id = the brand (migration
 * 20261217100000_in_house_brand_clients, unique per brand). It exists so the
 * brand can use everything that hangs off a client — Client Card, social
 * plans, requests, chats, assets — like any customer would.
 *
 * But it is not a customer:
 *   - it is never invoiced, so work for it is saved as INTERNAL work for the
 *     brand (client_id NULL, brand_id set, scope 'company'). The task→invoice
 *     trigger ignores NULL-client tasks, which is what keeps it off invoices
 *     without any database change;
 *   - it is kept out of client counts, client lists and invoice pickers.
 *
 * No database access here, so the rules are testable on their own.
 */

import type { Brand } from './brands'

export interface InHouseClientRow {
  id: string
  own_brand_id?: string | null
}

/** client id → the brand it stands for. Only in-house clients are in it. */
export type InHouseIndex = ReadonlyMap<string, string>

export const EMPTY_IN_HOUSE: InHouseIndex = new Map()

export function inHouseIndex(rows: readonly InHouseClientRow[] | null | undefined): InHouseIndex {
  const out = new Map<string, string>()
  for (const r of rows ?? []) if (r?.id && r.own_brand_id) out.set(r.id, r.own_brand_id)
  return out
}

/** The brand an in-house client stands for, or null for a real client. */
export function inHouseBrandOf(clientId: string | null | undefined, index: InHouseIndex): string | null {
  return clientId ? index.get(clientId) ?? null : null
}

export function isInHouseClient(clientId: string | null | undefined, index: InHouseIndex): boolean {
  return inHouseBrandOf(clientId, index) !== null
}

/**
 * Drop in-house clients from a client list (client counts, invoice pickers,
 * the task client picker). Rows that carry own_brand_id themselves are
 * dropped too, so a list read with that column needs no index.
 */
export function withoutInHouse<T extends { id: string; own_brand_id?: string | null }>(
  rows: readonly T[],
  index: InHouseIndex = EMPTY_IN_HOUSE,
): T[] {
  return rows.filter(r => !r.own_brand_id && !index.has(r.id))
}

export interface TaskOwner {
  client_id: string | null
  /** Set only when the work is for an in-house client. */
  brand_id?: string
  /** Set only when the work is for an in-house client. */
  scope?: 'company'
}

/**
 * Who a new task belongs to. A real client stays as it is. An in-house
 * client becomes internal work for its brand, so it is never billed.
 */
export function taskOwnerFor(clientId: string | null | undefined, index: InHouseIndex): TaskOwner {
  const brandId = inHouseBrandOf(clientId, index)
  if (brandId) return { client_id: null, brand_id: brandId, scope: 'company' }
  return { client_id: clientId || null }
}

/**
 * The client code an in-house client gets: the brand's short code ("MEM"),
 * else its slug in capitals. Never a plain number, so it can't collide with
 * the 001, 002 … codes real clients get.
 */
export function inHouseClientCode(brand: Pick<Brand, 'slug' | 'name'> & { short_code?: string | null }): string {
  const short = (brand.short_code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (short && !/^\d+$/.test(short)) return short
  const fromSlug = (brand.slug || brand.name).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return fromSlug && !/^\d+$/.test(fromSlug) ? fromSlug : `BRAND-${fromSlug || 'X'}`
}

/**
 * An existing, not-yet-linked client that already stands for this brand
 * (same code, or same name), so setting up the in-house client adopts it
 * instead of making a second one.
 */
export function findAdoptableClient<T extends { id: string; code?: string | null; name?: string | null; own_brand_id?: string | null }>(
  rows: readonly T[],
  brand: Pick<Brand, 'slug' | 'name'> & { short_code?: string | null },
): T | null {
  const code = inHouseClientCode(brand).toLowerCase()
  const name = brand.name.trim().toLowerCase()
  const free = rows.filter(r => !r.own_brand_id)
  return free.find(r => (r.code ?? '').trim().toLowerCase() === code)
    ?? free.find(r => (r.name ?? '').trim().toLowerCase() === name)
    ?? null
}

/**
 * The next plain-number client code (001, 002 …). Codes that are not plain
 * numbers (in-house codes like "MEM") are skipped: sorting codes as text puts
 * "MEM" above "073", which used to restart numbering at 001.
 */
export function nextNumericClientCode(codes: readonly (string | null | undefined)[]): string {
  let max = 0
  for (const c of codes) {
    const s = (c ?? '').trim()
    if (!/^\d+$/.test(s)) continue
    max = Math.max(max, parseInt(s, 10))
  }
  return String(max + 1).padStart(3, '0')
}
