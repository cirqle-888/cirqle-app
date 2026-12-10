import { describe, it, expect, vi, afterEach } from 'vitest'
import { countingEnabled, countingFetch, labelFor } from './request-counter'

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('the request counter', () => {
  it('is off unless asked for', () => {
    expect(countingEnabled({})).toBe(false)
    expect(countingEnabled({ SUPABASE_REQUEST_COUNT: '0' })).toBe(false)
    expect(countingEnabled({ SUPABASE_REQUEST_COUNT: '1' })).toBe(true)
    expect(countingEnabled({ SUPABASE_REQUEST_COUNT: '1', VERCEL_ENV: 'preview' })).toBe(true)
  })

  it('cannot be switched on in production, flag or no flag', () => {
    expect(countingEnabled({ SUPABASE_REQUEST_COUNT: '1', VERCEL_ENV: 'production' })).toBe(false)
  })

  it('names the table, RPC or storage area — and nothing from the query', () => {
    const secret = 'email=eq.someone%40example.com&select=base_salary'
    expect(labelFor('GET', `https://x.supabase.co/rest/v1/employees?${secret}`)).toBe('GET employees')
    expect(labelFor('POST', 'https://x.supabase.co/rest/v1/rpc/chat_sidebar_summary')).toBe('POST rpc/chat_sidebar_summary')
    expect(labelFor('POST', 'https://x.supabase.co/storage/v1/object/sign/chat-attachments/a/b.jpg')).toBe('POST storage/sign')
    expect(labelFor('GET', 'https://x.supabase.co/auth/v1/user')).toBe('GET auth/user')
    for (const url of [`https://x.supabase.co/rest/v1/employees?${secret}`, 'https://x.supabase.co/storage/v1/object/sign/chat-attachments/a/b.jpg']) {
      const label = labelFor('GET', url)
      expect(label).not.toMatch(/someone|salary|b\.jpg|=/)
    }
  })

  it('passes every request through untouched, counting or not', async () => {
    const base = vi.fn(async () => new Response('[]')) as unknown as typeof fetch
    const init = { method: 'POST', body: '{"a":1}' }
    await countingFetch(base)('https://x.supabase.co/rest/v1/tasks', init)
    expect(base).toHaveBeenCalledWith('https://x.supabase.co/rest/v1/tasks', init)
  })

  it('prints one line of counts, with no row data, when the server goes quiet', async () => {
    vi.stubEnv('SUPABASE_REQUEST_COUNT', '1')
    vi.stubEnv('VERCEL_ENV', '')
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const base = (async () => new Response(JSON.stringify([{ name: 'Private Person', base_salary: 99999 }]))) as unknown as typeof fetch
    const f = countingFetch(base)
    await f('https://x.supabase.co/rest/v1/employees?select=name,base_salary')
    await f('https://x.supabase.co/rest/v1/employees?select=name')
    await f('https://x.supabase.co/rest/v1/tasks', { method: 'POST', body: '{"title":"secret"}' })
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()
    expect(log).toHaveBeenCalledTimes(1)
    const line = String(log.mock.calls[0][0])
    expect(line).toContain('[supabase-count]')
    expect(JSON.parse(line.replace('[supabase-count] ', ''))).toEqual({ sent: 3, fromCache: 0, by: { 'GET employees': 2, 'POST tasks': 1 } })
    expect(line).not.toMatch(/Private Person|99999|secret|select/)
  })

  it('prints nothing when the flag is off', async () => {
    vi.stubEnv('SUPABASE_REQUEST_COUNT', '')
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await countingFetch((async () => new Response('[]')) as unknown as typeof fetch)('https://x.supabase.co/rest/v1/tasks')
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()
    expect(log).not.toHaveBeenCalled()
  })
})
