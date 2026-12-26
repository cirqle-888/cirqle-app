export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export interface Conversation {
  id: string
  type: string
  name: string | null
  customName?: string | null
  clientName?: string | null
  pictureUrl?: string | null
  unread: number
  pinned: boolean
  canPost: boolean
  blocked: boolean
  lastMessage: { body: string; senderCqid: string | null; createdAt: string } | null
  members?: { employeeId: string; cqid: string }[]
}

export interface Attachment {
  id: string; fileName: string; mimeType: string | null; url: string | null; thumbUrl?: string | null
  sizeBytes?: number | null; width?: number | null; height?: number | null
  /** Only on the phone: the file itself, for a message that has not been sent yet. */
  localUri?: string
}

/** What a reply shows of the message it answers: a copy taken when the reply was written. */
export interface ReplySnapshot {
  messageId: string; senderId: string | null; senderCqid: string; kind: string; preview: string; durationMs?: number
}

export interface MessageMeta {
  /** A voice note: its length, its waveform (0 to 1), and its words once the server has them. */
  durationMs?: number; peaks?: number[]; transcript?: string
  replyTo?: ReplySnapshot; replyToUnavailable?: boolean
  [key: string]: unknown
}

export interface Message {
  id: string
  conversationId: string
  senderId: string | null
  senderCqid: string | null
  body: string
  kind: string
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  attachments: Attachment[]
  readerIds: string[]
  deliveredIds: string[]
  metadata?: MessageMeta
  /** emoji → the people who chose it. */
  reactions?: Record<string, string[]>
  /** My own voice notes: who has listened. */
  playedByIds?: string[]
  /** Only on the phone: waiting in the outbox, or refused by the server. */
  local?: 'sending' | 'failed'
}

/** What waits in the outbox besides words: the file on this phone and what the phone measured of it. */
export interface OutboxExtra {
  replyTo?: ReplySnapshot
  uri?: string; fileName?: string; mimeType?: string; sizeBytes?: number
  durationMs?: number; peaks?: number[]; width?: number; height?: number
  /** Where the upload went. Kept, so a retry of the message does not upload the file again. */
  storagePath?: string
}
export type OutboxKind = 'text' | 'voice' | 'file'

export interface Me { employeeId: string; cqid: string }
