/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'

const mocks = vi.hoisted(() => ({
  admin: null as any,
  /** Permission keys the caller holds. */
  held: new Set<string>(),
  isAdmin: false,
  viewAs: false,
  outOfScope: vi.fn(async (_admin: unknown, _me: unknown, _clientId: string) => false),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => mocks.admin }))
vi.mock('@/lib/permissions/check', () => {
  const guard = (write: boolean, adminOnly = false) => async (key?: string) => {
    if (write && mocks.viewAs) return { ok: false, error: 'Preview is read-only. Exit preview to make changes.' }
    if (mocks.isAdmin) return { ok: true, employeeId: '77777777-7777-4777-8777-777777777777', isAdmin: true }
    if (adminOnly) return { ok: false, error: 'Admin access required.' }
    return key && mocks.held.has(key) ? { ok: true, employeeId: '77777777-7777-4777-8777-777777777777', isAdmin: false } : { ok: false, error: 'Permission denied.' }
  }
  return {
    requirePermission: guard(true), requireReadPermission: guard(false), requireAdminRead: guard(false, true),
    loadCurrentUser: async () => ({ employeeId: '77777777-7777-4777-8777-777777777777', cqid: 'CQ001', isAdmin: mocks.isAdmin, permissions: mocks.held }),
  }
})
vi.mock('@/lib/clients/setup-load', async original => ({ ...await original<typeof import('@/lib/clients/setup-load')>(), clientOutOfScope: mocks.outOfScope }))

import {
  createLogin, deleteLogin, listLoginEvents, listLogins, removeSecret, restoreLogin, revealSecret, updateLogin,
} from './actions'
import { decryptSecret, encryptSecret } from '@/lib/vault/crypto'
import { REVEAL_LIMIT } from '@/lib/client-logins/rules'

const VIEW = 'clients.logins_view', MANAGE = 'clients.logins_manage', REVEAL = 'clients.logins_reveal'
const CLIENT = '99999999-9999-4999-8999-999999999999'
const OTHER_CLIENT = '88888888-8888-4888-8888-888888888888'
const LOGIN = '11111111-1111-4111-8111-111111111111'
const PASSWORD = 'Tr0ub4dor&3-plain'
const NOTES = 'recovery: owner@example.com'

const savedEnv = { ...process.env }
afterAll(() => { process.env = savedEnv })

/** In-memory tables, with the calls these actions make. */
function fakeAdmin(seed: { logins?: any[]; events?: any[] } = {}) {
  const db: Record<string, any[]> = {
    clients: [{ id: CLIENT }, { id: OTHER_CLIENT }],
    employees: [{ id: '77777777-7777-4777-8777-777777777777', cqid: 'CQ001' }],
    client_logins: seed.logins ?? [],
    client_login_events: seed.events ?? [],
  }
  const state = { failEvents: false, eventWrites: 0 }
  const from = (table: string) => {
    const filters: ((r: any) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select'
    let payload: any = null
    let head = false
    const q: any = {
      select: (_cols?: string, opts?: { head?: boolean }) => { if (opts?.head) head = true; return q },
      eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q },
      in: (c: string, v: any[]) => { filters.push(r => v.includes(r[c])); return q },
      lt: (c: string, v: any) => { filters.push(r => r[c] != null && r[c] < v); return q },
      gte: (c: string, v: any) => { filters.push(r => r[c] >= v); return q },
      order: () => q,
      limit: () => q,
      insert: (row: any) => { op = 'insert'; payload = row; return q },
      update: (row: any) => { op = 'update'; payload = row; return q },
      delete: () => { op = 'delete'; return q },
      run: () => {
        const hit = () => db[table].filter(r => filters.every(f => f(r)))
        if (op === 'insert') {
          if (table === 'client_login_events') {
            if (state.failEvents) return { data: null, error: { message: 'insert failed' } }
            state.eventWrites++
          }
          const row = { id: `e-${db[table].length + 1}`, deleted_at: null, at: new Date().toISOString(), ...payload }
          db[table].push(row); return { data: [row], error: null }
        }
        if (op === 'update') { const rows = hit(); rows.forEach(r => Object.assign(r, payload)); return { data: rows, error: null } }
        if (op === 'delete') { const rows = hit(); db[table] = db[table].filter(r => !rows.includes(r)); return { data: rows, error: null } }
        const rows = hit()
        return head ? { data: null, count: rows.length, error: null } : { data: rows, error: null }
      },
      single: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: r.error } },
      maybeSingle: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: r.error } },
      then: (res: any, rej: any) => Promise.resolve(q.run()).then(res, rej),
    }
    return q
  }
  return { from, db, state }
}

const form = (over: Record<string, string> = {}) => ({
  platform: 'instagram', label: 'Main page', loginUrl: 'https://instagram.com/accounts/login', username: '  brand@example.com ',
  password: PASSWORD, twofaNote: "owner's phone", notes: NOTES, ownedBy: 'client', ...over,
})

/** A saved login, sealed the way the app seals it. */
const savedLogin = (over: Record<string, unknown> = {}) => ({
  id: LOGIN, client_id: CLIENT, platform: 'instagram', label: 'Main page', login_url: null, username: 'brand@example.com',
  password_enc: encryptSecret(PASSWORD, LOGIN, 'password'), twofa_note: null, notes_enc: encryptSecret(NOTES, LOGIN, 'notes'),
  owned_by: 'client', password_updated_at: '2026-12-01T00:00:00.000Z', deleted_at: null, ...over,
})

const allow = (...keys: string[]) => { mocks.held = new Set(keys) }
const events = () => mocks.admin.db.client_login_events as any[]
const stored = () => mocks.admin.db.client_logins as any[]

beforeEach(() => {
  process.env.CLIENT_VAULT_KEY = randomBytes(32).toString('base64') // a key made for this test only
  delete process.env.CLIENT_VAULT_KEY_PREVIOUS
  mocks.held = new Set(); mocks.isAdmin = false; mocks.viewAs = false
  mocks.outOfScope.mockReset(); mocks.outOfScope.mockResolvedValue(false)
  mocks.admin = fakeAdmin()
})

describe('saving a login', () => {
  it('stores the password and notes sealed, never plain, and does not send them back', async () => {
    allow(MANAGE)
    const res = await createLogin(CLIENT, form())
    expect(res.ok).toBe(true)
    const row = stored()[0]
    expect(row.username).toBe('brand@example.com') // trimmed
    expect(row.password_enc).toMatch(/^vault:v1:k1:/)
    expect(row.notes_enc).toMatch(/^vault:v1:k1:/)
    expect(JSON.stringify(stored())).not.toContain(PASSWORD)
    expect(JSON.stringify(stored())).not.toContain(NOTES)
    expect(decryptSecret(row.password_enc, row.id, 'password')).toBe(PASSWORD)
    expect(row.password_updated_at).toBeTruthy()
    expect(row.created_by).toBe('77777777-7777-4777-8777-777777777777')

    const sent = JSON.stringify(res)
    expect(sent).not.toContain(PASSWORD)
    expect(sent).not.toContain(NOTES)
    expect(sent).not.toContain('vault:v1')
    expect(res.ok && res.data).toMatchObject({ hasPassword: true, hasNotes: true, username: 'brand@example.com' })
    expect(events().map(e => e.action)).toEqual(['created'])
    expect(events()[0]).toMatchObject({ login_id: row.id, client_id: CLIENT, actor_id: '77777777-7777-4777-8777-777777777777' })
  })

  it('saves a username with no password', async () => {
    allow(MANAGE)
    const res = await createLogin(CLIENT, form({ password: '', notes: '' }))
    expect(res.ok && res.data).toMatchObject({ hasPassword: false, hasNotes: false, passwordUpdatedAt: null })
  })

  it('checks what was typed, and the error never repeats it', async () => {
    allow(MANAGE)
    const bad: [Record<string, string>, RegExp][] = [
      [{ platform: 'myspace' }, /platform/i],
      [{ username: '   ' }, /username/i],
      [{ loginUrl: 'javascript:alert(1)' }, /http/],
      [{ twofaNote: 'code 482913' }, /code/i],
      [{ twofaNote: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' }, /code/i],
      [{ ownedBy: 'someone' }, /whose/i],
      [{ label: 'x'.repeat(121) }, /label/i],
    ]
    for (const [over, message] of bad) {
      const res = await createLogin(CLIENT, form(over))
      expect(res.ok, JSON.stringify(over)).toBe(false)
      expect(!res.ok && res.error).toMatch(message)
      expect(JSON.stringify(res)).not.toContain(PASSWORD)
    }
    expect(stored()).toHaveLength(0)
  })

  it('without the vault key a password cannot be saved, but a username can', async () => {
    allow(MANAGE)
    delete process.env.CLIENT_VAULT_KEY
    const refused = await createLogin(CLIENT, form())
    expect(refused).toEqual({ ok: false, error: 'Logins vault key is not set' })
    expect(stored()).toHaveLength(0)
    const usernameOnly = await createLogin(CLIENT, form({ password: '', notes: '' }))
    expect(usernameOnly.ok).toBe(true)
  })

  it('an empty password or notes box on edit keeps what is saved', async () => {
    allow(MANAGE)
    mocks.admin = fakeAdmin({ logins: [savedLogin()] })
    const before = { ...stored()[0] }
    const res = await updateLogin(LOGIN, form({ password: '', notes: '', label: 'Renamed' }))
    expect(res.ok && res.data).toMatchObject({ label: 'Renamed', hasPassword: true, hasNotes: true })
    expect(stored()[0].password_enc).toBe(before.password_enc)
    expect(stored()[0].notes_enc).toBe(before.notes_enc)
    expect(stored()[0].password_updated_at).toBe(before.password_updated_at)
    expect(events().map(e => e.action)).toEqual(['updated'])
  })

  it('a new password replaces the saved one and moves "last changed"', async () => {
    allow(MANAGE)
    mocks.admin = fakeAdmin({ logins: [savedLogin()] })
    const res = await updateLogin(LOGIN, form({ password: 'a-new-one', notes: '' }))
    expect(JSON.stringify(res)).not.toContain('a-new-one')
    expect(decryptSecret(stored()[0].password_enc, LOGIN, 'password')).toBe('a-new-one')
    expect(stored()[0].password_updated_at).not.toBe('2026-12-01T00:00:00.000Z')
  })

  it('a password is only cleared by the explicit remove action', async () => {
    allow(MANAGE)
    mocks.admin = fakeAdmin({ logins: [savedLogin()] })
    const res = await removeSecret(LOGIN, 'password')
    expect(res.ok && res.data).toMatchObject({ hasPassword: false, hasNotes: true })
    expect(stored()[0].password_enc).toBeNull()
    expect(events().map(e => e.action)).toEqual(['updated'])
  })
})

describe('listing', () => {
  it('never includes a password, notes, or their ciphertext', async () => {
    allow(VIEW)
    mocks.admin = fakeAdmin({ logins: [savedLogin()] })
    const res = await listLogins(CLIENT)
    expect(res.ok).toBe(true)
    const sent = JSON.stringify(res)
    expect(sent).not.toContain(PASSWORD)
    expect(sent).not.toContain(NOTES)
    expect(sent).not.toContain('vault:v1')
    expect(sent).not.toMatch(/password_enc|notes_enc|passwordEnc|notesEnc/)
    expect(res.ok && Object.keys(res.data.logins[0]).sort()).toEqual([
      'deletedAt', 'hasNotes', 'hasPassword', 'id', 'label', 'loginUrl', 'ownedBy', 'passwordUpdatedAt', 'platform', 'twofaNote', 'username',
    ])
    expect(res.ok && res.data.logins[0]).toMatchObject({ hasPassword: true, hasNotes: true, passwordUpdatedAt: '2026-12-01T00:00:00.000Z' })
    expect(events()).toHaveLength(0)
  })

  it('shows deleted logins only to someone who may manage, and only for 30 days', async () => {
    const recent = new Date(Date.now() - 5 * 86_400_000).toISOString()
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
    const seed = () => fakeAdmin({ logins: [savedLogin(), savedLogin({ id: 'a', deleted_at: recent }), savedLogin({ id: 'b', deleted_at: old })] })
    allow(VIEW); mocks.admin = seed()
    const viewer = await listLogins(CLIENT)
    expect(viewer.ok && [viewer.data.logins.length, viewer.data.deleted.length]).toEqual([1, 0])
    allow(VIEW, MANAGE); mocks.admin = seed()
    const manager = await listLogins(CLIENT)
    expect(manager.ok && manager.data.deleted.map(l => l.id)).toEqual(['a'])
  })

  it('says so when the key is missing, and still lists usernames', async () => {
    allow(VIEW)
    mocks.admin = fakeAdmin({ logins: [savedLogin()] })
    delete process.env.CLIENT_VAULT_KEY
    const res = await listLogins(CLIENT)
    expect(res.ok && res.data.vaultProblem).toBe('Logins vault key is not set')
    expect(res.ok && res.data.logins[0].username).toBe('brand@example.com')
  })
})

describe('revealing', () => {
  beforeEach(() => { allow(REVEAL); mocks.admin = fakeAdmin({ logins: [savedLogin()] }) })

  it('returns the one value asked for and records who asked', async () => {
    expect(await revealSecret(LOGIN, 'password', 'reveal')).toEqual({ ok: true, data: { value: PASSWORD } })
    expect(await revealSecret(LOGIN, 'password', 'copy')).toEqual({ ok: true, data: { value: PASSWORD } })
    expect(await revealSecret(LOGIN, 'notes', 'reveal')).toEqual({ ok: true, data: { value: NOTES } })
    expect(events().map(e => e.action)).toEqual(['password_revealed', 'password_copied', 'notes_revealed'])
    expect(events().every(e => e.actor_id === '77777777-7777-4777-8777-777777777777' && e.login_id === LOGIN && e.client_id === CLIENT)).toBe(true)
    expect(JSON.stringify(events())).not.toContain(PASSWORD)
  })

  it('returns nothing when the access history cannot be written', async () => {
    mocks.admin.state.failEvents = true
    const res = await revealSecret(LOGIN, 'password', 'reveal')
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain(PASSWORD)
  })

  it('writes the history line before the value is returned', async () => {
    const order: string[] = []
    const realFrom = mocks.admin.from
    mocks.admin.from = (table: string) => {
      const q = realFrom(table)
      const insert = q.insert
      q.insert = (row: any) => { if (table === 'client_login_events') order.push('event'); return insert(row) }
      return q
    }
    await revealSecret(LOGIN, 'password', 'reveal').then(() => order.push('returned'))
    expect(order).toEqual(['event', 'returned'])
  })

  it(`stops after ${REVEAL_LIMIT} reveals in 10 minutes`, async () => {
    for (let i = 0; i < REVEAL_LIMIT; i++) expect((await revealSecret(LOGIN, 'password', i % 2 ? 'copy' : 'reveal')).ok).toBe(true)
    const res = await revealSecret(LOGIN, 'password', 'reveal')
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/Too many/) })
    expect(events()).toHaveLength(REVEAL_LIMIT)
    // Lines older than the window do not count.
    events().forEach(e => { e.at = new Date(Date.now() - 11 * 60_000).toISOString() })
    expect((await revealSecret(LOGIN, 'password', 'reveal')).ok).toBe(true)
  })

  it('fails plainly without the key, with the wrong key, and for a deleted or empty login', async () => {
    delete process.env.CLIENT_VAULT_KEY
    expect(await revealSecret(LOGIN, 'password', 'reveal')).toEqual({ ok: false, error: 'Logins vault key is not set' })
    process.env.CLIENT_VAULT_KEY = randomBytes(32).toString('base64')
    const wrongKey = await revealSecret(LOGIN, 'password', 'reveal')
    expect(wrongKey.ok).toBe(false)
    expect(events()).toHaveLength(0)

    stored()[0].deleted_at = new Date().toISOString()
    expect((await revealSecret(LOGIN, 'password', 'reveal')).ok).toBe(false)
    stored()[0].deleted_at = null; stored()[0].password_enc = null
    expect(await revealSecret(LOGIN, 'password', 'reveal')).toEqual({ ok: false, error: 'No password is saved for this login.' })
    expect((await revealSecret(LOGIN, 'secret' as any, 'reveal')).ok).toBe(false)
  })
})

describe('deleting and restoring', () => {
  beforeEach(() => { allow(MANAGE) })

  it('soft-deletes, restores within 30 days, and records both', async () => {
    mocks.admin = fakeAdmin({ logins: [savedLogin()] })
    expect((await deleteLogin(LOGIN)).ok).toBe(true)
    expect(stored()[0].deleted_at).toBeTruthy()
    expect(stored()[0].password_enc).toMatch(/^vault:v1:/)
    const back = await restoreLogin(LOGIN)
    expect(back.ok && back.data.deletedAt).toBeNull()
    expect(events().map(e => e.action)).toEqual(['deleted', 'restored'])
  })

  it('does not restore after 30 days, and removes such logins for good on the next delete', async () => {
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
    mocks.admin = fakeAdmin({ logins: [savedLogin(), savedLogin({ id: '22222222-2222-4222-8222-222222222222', deleted_at: old })] })
    const res = await restoreLogin('22222222-2222-4222-8222-222222222222')
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/30 days/) })
    await deleteLogin(LOGIN)
    expect(stored().map(r => r.id)).toEqual([LOGIN])
  })
})

describe('who may do what', () => {
  const run: Record<string, () => Promise<{ ok: boolean; error?: string }>> = {
    listLogins: () => listLogins(CLIENT),
    listLoginEvents: () => listLoginEvents(CLIENT),
    createLogin: () => createLogin(CLIENT, form()),
    updateLogin: () => updateLogin(LOGIN, form()),
    removeSecret: () => removeSecret(LOGIN, 'password'),
    deleteLogin: () => deleteLogin(LOGIN),
    restoreLogin: () => restoreLogin(LOGIN),
    revealSecret: () => revealSecret(LOGIN, 'password', 'reveal'),
  }
  const needs: Record<string, string | null> = {
    listLogins: VIEW, listLoginEvents: null, createLogin: MANAGE, updateLogin: MANAGE, removeSecret: MANAGE, deleteLogin: MANAGE,
    restoreLogin: MANAGE, revealSecret: REVEAL,
  }
  beforeEach(() => { mocks.admin = fakeAdmin({ logins: [savedLogin()] }) })

  for (const name of Object.keys(run)) {
    it(`${name} is refused without its permission, and changes nothing`, async () => {
      // Hold every permission EXCEPT the one this action needs.
      allow(...[VIEW, MANAGE, REVEAL].filter(k => k !== needs[name]))
      const before = JSON.stringify(mocks.admin.db)
      const res = await run[name]()
      expect(res.ok).toBe(false)
      expect(res.error).toMatch(/Permission denied|Admin access required/)
      expect(JSON.stringify(res)).not.toContain(PASSWORD)
      expect(JSON.stringify(mocks.admin.db)).toBe(before)
    })

    it(`${name} is refused for a client outside the caller's departments`, async () => {
      if (name === 'listLoginEvents') return // admins only, and admins are not department-scoped
      allow(VIEW, MANAGE, REVEAL)
      mocks.outOfScope.mockResolvedValue(true)
      const before = JSON.stringify(mocks.admin.db)
      const res = await run[name]()
      expect(res.ok).toBe(false)
      expect(JSON.stringify(res)).not.toContain(PASSWORD)
      expect(JSON.stringify(mocks.admin.db)).toBe(before)
    })
  }

  it('manage alone cannot read a saved password, and reveal alone cannot change one', async () => {
    allow(VIEW, MANAGE)
    expect((await revealSecret(LOGIN, 'password', 'reveal')).ok).toBe(false)
    expect((await revealSecret(LOGIN, 'notes', 'reveal')).ok).toBe(false)
    allow(VIEW, REVEAL)
    expect((await updateLogin(LOGIN, form())).ok).toBe(false)
    expect((await deleteLogin(LOGIN)).ok).toBe(false)
  })

  it('the department check uses the client on the login itself, not one from the browser', async () => {
    allow(MANAGE, REVEAL)
    mocks.admin = fakeAdmin({ logins: [savedLogin({ client_id: OTHER_CLIENT })] })
    mocks.outOfScope.mockImplementation(async (_a, _m, clientId) => clientId === OTHER_CLIENT)
    expect((await revealSecret(LOGIN, 'password', 'reveal')).ok).toBe(false)
    expect((await updateLogin(LOGIN, form())).ok).toBe(false)
    expect(mocks.outOfScope).toHaveBeenCalledWith(expect.anything(), expect.anything(), OTHER_CLIENT)
  })

  it('an admin passes all of them', async () => {
    mocks.isAdmin = true
    expect((await listLogins(CLIENT)).ok).toBe(true)
    expect((await revealSecret(LOGIN, 'password', 'reveal')).ok).toBe(true)
    expect((await updateLogin(LOGIN, form())).ok).toBe(true)
    const history = await listLoginEvents(CLIENT)
    expect(history.ok && history.data.map(e => [e.who, e.action])).toEqual([['CQ001', 'password_revealed'], ['CQ001', 'updated']])
  })

  it('nothing is revealed or changed while previewing another account', async () => {
    mocks.isAdmin = true; mocks.viewAs = true
    expect((await revealSecret(LOGIN, 'password', 'reveal')).ok).toBe(false)
    expect((await createLogin(CLIENT, form())).ok).toBe(false)
    expect((await listLogins(CLIENT)).ok).toBe(true)
  })

  it('refuses ids that are not ids', async () => {
    mocks.isAdmin = true
    expect((await listLogins("x' or 1=1")).ok).toBe(false)
    expect((await revealSecret('nope', 'password', 'reveal')).ok).toBe(false)
    expect((await createLogin('00000000-0000-4000-8000-000000000000', form())).ok).toBe(false)
  })
})
