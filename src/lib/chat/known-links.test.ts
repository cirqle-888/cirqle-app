import { describe, it, expect } from 'vitest'
import { knownSite, previewFromOembed } from './known-links'

describe('knownSite', () => {
  it('names Figma files and offers oEmbed', () => {
    const k = knownSite('https://www.figma.com/design/abc123/Landing-page?node-id=1-2')
    expect(k?.site).toBe('Figma')
    expect(k?.fallbackTitle).toBe('Figma design')
    expect(k?.oembed).toContain('figma.com/api/oembed?url=')
  })
  it('tells a FigJam board from a design', () => {
    expect(knownSite('https://figma.com/board/xyz/Retro')?.fallbackTitle).toBe('FigJam board')
  })
  it('names each Google app', () => {
    expect(knownSite('https://docs.google.com/spreadsheets/d/1/edit')?.site).toBe('Google Sheets')
    expect(knownSite('https://docs.google.com/document/d/1/edit')?.site).toBe('Google Docs')
    expect(knownSite('https://docs.google.com/presentation/d/1/edit')?.site).toBe('Google Slides')
    expect(knownSite('https://drive.google.com/drive/folders/1')?.fallbackTitle).toBe('Drive folder')
    expect(knownSite('https://drive.google.com/file/d/1/view')?.fallbackTitle).toBe('Drive file')
  })
  it('names Canva and ignores other sites', () => {
    expect(knownSite('https://www.canva.com/design/DAF/edit')?.brand).toBe('canva')
    expect(knownSite('https://example.com/figma.com')).toBeNull()
    expect(knownSite('not a url')).toBeNull()
  })
})

describe('previewFromOembed', () => {
  const known = knownSite('https://www.figma.com/file/a/b')!
  it('reads the title and an https thumbnail', () => {
    const p = previewFromOembed({ title: 'Landing page', thumbnail_url: 'https://s3.figma.com/t.png' }, 'https://www.figma.com/file/a/b', known)
    expect(p).toMatchObject({ title: 'Landing page', image: 'https://s3.figma.com/t.png', site: 'Figma', brand: 'figma' })
  })
  it('gives nothing without a title and drops a plain-http picture', () => {
    expect(previewFromOembed({ thumbnail_url: 'https://x/y' }, 'u', known)).toBeNull()
    expect(previewFromOembed({ title: 'T', thumbnail_url: 'http://x/y' }, 'u', known)?.image).toBeNull()
  })
})
