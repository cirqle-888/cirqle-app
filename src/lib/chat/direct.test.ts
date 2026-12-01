/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest'
import { findOrCreateDm, type Membership } from './direct'

/**
 * Just enough of the query builder for findOrCreateDm: conversation_members
 * (with the joined conversation), chat_conversation_preferences, conversations.
 */
function fakeAdmin(seed: { members?: any[]; conversations?: any[]; preferences?: any[] } = {}) {
  const db = { members: seed.members ?? [], conversations: seed.conversations ?? [], preferences: seed.preferences ?? [] }
  let n = 0
  const convOf = (id: string) => db.conversations.find(c => c.id === id) ?? null
  const from = (table: string) => {
    const filters: ((r: any) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: any = null
    const rows = () => (table === 'conversation_members' ? db.members : table === 'conversations' ? db.conversations : db.preferences)
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q },
      in: (c: string, v: any[]) => { filters.push(r => v.includes(r[c])); return q },
      insert: (r: any) => { op = 'insert'; payload = r; return q },
      update: (r: any) => { op = 'update'; payload = r; return q },
      run: () => {
        if (op === 'insert') {
          const list = (Array.isArray(payload) ? payload : [payload]).map((r: any) => ({ id: `${table}-${++n}`, ...r }))
          rows().push(...list); return { data: list, error: null }
        }
        const hit = rows().filter(r => filters.every(f => f(r)))
        if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: hit, error: null } }
        if (table === 'conversation_members') return { data: hit.map(r => ({ ...r, conversation: convOf(r.conversation_id) })), error: null }
        return { data: hit, error: null }
      },
      single: async () => { const r = q.run(); return { data: r.data[0] ?? null, error: r.error } },
      maybeSingle: async () => { const r = q.run(); return { data: r.data[0] ?? null, error: r.error } },
      then: (res: any, rej: any) => Promise.resolve(q.run()).then(res, rej),
    }
    return q
  }
  return { admin: { from: (t: string) => from(t === 'chat_conversation_preferences' ? 'preferences' : t) } as any, db }
}

const dm = (id: string, a: string, b: string, conv: Record<string, unknown> = {}) => ({
  conversations: [{ id, type: 'dm', archived_at: null, ...conv }],
  members: [{ conversation_id: id, employee_id: a, hidden_at: '2026-11-01' }, { conversation_id: id, employee_id: b, hidden_at: null }],
})

describe('findOrCreateDm', () => {
  it('reuses the live DM between the two and brings it back if it was hidden', async () => {
    const { admin, db } = fakeAdmin(dm('c1', 'me', 'you'))
    const r = await findOrCreateDm(admin, 'me', 'you')
    expect(r).toEqual({ ok: true, data: { id: 'c1' } })
    expect(db.members.find(m => m.employee_id === 'me')?.hidden_at).toBeNull()
    expect(db.conversations).toHaveLength(1)
  })

  it('uses memberships the caller already read instead of reading them again', async () => {
    const { admin } = fakeAdmin(dm('c1', 'me', 'you'))
    const preread: Membership[] = [{ conversation_id: 'c1', conversation: { type: 'dm' } }]
    expect(await findOrCreateDm(admin, 'me', 'you', preread)).toEqual({ ok: true, data: { id: 'c1' } })
  })

  it('starts a new DM when the only one between them is archived', async () => {
    const { admin, db } = fakeAdmin(dm('old', 'me', 'you', { archived_at: '2026-10-01' }))
    const r = await findOrCreateDm(admin, 'me', 'you')
    expect(r.ok && r.data.id).not.toBe('old')
    expect(db.conversations.filter(c => c.type === 'dm' && !c.archived_at)).toHaveLength(1)
  })

  it('does not reuse a group the two share', async () => {
    const { admin } = fakeAdmin({
      conversations: [{ id: 'g1', type: 'group', archived_at: null }],
      members: [{ conversation_id: 'g1', employee_id: 'me' }, { conversation_id: 'g1', employee_id: 'you' }],
    })
    const r = await findOrCreateDm(admin, 'me', 'you')
    expect(r.ok && r.data.id).not.toBe('g1')
  })

  it('refuses while the chat sits in the sender\'s Archive manager', async () => {
    const seed = dm('c1', 'me', 'you')
    const { admin } = fakeAdmin({ ...seed, preferences: [{ conversation_id: 'c1', employee_id: 'me', archived_at: '2026-11-20', deleted_at: null }] })
    const r = await findOrCreateDm(admin, 'me', 'you')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toMatch(/Archive manager/)
  })

  it('creates the DM with both people as members when there is none', async () => {
    const { admin, db } = fakeAdmin()
    const r = await findOrCreateDm(admin, 'me', 'you')
    expect(r.ok).toBe(true)
    const id = r.ok ? r.data.id : ''
    expect(db.conversations.find(c => c.id === id)).toMatchObject({ type: 'dm', is_private: true, created_by: 'me' })
    expect(db.members.filter(m => m.conversation_id === id).map(m => m.employee_id).sort()).toEqual(['me', 'you'])
  })
})
