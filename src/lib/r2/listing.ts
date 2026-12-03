/**
 * Reading an S3 "list objects" answer.
 *
 * R2 replies in XML, and the only questions asked of it are how many objects
 * there are, how much room they take, and whether there is more to come. That
 * is small enough to read directly and not worth an XML library.
 */

export interface ListingPage {
  objects: number
  bytes: number
  /** Where the next page starts, when the answer was cut short. */
  next: string | null
}

function firstTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match ? match[1] : null
}

/** Decodes the five entities XML may use. */
function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export function readListingPage(xml: string): ListingPage {
  let objects = 0
  let bytes = 0
  // Only the <Size> inside a <Contents> counts: a listing can also carry
  // <CommonPrefixes>, and a key is free to contain the text "<Size>" itself.
  for (const [, entry] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    objects += 1
    const size = Number(firstTag(entry, 'Size') ?? '0')
    if (Number.isFinite(size)) bytes += size
  }
  const truncated = (firstTag(xml, 'IsTruncated') ?? 'false').trim() === 'true'
  const token = firstTag(xml, 'NextContinuationToken')
  return { objects, bytes, next: truncated && token ? unescapeXml(token.trim()) : null }
}
