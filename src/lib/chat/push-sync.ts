/**
 * Fetch on push (native apps, phase 3).
 *
 * A chat push reaching the phone used to show an alert and nothing more: the
 * message itself was fetched only when the chat was opened, so with a weak
 * connection at that moment the alert said one thing and the chat another.
 * Now each chat named by a push is brought up to date on the device
 * (lib/chat/device-sync) as soon as the app can run:
 *   · a push that arrives while the app is open, on any screen;
 *   · the alerts waiting in the notification shade when the app comes back
 *     to the front, before Chat is even opened.
 * Android draws an alert itself while the app is closed and runs none of the
 * app's code for it, so the shade is read on return instead.
 *
 * The pure part (which chats a list of alerts names) is tested; the rest is
 * safe to call anywhere and does nothing off the phone apps.
 */

import { capPlugin, isNative } from '@/lib/native'
import { syncStoredChats } from './device-sync'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PushLike = { tag?: unknown; data?: unknown }

/** The chat a push or alert is about, or null. Read from its tag (msg:<id>), its data, or its link (?c=<id>). */
export function chatOfPush(p: PushLike | null | undefined): string | null {
  if (!p) return null
  if (typeof p.tag === 'string' && p.tag.startsWith('msg:') && UUID.test(p.tag.slice(4))) return p.tag.slice(4)
  const data = (p.data && typeof p.data === 'object' ? p.data : {}) as Record<string, unknown>
  if (typeof data.conversationId === 'string' && UUID.test(data.conversationId)) return data.conversationId
  if (typeof data.tag === 'string' && data.tag.startsWith('msg:') && UUID.test(data.tag.slice(4))) return data.tag.slice(4)
  if (typeof data.url === 'string') {
    try {
      const c = new URL(data.url, 'https://app.invalid').searchParams.get('c')
      if (c && UUID.test(c)) return c
    } catch { /* not a link */ }
  }
  return null
}

/** Every chat named by these alerts, once each, newest alert first. */
export function chatsOfPushes(list: readonly PushLike[]): string[] {
  const out: string[] = []
  for (let i = list.length - 1; i >= 0; i--) {
    const id = chatOfPush(list[i])
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

type DeliveredPlugin = { getDeliveredNotifications?: () => Promise<{ notifications?: PushLike[] }> }

/** Bring up to date the chats whose alerts are waiting in the shade. Phone apps only. */
export async function syncChatsInShade(owner: string): Promise<number> {
  if (!owner || !isNative()) return 0
  try {
    const Push = capPlugin<DeliveredPlugin>('PushNotifications')
    const res = await Push?.getDeliveredNotifications?.()
    const ids = chatsOfPushes(res?.notifications ?? [])
    return ids.length ? await syncStoredChats(owner, ids) : 0
  } catch {
    return 0
  }
}

/** Bring up to date the chat a push that arrived in the open app is about. */
export async function syncChatOfPush(owner: string, push: PushLike): Promise<number> {
  const id = chatOfPush(push)
  return owner && id ? syncStoredChats(owner, [id]) : 0
}
