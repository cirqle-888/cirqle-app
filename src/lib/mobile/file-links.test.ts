import { describe, expect, it } from 'vitest'
import { extOf, fileKind, fileLinkFor, setFileViewer, viewFile } from './file-links'

const origin = 'https://app.cirqle.work'
const stored = 'https://abc.supabase.co/storage/v1/object/sign/chat/room/9f2c-brief.pdf?token=t'

describe('extOf', () => {
  it('reads the extension, ignoring the query', () => {
    expect(extOf('a/b/Poster.Final.PNG?x=1')).toBe('png')
    expect(extOf('no-extension')).toBe('')
  })
})

describe('fileKind', () => {
  it('trusts the declared type first', () => {
    expect(fileKind('scan', 'image/jpeg')).toBe('image')
    expect(fileKind('clip.bin', 'video/mp4')).toBe('video')
    expect(fileKind('x', 'application/pdf')).toBe('pdf')
  })
  it('falls back to the name', () => {
    expect(fileKind('voice.m4a')).toBe('audio')
    expect(fileKind('notes.txt')).toBe('text')
    expect(fileKind('budget.xlsx')).toBe('other')
  })
  it('does not try to draw pictures a WebView cannot', () => {
    expect(fileKind('IMG_1.heic', 'image/heic')).toBe('other')
  })
  it('never treats a web page as text to show', () => {
    expect(fileKind('page.html', 'text/html')).toBe('other')
  })
})

describe('fileLinkFor', () => {
  it('takes a stored file, named from its path', () => {
    expect(fileLinkFor(stored, { origin })).toMatchObject({ kind: 'pdf', name: '9f2c-brief.pdf' })
  })
  it('prefers the name and type the page gave', () => {
    expect(fileLinkFor(stored, { origin, name: 'Brief.pdf', mime: 'application/pdf' })).toMatchObject({ name: 'Brief.pdf', kind: 'pdf' })
  })
  it('takes a stored file with no extension', () => {
    const link = fileLinkFor('https://abc.supabase.co/storage/v1/object/public/assets/logo', { origin })
    expect(link).toMatchObject({ kind: 'other', name: 'logo' })
  })
  it('reads the name from a download link', () => {
    expect(fileLinkFor(`${stored}&download=Client%20Brief.pdf`, { origin })?.name).toBe('Client Brief.pdf')
  })
  it('takes a file by its extension on any host', () => {
    expect(fileLinkFor('https://cdn.example.com/a/photo.jpg', { origin })?.kind).toBe('image')
  })
  it('leaves pages alone', () => {
    expect(fileLinkFor('https://example.com/pricing', { origin })).toBeNull()
    expect(fileLinkFor('/dashboard/tasks', { origin })).toBeNull()
    expect(fileLinkFor('https://example.com/index.html', { origin })).toBeNull()
  })
  it('leaves the app installer to the phone', () => {
    expect(fileLinkFor('/mobile/cirqle-0.13.0.apk', { origin })).toBeNull()
  })
  it('refuses anything that is not a web address', () => {
    expect(fileLinkFor('javascript:alert(1)', { origin })).toBeNull()
    expect(fileLinkFor('blob:https://app.cirqle.work/1', { origin })).toBeNull()
    expect(fileLinkFor('', { origin })).toBeNull()
  })
})

describe('viewFile', () => {
  it('reports false with no viewer mounted, so the caller keeps its old behaviour', () => {
    expect(viewFile({ url: stored, name: 'a.pdf', kind: 'pdf', mime: null })).toBe(false)
  })
  it('hands the file to the mounted viewer, until it is removed', () => {
    const seen: string[] = []
    const remove = setFileViewer(f => { seen.push(f.name) })
    expect(viewFile({ url: stored, name: 'a.pdf', kind: 'pdf', mime: null })).toBe(true)
    remove()
    expect(viewFile({ url: stored, name: 'b.pdf', kind: 'pdf', mime: null })).toBe(false)
    expect(seen).toEqual(['a.pdf'])
  })
})
