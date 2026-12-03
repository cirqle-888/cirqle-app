/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'

const mocks = vi.hoisted(() => ({
  admin: null as any, guard: vi.fn(), outOfScope: vi.fn(async () => false), logActivity: vi.fn(async () => {}), revalidatePath: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => mocks.admin }))
vi.mock('@/lib/permissions/check', () => ({ requireAnyPermission: mocks.guard, loadCurrentUser: async () => ({ employeeId: 'emp-1' }) }))
vi.mock('@/lib/clients/setup-load', async original => ({ ...await original<typeof import('@/lib/clients/setup-load')>(), clientOutOfScope: mocks.outOfScope }))
vi.mock('@/lib/activity/log', () => ({ logActivity: mocks.logActivity }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))

/** Cloudflare R2, in memory. Off unless a test switches it on. */
const r2 = vi.hoisted(() => ({
  ready: false,
  objects: new Map<string, { bytes: Uint8Array; type: string }>(),
  refuse: null as null | ((key: string) => boolean),
  failUnpacking: null as null | string,
}))
vi.mock('@/lib/r2/config', () => ({ r2Ready: () => r2.ready }))
vi.mock('@/lib/r2/objects', () => ({
  r2Put: async (key: string, bytes: Uint8Array, type: string) => {
    if (r2.refuse?.(key)) return false
    r2.objects.set(key, { bytes, type }); return true
  },
  r2Delete: async (key: string) => { r2.objects.delete(key); return true },
  r2Get: async () => null,
  r2ObjectSize: async () => null,
}))
vi.mock('@/lib/design-previews/zip', async original => {
  const real = await original<typeof import('@/lib/design-previews/zip')>()
  return {
    ...real,
    inflateEntry: async (file: { name: string }, max: number) => {
      if (r2.failUnpacking && file.name.endsWith(r2.failUnpacking)) throw new Error(`"${r2.failUnpacking}" unpacks to more than the zip says it holds.`)
      return real.inflateEntry(file as never, max)
    },
  }
})

import {
  createDesignPreview, deleteDesignComment, discardEmptyPreview, finishDesignUpload, prepareDesignUpload, regenerateDesignLink, revokeDesignLink,
  setDesignCommentDone, setDesignPreviewExpiry,
} from './actions'
import { hashPreviewToken } from '@/lib/design-previews/token'
import { TOKEN_RE } from '@/lib/design-previews/rules'

const CLIENT = '99999999-9999-4999-8999-999999999999'
const OTHER_CLIENT = '88888888-8888-4888-8888-888888888888'
const PREVIEW = '11111111-1111-4111-8111-111111111111'
const COMMENT = '33333333-3333-4333-8333-333333333333'
const comment = (over: Record<string, unknown> = {}) => ({
  id: COMMENT, preview_id: PREVIEW, version: 1, number: 4, author_name: 'Anita', body: 'Bigger, please.', resolved_at: null, resolved_by: null, ...over,
})

/** In-memory tables and bucket, with the calls these actions make. */
function fakeAdmin(seed: { previews?: any[]; versions?: any[]; comments?: any[] } = {}) {
  const db: Record<string, any[]> = { design_previews: seed.previews ?? [], design_preview_versions: seed.versions ?? [], design_preview_comments: seed.comments ?? [] }
  const files = new Map<string, Uint8Array>()
  const types = new Map<string, string>()
  let ids = 0
  const from = (table: string) => {
    const filters: ((r: any) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select'
    let payload: any = null
    let desc: string | null = null
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q },
      lt: (c: string, v: any) => { filters.push(r => r[c] < v); return q },
      order: (c: string) => { desc = c; return q },
      limit: () => q,
      insert: (row: any) => { op = 'insert'; payload = row; return q },
      update: (row: any) => { op = 'update'; payload = row; return q },
      delete: () => { op = 'delete'; return q },
      run: () => {
        const hit = () => db[table].filter(r => filters.every(f => f(r)))
        if (op === 'insert') {
          if (table === 'design_preview_versions' && db[table].some(r => r.preview_id === payload.preview_id && r.version === payload.version)) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } }
          }
          const defaults = table === 'design_previews' ? { current_version: 0, revoked_at: null } : { file_count: 0, total_bytes: 0 }
          const row = { id: `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`, ...defaults, ...payload }
          db[table].push(row); return { data: [row], error: null }
        }
        if (op === 'update') { const rows = hit(); rows.forEach(r => Object.assign(r, payload)); return { data: rows, error: null } }
        if (op === 'delete') { const rows = hit(); db[table] = db[table].filter(r => !rows.includes(r)); return { data: rows, error: null } }
        const rows = hit()
        if (desc) rows.sort((a, b) => b[desc!] - a[desc!])
        return { data: rows, error: null }
      },
      single: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: r.error } },
      maybeSingle: async () => { const r = q.run(); return { data: r.data?.[0] ?? null, error: r.error } },
      then: (res: any, rej: any) => Promise.resolve(q.run()).then(res, rej),
    }
    return q
  }
  const bucket = {
    createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://storage.test/${path}`, token: 'upload-token', path }, error: null }),
    upload: async (path: string, bytes: Uint8Array, opts: { contentType: string }) => { files.set(path, bytes); types.set(path, opts.contentType); return { data: { path }, error: null } },
    download: async (path: string) => files.has(path) ? { data: new Blob([files.get(path)! as BlobPart]), error: null } : { data: null, error: { message: 'Object not found' } },
    remove: async (paths: string[]) => { paths.forEach(p => files.delete(p)); return { data: [], error: null } },
    list: async (prefix: string) => {
      const seen = new Map<string, any>()
      for (const [key, bytes] of files) {
        if (!key.startsWith(`${prefix}/`)) continue
        const rest = key.slice(prefix.length + 1)
        const name = rest.split('/')[0]
        seen.set(name, rest.includes('/') ? { name, id: null } : { name, id: `obj-${key}`, metadata: { size: bytes.byteLength } })
      }
      return { data: [...seen.values()], error: null }
    },
  }
  return { admin: { from, storage: { from: () => bucket, createBucket: async () => ({}) } }, db, files, types }
}

const preview = (over: Record<string, unknown> = {}) => ({
  id: PREVIEW, client_id: CLIENT, title: 'Website redesign', kind: 'website', status: 'draft', current_version: 0,
  revoked_at: null, expires_at: null, token_hash: 'old-hash', ...over,
})

async function zipOf(build: (zip: JSZip) => void): Promise<Uint8Array> {
  const zip = new JSZip(); build(zip)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
/** Put a zip where a browser upload would have left it, and return its path. */
function place(fake: ReturnType<typeof fakeAdmin>, bytes: Uint8Array, previewId = PREVIEW) {
  const path = `_uploads/${previewId}/22222222-2222-4222-8222-222222222222.zip`
  fake.files.set(path, bytes)
  return path
}
const FIXTURE = (zip: JSZip) => {
  zip.file('seastar/index.html', '<!doctype html><html><head></head><body><a href="#menu">Menu</a></body></html>')
  zip.file('seastar/runtime.js', 'console.log(1)')
  zip.file('seastar/morphdom.min.js', 'export default 1')
  zip.file('seastar/assets/hero.jpg', new Uint8Array([255, 216, 255, 224]))
  zip.file('__MACOSX/seastar/._index.html', 'junk')
}

let fake: ReturnType<typeof fakeAdmin>
beforeEach(() => {
  vi.clearAllMocks()
  r2.ready = false; r2.objects.clear(); r2.refuse = null; r2.failUnpacking = null
  mocks.guard.mockResolvedValue({ ok: true, employeeId: 'emp-1' })
  mocks.outOfScope.mockResolvedValue(false)
  fake = fakeAdmin({ previews: [preview()], comments: [comment()] })
  mocks.admin = fake.admin
})

describe('who may use these actions', () => {
  const calls: [string, () => Promise<{ ok: boolean }>][] = [
    ['createDesignPreview', () => createDesignPreview(CLIENT, { title: 'T', kind: 'website' })],
    ['prepareDesignUpload', () => prepareDesignUpload(CLIENT, PREVIEW, { name: 'a.zip', size: 10 })],
    ['finishDesignUpload', () => finishDesignUpload(CLIENT, PREVIEW, `_uploads/${PREVIEW}/22222222-2222-4222-8222-222222222222.zip`)],
    ['regenerateDesignLink', () => regenerateDesignLink(CLIENT, PREVIEW)],
    ['revokeDesignLink', () => revokeDesignLink(CLIENT, PREVIEW)],
    ['setDesignPreviewExpiry', () => setDesignPreviewExpiry(CLIENT, PREVIEW, null)],
    ['discardEmptyPreview', () => discardEmptyPreview(CLIENT, PREVIEW)],
    ['setDesignCommentDone', () => setDesignCommentDone(CLIENT, PREVIEW, COMMENT, true)],
    ['deleteDesignComment', () => deleteDesignComment(CLIENT, PREVIEW, COMMENT)],
  ]

  it.each(calls)('%s is refused without the permission, and changes nothing', async (_name, call) => {
    mocks.guard.mockResolvedValue({ ok: false, error: 'Not allowed.' })
    const before = JSON.stringify(fake.db)
    expect(await call()).toEqual({ ok: false, error: 'Not allowed.' })
    expect(JSON.stringify(fake.db)).toBe(before)
    expect(fake.files.size).toBe(0)
  })

  it.each(calls)('%s is refused for a client outside the caller\'s departments', async (_name, call) => {
    mocks.outOfScope.mockResolvedValue(true)
    expect(await call()).toEqual({ ok: false, error: 'Client not found.' })
  })

  it('asks for the client-editing permission', async () => {
    await revokeDesignLink(CLIENT, PREVIEW)
    expect(mocks.guard).toHaveBeenCalledWith(['clients.edit', 'settings.access'])
  })

  it('cannot reach a preview through another client', async () => {
    for (const call of [
      () => prepareDesignUpload(OTHER_CLIENT, PREVIEW, { name: 'a.zip', size: 10 }),
      () => regenerateDesignLink(OTHER_CLIENT, PREVIEW),
      () => revokeDesignLink(OTHER_CLIENT, PREVIEW),
      () => setDesignPreviewExpiry(OTHER_CLIENT, PREVIEW, '2099-01-01'),
      () => discardEmptyPreview(OTHER_CLIENT, PREVIEW),
      () => setDesignCommentDone(OTHER_CLIENT, PREVIEW, COMMENT, true),
      () => deleteDesignComment(OTHER_CLIENT, PREVIEW, COMMENT),
    ]) expect(await call()).toMatchObject({ ok: false, error: expect.stringMatching(/not found/) })
    expect(fake.db.design_previews[0]).toMatchObject({ token_hash: 'old-hash', revoked_at: null, expires_at: null })
    expect(fake.db.design_preview_comments).toEqual([comment()])
  })
})

describe('createDesignPreview', () => {
  it('stores only the hash of the link, and returns the token once', async () => {
    fake.db.design_previews.length = 0
    const res = await createDesignPreview(CLIENT, { title: '  Website   homepage ', kind: 'app' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // Named after the design, then twenty characters nobody can guess.
    expect(res.data.token).toMatch(/^website-homepage-[23456789bcdfghjkmnpqrstvwxyz]{20}$/)
    expect(TOKEN_RE.test(res.data.token)).toBe(true)
    const row = fake.db.design_previews[0]
    expect(row).toMatchObject({ client_id: CLIENT, title: 'Website homepage', kind: 'app', default_device: 'mobile', status: 'draft', created_by: 'emp-1' })
    expect(row.token_hash).toBe(hashPreviewToken(res.data.token))
    expect(JSON.stringify(row)).not.toContain(res.data.token)
  })

  it('needs a title, a known kind and an expiry that is still ahead', async () => {
    expect(await createDesignPreview(CLIENT, { title: '  ', kind: 'website' })).toMatchObject({ ok: false })
    expect(await createDesignPreview(CLIENT, { title: 'T', kind: 'pdf' })).toMatchObject({ ok: false })
    expect(await createDesignPreview(CLIENT, { title: 'T', kind: 'website', expiresOn: '2020-01-01' })).toEqual({ ok: false, error: 'The expiry date has already passed.' })
    expect(await createDesignPreview(CLIENT, { title: 'T', kind: 'website', expiresOn: 'tomorrow' })).toEqual({ ok: false, error: 'That expiry date is not a date.' })
    const ok = await createDesignPreview(CLIENT, { title: 'T', kind: 'website', expiresOn: '2099-12-31' })
    expect(ok.ok).toBe(true)
    expect(fake.db.design_previews.at(-1).expires_at).toBe('2099-12-31T18:29:59.999Z')
  })
})

describe('prepareDesignUpload', () => {
  it('hands out an address only inside this preview\'s upload folder', async () => {
    const res = await prepareDesignUpload(CLIENT, PREVIEW, { name: 'seastar.zip', size: 2_000_000 })
    expect(res.ok && res.data.path).toMatch(new RegExp(`^_uploads/${PREVIEW}/[0-9a-f-]{36}\\.zip$`))
  })

  it('refuses a file that is not a zip, or is over 30 MB', async () => {
    expect(await prepareDesignUpload(CLIENT, PREVIEW, { name: 'site.rar', size: 10 })).toEqual({ ok: false, error: 'Choose a .zip file.' })
    expect(await prepareDesignUpload(CLIENT, PREVIEW, { name: 'site.zip', size: 31 * 1024 * 1024 })).toMatchObject({ ok: false, error: expect.stringMatching(/limit is 30\.0 MB/) })
  })
})

describe('finishDesignUpload', () => {
  it('unpacks the fixture under <preview>/v1/, strips the folder, drops the junk and goes live', async () => {
    const path = place(fake, await zipOf(FIXTURE))
    const res = await finishDesignUpload(CLIENT, PREVIEW, path)
    expect(res).toMatchObject({ ok: true, data: { version: 1, fileCount: 4 } })
    expect([...fake.files.keys()].sort()).toEqual([
      `${PREVIEW}/v1/assets/hero.jpg`, `${PREVIEW}/v1/index.html`, `${PREVIEW}/v1/morphdom.min.js`, `${PREVIEW}/v1/runtime.js`,
    ])
    expect(fake.types.get(`${PREVIEW}/v1/index.html`)).toBe('text/html; charset=utf-8')
    expect(fake.types.get(`${PREVIEW}/v1/assets/hero.jpg`)).toBe('image/jpeg')
    expect(fake.db.design_preview_versions).toEqual([expect.objectContaining({
      preview_id: PREVIEW, version: 1, storage_prefix: `${PREVIEW}/v1`, file_count: 4, uploaded_by: 'emp-1',
    })])
    expect(fake.db.design_previews[0]).toMatchObject({ current_version: 1, status: 'shared' })
    // The uploaded zip itself is not kept.
    expect(fake.files.has(path)).toBe(false)
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/clients/${CLIENT}`)
  })

  it('makes the next version on the same preview and asks the client again', async () => {
    fake = fakeAdmin({ previews: [preview({ current_version: 2, status: 'approved' })], versions: [{ preview_id: PREVIEW, version: 1 }, { preview_id: PREVIEW, version: 2 }] })
    mocks.admin = fake.admin
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(res).toMatchObject({ ok: true, data: { version: 3 } })
    expect(fake.files.has(`${PREVIEW}/v3/index.html`)).toBe(true)
    expect(fake.db.design_previews[0]).toMatchObject({ current_version: 3, status: 'shared', token_hash: 'old-hash' })
  })

  it('keeps a revoked preview off, as a draft', async () => {
    fake = fakeAdmin({ previews: [preview({ revoked_at: '2026-12-01T00:00:00Z' })] })
    mocks.admin = fake.admin
    await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(fake.db.design_previews[0]).toMatchObject({ current_version: 1, status: 'draft', revoked_at: '2026-12-01T00:00:00Z' })
  })

  it.each([
    ['no index.html', (zip: JSZip) => { zip.file('home.html', 'x'); zip.file('a.css', 'x') }, /No index\.html/],
    ['a file type that is not allowed', (zip: JSZip) => { zip.file('index.html', 'x'); zip.file('shell.php', '<?php') }, /Not allowed in a preview: "shell\.php"/],
    ['a path that leaves the zip', (zip: JSZip) => { zip.file('index.html', 'x'); zip.file('../../evil.html', 'x', { createFolders: false }) }, /points outside the zip/],
    ['too many files', (zip: JSZip) => { zip.file('index.html', 'x'); for (let i = 0; i < 400; i++) zip.file(`a/${i}.txt`, 'x') }, /401 files/],
  ])('refuses a zip with %s, stores nothing and leaves the preview as it was', async (_label, build, message) => {
    const path = place(fake, await zipOf(build))
    const res = await finishDesignUpload(CLIENT, PREVIEW, path)
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(message) })
    expect(fake.files.size).toBe(0)
    expect(fake.db.design_preview_versions).toHaveLength(0)
    expect(fake.db.design_previews[0]).toMatchObject({ current_version: 0, status: 'draft' })
  })

  it('refuses a file that is not a zip at all', async () => {
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, new TextEncoder().encode('<html>hello</html>')))
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/not a zip/) })
    expect(fake.files.size).toBe(0)
  })

  it('checks the size storage holds, not the size the browser claimed', async () => {
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, new Uint8Array(30 * 1024 * 1024 + 1)))
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/limit is 30\.0 MB/) })
    expect(fake.files.size).toBe(0)
  })

  it.each([
    `_uploads/${OTHER_CLIENT}/22222222-2222-4222-8222-222222222222.zip`,
    `${PREVIEW}/v1/index.html`,
    `_uploads/${PREVIEW}/../../${PREVIEW}/v1/index.html`,
    '../../etc/passwd',
  ])('refuses an upload path that is not this preview\'s (%s)', async path => {
    expect(await finishDesignUpload(CLIENT, PREVIEW, path)).toEqual({ ok: false, error: 'That upload does not belong to this preview.' })
  })

  it('says so when the zip never arrived', async () => {
    expect(await finishDesignUpload(CLIENT, PREVIEW, `_uploads/${PREVIEW}/22222222-2222-4222-8222-222222222222.zip`))
      .toEqual({ ok: false, error: 'The zip did not arrive. Try the upload again.' })
  })

  it('clears files left in the version folder by an attempt that failed half way', async () => {
    fake.files.set(`${PREVIEW}/v1/leftover.html`, new Uint8Array([1]))
    fake.files.set(`${PREVIEW}/v1/old/deep/secret.js`, new Uint8Array([1]))
    await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(fake.files.has(`${PREVIEW}/v1/leftover.html`)).toBe(false)
    expect(fake.files.has(`${PREVIEW}/v1/old/deep/secret.js`)).toBe(false)
    expect(fake.files.has(`${PREVIEW}/v1/index.html`)).toBe(true)
  })

  it('removes what it stored when a file cannot be stored, and does not go live', async () => {
    const bucket = fake.admin.storage.from()
    const upload = bucket.upload
    bucket.upload = async (path: string, bytes: Uint8Array, opts: any) =>
      path.endsWith('runtime.js') ? { data: null, error: { message: 'disk full' } } : upload(path, bytes, opts)
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/"runtime\.js" could not be stored \(disk full\)/) })
    expect(fake.files.size).toBe(0)
    expect(fake.db.design_preview_versions).toHaveLength(0)
    expect(fake.db.design_previews[0].current_version).toBe(0)
  })
})

describe('finishDesignUpload, once R2 is set up', () => {
  const R2_FOLDER = new RegExp(`^design-previews/${PREVIEW}/v1-[a-f0-9]{16}$`)
  const folderOf = (key: string) => key.split('/').slice(0, 3).join('/')
  beforeEach(() => { r2.ready = true })

  it('keeps the unpacked files in R2, in a folder of the version\'s own, and says so on its row', async () => {
    const path = place(fake, await zipOf(FIXTURE))
    const res = await finishDesignUpload(CLIENT, PREVIEW, path)
    expect(res).toMatchObject({ ok: true, data: { version: 1, fileCount: 4 } })

    const keys = [...r2.objects.keys()].sort()
    const folder = folderOf(keys[0])
    expect(folder).toMatch(R2_FOLDER)
    expect(keys).toEqual([`${folder}/assets/hero.jpg`, `${folder}/index.html`, `${folder}/morphdom.min.js`, `${folder}/runtime.js`])
    expect(r2.objects.get(`${folder}/index.html`)!.type).toBe('text/html; charset=utf-8')
    expect(r2.objects.get(`${folder}/assets/hero.jpg`)!.type).toBe('image/jpeg')
    expect([...r2.objects.get(`${folder}/assets/hero.jpg`)!.bytes]).toEqual([255, 216, 255, 224])

    // Nothing is left in Supabase storage: not the files, and not the zip.
    expect(fake.files.size).toBe(0)
    expect(fake.db.design_preview_versions).toEqual([expect.objectContaining({
      preview_id: PREVIEW, version: 1, storage_prefix: `r2:${folder}`, file_count: 4, uploaded_by: 'emp-1',
    })])
    expect(fake.db.design_previews[0]).toMatchObject({ current_version: 1, status: 'shared' })
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      action: 'design_preview_version_uploaded', detail: expect.objectContaining({ store: 'r2' }),
    }))
  })

  it('still takes the zip through Supabase storage, so the browser needs nothing from R2', async () => {
    const res = await prepareDesignUpload(CLIENT, PREVIEW, { name: 'site.zip', size: 1000 })
    expect(res).toMatchObject({ ok: true, data: { token: 'upload-token', path: expect.stringMatching(new RegExp(`^_uploads/${PREVIEW}/[0-9a-f-]{36}\\.zip$`)) } })
  })

  it('never puts two attempts in the same R2 folder', async () => {
    await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    const first = folderOf([...r2.objects.keys()][0])
    // The same version number again, as after an attempt that was abandoned.
    fake.db.design_preview_versions.length = 0
    fake.db.design_previews[0].current_version = 0
    await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(zip => zip.file('index.html', 'second'))))
    const second = fake.db.design_preview_versions[0].storage_prefix.slice('r2:'.length)
    expect(second).toMatch(R2_FOLDER)
    expect(second).not.toBe(first)
    // What the first attempt left is not in the folder the link now shows.
    expect([...r2.objects.keys()].filter(k => k.startsWith(`${second}/`))).toEqual([`${second}/index.html`])
  })

  it('falls back to Supabase storage when R2 will not take a file, and records where the files really are', async () => {
    r2.refuse = key => key.endsWith('runtime.js')
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(res).toMatchObject({ ok: true, data: { version: 1, fileCount: 4 } })
    // What reached R2 before the refusal is removed again.
    expect(r2.objects.size).toBe(0)
    expect([...fake.files.keys()].sort()).toEqual([
      `${PREVIEW}/v1/assets/hero.jpg`, `${PREVIEW}/v1/index.html`, `${PREVIEW}/v1/morphdom.min.js`, `${PREVIEW}/v1/runtime.js`,
    ])
    expect(fake.db.design_preview_versions).toEqual([expect.objectContaining({ version: 1, storage_prefix: `${PREVIEW}/v1`, file_count: 4 })])
    expect(fake.db.design_previews[0]).toMatchObject({ current_version: 1, status: 'shared' })
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({ store: 'supabase' }) }))
  })

  it('does not try a second store when the zip itself is at fault', async () => {
    r2.failUnpacking = 'runtime.js'
    const upload = vi.spyOn(fake.admin.storage.from(), 'upload')
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/"runtime\.js" unpacks to more than the zip says/) })
    expect(upload).not.toHaveBeenCalled()
    expect(r2.objects.size).toBe(0)
    expect(fake.files.size).toBe(0)
    expect(fake.db.design_preview_versions).toHaveLength(0)
    expect(fake.db.design_previews[0].current_version).toBe(0)
  })

  it('leaves nothing anywhere, and does not go live, when neither store will take the files', async () => {
    r2.refuse = () => true
    const bucket = fake.admin.storage.from()
    bucket.upload = async () => ({ data: null, error: { message: 'disk full' } })
    const res = await finishDesignUpload(CLIENT, PREVIEW, place(fake, await zipOf(FIXTURE)))
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/could not be stored \(disk full\)/) })
    expect(r2.objects.size).toBe(0)
    expect(fake.files.size).toBe(0)
    expect(fake.db.design_preview_versions).toHaveLength(0)
    expect(fake.db.design_previews[0].current_version).toBe(0)
  })
})

describe('the link', () => {
  it('regenerate replaces the hash, returns the new token once, and switches a revoked preview back on', async () => {
    fake = fakeAdmin({ previews: [preview({ current_version: 2, status: 'draft', revoked_at: '2026-12-01T00:00:00Z' })] })
    mocks.admin = fake.admin
    const res = await regenerateDesignLink(CLIENT, PREVIEW)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const row = fake.db.design_previews[0]
    expect(row.token_hash).toBe(hashPreviewToken(res.data.token))
    expect(row.token_hash).not.toBe('old-hash')
    expect(row).toMatchObject({ revoked_at: null, status: 'shared' })
  })

  it('regenerate keeps a decision the client already made', async () => {
    fake = fakeAdmin({ previews: [preview({ current_version: 2, status: 'approved' })] })
    mocks.admin = fake.admin
    await regenerateDesignLink(CLIENT, PREVIEW)
    expect(fake.db.design_previews[0].status).toBe('approved')
  })

  it('revoke switches the link off and stops waiting for the client', async () => {
    fake = fakeAdmin({ previews: [preview({ current_version: 1, status: 'shared' })] })
    mocks.admin = fake.admin
    expect(await revokeDesignLink(CLIENT, PREVIEW)).toEqual({ ok: true, data: undefined })
    expect(fake.db.design_previews[0].revoked_at).toMatch(/^\d{4}-/)
    expect(fake.db.design_previews[0].status).toBe('draft')
  })

  it('sets and clears the expiry', async () => {
    expect(await setDesignPreviewExpiry(CLIENT, PREVIEW, '2099-06-30')).toEqual({ ok: true, data: undefined })
    expect(fake.db.design_previews[0].expires_at).toBe('2099-06-30T18:29:59.999Z')
    expect(await setDesignPreviewExpiry(CLIENT, PREVIEW, '2020-01-01')).toEqual({ ok: false, error: 'The expiry date has already passed.' })
    await setDesignPreviewExpiry(CLIENT, PREVIEW, null)
    expect(fake.db.design_previews[0].expires_at).toBeNull()
  })
})

describe('discardEmptyPreview', () => {
  it('removes a preview that never got a version', async () => {
    expect(await discardEmptyPreview(CLIENT, PREVIEW)).toEqual({ ok: true, data: undefined })
    expect(fake.db.design_previews).toHaveLength(0)
  })

  it('will not remove one a client may have seen', async () => {
    fake = fakeAdmin({ previews: [preview({ current_version: 1 })] })
    mocks.admin = fake.admin
    expect((await discardEmptyPreview(CLIENT, PREVIEW)).ok).toBe(false)
    expect(fake.db.design_previews).toHaveLength(1)
  })
})

describe('comments a client left', () => {
  it('marks one done, with who did it, and reopens it', async () => {
    expect(await setDesignCommentDone(CLIENT, PREVIEW, COMMENT, true)).toEqual({ ok: true, data: undefined })
    expect(fake.db.design_preview_comments[0]).toMatchObject({ resolved_by: 'emp-1', resolved_at: expect.stringMatching(/^\d{4}-/) })
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/clients/${CLIENT}`)
    expect(await setDesignCommentDone(CLIENT, PREVIEW, COMMENT, false)).toEqual({ ok: true, data: undefined })
    expect(fake.db.design_preview_comments[0]).toMatchObject({ resolved_by: null, resolved_at: null })
  })

  it('deletes one and records it, without the words of the comment', async () => {
    expect(await deleteDesignComment(CLIENT, PREVIEW, COMMENT)).toEqual({ ok: true, data: undefined })
    expect(fake.db.design_preview_comments).toHaveLength(0)
    expect(mocks.logActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clientId: CLIENT, action: 'design_preview_comment_deleted' }))
    expect(JSON.stringify(mocks.logActivity.mock.calls)).not.toMatch(/Bigger, please/)
  })

  it('cannot reach a comment of another design by its id', async () => {
    fake.db.design_preview_comments[0].preview_id = '44444444-4444-4444-8444-444444444444'
    expect(await setDesignCommentDone(CLIENT, PREVIEW, COMMENT, true)).toMatchObject({ ok: false })
    expect(await deleteDesignComment(CLIENT, PREVIEW, COMMENT)).toMatchObject({ ok: false })
    expect(fake.db.design_preview_comments).toHaveLength(1)
    expect(fake.db.design_preview_comments[0].resolved_at).toBeNull()
  })

  it('refuses an id that is not one', async () => {
    for (const id of ['', 'x', "1' or '1'='1"]) {
      expect(await setDesignCommentDone(CLIENT, PREVIEW, id, true)).toMatchObject({ ok: false })
      expect(await deleteDesignComment(CLIENT, PREVIEW, id)).toMatchObject({ ok: false })
    }
    expect(fake.db.design_preview_comments).toEqual([comment()])
  })
})
