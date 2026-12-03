import { describe, expect, it } from 'vitest'
import { BOOKLET_MAX_PAGES, BOOKLET_MAX_PDF_BYTES, BOOKLET_PAGE_EDGE, bookletHtml, bookletPagePath, bookletPageSize, bookletSource } from './booklet'
import { injectPreviewScript } from './rules'
import { planSite } from './zip'

const f = (name: string, size = 1000) => ({ name, size })

describe('bookletSource: what was picked', () => {
  it('knows a design zip, a PDF and pictures', () => {
    expect(bookletSource([f('site.zip')])).toEqual({ kind: 'zip' })
    expect(bookletSource([f('Menu.PDF')])).toEqual({ kind: 'pdf' })
    expect(bookletSource([f('a.jpg'), f('b.PNG'), f('c.webp')])).toMatchObject({ kind: 'images' })
  })

  it('puts pictures in page order by name, counting numbers as numbers', () => {
    const files = [f('page 10.jpg'), f('page 2.jpg'), f('Page 1.jpg')]
    const source = bookletSource(files)
    expect(source.kind === 'images' && source.order.map(i => files[i].name)).toEqual(['Page 1.jpg', 'page 2.jpg', 'page 10.jpg'])
  })

  it.each([
    ['nothing', []],
    ['a file of another kind', [f('notes.docx')]],
    ['a PDF with pictures', [f('a.pdf'), f('b.jpg')]],
    ['two PDFs', [f('a.pdf'), f('b.pdf')]],
    ['a zip with pictures', [f('a.zip'), f('b.jpg')]],
    ['too many pictures', Array.from({ length: BOOKLET_MAX_PAGES + 1 }, (_, i) => f(`${i}.jpg`))],
    ['a PDF too large to read', [f('a.pdf', BOOKLET_MAX_PDF_BYTES + 1)]],
  ])('refuses %s, in words', (_label, files) => {
    const source = bookletSource(files)
    expect(source.kind).toBe('bad')
    expect(source.kind === 'bad' && source.error).toMatch(/\w+ \w+/)
  })
})

describe('bookletPageSize', () => {
  it('brings the longer side down to the limit and keeps the shape', () => {
    expect(bookletPageSize(4000, 2000)).toEqual({ width: BOOKLET_PAGE_EDGE, height: BOOKLET_PAGE_EDGE / 2 })
    expect(bookletPageSize(1785, 2526)).toEqual({ width: 1413, height: BOOKLET_PAGE_EDGE })
  })
  it('never enlarges, and never returns nothing', () => {
    expect(bookletPageSize(800, 600)).toEqual({ width: 800, height: 600 })
    expect(bookletPageSize(0, 0)).toEqual({ width: 1, height: 1 })
  })
})

describe('bookletHtml', () => {
  const pages = [{ width: 1413, height: 2000 }, { width: 1413, height: 2000 }, { width: 1413, height: 2000 }]
  const html = bookletHtml({ title: 'Sea Star menu', pages })

  it('has one picture per page, each with an id a comment can hold on to', () => {
    expect(html.match(/<div class="pg"/g)).toHaveLength(3)
    expect(html).toContain('<div class="pg" id="page-2"><img id="p-2" data-src="pages/002.jpg" alt="Page 2"')
    expect(bookletPagePath(0)).toBe('pages/001.jpg')
    expect(bookletPagePath(149)).toBe('pages/150.jpg')
  })

  it('carries a script that parses', () => {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]
    expect(() => new Function(script)).not.toThrow()
    expect(script).toContain('var P=[[1413,2000],[1413,2000],[1413,2000]];')
  })

  it('loads nothing from anywhere else', () => {
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).not.toMatch(/<link|@import|src="\/\//)
  })

  it('writes the title as text, whatever it holds', () => {
    const odd = bookletHtml({ title: '</title><script>alert(1)</script>"\'&', pages })
    expect(odd).not.toContain('<script>alert')
    expect(odd.match(/<script>/g)).toHaveLength(1)
    expect(bookletHtml({ title: '  ', pages })).toContain('<title>Preview</title>')
  })

  it('refuses a booklet with no pages and holds one to the page limit', () => {
    expect(() => bookletHtml({ title: 't', pages: [] })).toThrow()
    const many = bookletHtml({ title: 't', pages: Array.from({ length: BOOKLET_MAX_PAGES + 20 }, () => pages[0]) })
    expect(many.match(/<div class="pg"/g)).toHaveLength(BOOKLET_MAX_PAGES)
  })

  it('is a design the ordinary checks accept, and takes the comment layer like any page', () => {
    const entries = [{ name: 'index.html', size: html.length }, ...pages.map((_, i) => ({ name: bookletPagePath(i), size: 200_000 }))]
    const plan = planSite(entries.map(e => ({ ...e, dir: false, unixMode: null })))
    expect(plan).toMatchObject({ ok: true })
    const served = injectPreviewScript(html, '/preview/x/site/')
    expect(served).toContain('<script data-cirqle-comments>')
  })
})
