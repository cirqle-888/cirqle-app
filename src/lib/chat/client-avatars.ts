/**
 * Chat pictures made for clients: 512×512, full-bleed, ready to be cut into a
 * circle. The files are in public/client-avatars/<client id>.png. A client
 * listed here shows that picture on its chat; any other shows the logo from
 * its client card (made for designs, so drawn smaller inside the circle).
 */
const MADE = new Set([
  '87b1a0c4-5f99-4801-98fe-479d4f8fb205', // Elara Luxe Perfume
  '966247df-1aab-4a4d-a73c-07721ccd3676', // Hyper Happy Mart
  '3beeafe1-64db-4fb6-98e0-7017082cd38d', // Sea Star Catering and Hotel
  '1a5e1234-cfdb-480f-968c-38abd961480a', // Zaiwa Nuts
  'd86942ed-cb00-4b12-ac00-3188ad5f7412', // Orange Hypermarket
  'ad414e85-1c30-42c9-9391-2a7b8e2dc4ed', // Bathery Supermarket
])

export const CLIENT_AVATAR_DIR = '/client-avatars/'

/** The chat picture made for this client, or null. */
export function clientAvatar(clientId: string | null | undefined): string | null {
  return clientId && MADE.has(clientId) ? `${CLIENT_AVATAR_DIR}${clientId}.png` : null
}

/** A picture made to fill the whole circle (no padding around it). */
export function isFullBleedAvatar(url: string): boolean {
  return url.startsWith(CLIENT_AVATAR_DIR)
}
