/* eslint-disable @typescript-eslint/no-explicit-any -- a hand-made stand-in for the Supabase query builder. */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The tracking page is what a client opens from a status email, usually on a
 * phone and often in light mode. Two things are held here:
 *
 *   • a read that FAILED must not tell them "this tracking link is invalid":
 *     the link is fine, and that line sends them to ask for it again;
 *   • the page must be readable in light mode. Measured in a browser on the
 *     light page, the status chip was 1.59:1 and the dates 2.8:1 (4.5:1 is the
 *     line); with the dark shade beside the pale one they pass in both themes;
 *   • whether a row is one of our own checklist items is read from `kind` on
 *     the row itself, never decided by a separate probe that can fail.
 */

type Answer = { data?: unknown; error?: { code?: string; message: string } | null }
/** One answer per table, or a list used up in order (the last one repeats). */
const answers: Record<string, Answer | Answer[]> = {}
/** The columns each read asked for, as "table: columns". */
const selects: string[] = []
const columnExists = vi.hoisted(() => vi.fn(async () => true))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      let asked = ''
      const chain: any = new Proxy({}, {
        get(_target, prop) {
          if (prop === 'then') {
            const set = answers[table] ?? {}
            const a = Array.isArray(set) ? (set.length > 1 ? set.shift()! : set[0] ?? {}) : set
            // Like the database, a row carries only the columns that were asked for.
            let data = a.data ?? null
            if (data && !Array.isArray(data) && !/\bkind\b/.test(asked)) {
              const { kind: _kind, ...rest } = data as Record<string, unknown>
              void _kind
              data = rest
            }
            return (resolve: (v: unknown) => unknown) =>
              Promise.resolve({ data, error: a.error ?? null }).then(resolve)
          }
          if (prop === 'select') return (columns: string) => { asked = columns; selects.push(`${table}: ${columns}`); return chain }
          return () => chain
        },
      })
      return chain
    },
  }),
}))
vi.mock('@/lib/supabase/server', () => ({ columnExists }))

import TrackPage from './page'

const REQUEST = {
  id: 'r1', ref_no: 12, source: 'client', title: 'Eid Poster', client_status: 'in_progress',
  priority: 'normal', due_date: null, created_at: '2026-12-22T14:33:00Z', kind: 'request',
  content_link: null, reference_link: null, deliverables_link: null, extra_links: null,
}
const ACTIVITY = [
  { id: 'a1', action: 'submitted', detail: {}, actor_type: 'client', created_at: '2026-12-22T14:33:00Z' },
]

async function open(): Promise<string> {
  return renderToStaticMarkup(await TrackPage({ params: Promise.resolve({ trackToken: 'made-up-token' }) }))
}

beforeEach(() => {
  for (const k of Object.keys(answers)) delete answers[k]
  selects.length = 0
  columnExists.mockClear()
})

describe('request tracking page: what it says', () => {
  it('shows the request and its activity for a good link', async () => {
    answers.task_requests = { data: REQUEST }
    answers.request_activity = { data: ACTIVITY }
    const html = await open()
    expect(html).toContain('Eid Poster')
    expect(html).toContain('REQ-0012')
    expect(html).toContain('Request submitted')
  })

  it('says the link is not valid when no request has this token', async () => {
    answers.task_requests = { data: null }
    const html = await open()
    expect(html).toContain('Request not found')
    expect(html).toContain('This tracking link is invalid')
  })

  it('does not call a good link invalid when the database could not be read', async () => {
    answers.task_requests = { error: { code: '57014', message: 'canceling statement due to statement timeout' } }
    const html = await open()
    expect(html).toContain('Could not load this request')
    expect(html).toContain('open this link again in a minute')
    expect(html).not.toContain('invalid')
    expect(html).not.toContain('Request not found')
  })

  it('treats a dropped connection the same way', async () => {
    answers.task_requests = { error: { message: 'TypeError: fetch failed' } }
    const html = await open()
    expect(html).toContain('Could not load this request')
    expect(html).not.toContain('invalid')
  })

  it('still reads a database without the request tables as not found', async () => {
    answers.task_requests = { error: { code: 'PGRST205', message: "Could not find the table 'public.task_requests' in the schema cache" } }
    const html = await open()
    expect(html).toContain('Request not found')
    expect(html).not.toContain('Could not load this request')
  })

  it('never opens one of our own checklist items, even with its token', async () => {
    answers.task_requests = { data: { ...REQUEST, title: 'Set up the brand page', kind: 'checklist' } }
    const html = await open()
    expect(html).toContain('Request not found')
    expect(html).not.toContain('Set up the brand page')
  })
})

describe('request tracking page: telling a checklist item from a request', () => {
  const requestCols = () => selects.filter(s => s.startsWith('task_requests: '))

  it('asks for the kind on the row itself, with no separate probe', async () => {
    answers.task_requests = { data: REQUEST }
    await open()
    expect(requestCols()).toHaveLength(1)
    expect(requestCols()[0]).toMatch(/\bkind\b/)
    expect(columnExists).not.toHaveBeenCalled()
  })

  it('a probe that would have failed can no longer open a checklist item', async () => {
    // The old page asked the probe first; a timeout there answered "no such
    // column", `kind` was left out of the read, and the row looked like a request.
    columnExists.mockResolvedValue(false)
    answers.task_requests = { data: { ...REQUEST, title: 'Set up the brand page', kind: 'checklist' } }
    const html = await open()
    expect(html).toContain('Request not found')
    expect(html).not.toContain('Set up the brand page')
    columnExists.mockResolvedValue(true)
  })

  it('reads again without the column only when the database says it has none', async () => {
    const { kind: _kind, ...old } = REQUEST
    void _kind
    answers.task_requests = [
      { error: { code: '42703', message: 'column task_requests.kind does not exist' } },
      { data: old },
    ]
    answers.request_activity = { data: ACTIVITY }
    const html = await open()
    expect(html).toContain('Eid Poster')
    expect(requestCols()).toHaveLength(2)
    expect(requestCols()[1]).not.toMatch(/\bkind\b/)
  })

  it('does not read again for any other failure', async () => {
    answers.task_requests = [
      { error: { code: '57014', message: 'canceling statement due to statement timeout' } },
      { data: { ...REQUEST, title: 'Set up the brand page', kind: 'checklist' } },
    ]
    const html = await open()
    expect(requestCols()).toHaveLength(1)
    expect(html).toContain('Could not load this request')
    expect(html).not.toContain('Set up the brand page')
  })

  it('another missing column is still a schema gap, not a retry', async () => {
    answers.task_requests = [
      { error: { code: '42703', message: 'column task_requests.extra_links does not exist' } },
      { data: REQUEST },
    ]
    const html = await open()
    expect(requestCols()).toHaveLength(1)
    expect(html).toContain('Request not found')
  })
})

describe('request tracking page in light mode', () => {
  it('gives the status chip a dark shade for light mode and keeps the pale one for dark', async () => {
    answers.task_requests = { data: REQUEST }
    answers.request_activity = { data: ACTIVITY }
    const html = await open()
    expect(html).toContain('text-violet-700 dark:text-violet-300')
  })

  it('does not fade the dates, the headings or the footer', async () => {
    answers.task_requests = { data: REQUEST }
    answers.request_activity = { data: ACTIVITY }
    expect(await open()).not.toMatch(/text-muted-foreground\/\d/)
    // The empty state too ("No activity yet.").
    answers.request_activity = { data: [] }
    const empty = await open()
    expect(empty).toContain('No activity yet.')
    expect(empty).not.toMatch(/text-muted-foreground\/\d/)
  })
})
