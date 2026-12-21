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
}

export interface Attachment { id: string; fileName: string; mimeType: string | null; url: string | null; thumbUrl?: string | null }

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
  /** Only on the phone: waiting in the outbox, or refused by the server. */
  local?: 'sending' | 'failed'
}

export interface Me { employeeId: string; cqid: string }
