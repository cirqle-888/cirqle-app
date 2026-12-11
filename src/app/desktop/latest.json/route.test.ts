import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { GET } from './route'
import { config } from '@/proxy'

/**
 * Installed Cirqle Desktop apps read https://app.cirqle.work/desktop/latest.json
 * with no session. If it ever lands behind the sign-in check, or stops being a
 * manifest, every installed app silently stops hearing about updates.
 */

// The proxy's matcher is one regular expression over the whole path; a path it
// does not match never reaches the sign-in check.
const guarded = (pathname: string) => new RegExp(`^${config.matcher[0]}$`).test(pathname)

describe('the desktop update manifest', () => {
  it('is reachable without a session', () => {
    expect(guarded('/desktop/latest.json')).toBe(false)
    // The Android manifest keeps its exception too.
    expect(guarded('/mobile/latest.json')).toBe(false)
  })

  it('the exception is that one address and nothing near it', () => {
    for (const pathname of ['/dashboard', '/desktop', '/desktop/latest.json/x', '/desktop/other.json', '/dashboard/desktop/latest.jsonp', '/api/clients']) {
      expect(guarded(pathname), pathname).toBe(true)
    }
  })

  it('answers with the manifest in desktop/latest.json, never cached stale', async () => {
    const res = GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/application\/json/)
    expect(res.headers.get('cache-control')).toBe('no-cache')
    const body = await res.json()
    expect(body).toEqual(JSON.parse(readFileSync(path.join(process.cwd(), 'desktop/latest.json'), 'utf8')))
  })

  it('is a manifest the installed apps accept', async () => {
    const body = await GET().json()
    // updates.js refuses anything that is not exactly x.y.z, and any address that is not https.
    expect(body.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(body.windows.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(new URL(body.url).protocol).toBe('https:')
    expect(body.url).toBe('https://app.cirqle.work/download')
  })

  it('points at installers on a releases repository of ours, with the names the build gives them', async () => {
    const body = await GET().json()
    // Either the app repository (0.14.x and earlier) or the public releases
    // repository (0.15.0 onwards). The manifest moves to the second one only in
    // the same change that publishes the release there: a link to a release
    // that does not exist yet is a broken download button for everyone.
    const link = (version: string, file: string) =>
      new RegExp(`^https://github\\.com/cirqle-888/(cirqle-app|cirqle-desktop-releases)/releases/download/desktop-v${version.replace(/\./g, '\\.')}/Cirqle-Desktop-${version.replace(/\./g, '\\.')}-${file}$`)
    expect(body.download).toMatch(link(body.version, 'mac-arm64\\.dmg'))
    expect(body.windows.download).toMatch(link(body.windows.version, 'windows-setup\\.exe'))
  })
})
