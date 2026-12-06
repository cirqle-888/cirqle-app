/**
 * How a chat alert reads on the phone: which chat it is from, and who said what.
 *
 * Alerts used to carry only the sender ("Ajid mentioned you", "📷 Photo"), so
 * nobody could tell which group, client or request it came from without
 * opening it. Now, as in Slack or WhatsApp groups, the title is the chat and
 * the body says who: "Social Media Cirqle" / "CQID002: 📷 Photo". A direct
 * message is titled with the person, as it always was.
 */
import { roomTitle } from './room-name'
import { KIND_LABEL } from './work-card'

export interface AlertRoom { type: string | null; name: string | null }

/** Longest body text, before the push itself clips it. */
const BODY_MAX = 140

function clip(text: string, max = BODY_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

const WORK_KINDS: Record<string, string> = { ...KIND_LABEL, project: 'Project' }

/** The chat's name as an alert title; null for a direct message (the person is the title). */
export function alertRoomName(room: AlertRoom | null | undefined): string | null {
  if (!room || room.type === 'dm') return null
  const name = roomTitle(room.name)
  const kind = room.type ? WORK_KINDS[room.type] : undefined
  if (kind) return name ? `${kind} · ${name}` : kind
  return name || null
}

/** A new message: the chat as the title, "Sender: message" as the body. */
export function messageAlert(room: AlertRoom | null | undefined, sender: string, preview: string, urgent = false): { title: string; body: string } {
  const chat = alertRoomName(room)
  const title = chat ?? sender
  return {
    title: urgent ? `🚨 Urgent · ${title}` : title,
    body: clip(chat ? `${sender}: ${preview}` : preview),
  }
}

/** Is this a mention of the whole chat rather than of the person? */
export function mentionsEveryone(text: string): boolean {
  return /@(everyone|channel)(?![\w-])/i.test(text)
}

/** Someone was @mentioned: the chat as the title, who mentioned them and what was said as the body. */
export function mentionAlert(room: AlertRoom | null | undefined, sender: string, text: string): { title: string; body: string } {
  const chat = alertRoomName(room)
  if (!chat) return { title: `${sender} mentioned you`, body: clip(text) }
  const who = mentionsEveryone(text) ? 'mentioned everyone' : 'mentioned you'
  return { title: chat, body: clip(`${sender} ${who}: ${text}`) }
}

/** Someone replied to the person's message. */
export function replyAlert(room: AlertRoom | null | undefined, sender: string, what: 'message' | 'voice message', preview: string): { title: string; body: string } {
  const chat = alertRoomName(room)
  if (!chat) return { title: `${sender} replied to your ${what}`, body: clip(preview) }
  return { title: chat, body: clip(preview ? `${sender} replied to your ${what}: ${preview}` : `${sender} replied to your ${what}`) }
}
