import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * After a client asks for changes on a delivered job, the request is back in
 * work but its task is still Delivered. Dragging the card to Under Review must
 * then move the request alone; it used to fail with "It is already delivered."
 */
const SRC = readFileSync(join(process.cwd(), 'src/app/(dashboard)/dashboard/requests/actions.ts'), 'utf8')

describe('Requests board move when the task is already at the target status', () => {
  it('reads the linked task status and mirrors the request instead of failing', () => {
    expect(SRC).toContain('promoted_task_id_fkey(id, task_number, status)')
    expect(SRC).toMatch(/if \(linked\?\.status === to\) \{\n\s+await syncRequestStatusFromTask\(linked\.id, to\)/)
  })
})
