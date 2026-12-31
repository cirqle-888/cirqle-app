import { describe, expect, it } from 'vitest'
import { isSignedWebhookBurst } from './middleware'

describe('isSignedWebhookBurst', () => {
  it('lets the WhatsApp gateway replay its backlog past the per-address budget', () => {
    expect(isSignedWebhookBurst('/api/webhooks/openwa')).toBe(true)
  })
  it('keeps every other public path counted', () => {
    expect(isSignedWebhookBurst('/api/webhooks/meta')).toBe(false)
    expect(isSignedWebhookBurst('/api/webhooks/openwa/extra')).toBe(false)
    expect(isSignedWebhookBurst('/login')).toBe(false)
  })
})
