import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseQuickTasks, wantsQuickTasks, QUICK_TASKS_MAX } from './quick-tasks'

describe('quick tasks', () => {
  it('one task per line, bullets and numbers dropped', () => {
    expect(parseQuickTasks('/ Logo').concat(parseQuickTasks('/task Offer poster\n- 3 stories\n2) Reel cover\n\n• [ ] Menu card '))).toEqual(['Logo', 'Offer poster', '3 stories', 'Reel cover', 'Menu card'])
  })
  it('caps a very long list', () => {
    expect(parseQuickTasks(Array.from({ length: 50 }, (_, i) => `t${i}`).join('\n'))).toHaveLength(QUICK_TASKS_MAX)
  })
  it('"/" or "/task" at the start of the message box opens it', () => {
    for (const d of ['/', '/t', '/task', '/tasks', '/task Poster']) expect(wantsQuickTasks(d)).toBe(true)
    for (const d of ['', 'hello /task', '/tasking', 'http://x']) expect(wantsQuickTasks(d)).toBe(false)
  })
  it('the message box and the attach menu both offer it', () => {
    const src = readFileSync('src/app/(dashboard)/dashboard/chat/chat-client.tsx', 'utf8')
    expect(src).toMatch(/onQuickTasks && wantsQuickTasks\(draft\)/)
    expect(src).toMatch(/Quick tasks/)
  })
})
