import { describe, expect, it } from 'vitest'
import {
  R2_MAX_BYTES, SUPABASE_MAX_BYTES, chooseStore, isR2Path, markR2, r2Key,
} from './attachment-store'

const MB = 1024 * 1024

describe('chooseStore', () => {
  it('keeps small files where they have always been', () => {
    expect(chooseStore(1, true)).toEqual({ ok: true, store: 'supabase' })
    expect(chooseStore(SUPABASE_MAX_BYTES, true)).toEqual({ ok: true, store: 'supabase' })
    expect(chooseStore(SUPABASE_MAX_BYTES, false)).toEqual({ ok: true, store: 'supabase' })
  })

  it('sends a heavy file to R2 once R2 is set up', () => {
    expect(chooseStore(SUPABASE_MAX_BYTES + 1, true)).toEqual({ ok: true, store: 'r2' })
    expect(chooseStore(120 * MB, true)).toEqual({ ok: true, store: 'r2' })
    expect(chooseStore(R2_MAX_BYTES, true)).toEqual({ ok: true, store: 'r2' })
  })

  it('keeps the old 10 MB answer while R2 is not set up', () => {
    expect(chooseStore(SUPABASE_MAX_BYTES + 1, false)).toEqual({ ok: false, error: 'File is larger than 10 MB.' })
  })

  it('refuses what is too big even for R2', () => {
    expect(chooseStore(R2_MAX_BYTES + 1, true)).toEqual({ ok: false, error: 'File is larger than 200 MB.' })
  })

  it('refuses an empty or unreadable file', () => {
    expect(chooseStore(0, true).ok).toBe(false)
    expect(chooseStore(-1, true).ok).toBe(false)
    expect(chooseStore(Number.NaN, true).ok).toBe(false)
  })
})

describe('the R2 mark', () => {
  it('marks and unmarks an address', () => {
    const key = 'conv-id/file-id/report.pdf'
    expect(markR2(key)).toBe('r2:conv-id/file-id/report.pdf')
    expect(isR2Path(markR2(key))).toBe(true)
    expect(r2Key(markR2(key))).toBe(key)
  })

  it('leaves a Supabase address alone', () => {
    expect(isR2Path('conv-id/file-id/report.pdf')).toBe(false)
    expect(r2Key('conv-id/file-id/report.pdf')).toBe('conv-id/file-id/report.pdf')
  })

  it('keeps the conversation id at the front, so the ownership check still works', () => {
    expect(r2Key(markR2('abc/def/x.zip')).startsWith('abc/')).toBe(true)
  })
})
