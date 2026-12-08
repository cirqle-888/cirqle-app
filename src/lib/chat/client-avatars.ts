/**
 * Chat pictures made for clients: 512×512, the logo centred with room around
 * it on its own background colour, ready for the rounded-square tile. The files are in public/client-avatars/<client id>.png. A client
 * listed here shows that picture on its chat; any other shows the logo from
 * its client card (made for designs, so drawn smaller inside the tile).
 */
const MADE = new Set([
  '87b1a0c4-5f99-4801-98fe-479d4f8fb205', // Elara Luxe Perfume
  '966247df-1aab-4a4d-a73c-07721ccd3676', // Hyper Happy Mart
  '3beeafe1-64db-4fb6-98e0-7017082cd38d', // Sea Star Catering and Hotel
  '1a5e1234-cfdb-480f-968c-38abd961480a', // Zaiwa Nuts
  'd86942ed-cb00-4b12-ac00-3188ad5f7412', // Orange Hypermarket
  'ad414e85-1c30-42c9-9391-2a7b8e2dc4ed', // Bathery Supermarket
])

/** Pictures made for internal channels, by conversation id (same folder). */
const ROOMS = new Set([
  '2dfbfad2-bb31-4c92-894b-669cc1918dfa', // Planning Room
  '4635f869-aefa-437b-8a18-f0641e551019', // Creative Studio
  '9a107a60-f37c-44c4-b3ee-065ee7a2f85c', // Flyer Press
  'e22cf2c0-fa7b-4721-91be-e9f0f5b4db48', // Accounts Desk
])

export const CLIENT_AVATAR_DIR = '/client-avatars/'

/** The chat picture made for this client, or null. */
export function clientAvatar(clientId: string | null | undefined): string | null {
  return clientId && MADE.has(clientId) ? `${CLIENT_AVATAR_DIR}${clientId}.png` : null
}

/** The chat picture made for this channel, or null. */
export function roomAvatar(conversationId: string | null | undefined): string | null {
  return conversationId && ROOMS.has(conversationId) ? `${CLIENT_AVATAR_DIR}${conversationId}.png` : null
}

/** A picture made to fill the whole tile (its breathing room is in the picture). */
export function isFullBleedAvatar(url: string): boolean {
  return url.startsWith(CLIENT_AVATAR_DIR) || url.includes('/room-pictures/')
}
