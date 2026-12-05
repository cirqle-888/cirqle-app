/**
 * A file, voice or sticker message is written in two steps on the server: the
 * message row, then its attachment row. Realtime announces the message after
 * step one, so loading it straight away can come back with no attachment yet
 * and the bubble shows empty until the chat is reopened.
 *
 * These helpers load such a message again, a few times and briefly, until its
 * attachment is there.
 */

interface MessageLike {
  kind: string
  attachments: unknown[]
  deletedAt: string | null
}

/** A message that should carry an attachment but has none yet. */
export function awaitsAttachment(m: MessageLike): boolean {
  return (m.kind === 'file' || m.kind === 'voice') && m.attachments.length === 0 && !m.deletedAt
}

/** Waits between tries; about 4.5 s in all, then the message is shown as it is. */
export const ATTACHMENT_RETRY_MS = [350, 1000, 3000] as const

type Loaded<T> = { ok: true; data: T } | { ok: false; error: string }

/**
 * Load a message, and load it again while its attachment is still missing.
 * Returns the last answer: complete, failed, or still without the attachment
 * once the tries run out.
 */
export async function loadWithAttachment<T extends MessageLike>(
  load: () => Promise<Loaded<T>>,
  delays: readonly number[] = ATTACHMENT_RETRY_MS,
  sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
): Promise<Loaded<T>> {
  let res = await load()
  for (const ms of delays) {
    if (!res.ok || !awaitsAttachment(res.data)) return res
    await sleep(ms)
    res = await load()
  }
  return res
}
