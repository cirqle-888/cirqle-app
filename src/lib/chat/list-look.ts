/**
 * How the chat list column is coloured. 'match' follows the app theme (light
 * list in light mode, dark in dark mode) and is the default; the other two are
 * fixed tints the user can pick from the list's More menu.
 */
export type ListLook = 'match' | 'indigo' | 'lavender'

export const LIST_LOOKS: { id: ListLook; label: string; hint: string }[] = [
  { id: 'match', label: 'Match app theme', hint: 'Light or dark with the app' },
  { id: 'lavender', label: 'Lavender', hint: 'Soft light violet' },
  { id: 'indigo', label: 'Indigo night', hint: 'Deep purple-blue' },
]

export const DEFAULT_LIST_LOOK: ListLook = 'match'
export const LIST_LOOK_KEY = 'chat-list-look'

export function parseListLook(raw: string | null | undefined): ListLook {
  return raw === 'indigo' || raw === 'lavender' || raw === 'match' ? raw : DEFAULT_LIST_LOOK
}

export function loadListLook(): ListLook {
  if (typeof window === 'undefined') return DEFAULT_LIST_LOOK
  try { return parseListLook(localStorage.getItem(LIST_LOOK_KEY)) } catch { return DEFAULT_LIST_LOOK }
}

export function saveListLook(look: ListLook) {
  try { localStorage.setItem(LIST_LOOK_KEY, look) } catch { /* private mode */ }
}
