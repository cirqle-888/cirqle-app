import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'
import { matchesQuery, searchPages, snippetAround } from './offline-search'

const msg = (id: string, body: string, createdAt: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, conversationId: 'c', senderId: 's', senderName: null, senderCqid: 'CQ1', body, kind: 'text', createdAt,
  editedAt: null, deletedAt: null, parentId: null, metadata: {}, replyCount: 0, reactions: {}, attachments: [],
  readerIds: [], deliveredIds: [], playedByIds: [], ...extra,
})

describe('matchesQuery', () => {
  it('finds every word, any order, ignoring case and accents', () => {
    expect(matchesQuery('Invoice for Café Kiswa is ready', 'kiswa cafe')).toBe(true)
    expect(matchesQuery('Invoice for Kiswa', 'kiswa poster')).toBe(false)
    expect(matchesQuery('anything', '   ')).toBe(false)
  })
})

describe('snippetAround', () => {
  it('keeps short text whole and cuts long text around the word', () => {
    expect(snippetAround('short one', 'one')).toBe('short one')
    const long = `${'a '.repeat(100)}needle ${'b '.repeat(100)}`
    const s = snippetAround(long, 'needle', 40)
    expect(s).toContain('needle')
    expect(s.startsWith('…')).toBe(true)
    expect(s.endsWith('…')).toBe(true)
  })
})

describe('searchPages', () => {
  const pages = [
    { conversationId: 'c1', messages: [msg('1', 'poster for Kiswa', '2026-12-18T10:00:00Z'), msg('2', 'gone', '2026-12-18T11:00:00Z', { deletedAt: '2026-12-18T12:00:00Z', body: '' })] },
    { conversationId: 'c2', messages: [msg('3', 'Kiswa poster v2', '2026-12-19T10:00:00Z'), msg('4', '', '2026-12-19T11:00:00Z', { attachments: [{ id: 'a', fileName: 'kiswa-poster.pdf', mimeType: 'application/pdf', sizeBytes: 1, url: null }] })] },
  ]
  it('finds matches in every kept chat, newest first, file names included', () => {
    const hits = searchPages(pages, 'kiswa poster', id => (id === 'c1' ? 'Kiswa' : null))
    expect(hits.map(h => h.messageId)).toEqual(['4', '3', '1'])
    expect(hits[2].conversationName).toBe('Kiswa')
  })
  it('never finds a deleted message, and needs two letters', () => {
    expect(searchPages(pages, 'gone')).toEqual([])
    expect(searchPages(pages, 'k')).toEqual([])
  })
})
