/**
 * Sending a chat message on someone's behalf.
 *
 * WHY: a person who runs a team often has someone answer for them. The owner
 * lets a colleague (the delegate) send as them; everyone else in the chat sees
 * an ordinary message from the owner. Only the owner and the delegate are told
 * who really sent it — the note under the bubble.
 *
 * The rules, kept pure here so they can be tested without a server:
 *   · nobody sends as someone else without that person's own, standing "yes",
 *     and it stops the moment they take it back;
 *   · only in a chat BOTH are in: the delegate never reads or writes in a chat
 *     of the owner's that they are not a member of;
 *   · never urgent: ringing muted phones stays the owner's own decision.
 */

/** Who really sent a message. Only the owner and the delegate ever receive this. */
export interface OnBehalf { byId: string; byCqid: string | null }

/** The person a message is sent as. */
export interface SendAsOwner { employeeId: string; cqid: string }

/** Why this message may not be sent as the owner; null when it may. */
export function sendAsRefusal(input: {
  ownerId: string; delegateId: string
  granted: boolean; ownerActive: boolean; ownerIsMember: boolean; urgent?: boolean
}): string | null {
  if (!input.ownerId || input.ownerId === input.delegateId) return 'Choose someone else to send as.'
  if (!input.granted) return 'You are not allowed to send as this person. Ask them to allow it in Chat.'
  if (!input.ownerActive) return 'This person is no longer active, so nothing can be sent as them.'
  if (!input.ownerIsMember) return 'This person is not in this chat, so you cannot send as them here.'
  if (input.urgent) return 'An urgent message cannot be sent for someone else.'
  return null
}

/** The people I may send as in this chat: allowed by them, and in the chat with me. */
export function sendAsChoices(owners: readonly SendAsOwner[], memberIds: readonly string[], meId: string): SendAsOwner[] {
  const inChat = new Set(memberIds)
  return owners.filter(o => o.employeeId !== meId && inChat.has(o.employeeId))
}

/**
 * The note under a message sent this way, for the two people who see it.
 * `ownerId` is the message's shown sender; `name` turns a CQID into what this
 * reader is allowed to see for it.
 */
export function onBehalfNote(onBehalf: OnBehalf | null | undefined, ownerId: string | null, ownerCqid: string | null, meId: string, name: (cqid: string | null) => string): string | null {
  if (!onBehalf) return null
  if (onBehalf.byId === meId) return `Sent by you on behalf of ${name(ownerCqid)}`
  if (ownerId === meId) return `Sent by ${name(onBehalf.byCqid)} on your behalf`
  return null
}

/**
 * A message with this id was already stored when a send-as arrived. It is the
 * same send arriving twice only if its mark was there before, or the message
 * was stored after this try wrote the mark (two tries racing). A message older
 * than the mark was never sent this way: marking it would put the delegate's
 * name on something the owner wrote.
 */
export function isSameSendAs(input: { markWasThere: boolean; messageCreatedAt: string; markCreatedAt: string | null }): boolean {
  if (input.markWasThere) return true
  if (!input.markCreatedAt) return false
  return Date.parse(input.messageCreatedAt) >= Date.parse(input.markCreatedAt)
}
