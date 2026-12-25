import { describe, it, expect } from 'vitest'
import { resolveEmployeeStatus, type StatusInput } from './status'
import { buildPhone, phoneMatches, splitPhone } from './phone'
import { filterDirectory, viewCounts, nextActionFor, normalizeText, type DirectoryRow } from './search'
import { directoryCaps, subjectCaps } from './viewer'

const NOW = new Date('2026-12-25T10:00:00Z')
const base: StatusInput = { is_active: true, is_archived: false, has_account: false, has_invite: false, invite_expires_at: null, registered_at: null }

describe('resolveEmployeeStatus', () => {
  it('active with no login', () => {
    expect(resolveEmployeeStatus(base, NOW)).toEqual({ employment: 'active', access: 'no_login', warnings: [] })
  })
  it('inactive but not archived is not active', () => {
    expect(resolveEmployeeStatus({ ...base, is_active: false }, NOW).employment).toBe('inactive')
  })
  it('unknown active flag is reported, not guessed', () => {
    const r = resolveEmployeeStatus({ ...base, is_active: null }, NOW)
    expect(r.employment).toBe('unknown')
    expect(r.warnings.length).toBe(1)
  })
  it('pending and expired invitations', () => {
    expect(resolveEmployeeStatus({ ...base, has_invite: true, invite_expires_at: '2026-12-30T00:00:00Z' }, NOW).access).toBe('invite_pending')
    expect(resolveEmployeeStatus({ ...base, has_invite: true, invite_expires_at: '2026-12-20T00:00:00Z' }, NOW).access).toBe('invite_expired')
    // A token with no expiry is treated as expired, never as live.
    expect(resolveEmployeeStatus({ ...base, has_invite: true, invite_expires_at: null }, NOW).access).toBe('invite_expired')
  })
  it('a linked account on an archived person is blocked, not access', () => {
    expect(resolveEmployeeStatus({ ...base, is_archived: true, is_active: false, has_account: true }, NOW).access).toBe('disabled')
  })
  it('inactive person who can still sign in needs attention', () => {
    const r = resolveEmployeeStatus({ ...base, is_active: false, has_account: true }, NOW)
    expect(r.access).toBe('needs_attention')
  })
  it('archived person with a live invitation needs attention', () => {
    const r = resolveEmployeeStatus({ ...base, is_archived: true, has_invite: true, invite_expires_at: '2027-01-01T00:00:00Z' }, NOW)
    expect(r.access).toBe('needs_attention')
  })
  it('registered once but unlinked needs attention', () => {
    expect(resolveEmployeeStatus({ ...base, registered_at: '2026-01-01T00:00:00Z' }, NOW).access).toBe('needs_attention')
  })
})

describe('phone', () => {
  it('requires an explicit country and checks length', () => {
    expect(buildPhone('IN', '98765 43210')).toEqual({ ok: true, value: '+91 9876543210' })
    expect(buildPhone('AE', '050 123 4567')).toEqual({ ok: true, value: '+971 501234567' })
    expect(buildPhone('QA', '3312 3456')).toEqual({ ok: true, value: '+974 33123456' })
    expect(buildPhone('IN', '12345').ok).toBe(false)
    expect(buildPhone('', '9876543210').ok).toBe(false)
  })
  it('empty input is a deliberate clear', () => {
    expect(buildPhone('IN', '  ')).toEqual({ ok: true, value: null })
  })
  it('splits stored numbers by the longest dial code', () => {
    expect(splitPhone('+971 501234567').country?.code).toBe('AE')
    expect(splitPhone('00966 512345678').country?.code).toBe('SA')
    expect(splitPhone('9876543210').country).toBeNull()
  })
  it('matches across spacing and prefixes', () => {
    expect(phoneMatches('050 123', '+971 501234567')).toBe(true)
    expect(phoneMatches('+91 98765', '+91 9876543210')).toBe(true)
    expect(phoneMatches('12', '+91 9876543210')).toBe(false)
  })
})

function row(over: Partial<DirectoryRow> & { id: string; cqid: string }): DirectoryRow {
  return {
    avatarUrl: null, designation: null, isAdminDesignation: false, categories: [], services: [],
    employment: 'active', access: 'no_login', warnings: [], inviteExpiresAt: null, attention: [], ...over,
  }
}

describe('directory search', () => {
  const rows = [
    row({ id: '1', cqid: 'CQID001', designation: { id: 'd', name: 'Graphic Designer' }, contact: { email: 'one@example.test', phone: '+971 501234567' } }),
    row({ id: '2', cqid: 'CQID007', employment: 'archived' }),
    row({ id: '3', cqid: 'CQID012', attention: [{ kind: 'invite_expired', label: 'Invite expired' }], access: 'invite_expired' }),
  ]
  const names: Record<string, string> = { CQID001: 'Asha Menon', CQID012: 'ആതിര' }
  const nameOf = (c: string) => names[c] ?? c

  it('finds CQIDs loosely', () => {
    for (const q of ['cqid7', 'CQID 007', '7', '007']) {
      expect(filterDirectory(rows, { view: 'all', q }, nameOf).map(r => r.id)).toEqual(['2'])
    }
  })
  it('finds visible names in English and Malayalam, case and spacing insensitive', () => {
    expect(filterDirectory(rows, { view: 'all', q: '  asha   MENON ' }, nameOf).map(r => r.id)).toEqual(['1'])
    expect(filterDirectory(rows, { view: 'all', q: 'ആതി' }, nameOf).map(r => r.id)).toEqual(['3'])
  })
  it('never matches a name the viewer may not see', () => {
    const hidden = (c: string) => c
    expect(filterDirectory(rows, { view: 'all', q: 'asha' }, hidden)).toEqual([])
  })
  it('matches phone and email only when the row carries contact details', () => {
    expect(filterDirectory(rows, { view: 'all', q: '0501234567' }, nameOf).map(r => r.id)).toEqual(['1'])
    expect(filterDirectory(rows, { view: 'all', q: 'one@example' }, nameOf).map(r => r.id)).toEqual(['1'])
  })
  it('views and counts', () => {
    expect(viewCounts(rows)).toEqual({ active: 2, all: 3, archived: 1, attention: 1 })
    expect(filterDirectory(rows, { view: 'active', q: '' }, nameOf).map(r => r.id)).toEqual(['1', '3'])
  })
  it('normalizes text', () => {
    expect(normalizeText('  A\tB  ')).toBe('a b')
  })
  it('next action respects what the viewer may do', () => {
    expect(nextActionFor(rows[2], { invite: true, review: false, edit: true })).toBe('renew_invite')
    expect(nextActionFor(rows[2], { invite: false, review: false, edit: false })).toBe('open')
    expect(nextActionFor(rows[1], { invite: true, review: true, edit: true })).toBe('open')
  })
  it('filters 500 rows quickly', () => {
    const many = Array.from({ length: 500 }, (_, i) => row({ id: String(i), cqid: `CQID${String(i).padStart(3, '0')}` }))
    const t = performance.now()
    for (let i = 0; i < 50; i++) filterDirectory(many, { view: 'all', q: 'cqid4' }, nameOf)
    expect(performance.now() - t).toBeLessThan(500)
  })
})

describe('directory permissions', () => {
  const user = (perms: string[], extra: Partial<{ isAdmin: boolean; isViewAs: boolean; employeeId: string }> = {}) => ({
    employeeId: 'me', isAdmin: false, isArchived: false, permissions: new Set(perms), ...extra,
  })

  it('nobody signed in gets nothing', () => {
    expect(directoryCaps(null).canBrowse).toBe(false)
    expect(subjectCaps(null, { id: 'x', isAdminDesignation: false }, true).canOpen).toBe(false)
  })
  it('an ordinary employee cannot browse but can open themselves', () => {
    expect(directoryCaps(user([])).canBrowse).toBe(false)
    const s = subjectCaps(user([]), { id: 'me', isAdminDesignation: false }, false)
    expect(s.canOpen && s.canSeePay && s.canRequestCorrection).toBe(true)
    expect(s.canEdit || s.canArchive || s.canReview).toBe(false)
  })
  it('employees.view is scoped to colleagues and sees no contacts or pay', () => {
    const u = user(['employees.view'])
    expect(directoryCaps(u).seesEveryone).toBe(false)
    expect(subjectCaps(u, { id: 'x', isAdminDesignation: false }, false).canOpen).toBe(false)
    const s = subjectCaps(u, { id: 'x', isAdminDesignation: false }, true)
    expect(s.canOpen).toBe(true)
    expect(s.canSeeContacts || s.canSeePay || s.canSeePersonal).toBe(false)
  })
  it('payroll staff see pay only with view_amounts', () => {
    expect(subjectCaps(user(['payroll.view']), { id: 'x', isAdminDesignation: false }, true).canSeePay).toBe(false)
    expect(subjectCaps(user(['payroll.view', 'payroll.view_amounts']), { id: 'x', isAdminDesignation: false }, true).canSeePay).toBe(true)
  })
  it('a non-admin editor cannot change an admin, assign designations or pay', () => {
    const u = user(['employees.edit', 'employees.archive'])
    const s = subjectCaps(u, { id: 'x', isAdminDesignation: true }, true)
    expect(s.canEdit || s.canInvite || s.canArchive).toBe(false)
    const t = subjectCaps(u, { id: 'y', isAdminDesignation: false }, true)
    expect(t.canEdit).toBe(true)
    expect(t.canAssignDesignation || t.canEditPay).toBe(false)
  })
  it('nobody archives, reviews or re-designates themselves', () => {
    const s = subjectCaps(user([], { isAdmin: true }), { id: 'me', isAdminDesignation: true }, true)
    expect(s.canArchive || s.canReview || s.canAssignDesignation).toBe(false)
  })
  it('view-as is read-only', () => {
    const d = directoryCaps(user([], { isAdmin: true, isViewAs: true }))
    expect(d.canBrowse).toBe(true)
    expect(d.canEdit || d.canCreate || d.canArchive || d.canEditPay).toBe(false)
  })
})
