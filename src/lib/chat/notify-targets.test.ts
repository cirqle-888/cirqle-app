import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { notifyDefaults } from './notify-targets'

describe('Notify again: pick who', () => {
  const others = ['a', 'b', 'c']
  it('my message: ticks those who have not seen it', () => {
    expect(notifyDefaults({ senderId: 'me', readerIds: ['b'] }, others, 'me')).toEqual(['a', 'c'])
  })
  it("someone else's message: ticks everyone but its sender", () => {
    expect(notifyDefaults({ senderId: 'b', readerIds: [] }, others, 'me')).toEqual(['a', 'c'])
  })
  it('opens a picker and sends only to the ticked members', () => {
    const src = readFileSync('src/app/(dashboard)/dashboard/chat/chat-client.tsx', 'utf8')
    expect(src).toMatch(/setNotifyFor\(\{ m, room, ticked: notifyDefaults\(/)
    expect(src).toMatch(/onSend=\{ids => \{.*sendNotify\(m, room, ids\)/)
    expect(src).toMatch(/recipients: targets/)
  })
})
