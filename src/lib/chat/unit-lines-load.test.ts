import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { blockedConversationIds, recipientsPastUnitLines } from './unit-lines'

/**
 * The unit-line check runs on every chat opened and every message sent. It
 * reads seven small tables; these tests pin that it reads them TOGETHER (it
 * used to make up to six trips in a row), and that reading them together did
 * not loosen it: an outsider is still shut out, and a failed read still stops
 * the request instead of quietly opening the conversation.
 *
 * s1 and s2 are on Social Media's team, f1 on Cirqle Flyers', boss is an admin.
 */
type Row = Record<string, unknown>
type Tables = Record<string, Row[] | { error: { code?: string; message: string } }>

const TABLES: Tables = {
  chat_access_rules: [],
  employees: [
    { id: 'boss', designation: { is_admin: true } },
    { id: 's1', designation: { is_admin: false } },
    { id: 's2', designation: { is_admin: false } },
    { id: 'f1', designation: { is_admin: false } },
  ],
  business_unit_office_staff: [],
  business_unit_members: [
    { unit_id: 'social', employee_id: 's1' },
    { unit_id: 'social', employee_id: 's2' },
    { unit_id: 'flyers', employee_id: 'f1' },
  ],
  business_units: [
    { id: 'social', is_active: true, category_ids: ['cat-social'] },
    { id: 'flyers', is_active: true, category_ids: ['cat-flyer'] },
  ],
  conversations: [
    { id: 'team', department_id: null, posting: 'all' },
    { id: 'mixed', department_id: null, posting: 'all' },
  ],
  conversation_members: [
    { conversation_id: 'team', employee_id: 's1' },
    { conversation_id: 'team', employee_id: 's2' },
    { conversation_id: 'mixed', employee_id: 's1' },
    { conversation_id: 'mixed', employee_id: 'f1' },
  ],
}

/** A stand-in for the database client that records when each table is asked for. */
function fakeAdmin(tables: Tables = TABLES) {
  let wave = 0
  const asked: { table: string; wave: number }[] = []
  const admin = {
    from(table: string) {
      asked.push({ table, wave })
      const answer = tables[table]
      const keep: ((r: Row) => boolean)[] = []
      const builder: Record<string, unknown> = {}
      for (const m of ['select', 'is', 'order', 'limit']) builder[m] = () => builder
      builder.eq = (col: string, value: unknown) => { keep.push(r => r[col] === value); return builder }
      builder.in = (col: string, values: unknown[]) => { keep.push(r => values.includes(r[col])); return builder }
      // Answered on a later turn of the event loop, like a real network read:
      // anything asked for after this answer arrives belongs to the next wave.
      builder.then = (ok: (r: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        new Promise(resolve => setTimeout(() => {
          wave += 1
          resolve(Array.isArray(answer)
            ? { data: answer.filter(r => keep.every(f => f(r))), error: null }
            : { data: null, error: answer.error })
        }, 0)).then(ok, fail)
      return builder
    },
  }
  return { admin: admin as never, asked }
}

describe('blockedConversationIds', () => {
  it('shuts a unit member out of a conversation that includes another unit', async () => {
    const { admin } = fakeAdmin()
    expect([...await blockedConversationIds(admin, 's1', ['team', 'mixed'])]).toEqual(['mixed'])
  })

  it('leaves a unit team\'s own conversation open to it', async () => {
    const { admin } = fakeAdmin()
    expect((await blockedConversationIds(admin, 's2', ['team'])).size).toBe(0)
  })

  it('never holds an admin behind a line', async () => {
    const { admin } = fakeAdmin()
    expect((await blockedConversationIds(admin, 'boss', ['team', 'mixed'])).size).toBe(0)
  })

  it('asks for everything in one trip', async () => {
    const { admin, asked } = fakeAdmin()
    await blockedConversationIds(admin, 's1', ['mixed'])
    expect(asked.map(a => a.table).sort()).toEqual([
      'business_unit_members', 'business_unit_office_staff', 'business_units',
      'chat_access_rules', 'conversation_members', 'conversations', 'employees',
    ])
    expect(new Set(asked.map(a => a.wave))).toEqual(new Set([0]))
  })

  it('asks for nothing when there is nothing to check', async () => {
    const { admin, asked } = fakeAdmin()
    expect((await blockedConversationIds(admin, 's1', [])).size).toBe(0)
    expect(asked).toEqual([])
  })

  it('stops the request when the unit teams cannot be read', async () => {
    const { admin } = fakeAdmin({ ...TABLES, business_unit_members: { error: { code: '57014', message: 'timeout' } } })
    await expect(blockedConversationIds(admin, 's1', ['mixed'])).rejects.toThrow('Could not read unit teams')
  })

  it('stops the request when a unit member\'s conversation cannot be read', async () => {
    const { admin } = fakeAdmin({ ...TABLES, conversation_members: { error: { message: 'timeout' } } })
    await expect(blockedConversationIds(admin, 's1', ['mixed'])).rejects.toThrow('Could not read conversation members')
  })

  it('holds nobody on a database that has no units yet', async () => {
    const missing = { error: { code: 'PGRST205', message: 'Could not find the table in the schema cache' } }
    const { admin } = fakeAdmin({ ...TABLES, business_unit_members: missing, business_units: missing, business_unit_office_staff: missing })
    expect((await blockedConversationIds(admin, 's1', ['mixed'])).size).toBe(0)
  })
})

describe('recipientsPastUnitLines', () => {
  it('drops the people a unit line closes the conversation to', async () => {
    const { admin } = fakeAdmin()
    // In "mixed", s1 and f1 are on different units: each is closed to the other's presence.
    expect(await recipientsPastUnitLines(admin, 'team', ['s1', 's2', 'boss'])).toEqual(['s1', 's2', 'boss'])
    expect(await recipientsPastUnitLines(admin, 'mixed', ['s1', 'f1', 'boss'])).toEqual(['boss'])
  })

  it('asks for everything in one trip', async () => {
    const { admin, asked } = fakeAdmin()
    await recipientsPastUnitLines(admin, 'mixed', ['s1', 'f1'])
    expect(new Set(asked.map(a => a.wave))).toEqual(new Set([0]))
  })
})
