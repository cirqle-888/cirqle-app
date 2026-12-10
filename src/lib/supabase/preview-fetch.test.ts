/**
 * "View as" is read-only for writes made straight from the browser.
 *
 * The app's own browser client (client.ts) runs here, with the real
 * supabase-js libraries. Only the network is faked, and the fake notes every
 * request that gets through.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import path from 'path'

const PREVIEW_REFUSAL = 'Preview is read-only. Exit preview to make changes.'

const sent: string[] = []
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  sent.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
  return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
})
const refusals = vi.fn()
const page = Object.assign(new EventTarget(), { document: { cookie: '' }, location: { href: 'https://app.example.test/' } })
page.addEventListener('cirqle:preview-write-refused', refusals)
vi.stubGlobal('window', page)
vi.stubGlobal('document', page.document)
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key')

import { createClient } from './client'
import { setBrowserPreview } from './preview-fetch'

const supabase = createClient()
const files = () => supabase.storage.from('chat-attachments')
const upload = () => new Blob(['x'], { type: 'text/plain' })

type Answer = PromiseLike<{ error: { message: string } | null }>
const WRITES: [string, () => Answer][] = [
  ['insert', () => supabase.from('tasks').insert({ title: 'x' })],
  ['upsert', () => supabase.from('tasks').upsert({ id: '1' })],
  ['update', () => supabase.from('tasks').update({ title: 'y' }).eq('id', '1')],
  ['delete', () => supabase.from('tasks').delete().eq('id', '1')],
  ['database function', () => supabase.rpc('do_something')],
  ['file upload', () => files().upload('a/b.txt', upload())],
  ['upload to a signed link', () => files().uploadToSignedUrl('a/b.txt', 'token', upload())],
  ['signed upload link', () => files().createSignedUploadUrl('a/b.txt')],
  ['file replace', () => files().update('a/b.txt', upload())],
  ['file move', () => files().move('a/b.txt', 'a/c.txt')],
  ['file removal', () => files().remove(['a/b.txt'])],
]

beforeEach(() => {
  sent.length = 0
  refusals.mockClear()
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('in a preview', () => {
  beforeEach(() => setBrowserPreview(true))

  it.each(WRITES)('%s is refused before it leaves the page', async (_name, write) => {
    const { error } = await write()
    expect(error?.message).toBe(PREVIEW_REFUSAL)
    expect(sent).toEqual([])
    expect(refusals).toHaveBeenCalledTimes(1)
  })

  it('reading rows and files, and signing in, still work', async () => {
    await supabase.from('tasks').select('id')
    await supabase.from('tasks').select('id', { count: 'exact', head: true })
    await files().createSignedUrl('a/b.txt', 60)
    await files().createSignedUrls(['a/b.txt'], 60)
    await files().list('a')
    await files().download('a/b.txt')
    await supabase.auth.signInWithPassword({ email: 'someone@example.test', password: 'not-a-real-password' })
    expect(sent).toEqual([
      'GET /rest/v1/tasks',
      'HEAD /rest/v1/tasks',
      'POST /storage/v1/object/sign/chat-attachments/a/b.txt',
      'POST /storage/v1/object/sign/chat-attachments',
      'POST /storage/v1/object/list/chat-attachments',
      'GET /storage/v1/object/chat-attachments/a/b.txt',
      'POST /auth/v1/token',
    ])
    expect(refusals).not.toHaveBeenCalled()
  })
})

describe('outside a preview', () => {
  beforeEach(() => setBrowserPreview(false))

  it.each(WRITES)('%s goes through', async (_name, write) => {
    await write()
    expect(sent).toHaveLength(1)
    expect(refusals).not.toHaveBeenCalled()
  })
})

describe('no browser write goes round the check', () => {
  const source = (dir: string) => readdirSync(path.join(process.cwd(), dir), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file) && !/\.test\./.test(file))
    .map(file => `${dir}/${file.split(path.sep).join('/')}`)
  const text = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8')

  it('every browser database client is made in client.ts, with the check', () => {
    const makers = source('src').filter(file => [...text(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@supabase\/ssr['"]/g)]
      .some(m => /\bcreateBrowserClient\b/.test(m[1])))
    expect(makers).toEqual(['src/lib/supabase/client.ts'])
    // A browser screen making its own supabase-js client would go round it too.
    expect(source('src').filter(file => /^\s*['"]use client['"]/.test(text(file))
      && /import\s+(?!type\b)[^'"]*from\s*['"]@supabase\/supabase-js['"]/.test(text(file)))).toEqual([])
    const client = text('src/lib/supabase/client.ts')
    const made = client.match(/createBrowserClient(<[^>]*>)?\([^)]*\)/g) ?? []
    expect(made.length).toBeGreaterThan(0)
    expect(made.filter(call => !/\boptions\b/.test(call))).toEqual([])
    // reportingFetch only adds a step AFTER the guarded request has answered
    // (see reference-report.ts); every request still goes through the check.
    expect(client).toContain('fetch: reportingFetch(previewGuardedFetch)')
  })

  it('the signed-in screens pass the preview on to it', () => {
    expect(text('src/contexts/permission-context.tsx')).toContain('setBrowserPreview(!!user.isViewAs)')
  })
})
