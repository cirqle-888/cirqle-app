import { describe, expect, it } from 'vitest'
import { alertRoomName, mentionAlert, mentionsEveryone, messageAlert, replyAlert } from './alert-text'

const group = { type: 'group', name: 'social-media-cirqle' }
const client = { type: 'client', name: 'Sea Star Catering and Hotel' }
const request = { type: 'request', name: 'Maayan theme post' }
const dm = { type: 'dm', name: 'CQID002||x' }

describe('alertRoomName', () => {
  it('names groups and clients in their shown form', () => {
    expect(alertRoomName(group)).toBe('Social Media Cirqle')
    expect(alertRoomName(client)).toBe('Sea Star Catering and Hotel')
  })
  it('says what kind of work a work room is', () => {
    expect(alertRoomName(request)).toBe('Request · Maayan Theme Post')
    expect(alertRoomName({ type: 'plan_item', name: null })).toBe('Post')
  })
  it('has no room name for a direct message', () => {
    expect(alertRoomName(dm)).toBeNull()
    expect(alertRoomName(null)).toBeNull()
  })
})

describe('messageAlert', () => {
  it('titles a group message with the group and puts the sender in the body', () => {
    expect(messageAlert(group, 'CQID002', '📷 Photo')).toEqual({ title: 'Social Media Cirqle', body: 'CQID002: 📷 Photo' })
  })
  it('titles a direct message with the person', () => {
    expect(messageAlert(dm, 'CQID002', 'hello')).toEqual({ title: 'CQID002', body: 'hello' })
  })
  it('marks urgent messages', () => {
    expect(messageAlert(client, 'CQID002', 'call now', true).title).toBe('🚨 Urgent · Sea Star Catering and Hotel')
  })
  it('clips long messages', () => {
    expect(messageAlert(group, 'CQID002', 'a'.repeat(500)).body.length).toBeLessThanOrEqual(140)
  })
})

describe('mentionAlert', () => {
  it('says which chat and who mentioned everyone', () => {
    expect(mentionAlert(client, 'CQID002', '@everyone please check')).toEqual({
      title: 'Sea Star Catering and Hotel', body: 'CQID002 mentioned everyone: @everyone please check',
    })
  })
  it('says who mentioned you', () => {
    expect(mentionAlert(request, 'CQID002', '@CQID004 check this').body).toBe('CQID002 mentioned you: @CQID004 check this')
  })
  it('keeps the person as the title in a direct message', () => {
    expect(mentionAlert(dm, 'CQID002', '@CQID001 hi')).toEqual({ title: 'CQID002 mentioned you', body: '@CQID001 hi' })
  })
  it('reads @everyone and @channel only as whole words', () => {
    expect(mentionsEveryone('hi @Everyone')).toBe(true)
    expect(mentionsEveryone('@channel-news')).toBe(false)
    expect(mentionsEveryone('hi @CQID001')).toBe(false)
  })
})

describe('replyAlert', () => {
  it('names the chat for a reply in a group', () => {
    expect(replyAlert(group, 'CQID002', 'voice message', 'ok')).toEqual({ title: 'Social Media Cirqle', body: 'CQID002 replied to your voice message: ok' })
  })
  it('keeps the old wording in a direct message', () => {
    expect(replyAlert(dm, 'CQID002', 'message', 'ok')).toEqual({ title: 'CQID002 replied to your message', body: 'ok' })
  })
})
