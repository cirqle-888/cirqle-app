import { describe, expect, it } from 'vitest'
import { awaitsAttachment, loadWithAttachment } from './attachment-wait'

const msg = (kind: string, attachments: unknown[] = [], deletedAt: string | null = null) => ({ kind, attachments, deletedAt })

describe('awaitsAttachment', () => {
  it('is true for a file or voice message with no attachment yet', () => {
    expect(awaitsAttachment(msg('file'))).toBe(true)
    expect(awaitsAttachment(msg('voice'))).toBe(true)
  })
  it('is false once the attachment is there', () => {
    expect(awaitsAttachment(msg('file', [{ id: 'a' }]))).toBe(false)
  })
  it('is false for text, system and deleted messages', () => {
    expect(awaitsAttachment(msg('text'))).toBe(false)
    expect(awaitsAttachment(msg('system'))).toBe(false)
    expect(awaitsAttachment(msg('file', [], '2026-12-06T00:00:00Z'))).toBe(false)
  })
})

describe('loadWithAttachment', () => {
  const noSleep = async () => {}

  it('loads again until the attachment arrives', async () => {
    const answers = [msg('file'), msg('file'), msg('file', [{ id: 'a' }])]
    let calls = 0
    const res = await loadWithAttachment(async () => ({ ok: true as const, data: answers[calls++] }), [1, 1, 1], noSleep)
    expect(calls).toBe(3)
    expect(res.ok && res.data.attachments).toHaveLength(1)
  })

  it('loads once when the message is already complete', async () => {
    let calls = 0
    await loadWithAttachment(async () => { calls++; return { ok: true as const, data: msg('text') } }, [1, 1], noSleep)
    expect(calls).toBe(1)
  })

  it('stops after the last wait and returns what it has', async () => {
    let calls = 0
    const res = await loadWithAttachment(async () => { calls++; return { ok: true as const, data: msg('file') } }, [1, 1], noSleep)
    expect(calls).toBe(3)
    expect(res.ok && res.data.attachments).toHaveLength(0)
  })

  it('stops at an error', async () => {
    let calls = 0
    const res = await loadWithAttachment(async () => { calls++; return { ok: false as const, error: 'gone' } }, [1, 1], noSleep)
    expect(calls).toBe(1)
    expect(res.ok).toBe(false)
  })
})
