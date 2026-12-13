import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { navSections, isNavItemVisible, canOpenHref } from '@/lib/nav-sections'
import { PERMS } from './keys'

const items = navSections.flatMap(s => s.items)
const item = (href: string) => items.find(i => i.href === href)!

// The "Own work only" role: chat, own tasks, own contributions — and the restriction.
const ownWork = new Set(['chat.access', 'tasks.view_own', 'contributions.view_own', 'prompt_studio.view', PERMS.SCOPE_OWN_WORK_ONLY])
const can = (k: string) => ownWork.has(k)
const plain = new Set(['chat.access', 'tasks.view_own', 'contributions.view_own'])
const canPlain = (k: string) => plain.has(k)

describe('own work only', () => {
  it('sees only Tasks, Contributions, Chat and Prompt Studio in the menu', () => {
    const visible = items.filter(i => !i.tabOf && !i.hideInSidebar && i.href !== '/dashboard' && isNavItemVisible(i, can, false)).map(i => i.label)
    expect(visible.sort()).toEqual(['Chat', 'Contributions', 'Prompt Studio', 'Tasks'])
  })

  it('the migration gives the role Prompt Studio (narrowed to its department by the studio itself)', () => {
    const sql = readFileSync('supabase/migrations/20261213200000_scope_own_work_only.sql', 'utf8')
    expect(sql).toMatch(/p\.key IN \('scope\.own_work_only', 'prompt_studio\.view'\)/)
  })

  it('the chat screen starts afresh when the person changes (View as)', () => {
    expect(readFileSync('src/app/(dashboard)/dashboard/chat/page.tsx', 'utf8')).toMatch(/<ChatClient\s+key=\{me\.employeeId\}/)
  })

  it('cannot open the hidden pages by address either', () => {
    for (const href of ['/dashboard/approvals', '/dashboard/workspace', '/dashboard/apps']) {
      expect(canOpenHref(href, can, false)).toBe(false)
    }
  })

  it('changes nothing for everyone else, or for admins', () => {
    for (const href of ['/dashboard/approvals', '/dashboard/workspace', '/dashboard/apps']) {
      expect(isNavItemVisible(item(href), canPlain, false)).toBe(true)
      expect(isNavItemVisible(item(href), can, true)).toBe(true)
    }
  })

  it('cannot start a direct message or a new group', () => {
    const src = readFileSync('src/app/(dashboard)/dashboard/chat/actions.ts', 'utf8')
    for (const fn of ['getOrCreateDm', 'createChannel']) {
      const start = src.indexOf(`export async function ${fn}(`)
      const body = src.slice(start, src.indexOf('\nexport async function', start + 10))
      expect(body).toContain('if (ownWorkOnly(me)) return { ok: false, error: OWN_WORK_ONLY_REFUSAL }')
    }
    expect(src).toContain("!me.isAdmin && hasPermission(me, 'scope.own_work_only')")
  })
})

import { keepOwnWork, joinedFrom } from '@/lib/scope/own-work'

describe('own work only: tasks', () => {
  const tasks = [
    { id: 'a', task_date: '2026-12-12' }, // theirs, before they joined
    { id: 'b', task_date: '2026-12-13' }, // theirs, joining day
    { id: 'c', task_date: '2026-12-20' }, // someone else's
    { id: 'd', task_date: null },          // theirs, no date
  ]
  it('keeps only their own tasks from the day they joined', () => {
    expect(keepOwnWork(tasks, ['a', 'b', 'd'], '2026-12-13').map(t => t.id)).toEqual(['b', 'd'])
  })
  it('shows nothing when they are on no task yet', () => {
    expect(keepOwnWork(tasks, [], '2026-12-13')).toEqual([])
  })
  it('joining day is joined_date, else the account creation day', () => {
    expect(joinedFrom({ joined_date: '2026-12-01', created_at: '2026-12-13T11:38:37Z' })).toBe('2026-12-01')
    expect(joinedFrom({ joined_date: null, created_at: '2026-12-13T11:38:37Z' })).toBe('2026-12-13')
    expect(joinedFrom(null)).toBe(null)
  })
  it('both pages apply it', () => {
    for (const f of ['src/app/(dashboard)/dashboard/tasks/page.tsx', 'src/app/(dashboard)/dashboard/contributions/page.tsx']) {
      expect(readFileSync(f, 'utf8')).toMatch(/if \(isOwnWorkOnly\(me\)[^)]*\) \{[\s\S]{0,600}keepOwnWork\(/)
    }
  })
})

describe('brand switcher shows only your own departments', () => {
  const actions = readFileSync('src/app/(dashboard)/dashboard/cirqle-accounts/actions.ts', 'utf8')
  const scope = readFileSync('src/lib/scope/department-clients.ts', 'utf8')
  it('everyone but admins and "view all" roles gets only their departments', () => {
    expect(scope).toMatch(/export async function visibleDepartmentIds[\s\S]{0,400}if \(isDepartmentUnrestricted\(me\)\) return null/)
    expect(actions).toMatch(/\.filter\(d => !mine \|\| mine\.has\(d\.id\)\)/)
    expect(actions).toMatch(/export async function listLensBrandIds/)
  })
  it('picking another team\'s brand is refused on the server too', () => {
    expect(actions).toMatch(/if \(mine && !\[\.\.\.mine\]\.some\(id => graph\.categoryBrand\.get\(id\) === brandId\)\) return \{ ok: false/)
  })
  it('the switcher offers only the allowed brands', () => {
    expect(readFileSync('src/components/brands/brand-switcher.tsx', 'utf8')).toMatch(/allOptions\.filter\(o => allowedBrands\.includes\(o\.id\)\)/)
  })
})
