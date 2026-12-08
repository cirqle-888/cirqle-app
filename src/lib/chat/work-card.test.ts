import { describe, expect, it } from 'vitest'
import { collectReferences, urlLines, pickWorkRecord, statusLabel, statusTone, nextStep } from './work-card'

describe('pickWorkRecord', () => {
  it('follows the work to its latest form', () => {
    expect(pickWorkRecord({ type: 'plan_item', plan_item_id: 'p', request_id: 'r', task_id: 't' })).toEqual({ kind: 'task', id: 't' })
    expect(pickWorkRecord({ type: 'request', plan_item_id: 'p', request_id: 'r' })).toEqual({ kind: 'request', id: 'r' })
    expect(pickWorkRecord({ type: 'plan_item', plan_item_id: 'p' })).toEqual({ kind: 'plan_item', id: 'p' })
    expect(pickWorkRecord({ type: 'plan', plan_id: 'c' })).toEqual({ kind: 'plan', id: 'c' })
  })

  it('has no card for a channel, a direct chat or a room with no record', () => {
    expect(pickWorkRecord({ type: 'channel', task_id: 't' })).toBeNull()
    expect(pickWorkRecord({ type: 'dm' })).toBeNull()
    expect(pickWorkRecord({ type: 'task' })).toBeNull()
    expect(pickWorkRecord(null)).toBeNull()
  })
})

describe('statusLabel and statusTone', () => {
  it('reads statuses in plain words', () => {
    expect(statusLabel('task', 'in_progress')).toBe('In progress')
    expect(statusLabel('request', 'delivered')).toBe('With client')
    expect(statusLabel('plan_item', 'some_new_state')).toBe('Some new state')
    expect(statusLabel('task', '')).toBe('—')
  })

  it('groups statuses by colour', () => {
    expect(statusTone('done')).toBe('done')
    expect(statusTone('cancelled')).toBe('off')
    expect(statusTone('revision_requested')).toBe('waiting')
    expect(statusTone('in_progress')).toBe('doing')
    expect(statusTone('pending')).toBe('todo')
  })
})

describe('collectReferences', () => {
  it('keeps web links once each, pictures first', () => {
    const refs = collectReferences([
      { url: 'https://drive.example.com/folder', label: 'Brief' },
      { url: 'https://x.supabase.co/storage/v1/object/public/social-refs/a/b' },
      { url: 'https://cdn.example.com/look.JPG?v=2' },
      { url: 'https://cdn.example.com/look.JPG?v=2' },
      { url: 'javascript:alert(1)' },
      { url: 'not a link' },
      { url: null },
    ])
    expect(refs.map(r => [r.image, r.label])).toEqual([[true, 'Reference'], [true, 'Reference'], [false, 'Brief']])
  })

  it('names an unlabelled link by its site', () => {
    expect(collectReferences([{ url: 'https://www.pinterest.com/pin/1' }])[0].label).toBe('pinterest.com')
  })
})

describe('urlLines', () => {
  it('takes only lines that are a web address', () => {
    expect(urlLines('Make it festive\nReference images:\nhttps://cdn.example.com/a.png\n see https://x.com in text')).toEqual([{ url: 'https://cdn.example.com/a.png' }])
    expect(urlLines(null)).toEqual([])
  })
})

describe('nextStep', () => {
  const all = ['pending', 'in_progress', 'delivered', 'done', 'cancelled'].map(value => ({ value, label: value }))
  it('walks a task from start to done, one step at a time', () => {
    expect(nextStep({ kind: 'task', status: 'pending', statusOptions: all })?.value).toBe('in_progress')
    expect(nextStep({ kind: 'task', status: 'in_progress', statusOptions: all })?.value).toBe('delivered')
    expect(nextStep({ kind: 'task', status: 'delivered', statusOptions: all })?.value).toBe('done')
    expect(nextStep({ kind: 'task', status: 'done', statusOptions: all })).toBeNull()
  })
  it('offers nothing to someone who may not change the status', () => {
    expect(nextStep({ kind: 'task', status: 'pending', statusOptions: [] })).toBeNull()
  })
  it('has no step for a plan or a post', () => {
    expect(nextStep({ kind: 'plan', status: 'active', statusOptions: all })).toBeNull()
  })
})
