'use client'

import { createContext, useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Users2 } from 'lucide-react'

/**
 * The @ list for a text box other than the main message box — editing a
 * message. Same rules as the message box: the box shows a person as the
 * writer may see them, and `toWireMentions` turns that back into the CQID
 * when the text leaves.
 */

export interface PickPerson { employeeId: string; name: string; cqid: string }
export interface PickGroup { slug: string; name: string }

/**
 * Who can be @mentioned in the open chat, for the edit box inside a message.
 * A context, so a message row (drawn again only when its own message changes)
 * does not need the member list passed in: only an open edit box reads it.
 */
export const MentionTargets = createContext<{
  people: PickPerson[]
  groups?: PickGroup[]
  mask: (name?: string | null, cqid?: string | null) => string
} | null>(null)

/**
 * The word being typed after an @, up to the caret, or null when the caret is
 * not in one. An @ inside a word (an email address) does not count.
 */
export function mentionTokenAt(value: string, caret: number): string | null {
  const upTo = value.slice(0, caret)
  const at = upTo.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && !/\s/.test(upTo[at - 1])) return null
  const token = upTo.slice(at + 1)
  if (token.includes('\n') || token.length > 24) return null
  return token
}

/** The text with the @word before the caret replaced by `@label `, and where the caret goes after it. */
export function insertMentionAt(value: string, caret: number, label: string): { text: string; caret: number } {
  const at = value.slice(0, caret).lastIndexOf('@')
  if (at < 0) return { text: value, caret }
  const before = `${value.slice(0, at)}@${label} `
  // Do not leave two spaces when the text after the caret already starts with one.
  const after = value.slice(caret).replace(/^ /, '')
  return { text: before + after, caret: before.length }
}

/** Keep the text box focused (and the phone's keyboard up) when a button is pressed. */
export const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault()

type Option = { kind: 'group'; slug: string } | { kind: 'person'; person: PickPerson }

export function useMentionPicker({ value, setValue, taRef, people, groups, mask }: {
  value: string
  setValue: (next: string) => void
  taRef: RefObject<HTMLTextAreaElement | null>
  people: PickPerson[]
  /** Departments, for a group chat. Undefined in a direct chat: no group mentions there. */
  groups?: PickGroup[]
  mask: (name?: string | null, cqid?: string | null) => string
}): {
  /** Call after every change of the text, with the caret. */
  track: (next: string, caret: number) => void
  /** Call first in the box's keydown; true when the list used the key. */
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean
  list: ReactNode
  open: boolean
} {
  const [query, setQuery] = useState<string | null>(null)
  const [pick, setPick] = useState(0)

  const options = useMemo<Option[]>(() => {
    if (query === null) return []
    const q = query.toLowerCase()
    const gs = groups
      ? [{ slug: 'everyone', name: 'Everyone in this chat' }, ...groups]
        .filter(g => !q || g.slug.includes(q) || g.name.toLowerCase().includes(q)).slice(0, 4)
        .map(g => ({ kind: 'group' as const, slug: g.slug }))
      : []
    const ps = people
      .filter(p => !q || mask(p.name, p.cqid).toLowerCase().includes(q) || p.cqid.toLowerCase().includes(q))
      .slice(0, 6)
      .map(p => ({ kind: 'person' as const, person: p }))
    return [...gs, ...ps]
  }, [query, groups, people, mask])

  const open = options.length > 0
  const at = Math.min(pick, Math.max(0, options.length - 1))

  const track = (next: string, caret: number) => { setQuery(mentionTokenAt(next, caret)); setPick(0) }

  const choose = (o: Option) => {
    const ta = taRef.current
    const caret = ta?.selectionStart ?? value.length
    const label = o.kind === 'group' ? o.slug : mask(o.person.name, o.person.cqid)
    const out = insertMentionAt(value, caret, label)
    setValue(out.text)
    setQuery(null)
    // After React has written the new text: the caret goes right after the name, not to the end.
    requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(out.caret, out.caret) })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || e.nativeEvent.isComposing) return false
    if (e.key === 'ArrowDown') { e.preventDefault(); setPick((at + 1) % options.length); return true }
    if (e.key === 'ArrowUp') { e.preventDefault(); setPick((at - 1 + options.length) % options.length); return true }
    if ((e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') { e.preventDefault(); choose(options[at]); return true }
    if (e.key === 'Escape') { e.preventDefault(); setQuery(null); return true }
    return false
  }

  const list = open ? (
    <div role="listbox" aria-label="Mentions" className="absolute bottom-full left-0 z-30 mb-1 max-h-[min(40dvh,16rem)] w-[min(18rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-border bg-background text-foreground shadow-lg">
      {options.map((o, i) => {
        const label = o.kind === 'group' ? `@${o.slug}` : mask(o.person.name, o.person.cqid)
        return (
          // Pressing a row must not take the focus from the box: on a phone that closes the keyboard.
          <button key={o.kind === 'group' ? `g:${o.slug}` : o.person.employeeId} type="button" role="option" aria-selected={i === at}
            onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => choose(o)} onMouseEnter={() => setPick(i)}
            className={`flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted ${i === at ? 'bg-muted' : ''}`}>
            {o.kind === 'group'
              ? <span className="flex h-6 w-6 items-center justify-center rounded-full bg-violet-500/20 text-violet-400"><Users2 className="h-3.5 w-3.5" /></span>
              : <span className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[10px] font-medium">{/^CQID/i.test(label) ? label.slice(-2) : label.slice(0, 2).toUpperCase()}</span>}
            <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
            {o.kind === 'group'
              ? <span className="truncate text-xs text-muted-foreground">{o.slug === 'everyone' ? 'everyone' : 'department'}</span>
              : label !== o.person.cqid && <span className="text-xs text-muted-foreground">{o.person.cqid}</span>}
          </button>
        )
      })}
    </div>
  ) : null

  return { track, onKeyDown, list, open }
}
