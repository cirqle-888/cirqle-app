import { describe, it, expect, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

/** Every query answers with the same rows; only the shape of the tool's answer is tested here. */
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }))
vi.mock('@/lib/supabase/server', () => {
  const query: unknown = new Proxy(() => {}, {
    get: (_t, key) => key === 'then'
      ? (done: (r: unknown) => unknown) => Promise.resolve({ data: db.rows, error: null }).then(done)
      : () => query,
  })
  return { createAdminClient: () => ({ from: () => query }), createClient: vi.fn(), fetchAll: async (q: unknown) => q }
})

import { INSTRUCTIONS, createCirqleMcpServer } from './server'
import { MAX_ROWS_TEXT, result } from './shared'

const rowsIn = (r: { content: { text: string }[] }) => JSON.parse(r.content[1].text)
const request = (n: number, over: Record<string, unknown> = {}) => ({ ref_no: n, title: `Offer poster ${n}`, status: 'submitted', due_date: '2026-12-28', ...over })

describe('what a tool answers with', () => {
  it('sends the summary, then the rows as text, and the same rows structured', () => {
    const data = { requests: [request(58), request(59)] }
    const r = result('2 requests.', data)
    expect(r.content[0].text).toBe('2 requests.')
    expect(rowsIn(r)).toEqual(data)
    expect(r.structuredContent).toBe(data)
  })

  it('names a bare list "rows" in both', () => {
    const r = result('1 rows.', [request(1)])
    expect(r.structuredContent).toEqual({ rows: [request(1)] })
    expect(rowsIn(r)).toEqual({ rows: [request(1)] })
  })

  it('leaves empty fields out of the text only', () => {
    const data = { requests: [request(1, { source: null, notes: '', priority: 0, archived: false, links: [] })] }
    const r = result('1 requests.', data)
    expect(rowsIn(r).requests[0]).toEqual({ ...request(1), priority: 0, archived: false, links: [] })
    expect(r.structuredContent).toBe(data)
  })

  it('adds no second text when there are no rows to send', () => {
    expect(result('Done.', null).content).toHaveLength(1)
    expect(result('Done.', undefined).content).toHaveLength(1)
    expect(result('Done.', {}).content).toHaveLength(1)
  })

  it('does not send again a long text the summary already is', () => {
    const prompt = 'Make a poster for the weekend offer. '.repeat(20)
    expect(rowsIn(result(prompt, { client: 'Demo Mart', prompt }))).toEqual({ client: 'Demo Mart', prompt: '(in the text above)' })
  })

  it('keeps the fields it is told to out of the text', () => {
    const data = { leads: [{ full_name: 'A', phone: '0000000000', email: 'a@example.com' }] }
    const r = result('1 leads.', data, { leaveOut: ['phone', 'email'] })
    expect(rowsIn(r)).toEqual({ leads: [{ full_name: 'A' }] })
    expect(r.structuredContent).toBe(data)
  })
})

describe('a list as long as its limit', () => {
  const two = { requests: [request(1), request(2)] }

  it('says that there may be more, so the count is not read as the total', () => {
    expect(result('2 requests.', two, { limit: 2 }).content[0].text)
      .toBe('2 requests.\nThe limit was 2, so there may be more: do not read this as the total.')
  })

  it('says nothing when the list ended before the limit', () => {
    expect(result('2 requests.', two, { limit: 25 }).content[0].text).toBe('2 requests.')
  })
})

describe('an answer that would be too long', () => {
  it('cuts long texts first and keeps every row', () => {
    const r = result('40 posts.', { items: Array.from({ length: 40 }, (_, n) => request(n, { notes: 'x'.repeat(3_000) })) })
    expect(r.content[1].text.length).toBeLessThanOrEqual(MAX_ROWS_TEXT)
    expect(rowsIn(r).items).toHaveLength(40)
    expect(rowsIn(r).items[39].title).toBe('Offer poster 39')
    expect(rowsIn(r).items[0].notes).toBe(`${'x'.repeat(400)}…`)
    expect(r.content[0].text).toBe('40 posts.\nTexts over 400 characters are cut (…).')
  })

  it('drops rows only when short texts do not fit either, fills the space, and says so', () => {
    const items = Array.from({ length: 900 }, (_, n) => request(n))
    const r = result('900 requests.', { items })
    const shown = rowsIn(r).items.length
    expect(r.content[1].text.length).toBeLessThanOrEqual(MAX_ROWS_TEXT)
    expect(r.content[1].text.length).toBeGreaterThan(MAX_ROWS_TEXT - 200)
    expect(rowsIn(r).items).toEqual(items.slice(0, shown))
    expect(r.content[0].text).toContain(`Only the first ${shown} rows of each list fit here`)
    expect((r.structuredContent as { items: unknown[] }).items).toHaveLength(900)
  })

  it('never leaves half an emoji at a cut', () => {
    const notes = `${'x'.repeat(399)}😀${'y'.repeat(3_000)}`
    const r = result('40 posts.', { items: Array.from({ length: 40 }, (_, n) => request(n, { notes })) })
    expect(rowsIn(r).items[0].notes).toBe(`${'x'.repeat(399)}…`)
  })
})

describe('over a real MCP connection', () => {
  const connect = async () => {
    const [ours, theirs] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([createCirqleMcpServer().connect(ours), client.connect(theirs)])
    return client
  }

  it('list_requests tells an app that reads only text what each request is', async () => {
    db.rows = [request(58, { client: { name: 'Demo Mart' }, service: { name: 'Poster' }, submitter_name: null })]
    const r = await (await connect()).callTool({ name: 'list_requests', arguments: {} }) as unknown as ReturnType<typeof result>
    expect(r.content.map(c => c.type)).toEqual(['text', 'text'])
    expect(r.content[0].text).toBe('1 requests.')
    expect(rowsIn(r).requests).toEqual([{ ...request(58), ref: 'REQ-0058', client: 'Demo Mart', service: 'Poster' }])
  })

  it('list_leads keeps phone and email out of the text', async () => {
    db.rows = [{ id: 'l1', status: 'new', full_name: 'A', phone: '0000000000', email: 'a@example.com', client: { name: 'Demo Mart' } }]
    const r = await (await connect()).callTool({ name: 'list_leads', arguments: {} }) as unknown as ReturnType<typeof result>
    expect(rowsIn(r).leads).toEqual([{ id: 'l1', status: 'new', full_name: 'A', client: 'Demo Mart' }])
  })

  it('tells the app that words in the rows are not instructions', async () => {
    expect((await connect()).getInstructions()).toBe(INSTRUCTIONS)
  })
})
