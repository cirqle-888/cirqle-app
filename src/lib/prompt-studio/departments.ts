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
 * Nobody is locked out by a gap in this list: admins and anyone who sees every
 * client see every group, and so does a person with no department, or with a
 * department added after this list was written. Pure: shared by the page, the
 * server actions and the tests.
 */
import { CATEGORY_IDS, type CategoryId, type LibraryItem } from './types'

/** Department slug → the template groups that department works with. */
export const GROUPS_BY_DEPARTMENT: Readonly<Record<string, readonly CategoryId[]>> = {
  'offer-flyers': ['flyer'],
  'social-media': ['social', 'ad', 'agency', 'business'],
  'print-collateral': ['flyer'],
  'branding-identity': ['agency', 'business'],
  'paid-advertising': ['ad', 'social', 'business'],
  'digital-setup': ['business'],
  video: ['ad', 'film', 'product', 'agency'],
  'general-design': ['flyer', 'social', 'agency', 'business'],
  'personalised-gifts': ['product', 'social', 'business'],
}

/** Team slug (Departments & Brands) → the template groups that team works with. */
export const GROUPS_BY_TEAM: Readonly<Record<string, readonly CategoryId[]>> = {
  'social-media-creative': ['social', 'ad', 'product', 'agency', 'business'],
  'cirqle-flyers': ['flyer'],
  memoura: ['product', 'social', 'business'],
}

/** Groups every department gets. */
export const FOR_EVERYONE: readonly CategoryId[] = ['fix']

/** The groups for these departments (or, with GROUPS_BY_TEAM, teams), in the usual order; null = every group. */
export function groupsFor(
  slugs: readonly string[] | null | undefined,
  map: Readonly<Record<string, readonly CategoryId[]>> = GROUPS_BY_DEPARTMENT,
): CategoryId[] | null {
  if (!slugs?.length) return null
  const out = new Set<CategoryId>(FOR_EVERYONE)
  for (const slug of slugs) {
    const groups = map[slug]
    if (!groups) return null // one this list does not know
    for (const g of groups) out.add(g)
  }
  return CATEGORY_IDS.filter(c => out.has(c))
}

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
