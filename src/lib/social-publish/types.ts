/**
 * Shapes shared by the dispatcher, its stores and its provider adapters.
 * No I/O here.
 */

import type { AccountRow, DecisionLike } from './resolve'
import type { MediaKind, StoredContentType } from './capabilities'

/** A private file reference, signed for the provider only at dispatch. */
export interface MediaRef {
  attachmentId: string
  /** chat-attachments path, or an "r2:" address (lib/chat/attachment-store). */
  storagePath: string
  kind: MediaKind
  mime: string
  width?: number | null
  height?: number | null
  durationS?: number | null
  sizeBytes?: number | null
  /**
   * For a picture whose untouched original was kept: the chat copy of it,
   * used when the original cannot be read (a format the server cannot open).
   */
  fallbackPath?: string | null
  /**
   * Set once the bytes behind `storagePath` have been read and are a JPEG
   * Instagram and Facebook both take: the file it was made from, or
   * `storagePath` itself when the stored file needed no copy
   * (lib/social-publish/rendition). mime, width, height and sizeBytes are
   * then the real ones, not what the browser reported at upload.
   */
  renditionOf?: string | null
  /**
   * "Fit to 4:5" chosen in the Schedule sheet: the copy for Meta is this 4:5
   * crop of the picture, y = where the crop sits (0 top … 1 bottom;
   * lib/social-publish/fit). Never padding. Kept on the prepared ref too.
   */
  crop?: { aspect: '4:5'; y: number } | null
}

export type DispatchStage = 'queued' | 'container' | 'submitting' | 'checking' | 'published'

export interface ProviderIds {
  /** IG media container(s) */
  container_id?: string
  child_ids?: string
  /** FB video_reels / video_stories video id */
  video_id?: string
  /** FB unpublished photo ids (multi-photo / photo story) */
  photo_ids?: string
  /** Final published media / post id */
  media_id?: string
  [k: string]: string | undefined
}

export interface DeliveryRow {
  id: string
  group_id: string | null
  client_id: string | null
  account_id: string | null
  content_type: StoredContentType | 'video' | 'text' | 'link'
  status: string
  scheduled_at: string | null
  timezone?: string | null
  caption: string | null
  hashtags: string | null
  first_comment: string | null
  alt_text?: string | null
  share_to_feed: boolean
  cover_url?: string | null
  link_url?: string | null
  /** Legacy composer rows: public URLs in the social-media bucket. */
  media: { url: string; type: MediaKind; mime?: string }[]
  media_refs: MediaRef[] | null
  source_message_id: string | null
  source_approval_at: string | null
  expires_on?: string | null
  dispatch_stage: DispatchStage | null
  provider_ids: ProviderIds | null
  publish_attempts: number
  check_attempts?: number
  lease_owner: string | null
  lease_until: string | null
  version: number
  external_media_id: string | null
  created_by?: string | null
}

export interface SourceState {
  decision: DecisionLike | null
  messageDeleted: boolean
  groupCancelled: boolean
}

export interface DispatchAccount extends AccountRow {
  external_id: string
  /** Decrypted token, resolved server-side. Never logged. */
  token: string | null
}

export interface SignedMedia { url: string; kind: MediaKind; mime?: string }

export interface PublishJob {
  delivery: DeliveryRow
  account: DispatchAccount
  media: SignedMedia[]
  /** Caption + hashtags exactly as published (lib/social-publish/copy). */
  text: string
}

export type StepResult =
  | { kind: 'progress'; stage: DispatchStage; ids: ProviderIds }
  | { kind: 'wait'; stage: DispatchStage; ids: ProviderIds; retryInSeconds: number }
  | { kind: 'published'; mediaId: string; permalink?: string | null; ids: ProviderIds }
  | { kind: 'failed'; error: string; retryable: boolean; authError?: boolean }
  | { kind: 'unknown'; error: string; ids: ProviderIds }

export type ReconcileResult =
  | { kind: 'published'; mediaId: string; permalink?: string | null }
  | { kind: 'not_published' }
  | { kind: 'unknown' }

export interface PublishAdapter {
  /**
   * Do the next piece of work for this delivery. `beforeSubmit` MUST be awaited
   * right before any request that makes something public; when it answers
   * false the lease was lost and the adapter must stop without submitting.
   */
  step(job: PublishJob, stage: DispatchStage, ids: ProviderIds, beforeSubmit: () => Promise<boolean>): Promise<StepResult>
  /** After a crash or timeout past submission: did it go out? */
  reconcile(job: PublishJob, ids: ProviderIds): Promise<ReconcileResult>
  firstComment(job: PublishJob, mediaId: string): Promise<boolean>
}

export interface DeliveryPatch {
  status?: string
  /** The files as prepared for the provider, so a retry does not prepare them again. */
  media_refs?: MediaRef[]
  dispatch_stage?: DispatchStage | null
  provider_ids?: ProviderIds | null
  publish_error?: string | null
  publish_attempts?: number
  check_attempts?: number
  next_attempt_at?: string | null
  lease_owner?: string | null
  lease_until?: string | null
  external_media_id?: string | null
  permalink?: string | null
  published_at?: string | null
  dispatch_started_at?: string | null
  provider_confirmed_at?: string | null
  needs_review_reason?: string | null
  comment_status?: string | null
}

export interface DispatchStore {
  claimDue(opts: { now: Date; limit: number; owner: string; leaseSeconds: number; perAccount: number }): Promise<DeliveryRow[]>
  sourceState(d: DeliveryRow): Promise<SourceState>
  account(accountId: string): Promise<DispatchAccount | null>
  /** Write only while this worker still holds the lease. False when it does not. */
  update(id: string, owner: string, patch: DeliveryPatch): Promise<boolean>
  publishedLast24h(accountId: string, now: Date): Promise<number>
  markAccountNeedsReauth(accountId: string, error: string): Promise<void>
  heartbeat(h: Heartbeat): Promise<void>
  /** One consolidated notice per group outcome; implementations dedupe. */
  notify(d: DeliveryRow, outcome: 'published' | 'failed' | 'needs_review' | 'manual' | 'checking', detail: string): Promise<void>
  /**
   * Add the post to the account's media list, which is what the Feed grid and
   * the reports read. The Social calendar's own publisher does this the moment
   * a post goes out; without it a post leaves "planned" and is shown nowhere
   * until the next insights sync. Best effort: it never fails a delivery.
   */
  recordPublished?(d: DeliveryRow, r: PublishedRecord): Promise<void>
}

export interface PublishedRecord {
  mediaId: string
  permalink: string | null
  /** The text that was posted with it ('' where the placement takes none). */
  text: string
  at: string
}

export interface Heartbeat {
  ranAt: string
  ok: boolean
  claimed: number
  published: number
  failed: number
  waiting: number
  /** Seconds the oldest due-but-unclaimed delivery has waited. */
  backlogAgeS: number | null
  error?: string | null
}

export type PreparedMedia =
  | { ok: true; ref: MediaRef }
  /** `gone`: the file no longer exists. `retryable`: storage or network trouble, worth another try. */
  | { ok: false; error: string; retryable: boolean; gone?: boolean }

export interface MediaSigner {
  /** A provider-readable link valid for `seconds`, or null when the file is gone. */
  sign(ref: MediaRef, seconds: number): Promise<string | null>
  /**
   * Make sure the file is one the provider takes, converting it when it is
   * not (a WebP chat picture → JPEG). Answers the reference to sign. Without
   * this the stored file is sent as it is.
   */
  prepare?(ref: MediaRef): Promise<PreparedMedia>
}
