/**
 * Prompt Studio by department: the clients and template groups each person
 * sees.
 *
 * What people call their department is their team in Departments & Brands
 * (Social Media & Creative, Cirqle Flyers, Memoura), so a team listed in
 * GROUPS_BY_TEAM decides first. Anyone else goes by their service categories
 * (Settings → Departments) in GROUPS_BY_DEPARTMENT. Both are matched by slug,
 * which stays the same when a name is edited. Fix & Reuse (repair, shorten,
 * convert) is for everyone.
 *
 * The rule is strict: a person narrowed to their department sees its groups
 * and nothing else. A department or team this list does not know adds no
 * groups (it does not open every group), and a narrowed person with no
 * department at all sees Fix & Reuse only. Admins and anyone who sees every
 * client still see every group. The groups no department owns (Sales & Client
 * Messages, Accounts & Compliance, Team & Operations) are therefore for those
 * people only, until a department is given them here. Pure: shared by the
 * page, the server actions and the tests.
 */
import { CATEGORY_IDS, type CategoryId, type LibraryItem } from './types'

/** Department slug → the template groups that department works with. */
export const GROUPS_BY_DEPARTMENT: Readonly<Record<string, readonly CategoryId[]>> = {
  'offer-flyers': ['flyer'],
  'social-media': ['social', 'ad', 'agency'],
  'print-collateral': ['flyer', 'brand'],
  'branding-identity': ['brand', 'agency'],
  'paid-advertising': ['ad', 'social'],
  'digital-setup': ['website'],
  video: ['ad', 'film', 'product', 'agency'],
  'general-design': ['flyer', 'social', 'agency', 'brand'],
  'personalised-gifts': ['product', 'social'],
}

/** Team slug (Departments & Brands) → the template groups that team works with. */
export const GROUPS_BY_TEAM: Readonly<Record<string, readonly CategoryId[]>> = {
  'social-media-creative': ['social', 'ad', 'product', 'agency'],
  'cirqle-flyers': ['flyer'],
  memoura: ['product', 'social'],
}

/** Groups every department gets. */
export const FOR_EVERYONE: readonly CategoryId[] = ['fix']

/**
 * The groups for these departments (or, with GROUPS_BY_TEAM, teams), in the
 * usual order. A slug the map does not know adds nothing. null = the map knows
 * none of them, so it has no answer (the caller asks the next map, or falls
 * back to STRICT_GROUPS).
 */
export function groupsFor(
  slugs: readonly string[] | null | undefined,
  map: Readonly<Record<string, readonly CategoryId[]>> = GROUPS_BY_DEPARTMENT,
): CategoryId[] | null {
  const known = (slugs ?? []).filter(slug => map[slug])
  if (!known.length) return null
  const out = new Set<CategoryId>(FOR_EVERYONE)
  for (const slug of known) for (const g of map[slug]) out.add(g)
  return CATEGORY_IDS.filter(c => out.has(c))
}

/** What a narrowed person sees when no team or department of theirs is on the lists. */
export const STRICT_GROUPS: readonly CategoryId[] = CATEGORY_IDS.filter(c => FOR_EVERYONE.includes(c))

export interface StudioScope {
  /** The clients this person works with; null = every client. */
  clientIds: ReadonlySet<string> | null
  /** The template groups they see; null = every group. */
  groups: readonly CategoryId[] | null
  /** Their department names, so the page can say what it is showing. */
  departments: readonly string[]
}

export const OPEN_SCOPE: StudioScope = { clientIds: null, groups: null, departments: [] }

/** "A, B, C and 4 more": a long list kept to one line. */
export function shortList(names: readonly string[], max = 3): string {
  if (names.length <= max) return names.join(', ')
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`
}

/** A client they may use. No client at all is always fine. */
export function canUseClient(scope: Pick<StudioScope, 'clientIds'>, clientId: string | null | undefined): boolean {
  return !clientId || !scope.clientIds || scope.clientIds.has(clientId)
}

/** A template group (a built-in or a team template's category) they see. */
export function canUseGroup(scope: Pick<StudioScope, 'groups'>, category: string): boolean {
  return !scope.groups || (scope.groups as readonly string[]).includes(category)
}

/**
 * A saved prompt: its client must be one of theirs, and its template in their
 * groups. A template that no longer exists is judged by the client alone.
 */
export function canSeeSaved(
  scope: StudioScope,
  item: Pick<LibraryItem, 'client_id' | 'template_key'>,
  templates: readonly { key: string; category: string }[],
): boolean {
  if (!canUseClient(scope, item.client_id)) return false
  const t = templates.find(x => x.key === item.template_key)
  return !t || canUseGroup(scope, t.category)
}
