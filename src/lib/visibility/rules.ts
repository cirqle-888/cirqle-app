/**
 * Visibility rules — what shows in each brand / department (pure).
 *
 * Every brand and department already has an AUTOMATIC set of clients and
 * services (lib/brands/scope: a client is in a brand when it buys from it).
 * Business partners follow their clients: a partner is in a brand when one of
 * its clients is. Units → Visibility lets an Admin correct that per cell:
 *
 *   show   — always show this item here
 *   hide   — never show it here
 *   (none) — automatic
 *
 * and per place and kind of item, "only ticked": drop the automatic ones and
 * keep only what is ticked Show there (Memoura: only its own customers).
 *
 * When a team (department) is being looked at inside a brand, the department's
 * own cell and setting win; with none, the brand's apply.
 *
 * A rule is a view, never a permission: `allowed` is what the person may see
 * already, and the result is always inside it.
 */

export type VisItemType = 'client' | 'partner' | 'service'
export type VisPlaceType = 'brand' | 'department'
export type VisMode = 'show' | 'hide'

export const VIS_ITEM_TYPES: readonly VisItemType[] = ['client', 'partner', 'service']

export interface VisRuleRow {
  item_type: VisItemType
  item_id: string
  place_type: VisPlaceType
  place_id: string
  mode: VisMode
}

export interface VisSettingRow {
  place_type: VisPlaceType
  place_id: string
  item_type: VisItemType
  only_ticked: boolean
}

export interface VisRules {
  /** `${item_type}:${item_id}` → `${place_type}:${place_id}` → mode. */
  cells: Map<string, Map<string, VisMode>>
  /** `${item_type}@${place_type}:${place_id}` for places set to "only ticked". */
  onlyTicked: Set<string>
  /** Nothing configured at all: callers can skip work. */
  empty: boolean
}

export const placeKey = (type: VisPlaceType, id: string) => `${type}:${id}`
export const itemKey = (type: VisItemType, id: string) => `${type}:${id}`

export function buildRules(rules: readonly VisRuleRow[], settings: readonly VisSettingRow[]): VisRules {
  const cells = new Map<string, Map<string, VisMode>>()
  for (const r of rules) {
    if (r.mode !== 'show' && r.mode !== 'hide') continue
    const k = itemKey(r.item_type, r.item_id)
    let m = cells.get(k)
    if (!m) { m = new Map(); cells.set(k, m) }
    m.set(placeKey(r.place_type, r.place_id), r.mode)
  }
  const onlyTicked = new Set(
    settings.filter(s => s.only_ticked).map(s => `${s.item_type}@${placeKey(s.place_type, s.place_id)}`),
  )
  return { cells, onlyTicked, empty: cells.size === 0 && onlyTicked.size === 0 }
}

export const EMPTY_RULES: VisRules = { cells: new Map(), onlyTicked: new Set(), empty: true }

/** Where the viewer is looking: a brand, and maybe one of its teams. */
export interface VisPlace {
  brandId: string
  departmentId?: string | null
}

/** The places that speak for a view, most specific first. */
function placesOf(p: VisPlace): string[] {
  return p.departmentId
    ? [placeKey('department', p.departmentId), placeKey('brand', p.brandId)]
    : [placeKey('brand', p.brandId)]
}

/** The rule for one item at a view: the department's cell, else the brand's. */
export function cellAt(rules: VisRules, type: VisItemType, id: string, place: VisPlace): VisMode | null {
  const m = rules.cells.get(itemKey(type, id))
  if (!m) return null
  for (const k of placesOf(place)) {
    const v = m.get(k)
    if (v) return v
  }
  return null
}

/** Is this view set to "only ticked" for this kind of item? */
export function isOnlyTicked(rules: VisRules, type: VisItemType, place: VisPlace): boolean {
  return placesOf(place).some(k => rules.onlyTicked.has(`${type}@${k}`))
}

/**
 * The items of one kind shown at a view.
 *
 *   auto     — what the automatic rule puts there
 *   allowed  — what the person may see at all (the result never leaves it)
 */
export function applyVisibility(
  rules: VisRules,
  type: VisItemType,
  place: VisPlace,
  auto: ReadonlySet<string>,
  allowed: Iterable<string>,
): Set<string> {
  const out = new Set<string>()
  const strict = isOnlyTicked(rules, type, place)
  for (const id of allowed) {
    const cell = rules.empty ? null : cellAt(rules, type, id, place)
    if (cell === 'show') out.add(id)
    else if (cell === 'hide') continue
    else if (!strict && auto.has(id)) out.add(id)
  }
  return out
}

/** Keep the rows whose id is shown. Convenience over applyVisibility. */
export function filterVisible<T>(
  rules: VisRules, type: VisItemType, place: VisPlace | null,
  rows: readonly T[], idOf: (row: T) => string, auto: ReadonlySet<string>,
): T[] {
  if (!place) return rows as T[]
  const keep = applyVisibility(rules, type, place, auto, rows.map(idOf))
  return rows.filter(r => keep.has(idOf(r)))
}

/** Partners follow their clients: a partner is in a place when one of its clients is. */
export function partnersOfClients(
  clients: readonly { id: string; business_partner_id?: string | null }[],
  clientIds: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>()
  for (const c of clients) if (c.business_partner_id && clientIds.has(c.id)) out.add(c.business_partner_id)
  return out
}
