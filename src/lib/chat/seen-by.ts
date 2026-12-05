/**
 * Who has seen a message — for everyone in a group chat, not only its sender.
 *
 * Read receipts used to be the sender's alone. In a group or channel every
 * member may now see who has seen any message: the latest message shows the
 * small row of pictures, and "Message info" on any message lists names and
 * times. A direct chat stays as it was: there the only reader of the other
 * person's message is me, so there is nothing to show.
 */

interface Room { type: string; category: string | null }
interface Msg { id: string; senderId: string | null; readerIds: string[]; deletedAt: string | null; kind: string }

/** May I open "who has seen it" for this message? */
export function canSeeReceipts(m: Pick<Msg, 'senderId'>, room: Room | null | undefined, meId: string): boolean {
  if (m.senderId === meId) return true
  if (!room || room.type === 'dm' || room.category === 'self') return false
  return !!m.senderId
}

/** The readers worth showing: never the sender, and not me (I know I have seen it). */
export function readersToShow(m: Pick<Msg, 'senderId' | 'readerIds'>, meId: string): string[] {
  return [...new Set(m.readerIds)].filter(id => id !== m.senderId && id !== meId)
}

/** The message the "Seen by" pictures sit under: the latest real message, whoever sent it. */
export function latestSeenTarget(messages: readonly Msg[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m.deletedAt && m.kind !== 'system' && !m.id.startsWith('tmp-')) return m.id
  }
  return null
}
