import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger, redactSecrets } from './logger'

afterEach(() => vi.restoreAllMocks())

describe('the logger keeps secrets out of the log', () => {
  it('redacts anything stored under a password, secret or notes key, at any depth', () => {
    const out = redactSecrets({
      username: 'brand@example.com', password: 'hunter2', newPassword: 'hunter3', notes: 'recovery email', secret_notes: 'vault:v1:…',
      client_secret: 'abc', nested: { list: [{ secretNotes: 'deep', label: 'ok' }] }, empty: { password: '' },
    })
    const text = JSON.stringify(out)
    for (const leaked of ['hunter2', 'hunter3', 'recovery email', 'vault:v1', 'abc', 'deep']) expect(text).not.toContain(leaked)
    expect(out).toMatchObject({ username: 'brand@example.com', password: '[redacted]', nested: { list: [{ label: 'ok' }] }, empty: { password: '' } })
  })

  it('applies it to what it writes', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {})
    logger.info('saved a login', { loginId: 'x', password: 'hunter2' })
    expect(spy.mock.calls[0][0]).not.toContain('hunter2')
    expect(spy.mock.calls[0][0]).toContain('"loginId":"x"')
  })
})
