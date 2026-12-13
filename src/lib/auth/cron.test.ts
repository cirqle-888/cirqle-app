import { describe, it, expect, afterEach, vi } from 'vitest'
import { isCronAuthorized } from './cron'

const req = (auth?: string) =>
  new Request('https://example.test/api/cron/x', { headers: auth ? { authorization: auth } : {} })

describe('isCronAuthorized', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('accepts the exact bearer secret', () => {
    vi.stubEnv('CRON_SECRET', 's3cret')
    expect(isCronAuthorized(req('Bearer s3cret'))).toBe(true)
  })

  it('refuses a wrong or missing header', () => {
    vi.stubEnv('CRON_SECRET', 's3cret')
    expect(isCronAuthorized(req('Bearer s3cres'))).toBe(false)
    expect(isCronAuthorized(req('s3cret'))).toBe(false)
    expect(isCronAuthorized(req())).toBe(false)
  })

  it('fails closed when CRON_SECRET is unset', () => {
    vi.stubEnv('CRON_SECRET', '')
    expect(isCronAuthorized(req('Bearer '))).toBe(false)
    expect(isCronAuthorized(req('Bearer undefined'))).toBe(false)
  })
})
