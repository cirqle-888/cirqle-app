/**
 * Links the team shares all day — Figma files, Google Drive documents, Canva
 * designs — whose pages give a poor or empty preview to a plain fetch (sign-in
 * walls, app shells). This names the site from the address alone, so a bubble
 * always gets a tidy card with the right badge even when nothing else could
 * be read. Pure: the fetching lives in ./link-preview.
 */

export type KnownBrand = 'figma' | 'google' | 'canva'

export interface KnownSite {
  brand: KnownBrand
  /** Shown as the card's badge: "Figma", "Google Sheets"… */
  site: string
  /** Title to show when the page itself tells us nothing. */
  fallbackTitle: string
  /** Figma's oEmbed endpoint for this link, when the file is shareable. */
  oembed?: string
}

export function knownSite(rawUrl: string): KnownSite | null {
  let url: URL
  try { url = new URL(rawUrl) } catch { return null }
  const host = url.hostname.replace(/^www\./, '').toLowerCase()
  const path = url.pathname

  if (host === 'figma.com') {
    const kind = /^\/(board|file|design|proto|slides|deck|make)\//.exec(path)?.[1] ?? null
    const fallbackTitle = kind === 'board' ? 'FigJam board' : kind === 'proto' ? 'Figma prototype' : kind === 'slides' || kind === 'deck' ? 'Figma slides' : 'Figma design'
    return {
      brand: 'figma', site: 'Figma', fallbackTitle,
      oembed: `https://www.figma.com/api/oembed?url=${encodeURIComponent(url.toString())}`,
    }
  }
  if (host === 'docs.google.com') {
    const app = /^\/(document|spreadsheets|presentation|forms)\//.exec(path)?.[1]
    const map: Record<string, [string, string]> = {
      document: ['Google Docs', 'Google Doc'], spreadsheets: ['Google Sheets', 'Google Sheet'],
      presentation: ['Google Slides', 'Google Slides deck'], forms: ['Google Forms', 'Google Form'],
    }
    const [site, fallbackTitle] = (app && map[app]) ?? ['Google Docs', 'Google document']
    return { brand: 'google', site, fallbackTitle }
  }
  if (host === 'drive.google.com') {
    const folder = /\/drive\/(?:u\/\d+\/)?folders\//.test(path)
    return { brand: 'google', site: 'Google Drive', fallbackTitle: folder ? 'Drive folder' : 'Drive file' }
  }
  if (host === 'canva.com') {
    return { brand: 'canva', site: 'Canva', fallbackTitle: 'Canva design' }
  }
  return null
}

/** The lines of a Figma oEmbed answer we use. */
export function previewFromOembed(data: unknown, url: string, known: KnownSite): { url: string; title: string; description: string | null; image: string | null; site: string; brand: KnownBrand } | null {
  if (!data || typeof data !== 'object') return null
  const d = data as { title?: unknown; thumbnail_url?: unknown; provider_name?: unknown }
  const title = typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 200) : null
  if (!title) return null
  let image: string | null = null
  if (typeof d.thumbnail_url === 'string') {
    try { const u = new URL(d.thumbnail_url); image = u.protocol === 'https:' ? u.toString() : null } catch { image = null }
  }
  return { url, title, description: null, image, site: known.site, brand: known.brand }
}
