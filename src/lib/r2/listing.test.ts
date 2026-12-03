import { describe, expect, it } from 'vitest'
import { readListingPage } from './listing'

const page = (entries: string, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult><Name>cirqle-chat-files</Name>${entries}${extra}</ListBucketResult>`
const entry = (key: string, size: number) =>
  `<Contents><Key>${key}</Key><LastModified>2026-12-03T09:00:00.000Z</LastModified><Size>${size}</Size></Contents>`

describe('readListingPage', () => {
  it('counts the objects and adds up their size', () => {
    const xml = page(entry('a/b/one.pdf', 1024) + entry('a/c/two.zip', 2048))
    expect(readListingPage(xml)).toEqual({ objects: 2, bytes: 3072, next: null })
  })

  it('reads nothing from an empty bucket', () => {
    expect(readListingPage(page(''))).toEqual({ objects: 0, bytes: 0, next: null })
  })

  it('says where the next page starts when the answer was cut short', () => {
    const xml = page(entry('a/one.pdf', 10), '<IsTruncated>true</IsTruncated><NextContinuationToken>1/abc+def==</NextContinuationToken>')
    expect(readListingPage(xml).next).toBe('1/abc+def==')
  })

  it('does not ask for more when the answer was complete', () => {
    const xml = page(entry('a/one.pdf', 10), '<IsTruncated>false</IsTruncated><NextContinuationToken>unused</NextContinuationToken>')
    expect(readListingPage(xml).next).toBeNull()
  })

  it('unescapes the token, which is not plain text', () => {
    const xml = page('', '<IsTruncated>true</IsTruncated><NextContinuationToken>a&amp;b&lt;c</NextContinuationToken>')
    expect(readListingPage(xml).next).toBe('a&b<c')
  })

  it('is not fooled by a key that contains the markup it looks for', () => {
    const xml = page(entry('a/&lt;Size&gt;999&lt;/Size&gt;.pdf', 5))
    expect(readListingPage(xml)).toEqual({ objects: 1, bytes: 5, next: null })
  })

  it('ignores folder groupings, which have no size of their own', () => {
    const xml = page(entry('a/one.pdf', 7), '<CommonPrefixes><Prefix>b/</Prefix></CommonPrefixes>')
    expect(readListingPage(xml)).toEqual({ objects: 1, bytes: 7, next: null })
  })
})
