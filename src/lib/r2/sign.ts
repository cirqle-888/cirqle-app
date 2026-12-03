/**
 * Signed links for Cloudflare R2 (the S3 "presigned URL" scheme, SigV4).
 *
 * R2 speaks the S3 protocol, so a link signed here lets a browser upload or
 * download one object directly, for a set number of seconds, without the file
 * passing through this app and without R2 keys ever reaching the browser.
 *
 * Written out rather than pulled from the AWS SDK: this is the only S3 work
 * the app does, and the SDK is tens of megabytes. Checked against botocore's
 * own signatures in sign.test.ts.
 */

import { createHash, createHmac } from 'node:crypto'

const ALGORITHM = 'AWS4-HMAC-SHA256'
const SERVICE = 's3'
/** R2 has no regions; the signature still carries one and "auto" is what it expects. */
export const R2_REGION = 'auto'

/** Percent-encoding as S3 wants it: every reserved character, `~` left alone. */
function encodePart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** The same, for a path: the separators stay separators. */
function encodePath(key: string): string {
  return key.split('/').map(encodePart).join('/')
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest()
}

/** YYYYMMDD'T'HHMMSS'Z' and YYYYMMDD, which is how the signature dates are written. */
export function amzDates(now: Date): { amzDate: string; dateStamp: string } {
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return { amzDate, dateStamp: amzDate.slice(0, 8) }
}

export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE'
  /** The account's S3 address, e.g. https://<account>.r2.cloudflarestorage.com */
  endpoint: string
  bucket: string
  /** The object's key within the bucket, not pre-encoded. Empty addresses the bucket itself. */
  key: string
  accessKeyId: string
  secretAccessKey: string
  /** How long the link may be used, in seconds (S3 allows up to 7 days). */
  expiresIn: number
  /** Extra query parameters to sign, such as response-content-disposition. */
  query?: Record<string, string>
  region?: string
  /** Fixed clock, for tests. */
  now?: Date
}

/** A link that works on its own until it expires. */
export function presign(input: PresignInput): string {
  const { method, bucket, key, accessKeyId, secretAccessKey } = input
  const region = input.region ?? R2_REGION
  const now = input.now ?? new Date()
  const { amzDate, dateStamp } = amzDates(now)
  // S3 refuses anything longer than seven days, and a link that has already
  // expired is useless; clamp rather than sign something that cannot work.
  const expiresIn = Math.max(1, Math.min(Math.floor(input.expiresIn), 7 * 24 * 60 * 60))

  const url = new URL(input.endpoint)
  const host = url.host
  const base = url.pathname.replace(/\/+$/, '')
  // An empty key means the bucket itself — that is what listing asks for.
  const canonicalUri = key === ''
    ? `${base}/${encodePart(bucket)}`
    : `${base}/${encodePart(bucket)}/${encodePath(key)}`
  const scope = `${dateStamp}/${region}/${SERVICE}/aws4_request`

  const params: Record<string, string> = {
    ...(input.query ?? {}),
    'X-Amz-Algorithm': ALGORITHM,
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresIn),
    'X-Amz-SignedHeaders': 'host',
  }
  const canonicalQuery = Object.keys(params).sort()
    .map(k => `${encodePart(k)}=${encodePart(params[k])}`)
    .join('&')

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')

  const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), SERVICE), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  return `${url.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`
}
