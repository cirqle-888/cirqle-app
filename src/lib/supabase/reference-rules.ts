/**
 * Which Supabase reads may be answered from the shared reference cache, and
 * which writes must empty it. Pure: no Next, no network — the browser client
 * imports this too (to know which of its own writes to report).
 *
 * "Reference data" is the small, slowly changing lists nearly every page
 * needs: who works here, which services exist, who may see what. Measured in
 * production, re-reading those on every page view was about 40% of all
 * requests to Supabase.
 */

/** Table → how long (seconds) one answer may be reused when nobody writes to it. */
export const REFERENCE_TTL: Readonly<Record<string, number>> = {
  employees: 60,
  designations: 120,
  permissions: 300,
  designation_permissions: 120,
  business_units: 120,
  business_unit_members: 120,
  business_unit_office_staff: 120,
  services: 120,
  service_categories: 120,
  employee_services: 120,
  employee_service_categories: 120,
  chat_access_rules: 120,
  chat_receipt_rules: 120,
  workspaces: 120,
  workspace_members: 120,
  brands: 120,
  // Set up once in Settings and read by most pages after that.
  contribution_groups: 120,
  parameters: 120,
  group_services: 120,
  exchange_rates: 120,
  business_unit_partners: 120,
  // The admin's "who may see whose name" mapping (the mapping, not the names).
  employee_name_visibility: 120,
  client_service_pricing: 60,
}

export const isReferenceTable = (table: string | null | undefined): table is string =>
  !!table && Object.prototype.hasOwnProperty.call(REFERENCE_TTL, table)

// NOT here, on purpose: `company_settings`. The WhatsApp listener keeps its
// own running state in that table and reads it back at once (which messages
// it has already handled); a remembered copy would make it handle one twice.
// Its slow-changing keys already have their own cache (lib/settings).

/**
 * The only employee columns a cached answer may hold: what the app shows next
 * to a person, and nothing a payslip, a contract or an invite would hold.
 * A read asking for anything else (or for `*`) is simply sent to the database
 * as before.
 */
export const EMPLOYEE_DIRECTORY_COLUMNS: ReadonlySet<string> = new Set([
  'id', 'cqid', 'name', 'email', 'avatar_url', 'designation_id', 'role',
  'is_active', 'is_archived', 'archived_at', 'joined_date', 'created_at',
  'current_workspace_id',
])

/**
 * What an embedded resource in a `select` points at. PostgREST lets a query
 * name either the table or the foreign-key column; both are listed. An embed
 * that is not here makes the whole read uncacheable — its table is one whose
 * writes would not empty this cache.
 */
const EMBED_TARGET: Readonly<Record<string, string>> = {
  designation_id: 'designations',
  permission_id: 'permissions',
  category_id: 'service_categories',
  service_id: 'services',
  employee_id: 'employees',
  unit_id: 'business_units',
  workspace_id: 'workspaces',
  brand_id: 'brands',
  ...Object.fromEntries(Object.keys(REFERENCE_TTL).map(t => [t, t])),
}

export type SelectNode = { columns: string[]; embeds: { name: string; node: SelectNode }[] }

/** `a, b:c, rel!inner ( x, y )` → its columns and embedded resources. null when it does not parse. */
export function parseSelect(select: string): SelectNode | null {
  let i = 0
  const s = select
  const node = (): SelectNode | null => {
    const out: SelectNode = { columns: [], embeds: [] }
    let token = ''
    const push = () => { const t = token.trim(); token = ''; if (t) out.columns.push(t) }
    while (i < s.length) {
      const ch = s[i]
      if (ch === '(') {
        i++
        const child = node()
        if (!child || s[i] !== ')') return null
        i++
        const name = token.trim(); token = ''
        if (!name) return null
        out.embeds.push({ name, node: child })
      } else if (ch === ')') {
        push(); return out
      } else if (ch === ',') { push(); i++ } else { token += ch; i++ }
    }
    push()
    return out
  }
  const root = node()
  return root && i === s.length ? root : null
}

/** `alias:name!hint` → `name`; a spread (`...name`) keeps its name too. */
const embedName = (raw: string) => raw.replace(/^\.\.\./, '').split(':').pop()!.split('!')[0].trim()
/** `alias:col::type` / `col->json` → `col`. */
const columnName = (raw: string) => raw.split('::')[0].split(':').pop()!.split('->')[0].trim()

function nodeIsCacheable(table: string, node: SelectNode): boolean {
  if (table === 'employees') {
    if (!node.columns.length && !node.embeds.length) return false
    for (const raw of node.columns) if (!EMPLOYEE_DIRECTORY_COLUMNS.has(columnName(raw))) return false
  }
  for (const e of node.embeds) {
    const target = EMBED_TARGET[embedName(e.name)]
    if (!target || !nodeIsCacheable(target, e.node)) return false
  }
  return true
}

/** `/rest/v1/<table>` → table (not an RPC, not storage, not auth). */
export function restTableOf(url: string): string | null {
  try {
    const m = new URL(url).pathname.match(/^\/rest\/v1\/([^/]+)$/)
    return m && m[1] !== 'rpc' ? decodeURIComponent(m[1]) : null
  } catch { return null }
}

/**
 * May this GET/HEAD be answered from the cache? Only a reference table, only
 * with columns and embeds this file knows, and never the two reads that
 * decide what a signed-in person may do — their own employee row
 * (`employees?auth_id=…`) and their designation's permissions. Those are read
 * from the database exactly as before this cache existed.
 */
export function isCacheableRead(method: string, url: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false
  const table = restTableOf(url)
  if (!isReferenceTable(table)) return false
  const params = new URL(url).searchParams
  if (table === 'employees' && params.has('auth_id')) return false
  // …and so is "what may this designation do" (lib/permissions/check, the
  // middleware). The whole-table reads other screens make stay cacheable.
  if (table === 'designation_permissions' && params.has('designation_id')) return false
  const select = params.get('select')
  if (select == null || select.trim() === '') return table !== 'employees'
  const node = parseSelect(select)
  return !!node && nodeIsCacheable(table, node)
}

/** The reference table a write goes to, or null when the request is a read or goes elsewhere. */
export function writtenReferenceTable(method: string, url: string): string | null {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null
  const table = restTableOf(url)
  return isReferenceTable(table) ? table : null
}
