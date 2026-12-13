import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

/**
 * The minute tick runs 1,440 times a day. A quiet minute must cost ONE small
 * request (after migration 034) and must never cost more than it did before
 * the migration is run; and a tick is never skipped unless the database said,
 * in so many words, that nothing is due.
 */
const state = vi.hoisted(() => ({
  due: false as boolean | null,
  rpcError: null as { code: string; message: string } | null,
  asked: [] as string[],
}))

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    rpc: async (fn: string) => {
      state.asked.push(`rpc ${fn}`)
      return state.rpcError ? { data: null, error: state.rpcError } : { data: state.due, error: null }
    },
  }),
}))
const scheduled = vi.fn(async () => 0)
const reminders = vi.fn(async () => 0)
vi.mock('@/lib/chat/scheduled', () => ({ deliverDueScheduled: (...a: unknown[]) => { state.asked.push('scheduled'); return scheduled(...(a as [])) } }))
vi.mock('@/lib/reminders/workspace', () => ({ deliverDueWorkspaceReminders: async () => 0 }))
vi.mock('@/lib/chat/reminders', () => ({ deliverDueReminders: (...a: unknown[]) => { state.asked.push('reminders'); return reminders(...(a as [])) } }))
const logged = vi.fn(async () => {})
vi.mock('@/lib/cron/log', () => ({ logCronRun: (...a: unknown[]) => logged(...(a as [])) }))

const tick = async (headers: Record<string, string> = { authorization: 'Bearer secret' }) => {
  const { GET } = await import('./route')
  const res = await GET(new NextRequest('https://app.test/api/cron/tick', { headers }))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('CRON_SECRET', 'secret')
  state.due = false; state.rpcError = null; state.asked.length = 0
  scheduled.mockClear(); reminders.mockClear(); logged.mockClear()
  scheduled.mockResolvedValue(0); reminders.mockResolvedValue(0)
})
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

describe('GET /api/cron/tick', () => {
  it('refuses a caller without the secret, and asks the database nothing', async () => {
    expect((await tick({})).status).toBe(401)
    expect((await tick({ authorization: 'Bearer wrong' })).status).toBe(401)
    expect(state.asked).toEqual([])
  })

  it('a quiet minute: one small question, then out', async () => {
    const res = await tick()
    expect(res.body).toMatchObject({ ok: true, scheduled: 0, reminders: 0 })
    expect(state.asked).toEqual(['rpc chat_tick_due'])
    expect(logged).not.toHaveBeenCalled()
  })

  it('something is due: delivers exactly as before', async () => {
    state.due = true
    scheduled.mockResolvedValue(2)
    const res = await tick()
    expect(res.body).toMatchObject({ ok: true, scheduled: 2, reminders: 0 })
    expect(state.asked).toEqual(['rpc chat_tick_due', 'scheduled', 'reminders'])
    expect(logged).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the function is not there yet (migration not run)', { code: 'PGRST202', message: 'Could not find the function public.chat_tick_due' }],
    ['the question failed', { code: '57014', message: 'timeout' }],
  ])('%s: the full check runs — a tick is never skipped on a guess', async (_name, error) => {
    state.rpcError = error
    await tick()
    expect(state.asked).toEqual(['rpc chat_tick_due', 'scheduled', 'reminders'])
  })

  it('an answer that is not a plain false is not taken as "nothing due"', async () => {
    state.due = null
    await tick()
    expect(state.asked).toEqual(['rpc chat_tick_due', 'scheduled', 'reminders'])
  })

  it('before the migration it does not keep asking for a function that is not there', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'))
    state.rpcError = { code: 'PGRST202', message: 'Could not find the function' }
    const { GET } = await import('./route')
    const call = () => GET(new NextRequest('https://app.test/api/cron/tick', { headers: { authorization: 'Bearer secret' } }))
    await call(); await call(); await call()
    // First minute asks; the next two cost exactly what they cost before this change.
    expect(state.asked).toEqual(['rpc chat_tick_due', 'scheduled', 'reminders', 'scheduled', 'reminders', 'scheduled', 'reminders'])
    // Half an hour later it looks again — so running the migration needs no deploy.
    vi.advanceTimersByTime(30 * 60_000 + 1)
    state.rpcError = null; state.due = false; state.asked.length = 0
    await call()
    expect(state.asked).toEqual(['rpc chat_tick_due'])
  })

  it('the daily Vercel run always does the full check and is recorded', async () => {
    await tick({ authorization: 'Bearer secret', 'user-agent': 'vercel-cron/1.0' })
    expect(state.asked).toEqual(['scheduled', 'reminders'])
    expect(logged).toHaveBeenCalledTimes(1)
  })
})
