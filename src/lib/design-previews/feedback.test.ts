import { describe, it, expect } from 'vitest'
import { NAME_MAX, NOTE_MAX } from './rules'
import { createAttemptLimiter, feedbackNotice, parseFeedback } from './feedback'

const token = 'a'.repeat(64)
const good = { token, version: 2, decision: 'approved', name: 'Anil Kumar', note: '' }
const errorOf = (input: unknown) => { const r = parseFeedback(input); return r.ok ? null : r.error }

describe('parseFeedback: what a client may send', () => {
  it('accepts an approval with a name and no note', () => {
    expect(parseFeedback(good)).toEqual({ ok: true, data: { token, version: 2, decision: 'approved', name: 'Anil Kumar', note: '' } })
    expect(parseFeedback({ token, version: 2, decision: 'approved', name: 'Anil' }).ok).toBe(true)
  })

  it('tidies the name and the note', () => {
    const r = parseFeedback({ ...good, name: '  Anil \n  Kumar ', note: '  Looks good.  ' })
    expect(r.ok && r.data.name).toBe('Anil Kumar')
    expect(r.ok && r.data.note).toBe('Looks good.')
  })

  it('needs a name for either decision', () => {
    expect(errorOf({ ...good, name: '' })).toBe('Please enter your name.')
    expect(errorOf({ ...good, name: '   ' })).toBe('Please enter your name.')
    expect(errorOf({ ...good, name: 'A' })).toBe('Please enter your name.')
    expect(errorOf({ ...good, decision: 'changes_requested', note: 'Make the logo bigger', name: '' })).toBe('Please enter your name.')
    expect(errorOf({ ...good, name: 'x'.repeat(NAME_MAX + 1) })).toBe('That name is too long.')
  })

  it('needs a note to request changes, and not to approve', () => {
    expect(errorOf({ ...good, decision: 'changes_requested', note: '' })).toBe('Please say what you would like changed.')
    expect(errorOf({ ...good, decision: 'changes_requested', note: '  \n ' })).toBe('Please say what you would like changed.')
    expect(errorOf({ ...good, decision: 'changes_requested', note: 'ok' })).toBe('Please say what you would like changed.')
    expect(errorOf({ ...good, decision: 'changes_requested' })).toBe('Please say what you would like changed.')
    expect(parseFeedback({ ...good, decision: 'changes_requested', note: 'Make the logo bigger' }).ok).toBe(true)
  })

  it('caps the note', () => {
    expect(errorOf({ ...good, note: 'x'.repeat(NOTE_MAX + 1) })).toMatch(/under 2000 characters/)
    expect(parseFeedback({ ...good, note: 'x'.repeat(NOTE_MAX) }).ok).toBe(true)
  })

  it.each([
    ['a decision that is not one of the two', { ...good, decision: 'deleted' }],
    ['a status the client may not set', { ...good, decision: 'shared' }],
    ['a version that is not a whole number', { ...good, version: 1.5 }],
    ['a version sent as text', { ...good, version: '2' }],
    ['version zero', { ...good, version: 0 }],
    ['a name that is not text', { ...good, name: { $ne: '' } }],
    ['a note that is not text', { ...good, note: ['x'] }],
    ['nothing at all', null],
    ['a string', 'approve'],
  ])('refuses %s', (_label, input) => {
    expect(errorOf(input)).toBeTruthy()
  })

  it('refuses a token of the wrong shape', () => {
    expect(errorOf({ ...good, token: 'abc' })).toBe('This link is not valid.')
    expect(errorOf({ ...good, token: `${'a'.repeat(63)}'` })).toBe('This link is not valid.')
    expect(errorOf({ ...good, token: undefined })).toBeTruthy()
  })

  it('carries nothing through that it was not asked for', () => {
    const r = parseFeedback({ ...good, preview_id: 'x', status: 'approved', client_id: 'y' })
    expect(r.ok && Object.keys(r.data).sort()).toEqual(['decision', 'name', 'note', 'token', 'version'])
  })
})

describe('createAttemptLimiter', () => {
  it('allows `max` attempts per key in the window, then refuses', () => {
    const allowed = createAttemptLimiter(3, 1000)
    expect([allowed('a', 0), allowed('a', 10), allowed('a', 20)]).toEqual([true, true, true])
    expect(allowed('a', 30)).toBe(false)
    // Another link is not affected.
    expect(allowed('b', 30)).toBe(true)
  })

  it('lets attempts through again once the window has passed', () => {
    const allowed = createAttemptLimiter(2, 1000)
    allowed('a', 0); allowed('a', 100)
    expect(allowed('a', 500)).toBe(false)
    expect(allowed('a', 1001)).toBe(true)
  })

  it('does not let refused attempts extend the wait', () => {
    const allowed = createAttemptLimiter(1, 1000)
    allowed('a', 0)
    for (let t = 100; t < 1000; t += 100) expect(allowed('a', t)).toBe(false)
    expect(allowed('a', 1000)).toBe(true)
  })
})

describe('feedbackNotice: what staff are told', () => {
  it('says which client, what was decided, on what, by whom, and their note', () => {
    expect(feedbackNotice({ clientName: 'Sea Star', title: 'Website redesign', version: 3, decision: 'changes_requested', who: 'Anil', note: 'Make the logo\nbigger' }))
      .toEqual({ title: 'Changes requested · Sea Star', message: 'Website redesign · Version 3 · Anil: Make the logo bigger' })
    expect(feedbackNotice({ clientName: 'Sea Star', title: 'Website redesign', version: 3, decision: 'approved', who: 'Anil', note: null }))
      .toEqual({ title: 'Approved · Sea Star', message: 'Website redesign · Version 3 · Anil' })
  })

  it('keeps a long note to a readable length', () => {
    const n = feedbackNotice({ clientName: 'C', title: 'T', version: 1, decision: 'changes_requested', who: 'A', note: 'x'.repeat(3000) })
    expect(n.message.length).toBe(400)
    expect(n.message.endsWith('…')).toBe(true)
  })
})
