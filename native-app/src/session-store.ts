/**
 * Where the sign-in is kept: the phone's own safe (Android Keystore, iOS
 * Keychain), not a plain file. The safe is meant for small values, so the
 * session is stored in pieces.
 *
 * A new session is written beside the old one and only then named as the
 * current one. Closing the app half way leaves the old session whole.
 */
export interface Safe {
  getItemAsync(key: string): Promise<string | null>
  setItemAsync(key: string, value: string): Promise<void>
  deleteItemAsync(key: string): Promise<void>
}
export interface OldStore {
  getItem(key: string): Promise<string | null>
  removeItem(key: string): Promise<void>
}

/** Some iPhones refuse values over 2,048 bytes. A piece never holds more than this many characters, all of them ASCII. */
export const PIECE = 1800

// The session is JSON that may hold any letter: escaped to ASCII, one character is one byte.
const toAscii = (s: string) => s.replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

const parseHead = (head: string | null) => {
  const m = /^([ab]):(\d{1,3})$/.exec(head ?? '')
  return m ? { side: m[1], count: Number(m[2]) } : null
}

export function createSessionStore(safe: Safe, old: OldStore) {
  const name = (key: string) => key.replace(/[^\w.-]/g, '_')
  const piece = (key: string, side: string, i: number) => `${name(key)}.${side}.${i}`
  const drop = async (key: string, side: string, count: number) => {
    for (let i = 0; i < count; i++) await safe.deleteItemAsync(piece(key, side, i))
  }

  async function read(key: string): Promise<string | null> {
    const head = parseHead(await safe.getItemAsync(name(key)))
    if (!head) return null
    const parts: string[] = []
    for (let i = 0; i < head.count; i++) {
      const p = await safe.getItemAsync(piece(key, head.side, i))
      if (p === null) return null
      parts.push(p)
    }
    return parts.join('')
  }

  async function write(key: string, value: string) {
    const before = parseHead(await safe.getItemAsync(name(key)))
    const side = before?.side === 'a' ? 'b' : 'a'
    const text = toAscii(value)
    const count = Math.max(1, Math.ceil(text.length / PIECE))
    for (let i = 0; i < count; i++) await safe.setItemAsync(piece(key, side, i), text.slice(i * PIECE, (i + 1) * PIECE))
    await safe.setItemAsync(name(key), `${side}:${count}`)
    if (before) await drop(key, before.side, before.count)
  }

  return {
    async getItem(key: string): Promise<string | null> {
      const kept = await read(key)
      if (kept !== null) return kept
      // App 0.1 kept the session in a plain file: move it here once, so nobody has to sign in again.
      const plain = await old.getItem(key)
      if (plain === null) return null
      await write(key, plain)
      await old.removeItem(key)
      return plain
    },
    async setItem(key: string, value: string) {
      await write(key, value)
      await old.removeItem(key)
    },
    async removeItem(key: string) {
      const head = parseHead(await safe.getItemAsync(name(key)))
      await safe.deleteItemAsync(name(key))
      if (head) await drop(key, head.side, head.count)
      await old.removeItem(key)
    },
  }
}
