/**
 * The states a post may be saved in are one CHECK on social_posts, and
 * Postgres cannot add a value to a CHECK: every migration that needs a new
 * state re-states the whole list. A list written from memory drops a state
 * another screen still saves, and that screen then fails on its next save.
 *
 * This reads the migrations in the order they run and holds the list that is
 * in force at the end against the states the app writes.
 */

import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = join(process.cwd(), 'supabase/migrations')
const ADD = /ADD\s+CONSTRAINT\s+social_posts_status_check\s+CHECK\s*\(\s*status\s+IN\s*\(([^;]*?)\)\s*\)\s*;/gi

/** The quoted values of each `status IN (...)` list in a file, comments dropped. */
function lists(sql: string): string[][] {
  const plain = sql.replace(/--[^\n]*/g, '')
  return [...plain.matchAll(ADD)].map(m => [...m[1].matchAll(/'([a-z_]+)'/g)].map(v => v[1]))
}

function listInForce(): { file: string; states: string[] } {
  let last: { file: string; states: string[] } | null = null
  for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
    for (const states of lists(readFileSync(join(MIGRATIONS, file), 'utf8'))) last = { file, states }
  }
  if (!last) throw new Error('No migration sets social_posts_status_check')
  return last
}

describe('the states a social post may be saved in', () => {
  const inForce = listInForce()

  it('is set last by the chat publishing migration', () => {
    expect(inForce.file).toBe('20261225120000_chat_social_publishing.sql')
  })

  it('keeps every state an earlier migration allowed', () => {
    const earlier = new Set<string>()
    for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql') && f < inForce.file).sort()) {
      for (const states of lists(readFileSync(join(MIGRATIONS, file), 'utf8'))) for (const s of states) earlier.add(s)
    }
    expect(earlier.size).toBeGreaterThan(0)
    expect([...earlier].filter(s => !inForce.states.includes(s))).toEqual([])
  })

  it('allows what the client feed link and the feed planner save when changes are asked for', () => {
    const publicFeed = readFileSync(join(process.cwd(), 'src/app/feed/[token]/actions.ts'), 'utf8')
    const planner = readFileSync(join(process.cwd(), 'src/app/(dashboard)/dashboard/social/feed/actions.ts'), 'utf8')
    expect(publicFeed).toContain("status: 'changes_requested'")
    expect(planner).toContain("'changes_requested'")
    expect(inForce.states).toContain('changes_requested')
  })

  it('allows every state the publisher and the chat schedule write', () => {
    for (const s of ['draft', 'awaiting_approval', 'approved', 'scheduled', 'publishing', 'published', 'failed', 'cancelled', 'needs_review', 'manual_required']) {
      expect(inForce.states, s).toContain(s)
    }
  })

  it('is put back by the rollback with every state that was allowed before', () => {
    const before = new Set<string>()
    for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql') && f < inForce.file).sort()) {
      const found = lists(readFileSync(join(MIGRATIONS, file), 'utf8'))
      if (found.length) { before.clear(); for (const s of found[found.length - 1]) before.add(s) }
    }
    const down = lists(readFileSync(join(process.cwd(), 'supabase/rollback/20261225120000_chat_social_publishing_down.sql'), 'utf8'))
    expect(down).toHaveLength(1)
    expect([...before].sort()).toEqual([...down[0]].sort())
  })
})
