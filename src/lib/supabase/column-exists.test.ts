import { describe, expect, it, vi } from 'vitest'

vi.mock('next/headers', () => ({ cookies: () => ({}) }))
import { columnExists, type createAdminClient } from './server'

type Admin = ReturnType<typeof createAdminClient>

/** A client whose probe answers from a list, one call after another. */
function probing(answers: { error: unknown }[]) {
  let asked = 0
  const admin = {
    from: () => ({ select: () => ({ limit: () => Promise.resolve(answers[Math.min(asked++, answers.length - 1)]) }) }),
  } as unknown as Admin
  return { admin, asked: () => asked }
}

describe('columnExists', () => {
  it('asks once for a column that is there', async () => {
    const db = probing([{ error: null }])
    expect(await columnExists(db.admin, 'col_test_a', 'kind')).toBe(true)
    expect(await columnExists(db.admin, 'col_test_a', 'kind')).toBe(true)
    expect(db.asked()).toBe(1)
  })

  it('remembers a column the database has never heard of', async () => {
    const db = probing([{ error: { code: '42703', message: 'column col_test_b.kind does not exist' } }, { error: null }])
    expect(await columnExists(db.admin, 'col_test_b', 'kind')).toBe(false)
    expect(await columnExists(db.admin, 'col_test_b', 'kind')).toBe(false)
    expect(db.asked()).toBe(1)
  })

  it.each([
    ['a timeout', { code: '57014', message: 'canceling statement due to statement timeout' }],
    ['a dropped connection', { message: 'TypeError: fetch failed' }],
  ])('does not remember %s as a missing column', async (_what, error) => {
    const table = `col_test_${String(error.code ?? 'net')}`
    const db = probing([{ error }, { error: null }])
    // This once the answer is still "no", as before.
    expect(await columnExists(db.admin, table, 'kind')).toBe(false)
    // The old code kept that answer until the server restarted.
    expect(await columnExists(db.admin, table, 'kind')).toBe(true)
    expect(db.asked()).toBe(2)
  })
})
