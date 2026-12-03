import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import { MAX_FILES, MAX_UNPACKED_BYTES, MAX_ZIP_BYTES } from './rules'
import { NOT_A_ZIP, entryOf, inflateEntry, openZip, planSite, zipSizeProblem, type ZipEntryInfo } from './zip'

const file = (name: string, size = 100, over: Partial<ZipEntryInfo> = {}): ZipEntryInfo => ({ name, dir: false, size, unixMode: null, ...over })
const dir = (name: string): ZipEntryInfo => ({ name, dir: true, size: 0, unixMode: null })
const errorOf = (entries: ZipEntryInfo[]) => { const p = planSite(entries); return p.ok ? null : p.error }
const pathsOf = (entries: ZipEntryInfo[]) => { const p = planSite(entries); return p.ok ? p.files.map(f => f.path).sort() : p.error }

/** The brief's typical upload: a small static site. */
const FIXTURE = [
  file('index.html', 18_000), file('runtime.js', 9_000), file('morphdom.min.js', 12_000),
  ...Array.from({ length: 16 }, (_, i) => file(`assets/photo-${i + 1}.jpg`, 120_000)),
]

describe('planSite: where index.html may be', () => {
  it('accepts index.html at the top', () => {
    const plan = planSite(FIXTURE)
    expect(plan.ok && plan.files).toHaveLength(19)
    expect(plan.ok && plan.strippedFolder).toBeNull()
    expect(plan.ok && plan.totalBytes).toBe(18_000 + 9_000 + 12_000 + 16 * 120_000)
  })

  it('accepts it inside a single top-level folder, and strips that folder', () => {
    const plan = planSite([dir('site/'), dir('site/assets/'), file('site/index.html'), file('site/assets/a.png'), file('site/css/main.css')])
    expect(plan.ok && plan.strippedFolder).toBe('site')
    expect(plan.ok && plan.files.map(f => f.path).sort()).toEqual(['assets/a.png', 'css/main.css', 'index.html'])
    // The entry keeps its name in the zip, so it can be read back out.
    expect(plan.ok && plan.files.find(f => f.path === 'index.html')?.entry).toBe('site/index.html')
  })

  it('refuses a zip with no index.html, one that has it deeper, and one with two top folders', () => {
    expect(errorOf([file('home.html'), file('a.css')])).toMatch(/No index\.html at the top/)
    expect(errorOf([file('site/pages/index.html'), file('site/a.css')])).toMatch(/No index\.html at the top/)
    expect(errorOf([file('one/index.html'), file('two/index.html')])).toMatch(/No index\.html at the top/)
    expect(errorOf([file('site/index.html'), file('readme.txt')])).toMatch(/No index\.html at the top/)
  })

  it('treats Index.HTML as the entry page', () => {
    expect(pathsOf([file('Index.HTML'), file('a.css')])).toEqual(['a.css', 'index.html'])
    expect(pathsOf([file('./index.html'), file('./a.css')])).toEqual(['a.css', 'index.html'])
  })
})

describe('planSite: paths that try to leave the zip', () => {
  it.each([
    ['../index.html'],
    ['site/../../etc/passwd.txt'],
    ['assets/../../x.png'],
  ])('refuses "%s"', name => {
    expect(errorOf([file('index.html'), file(name)])).toMatch(/points outside the zip/)
  })

  it('refuses absolute paths and drive letters', () => {
    expect(errorOf([file('index.html'), file('/etc/passwd.txt')])).toMatch(/absolute path/)
    expect(errorOf([file('index.html'), file('C:/Users/x/a.png')])).toMatch(/absolute path/)
  })

  it('refuses backslash paths', () => {
    expect(errorOf([file('index.html'), file('assets\\logo.png')])).toMatch(/backslash/)
    expect(errorOf([file('..\\..\\index.html')])).toMatch(/backslash/)
  })

  it('refuses a control character hidden in a name', () => {
    expect(errorOf([file('index.html'), file('a\u0000.png')])).toMatch(/control character/)
  })

  it('refuses symlinks, wherever they point', () => {
    expect(errorOf([file('index.html'), file('assets/link.png', 12, { unixMode: 0o120777 })])).toMatch(/symlink/)
    // An ordinary file made on a Mac or Linux has mode bits too, and is fine.
    expect(pathsOf([file('index.html', 10, { unixMode: 0o100644 }), file('a.css', 10, { unixMode: 0o100755 })])).toEqual(['a.css', 'index.html'])
  })
})

describe('planSite: limits', () => {
  it(`refuses more than ${MAX_FILES} files`, () => {
    const many = [file('index.html'), ...Array.from({ length: MAX_FILES }, (_, i) => file(`a/${i}.png`, 1))]
    expect(errorOf(many)).toBe(`The zip has ${MAX_FILES + 1} files. A preview can hold ${MAX_FILES}.`)
    expect(planSite(many.slice(0, MAX_FILES)).ok).toBe(true)
  })

  it('refuses more than 80 MB unpacked', () => {
    expect(errorOf([file('index.html', 1000), file('video.mp4', MAX_UNPACKED_BYTES)])).toMatch(/Unpacked, the design is 80\.0 MB\. The limit is 80\.0 MB/)
    expect(planSite([file('index.html', 1000), file('video.mp4', MAX_UNPACKED_BYTES - 1000)]).ok).toBe(true)
  })

  it('refuses a zip over 30 MB before opening it', async () => {
    expect(zipSizeProblem(MAX_ZIP_BYTES + 1)).toMatch(/The limit is 30\.0 MB/)
    expect(zipSizeProblem(MAX_ZIP_BYTES)).toBeNull()
    expect(zipSizeProblem(0)).toBe('The zip is empty.')
    const opened = await openZip(new Uint8Array(MAX_ZIP_BYTES + 1))
    expect(!opened.ok && opened.error).toMatch(/The limit is 30\.0 MB/)
  })
})

describe('planSite: file types and names', () => {
  it.each(['run.php', 'setup.exe', 'data.xml', 'notes.md', 'Makefile', '.htaccess', 'page.html.bak', 'x.pdf', 'x.zip', 'x.wasm'])(
    'refuses %s', name => {
      expect(errorOf([file('index.html'), file(name)])).toMatch(/Not allowed in a preview: ".+"\. Allowed file types: html, css, js/)
    })

  it('accepts every type on the allow-list, in any letter case', () => {
    const names = ['a.css', 'a.js', 'a.mjs', 'a.json', 'a.svg', 'a.png', 'a.jpg', 'a.jpeg', 'a.webp', 'a.gif', 'a.avif', 'a.ico',
      'a.woff', 'a.woff2', 'a.ttf', 'a.otf', 'a.mp4', 'a.webm', 'a.txt', 'a.js.map', 'B.PNG', 'c.JPEG']
    expect(planSite([file('index.html'), ...names.map(n => file(n))]).ok).toBe(true)
  })

  it('names up to three offending files, then counts the rest', () => {
    expect(errorOf([file('index.html'), file('a.php'), file('b.php'), file('c.php'), file('d.php'), file('e.php')]))
      .toMatch(/"a\.php", "b\.php", "c\.php" and 2 more/)
  })

  it('refuses names the bucket and a URL cannot carry, saying how to fix them', () => {
    expect(errorOf([file('index.html'), file('assets/hero#1.png')])).toMatch(/Rename "assets\/hero#1\.png": use only letters, numbers, spaces/)
    expect(errorOf([file('index.html'), file('assets/ചിത്രം.png')])).toMatch(/Rename/)
    expect(planSite([file('index.html'), file('assets/hero image (1)@2x.png')]).ok).toBe(true)
  })

  it('refuses the same file twice', () => {
    expect(errorOf([file('index.html'), file('Index.html')])).toMatch(/in the zip twice/)
  })
})

describe('planSite: junk an operating system adds', () => {
  it('drops it instead of refusing the zip', () => {
    expect(pathsOf([
      file('site/index.html'), file('site/a.css'), file('site/.DS_Store'), file('site/assets/Thumbs.db'), file('site/desktop.ini'),
      dir('__MACOSX/'), file('__MACOSX/site/._index.html'), file('__MACOSX/._site'), file('.DS_Store'),
    ])).toEqual(['a.css', 'index.html'])
  })

  it('does not count it towards the file limit', () => {
    const entries = [file('index.html'), ...Array.from({ length: MAX_FILES - 1 }, (_, i) => file(`a/${i}.png`, 1)),
      ...Array.from({ length: 50 }, (_, i) => file(`__MACOSX/a/._${i}.png`, 1))]
    expect(planSite(entries).ok).toBe(true)
  })

  it('says so when junk is all there is', () => {
    expect(errorOf([file('.DS_Store'), dir('__MACOSX/')])).toBe('The zip has no files in it.')
  })
})

// ── Real zips ────────────────────────────────────────────────────────────────

async function makeZip(build: (zip: JSZip) => void, options: JSZip.JSZipGeneratorOptions<'uint8array'> = { type: 'uint8array' }): Promise<Uint8Array> {
  const zip = new JSZip()
  build(zip)
  return zip.generateAsync({ compression: 'DEFLATE', ...options, type: 'uint8array' })
}

describe('openZip + planSite on real zips', () => {
  it('reads the brief\'s fixture shape and unpacks it byte for byte', async () => {
    const html = '<!doctype html><html><head><title>Sea Star</title></head><body><a href="#menu">Menu</a></body></html>'
    const data = await makeZip(zip => {
      zip.file('seastar/index.html', html)
      zip.file('seastar/runtime.js', 'console.log(1)')
      zip.file('seastar/assets/a.png', new Uint8Array([137, 80, 78, 71]))
      zip.file('__MACOSX/seastar/._index.html', 'junk')
    })
    const opened = await openZip(data)
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const plan = planSite(opened.entries)
    expect(plan.ok && plan.files.map(f => f.path).sort()).toEqual(['assets/a.png', 'index.html', 'runtime.js'])
    if (!plan.ok) return
    const index = plan.files.find(f => f.path === 'index.html')!
    expect(index.size).toBe(html.length)
    const bytes = await inflateEntry(entryOf(opened.zip, index.entry)!, index.size)
    expect(new TextDecoder().decode(bytes)).toBe(html)
  })

  it('sees a symlink in a zip made on a Mac or Linux', async () => {
    const data = await makeZip(zip => {
      zip.file('index.html', '<p>hi</p>')
      zip.file('passwd.txt', '/etc/passwd', { unixPermissions: 0o120777 })
    }, { type: 'uint8array', platform: 'UNIX' })
    const opened = await openZip(data)
    expect(opened.ok && planSite(opened.entries)).toMatchObject({ ok: false, error: expect.stringMatching(/symlink/) })
  })

  it('sees a path that leaves the zip, though the zip library tidies the name', async () => {
    const data = await makeZip(zip => { zip.file('index.html', '<p>hi</p>'); zip.file('../../evil.html', '<script>1</script>', { createFolders: false }) })
    const opened = await openZip(data)
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    expect(opened.entries.some(e => e.name.includes('..'))).toBe(true)
    expect(planSite(opened.entries)).toMatchObject({ ok: false, error: expect.stringMatching(/points outside the zip/) })
  })

  it('refuses a file that is not a zip', async () => {
    const opened = await openZip(new TextEncoder().encode('<html>not a zip</html>'))
    expect(opened).toEqual({ ok: false, error: NOT_A_ZIP })
  })

  it('stops unpacking at the size the zip declared, so a zip bomb cannot fill memory', async () => {
    const big = new Uint8Array(2_000_000) // two megabytes of zeros: compresses to almost nothing
    const data = await makeZip(zip => { zip.file('index.html', '<p>hi</p>'); zip.file('bomb.txt', big) })
    expect(data.byteLength).toBeLessThan(20_000)
    const opened = await openZip(data)
    if (!opened.ok) throw new Error(opened.error)
    const entry = entryOf(opened.zip, 'bomb.txt')!
    // Honest declared size: comes out whole.
    expect((await inflateEntry(entry, 2_000_000)).byteLength).toBe(2_000_000)
    // A listing that lies (says 1 KB): cut off, nothing returned.
    await expect(inflateEntry(entry, 1024)).rejects.toThrow(/unpacks to more than the zip says/)
  })
})
