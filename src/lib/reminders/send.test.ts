import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import type { ShareableRow } from '@/lib/requests/my-work-share'
import { summarisePending, type PersonPending } from './pending'
import { MY_WORK_PATH, chatReminderBody, dailyOn, sendDailyReminders, sendReminder, type ReminderDeps } from './send'

const TODAY = '2026-11-30'
const row = (o: Partial<ShareableRow>): ShareableRow => ({
  source: 'request', ref_no: 45, title: 'Poster', status: 'submitted', due_date: null,
  client_name: 'Sea Star', service_name: 'Social Media Poster', ...o,
})
const person = (id: string, cqid: string, rows: ShareableRow[]): PersonPending =>
  summarisePending({ employeeId: id, cqid, today: TODAY, rows })

const late = person('e4', 'CQID004', [row({ title: 'Onam flyer', due_date: '2026-11-25' }), row({ title: 'Later', due_date: '2026-12-09' })])
const clear = person('e5', 'CQID005', [])
const sender = { employeeId: 'e1', cqid: 'CQID001' }

/** Records every side effect; each can be made to fail. */
function fakeDeps(o: Partial<{
  notify: Awaited<ReturnType<ReminderDeps['notify']>>
  openDm: Awaited<ReturnType<ReminderDeps['openDm']>>
  postToDm: Awaited<ReturnType<ReminderDeps['postToDm']>>
}> = {}) {
  const calls = {
    notify: [] as Parameters<ReminderDeps['notify']>[0][],
    openDm: [] as string[],
    postToDm: [] as Parameters<ReminderDeps['postToDm']>[0][],
    push: [] as { employeeId: string; payload: Parameters<ReminderDeps['push']>[1] }[],
  }
  const deps: ReminderDeps = {
    now: () => '2026-11-30T05:00:00.000Z',
    notify: async input => { calls.notify.push(input); return o.notify ?? { ok: true } },
    openDm: async id => { calls.openDm.push(id); return o.openDm ?? { ok: true, conversationId: 'dm-1' } },
    postToDm: async input => { calls.postToDm.push(input); return o.postToDm ?? { ok: true } },
    push: async (employeeId, payload) => { calls.push.push({ employeeId, payload }) },
  }
  return { deps, calls }
}

describe('sendReminder — notification', () => {
  it('files one notification for that person, linking to My Work', async () => {
    const { deps, calls } = fakeDeps()
    const r = await sendReminder(late, { channel: 'notify', sender, note: 'Before lunch' }, deps)
    expect(r).toEqual({ result: 'sent', channel: 'notify', at: '2026-11-30T05:00:00.000Z', headline: '1 overdue · 2 open in all' })
    expect(calls.notify).toHaveLength(1)
    expect(calls.notify[0]).toMatchObject({
      employeeId: 'e4', title: 'Pending work: 1 overdue · 2 open in all', link: MY_WORK_PATH, sourceKey: null,
    })
    expect(calls.notify[0].message.split('\n')[0]).toBe('Before lunch')
    // The notification pushes itself; no chat is opened and nothing else is pushed.
    expect(calls.openDm).toHaveLength(0)
    expect(calls.postToDm).toHaveLength(0)
    expect(calls.push).toHaveLength(0)
  })

  it('sends nothing at all to someone with nothing pending', async () => {
    const { deps, calls } = fakeDeps()
    for (const channel of ['notify', 'chat'] as const) {
      expect(await sendReminder(clear, { channel, sender }, deps)).toEqual({ result: 'skipped', reason: 'nothing-pending' })
    }
    expect(calls.notify).toHaveLength(0)
    expect(calls.openDm).toHaveLength(0)
    expect(calls.postToDm).toHaveLength(0)
    expect(calls.push).toHaveLength(0)
  })

  it('reports a notification that was already filed under the same key as already reminded', async () => {
    const { deps } = fakeDeps({ notify: { ok: false, duplicate: true } })
    expect(await sendReminder(late, { channel: 'notify', sender: null, sourceKey: 'daily:2026-11-30' }, deps))
      .toEqual({ result: 'skipped', reason: 'already-reminded' })
  })

  it('says so when the notification could not be saved', async () => {
    const { deps } = fakeDeps({ notify: { ok: false, error: 'relation "notifications" does not exist' } })
    expect(await sendReminder(late, { channel: 'notify', sender }, deps))
      .toEqual({ result: 'failed', error: 'relation "notifications" does not exist' })
  })
})

describe('sendReminder — chat message', () => {
  it('posts the full list in the direct chat and pushes it to that person only', async () => {
    const { deps, calls } = fakeDeps()
    const r = await sendReminder(late, { channel: 'chat', sender, appUrl: 'https://app.cirqle.work/' }, deps)
    expect(r).toMatchObject({ result: 'sent', channel: 'chat' })
    expect(calls.openDm).toEqual(['e4'])
    expect(calls.postToDm).toHaveLength(1)
    expect(calls.postToDm[0]).toMatchObject({ conversationId: 'dm-1', to: 'e4', sentBy: 'e1' })
    const body = calls.postToDm[0].body
    expect(body).toBe(chatReminderBody(late, { appUrl: 'https://app.cirqle.work/', senderCqid: 'CQID001' }))
    expect(body).toContain('Pending work for CQID004')
    expect(body).toContain('🔴 Onam flyer')
    expect(body).toContain('Open My Work: https://app.cirqle.work/dashboard/my-work')
    expect(body.endsWith('Sent by CQID001 from Reminders.')).toBe(true)
    expect(calls.push).toEqual([{
      employeeId: 'e4',
      payload: { title: 'Pending work reminder · CQID001', body: '1 overdue · 2 open in all', url: '/dashboard/chat?c=dm-1', tag: 'msg:dm-1' },
    }])
    expect(calls.notify).toHaveLength(0)
  })

  it('does not ring a phone for a chat the person has muted', async () => {
    const { deps, calls } = fakeDeps({ postToDm: { ok: true, muted: true } })
    expect((await sendReminder(late, { channel: 'chat', sender }, deps)).result).toBe('sent')
    expect(calls.push).toHaveLength(0)
  })

  it('refuses a chat message to yourself, and one with no sender', async () => {
    const { deps, calls } = fakeDeps()
    const self = await sendReminder(late, { channel: 'chat', sender: { employeeId: 'e4', cqid: 'CQID004' } }, deps)
    expect(self.result).toBe('failed')
    expect((await sendReminder(late, { channel: 'chat', sender: null }, deps)).result).toBe('failed')
    expect(calls.openDm).toHaveLength(0)
    expect(calls.postToDm).toHaveLength(0)
  })

  it('posts nothing when the chat rules do not let these two message each other', async () => {
    const { deps, calls } = fakeDeps({ openDm: { ok: false, error: 'Direct chat with this person is not open to you.' } })
    expect(await sendReminder(late, { channel: 'chat', sender }, deps))
      .toEqual({ result: 'failed', error: 'Direct chat with this person is not open to you.' })
    expect(calls.postToDm).toHaveLength(0)
    expect(calls.push).toHaveLength(0)
  })

  it('does not push when the message could not be posted', async () => {
    const { deps, calls } = fakeDeps({ postToDm: { ok: false, error: 'insert failed' } })
    expect(await sendReminder(late, { channel: 'chat', sender }, deps)).toEqual({ result: 'failed', error: 'insert failed' })
    expect(calls.push).toHaveLength(0)
  })
})

describe('the automatic morning run', () => {
  it('is on until an admin switches it off', () => {
    for (const v of ['on', '', null, undefined]) expect(dailyOn(v)).toBe(true)
    for (const v of ['off', 'true', '1']) expect(dailyOn(v)).toBe(false)
  })

  it('notifies only people with something late, due or waiting, once per day', async () => {
    const { deps, calls } = fakeDeps()
    const onlyLater = person('e6', 'CQID006', [row({ due_date: '2026-12-09' })])
    const dueToday = person('e7', 'CQID007', [row({ due_date: TODAY })])
    const out = await sendDailyReminders([late, clear, onlyLater, dueToday], TODAY, deps)
    expect(out).toEqual({ people: 4, sent: 2, skipped: 2, failed: 0, errors: [] })
    expect(calls.notify.map(n => n.employeeId).sort()).toEqual(['e4', 'e7'])
    expect(calls.notify.every(n => n.sourceKey === 'daily:2026-11-30')).toBe(true)
    // Notifications only: the run never opens or posts in a chat.
    expect(calls.openDm).toHaveLength(0)
    expect(calls.postToDm).toHaveLength(0)
  })

  it('counts a second run the same morning as skipped, and names a failure by CQID', async () => {
    const again = fakeDeps({ notify: { ok: false, duplicate: true } })
    expect(await sendDailyReminders([late], TODAY, again.deps)).toMatchObject({ sent: 0, skipped: 1, failed: 0 })
    const broken = fakeDeps({ notify: { ok: false, error: 'boom' } })
    expect(await sendDailyReminders([late], TODAY, broken.deps)).toMatchObject({ sent: 0, failed: 1, errors: ['CQID004: boom'] })
  })
})

describe('reminders stay inside Cirqle', () => {
  it('has no code that sends to WhatsApp or loads an employee name', () => {
    const dir = join(process.cwd(), 'src/lib/reminders')
    for (const file of readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const src = readFileSync(join(dir, file), 'utf8')
      // The listener's gateway is never called from here, and no HTTP call leaves this module.
      expect(src, file).not.toMatch(/fetch\s*\(/)
      expect(src, file).not.toMatch(/wa\.me|graph\.facebook|sendText/i)
      // People are CQIDs: no select may ask the employees table for a name.
      expect(src, file).not.toMatch(/\.select\(\s*['"`][^'"`]*\bname\b/)
    }
  })
})
