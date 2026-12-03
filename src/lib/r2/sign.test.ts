import { describe, expect, it } from 'vitest'
import { presign } from './sign'

/**
 * These signatures were produced by botocore (Amazon's own signing code) for
 * exactly these inputs, then recorded here. A change to the signer that breaks
 * any of them breaks real uploads and downloads, so the case list covers the
 * filenames that trip encoding up: spaces, brackets, Malayalam, '+' and '&'.
 */
const ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'
const SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
const ENDPOINT = 'https://abc123def456.r2.cloudflarestorage.com'
const BUCKET = 'cirqle-chat-files'

const CASES = [
  {
    "method": "GET",
    "key": "abc/def/report.pdf",
    "expiresIn": 3600,
    "amzDate": "20261203T054915Z",
    "extra": {},
    "signature": "2a144c3ab8259dc54fd9a9a4f7878a2e4822d538ea520fd15f15ba7c9b2ea430"
  },
  {
    "method": "PUT",
    "key": "abc/def/report.pdf",
    "expiresIn": 900,
    "amzDate": "20261203T054916Z",
    "extra": {},
    "signature": "ff7f178e71d80d55ad112c061f251d38aa698e664ec4a0b0bfabeead23e2147c"
  },
  {
    "method": "GET",
    "key": "conv/uuid/my holiday photo (1).jpg",
    "expiresIn": 3600,
    "amzDate": "20261203T054916Z",
    "extra": {},
    "signature": "ef134c97f05424794e2248f54c98a633a0e9c2323088c458354ef902b270fd44"
  },
  {
    "method": "GET",
    "key": "conv/uuid/പദ്ധതി~2024.xlsx",
    "expiresIn": 60,
    "amzDate": "20261203T054916Z",
    "extra": {},
    "signature": "91d76d7dd5c7e6d9c7a61fe1910ee0d39af52fe6dc8ca739450206ca3f5ac041"
  },
  {
    "method": "GET",
    "key": "conv/uuid/a+b&c=d!'()*.zip",
    "expiresIn": 120,
    "amzDate": "20261203T054916Z",
    "extra": {},
    "signature": "9290eb55924851f1d5920ed2f934dd0871280b84522a7029cec83635b3ad4553"
  },
  {
    "method": "HEAD",
    "key": "conv/uuid/file.bin",
    "expiresIn": 300,
    "amzDate": "20261203T054916Z",
    "extra": {},
    "signature": "af601531c7336b861e06d4cdb94390c48da4e7491aceb2cd0d5ebf74c796318b"
  },
  {
    "method": "GET",
    "key": "conv/u/x.pdf",
    "expiresIn": 3600,
    "amzDate": "20261203T054916Z",
    "extra": {
      "response-content-disposition": "attachment; filename=\"my file.pdf\""
    },
    "signature": "2b135d7b857cb8bb6bf2a3a72dee8e71aafda5fbebf7237065b890b1660f052d"
  }
] as const

function dateOf(amzDate: string): Date {
  const d = amzDate
  return new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`)
}

function sign(c: typeof CASES[number]): string {
  const url = presign({
    method: c.method as 'GET' | 'PUT' | 'HEAD',
    endpoint: ENDPOINT, bucket: BUCKET, key: c.key,
    accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY,
    expiresIn: c.expiresIn, query: c.extra, now: dateOf(c.amzDate),
  })
  return new URL(url).searchParams.get('X-Amz-Signature') ?? ''
}

describe('presign', () => {
  it.each(CASES.map(c => [`${c.method} ${c.key}`, c] as const))('signs %s as botocore does', (_name, c) => {
    expect(sign(c)).toBe(c.signature)
  })

  it('puts the bucket and key in the path, and the key is encoded', () => {
    const url = new URL(presign({
      method: 'GET', endpoint: ENDPOINT, bucket: BUCKET, key: 'conv/id/my file.pdf',
      accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY, expiresIn: 60,
    }))
    expect(url.pathname).toBe(`/${BUCKET}/conv/id/my%20file.pdf`)
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
  })

  it('never signs a link that lives longer than seven days', () => {
    const url = new URL(presign({
      method: 'GET', endpoint: ENDPOINT, bucket: BUCKET, key: 'k',
      accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY, expiresIn: 999_999_999,
    }))
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(7 * 24 * 60 * 60))
  })

  it('signs a different link for a different key', () => {
    const base = { method: 'GET' as const, endpoint: ENDPOINT, bucket: BUCKET, expiresIn: 60,
      accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY, now: dateOf('20260101T000000Z') }
    expect(presign({ ...base, key: 'a' })).not.toBe(presign({ ...base, key: 'b' }))
  })
})
