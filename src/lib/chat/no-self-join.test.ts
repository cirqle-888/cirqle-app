import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// Owner rule (2026-12-13): no employee adds themselves to a channel; an admin
// or someone in the chat adds them. Pinned on the server actions' source.
const src = readFileSync('src/app/(dashboard)/dashboard/chat/actions.ts', 'utf8')
const body = (name: string) => {
  const start = src.indexOf(`export async function ${name}(`)
  expect(start).toBeGreaterThan(-1)
  return src.slice(start, src.indexOf('\nexport async function', start + 10))
}

describe('nobody joins a channel by themselves', () => {
  it('joinChannel refuses anyone but admins and moderators, before touching the database', () => {
    const fn = body('joinChannel')
    const guard = fn.indexOf("if (!me.isAdmin && !hasPermission(me, 'chat.moderate'))")
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(fn.indexOf('createAdminClient()'))
    expect(fn.slice(guard, guard + 200)).toContain('SELF_JOIN_REFUSAL')
  })

  it('the chat list shows public channels I am not in only to admins and moderators', () => {
    expect(src).toMatch(/\.\.\.\(canModerate \? \[admin\.from\('conversations'\)\.select\(CONV_COLUMNS\)\.eq\('type', 'channel'\)\.eq\('is_private', false\)\] : \[\]\)/)
  })

  it('Discuss lets only admins, moderators and the work\'s own people into an existing room', () => {
    const fn = body('getOrCreateEntityConversation')
    expect(fn).toContain("if (convId && !me.isAdmin && !hasPermission(me, 'chat.moderate'))")
    expect(fn).toContain('workPeopleIds(admin, room as WorkRoom)')
    expect(fn).toContain('if (!onTheWork) return { ok: false, error: SELF_JOIN_REFUSAL }')
  })
})
