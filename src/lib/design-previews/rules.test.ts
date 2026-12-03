import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  ALLOWED_EXTENSIONS, SITE_CSP, SITE_HEADERS, SITE_SANDBOX, contentTypeFor, defaultDeviceFor, expiryFromDay, injectPreviewScript,
  isSafeSegment, linkState, newAttemptId, parseStoragePrefix, parseUploadPath, previewScript, siteBase, siteLocation, sitePath,
  storagePrefixOf, versionPrefix,
} from './rules'

const NOW = Date.parse('2026-12-03T10:00:00Z')

describe('linkState: may this link be used', () => {
  it('is live with no expiry and no revocation', () => {
    expect(linkState({ revoked_at: null, expires_at: null }, NOW)).toBe('live')
    expect(linkState({ revoked_at: null, expires_at: '2026-12-04T00:00:00Z' }, NOW)).toBe('live')
  })

  it('is revoked once revoked, whatever the expiry says', () => {
    expect(linkState({ revoked_at: '2026-12-01T00:00:00Z', expires_at: null }, NOW)).toBe('revoked')
    expect(linkState({ revoked_at: '2026-12-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }, NOW)).toBe('revoked')
  })

  it('is expired at and after its expiry', () => {
    expect(linkState({ revoked_at: null, expires_at: '2026-12-03T10:00:00Z' }, NOW)).toBe('expired')
    expect(linkState({ revoked_at: null, expires_at: '2020-01-01T00:00:00Z' }, NOW)).toBe('expired')
  })

  it('fails closed on an expiry that cannot be read', () => {
    expect(linkState({ revoked_at: null, expires_at: 'soon' }, NOW)).toBe('expired')
  })
})

describe('expiryFromDay', () => {
  it('is the end of that day in India', () => {
    expect(expiryFromDay('2026-12-31')).toBe('2026-12-31T18:29:59.999Z')
  })
  it('is null for anything that is not a day', () => {
    expect(expiryFromDay('')).toBeNull()
    expect(expiryFromDay('31/12/2026')).toBeNull()
    expect(expiryFromDay('2026-13-45')).toBeNull()
  })
})

describe('sitePath: from a URL to a file inside one version', () => {
  it('accepts ordinary files and folders of files', () => {
    expect(sitePath(['index.html'])).toEqual({ kind: 'file', path: 'index.html' })
    expect(sitePath(['assets', 'hero image@2x.JPG'])).toEqual({ kind: 'file', path: 'assets/hero image@2x.JPG' })
    expect(sitePath(['assets', 'hero%20image.png'])).toEqual({ kind: 'file', path: 'assets/hero image.png' })
  })

  it('calls a path with no allowed extension a folder, never a file', () => {
    expect(sitePath(['about'])).toEqual({ kind: 'folder', path: 'about' })
    expect(sitePath(['run.php'])).toEqual({ kind: 'folder', path: 'run.php' })
    expect(sitePath(['.env'])).toEqual({ kind: 'folder', path: '.env' })
  })

  it.each([
    [['..', 'index.html']],
    [['assets', '..', '..', 'other', 'index.html']],
    [['.']],
    [['%2e%2e', 'index.html']],
    [['%252e%252e', 'index.html']],
    [['..%2f..%2fsecret.html']],
    [['a%2Fb.html']],
    [['a\\b.html']],
    [['a%5Cb.html']],
    [['a%00.html']],
    [['%E0%A4%A.html']],
    [['']],
    [[]],
  ])('refuses %j', segments => {
    expect(sitePath(segments as string[])).toBeNull()
  })

  it('refuses names the bucket could not hold, and absurdly long paths', () => {
    expect(isSafeSegment('a#b.png')).toBe(false)
    expect(isSafeSegment('a?b.png')).toBe(false)
    expect(isSafeSegment('a%b.png')).toBe(false)
    expect(isSafeSegment('ചിത്രം.png')).toBe(false)
    expect(sitePath(Array.from({ length: 60 }, () => 'averylongfoldername'))).toBeNull()
  })

  it('never lets a path leave its version folder', () => {
    const prefix = versionPrefix('11111111-1111-4111-8111-111111111111', 3)
    for (const segments of [['index.html'], ['a', 'b', 'c.css'], ['fonts', 'Inter (1).woff2']]) {
      const target = sitePath(segments)!
      const key = `${prefix}/${target.path}`
      expect(key.startsWith(`${prefix}/`)).toBe(true)
      expect(key.split('/')).not.toContain('..')
    }
  })
})

describe('which store holds a version', () => {
  const ID = '11111111-1111-4111-8111-111111111111'
  const OTHER = '22222222-2222-4222-8222-222222222222'
  const ATTEMPT = '0123456789abcdef'

  it('keeps a Supabase version where versions have always been', () => {
    const at = siteLocation('supabase', ID, 3, ATTEMPT)
    expect(at).toEqual({ store: 'supabase', prefix: `${ID}/v3` })
    expect(storagePrefixOf(at)).toBe(`${ID}/v3`)
  })

  it('gives an R2 version a folder of its own under design-previews/, and marks its row', () => {
    const at = siteLocation('r2', ID, 3, ATTEMPT)
    expect(at).toEqual({ store: 'r2', prefix: `design-previews/${ID}/v3-${ATTEMPT}` })
    expect(storagePrefixOf(at)).toBe(`r2:design-previews/${ID}/v3-${ATTEMPT}`)
  })

  it('reads back exactly what it wrote, for either store', () => {
    for (const store of ['supabase', 'r2'] as const) {
      const at = siteLocation(store, ID, 12, newAttemptId())
      expect(parseStoragePrefix(storagePrefixOf(at), ID, 12)).toEqual(at)
    }
  })

  it('reads a row written before R2 existed', () => {
    expect(parseStoragePrefix(`${ID}/v1`, ID, 1)).toEqual({ store: 'supabase', prefix: `${ID}/v1` })
  })

  it('makes a different folder name every time', () => {
    const ids = new Set(Array.from({ length: 200 }, newAttemptId))
    expect(ids.size).toBe(200)
    for (const id of ids) expect(id).toMatch(/^[a-f0-9]{16}$/)
  })

  it.each([
    ['another preview', `${OTHER}/v3`],
    ['another preview, in R2', `r2:design-previews/${OTHER}/v3-${ATTEMPT}`],
    ['another version', `${ID}/v2`],
    ['another version, in R2', `r2:design-previews/${ID}/v30-${ATTEMPT}`],
    ['a longer version number that starts the same', `${ID}/v31`],
    ['the R2 mark on a Supabase path', `r2:${ID}/v3`],
    ['R2 without its own folder', `r2:design-previews/${ID}/v3`],
    ['R2 outside design-previews/ (where chat files are)', `r2:${ID}/v3-${ATTEMPT}`],
    ['a folder name that is not ours', `r2:design-previews/${ID}/v3-${ATTEMPT.toUpperCase()}`],
    ['a path that climbs out', `r2:design-previews/${ID}/v3-${ATTEMPT}/../../x`],
    ['a path with more after it', `${ID}/v3/assets`],
    ['an upload folder', `_uploads/${ID}`],
    ['an empty value', ''],
    ['no value', null],
    ['a number', 3],
  ])('reads nothing from a row that names %s', (_label, value) => {
    expect(parseStoragePrefix(value, ID, 3)).toBeNull()
  })
})

describe('content types', () => {
  it('knows every allowed extension, in any case', () => {
    for (const ext of ALLOWED_EXTENSIONS) expect(contentTypeFor(`file.${ext}`)).toBeTruthy()
    expect(contentTypeFor('PHOTO.JPG')).toBe('image/jpeg')
    expect(contentTypeFor('index.html')).toBe('text/html; charset=utf-8')
    expect(contentTypeFor('app.mjs')).toBe('text/javascript; charset=utf-8')
  })
  it('has none for anything else', () => {
    expect(contentTypeFor('run.php')).toBeNull()
    expect(contentTypeFor('archive.zip')).toBeNull()
    expect(contentTypeFor('noextension')).toBeNull()
    expect(contentTypeFor('.htaccess')).toBeNull()
  })
  it('matches the list the brief gives', () => {
    expect([...ALLOWED_EXTENSIONS].sort()).toEqual(
      ['avif', 'css', 'gif', 'html', 'ico', 'jpeg', 'jpg', 'js', 'json', 'map', 'mjs', 'mp4', 'otf', 'png', 'svg', 'ttf', 'txt', 'webm', 'webp', 'woff', 'woff2'])
  })
})

describe('the headers on every file response', () => {
  it('sandboxes the design without allow-same-origin', () => {
    expect(SITE_CSP).toContain('sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox')
    expect(SITE_CSP).not.toContain('allow-same-origin')
    expect(SITE_CSP).not.toContain('allow-top-navigation')
    expect(SITE_SANDBOX).toBe('allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox')
  })

  it('carries the rest of the required set', () => {
    expect(SITE_HEADERS['Content-Security-Policy']).toBe(SITE_CSP)
    expect(SITE_HEADERS['X-Content-Type-Options']).toBe('nosniff')
    expect(SITE_HEADERS['X-Robots-Tag']).toBe('noindex, nofollow')
    expect(SITE_HEADERS['Referrer-Policy']).toBe('no-referrer')
    expect(SITE_HEADERS['Cache-Control']).toBe('private, no-store')
  })

  it('is what next.config.ts sends for the same paths, so no layer can disagree', () => {
    // The app-wide rule (X-Frame-Options: DENY, frame-ancestors 'none') would
    // stop the viewer from framing a design. next.config.ts leaves these paths
    // out of that rule and gives them this policy instead.
    const config = readFileSync(join(process.cwd(), 'next.config.ts'), 'utf8')
    expect(config).toContain(SITE_CSP)
    expect(config).toContain("source: '/preview/:token/site/:path*'")
    expect(config).toMatch(/source: '\/\(\(\?!preview\/\[\^\/\]\+\/site\(\?:\/\|\$\)\)\.\*\)'/)
  })
})

describe('the script added to each page', () => {
  const base = siteBase('a'.repeat(64))

  it('goes first in <head>, before the design\'s own scripts', () => {
    const out = injectPreviewScript('<!doctype html><html><head><meta charset="utf-8"><script src="runtime.js"></script></head><body></body></html>', base)
    expect(out.indexOf('data-cirqle-preview')).toBeGreaterThan(out.indexOf('<head>'))
    expect(out.indexOf('data-cirqle-preview')).toBeLessThan(out.indexOf('runtime.js'))
    expect(out.match(/data-cirqle-preview/g)).toHaveLength(1)
  })

  it('still lands in a page with attributes on <head>, with only </head>, or with no head at all', () => {
    expect(injectPreviewScript('<html><HEAD lang="en"><title>x</title></HEAD></html>', base)).toMatch(/<HEAD lang="en"><script data-cirqle-preview>/)
    expect(injectPreviewScript('<title>x</title></head><body>', base)).toMatch(/<title>x<\/title><script data-cirqle-preview>.*<\/script><\/head>/s)
    expect(injectPreviewScript('<!DOCTYPE html>\n<html lang="en"><body><p>hi</p>', base)).toMatch(/^<!DOCTYPE html>\n<html lang="en"><script data-cirqle-preview>/)
    expect(injectPreviewScript('<p>just a fragment</p>', base)).toMatch(/^<script data-cirqle-preview>/)
  })

  it('does not mistake <header> for <head>', () => {
    const out = injectPreviewScript('<html><body><header class="sticky">Top</header></body></html>', base)
    expect(out).toContain('<header class="sticky">Top</header>')
    expect(out).toMatch(/^<html><script data-cirqle-preview>/)
  })

  it('leaves in-page links alone and sends other sites to a new tab', () => {
    const script = previewScript(base)
    expect(script).toContain("h.charAt(0)==='#'")
    expect(script).toContain("'target','_blank'")
    expect(script).toContain('noopener noreferrer')
    expect(script).toContain(JSON.stringify(base))
    // Nothing in it can close the script element early.
    expect(script.slice(0, -'</script>'.length)).not.toContain('</script')
  })
})

describe('small helpers', () => {
  it('an app opens on a phone, a website on a desktop', () => {
    expect(defaultDeviceFor('app')).toBe('mobile')
    expect(defaultDeviceFor('website')).toBe('desktop')
  })

  it('only accepts an upload path made for this preview', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const zip = '22222222-2222-4222-8222-222222222222.zip'
    expect(parseUploadPath(`_uploads/${id}/${zip}`, id)).toEqual({ folder: `_uploads/${id}`, name: zip })
    expect(parseUploadPath(`_uploads/33333333-3333-4333-8333-333333333333/${zip}`, id)).toBeNull()
    expect(parseUploadPath(`${id}/v1/index.html`, id)).toBeNull()
    expect(parseUploadPath(`_uploads/${id}/../${zip}`, id)).toBeNull()
    expect(parseUploadPath(`_uploads/${id}/evil.zip`, id)).toBeNull()
    expect(parseUploadPath(null, id)).toBeNull()
  })
})
