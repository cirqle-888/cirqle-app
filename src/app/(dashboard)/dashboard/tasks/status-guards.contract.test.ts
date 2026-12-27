import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * Three guards in the task actions that are easy to lose in an edit and whose
 * loss is silent: a client's revision request wiped by an unrelated save, and a
 * status race reported as saved (for a cancel: scores deleted and a Cash Book
 * loss written for a task that was not cancelled).
 */
const SRC = readFileSync(join(process.cwd(), 'src/app/(dashboard)/dashboard/tasks/actions.ts'), 'utf8')

describe('the request mirror is not started and left', () => {
  // `void syncRequestStatusFromTask(…)` let the host stop the mirror, and the
  // client's email, when the response was sent. One file per caller.
  it.each([
    'src/app/(dashboard)/dashboard/tasks/actions.ts',
    'src/app/(dashboard)/dashboard/contributions/actions.ts',
    'src/lib/mcp/ops-actions.ts',
  ])('%s', file => {
    const src = readFileSync(join(process.cwd(), file), 'utf8')
    expect(src).not.toMatch(/void syncRequestStatusFromTasks?\(/)
    expect(src).toMatch(/await syncRequestStatusFromTasks?\(/)
  })
})

describe('task status guards', () => {
  it('mirrors the status to the request only when it changed', () => {
    expect(SRC).toContain('input.status !== currentRow.status')
    expect(SRC).not.toMatch(/if \(input\.status\) void syncRequestStatusFromTask/)
  })

  it('tells the loser of a status race instead of reporting saved', () => {
    expect(SRC).toMatch(/\.eq\('status', current\.status\)\n\s+\.select\('id'\)/)
    expect(SRC).toContain('if (!moved?.length) return { ok: false')
  })

  it('stops a cancel that lost the race before scores, Cash Book or the request are touched', () => {
    expect(SRC).toMatch(/if \(!cancelled\?\.length\) return \{ ok: false[^\n]+\n\n\s+if \(!input\.honorContributions\)/)
  })
})
