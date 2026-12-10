'use client'

/**
 * The sticker library: one per person, kept on the server (chat_stickers) and
 * cached here for the session so the composer and the reaction picker share it.
 *
 * Adding a sticker: paste one copied from WhatsApp (Desktop or Web: right-click
 * a sticker → Copy), pick sticker files, or save one someone sent in a chat.
 */

import { KEEP_FOREVER } from '@/lib/storage/upload-options'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { ClipboardPaste, Loader2, Pencil, Plus, Sticker as StickerIcon, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import {
  createStickerUpload, deleteSticker, listMyStickers, saveSticker, saveStickerFromAttachment, type Sticker,
} from '@/app/(dashboard)/dashboard/chat/sticker-actions'
import { MAX_STICKER_BYTES, isStickerMime } from '@/lib/chat/stickers'

// ── The shared library (module cache + subscribers) ─────────────────────────

let library: Sticker[] | null = null
let loading: Promise<void> | null = null
let lastError = ''
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
function setLibrary(next: Sticker[]) { library = next; emit() }

function load(force = false): Promise<void> {
  if (loading && !force) return loading
  loading = listMyStickers().then(res => {
    if (res.ok) { lastError = ''; setLibrary(res.data) } else { lastError = res.error; emit() }
  }).catch(() => { lastError = 'Could not load your stickers.'; emit() }).finally(() => { loading = null })
  return loading
}

/** Width and height of a picture file, or null when the browser cannot read it. */
export async function pictureSize(file: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bmp = await createImageBitmap(file)
    const size = { width: bmp.width, height: bmp.height }
    bmp.close()
    return size
  } catch {
    return new Promise(resolve => {
      const url = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => { resolve({ width: img.naturalWidth, height: img.naturalHeight }); URL.revokeObjectURL(url) }
      img.onerror = () => { resolve(null); URL.revokeObjectURL(url) }
      img.src = url
    })
  }
}

/** Upload one picture file into my library. */
export async function addStickerFile(file: Blob): Promise<{ ok: true; sticker: Sticker } | { ok: false; error: string }> {
  const type = (file.type || '').toLowerCase()
  if (!isStickerMime(type)) return { ok: false, error: 'A sticker must be a WebP, PNG, GIF or JPEG picture.' }
  if (file.size > MAX_STICKER_BYTES) return { ok: false, error: 'A sticker must be under 1 MB.' }
  const prep = await createStickerUpload({ mimeType: type, sizeBytes: file.size })
  if (!prep.ok) return { ok: false, error: prep.error }
  const { error } = await createClient().storage.from('chat-attachments')
    .uploadToSignedUrl(prep.data.storagePath, prep.data.token, file, { contentType: type, ...KEEP_FOREVER })
  if (error) return { ok: false, error: error.message }
  const size = await pictureSize(file)
  const saved = await saveSticker({ storagePath: prep.data.storagePath, mimeType: type, width: size?.width, height: size?.height })
  if (!saved.ok) return { ok: false, error: saved.error }
  setLibrary([saved.data, ...(library ?? []).filter(s => s.id !== saved.data.id)])
  return { ok: true, sticker: saved.data }
}

/** Save a sticker (or small picture) from a chat message into my library. */
export async function saveAttachmentAsSticker(attachmentId: string): Promise<{ ok: true; sticker: Sticker } | { ok: false; error: string }> {
  const res = await saveStickerFromAttachment(attachmentId)
  if (!res.ok) return { ok: false, error: res.error }
  setLibrary([res.data, ...(library ?? []).filter(s => s.id !== res.data.id)])
  return { ok: true, sticker: res.data }
}

/** Move a sticker to the front (just used). */
export function bumpSticker(id: string) {
  if (!library) return
  const s = library.find(x => x.id === id)
  if (s) setLibrary([s, ...library.filter(x => x.id !== id)])
}

export function useMyStickers() {
  const stickers = useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => library,
    () => null,
  )
  const error = useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => lastError,
    () => '',
  )
  useEffect(() => { if (library === null) void load() }, [])
  const remove = useCallback(async (id: string) => {
    const before = library ?? []
    setLibrary(before.filter(s => s.id !== id))
    const res = await deleteSticker(id)
    if (!res.ok) setLibrary(before)
    return res.ok
  }, [])
  return { stickers, error, remove, reload: () => load(true) }
}

/** Picture files on the clipboard (the Paste button), where the browser allows reading it. */
async function clipboardPictures(): Promise<Blob[]> {
  const read = (navigator.clipboard as Clipboard | undefined)?.read
  if (!read) return []
  const items = await navigator.clipboard.read()
  const out: Blob[] = []
  for (const item of items) {
    const type = item.types.find(t => t.startsWith('image/'))
    if (type) out.push(await item.getType(type))
  }
  return out
}

// ── The panel ───────────────────────────────────────────────────────────────

export function StickerPanel({ onPick, className = '' }: {
  onPick: (sticker: Sticker) => void
  className?: string
}) {
  const { stickers, error, remove } = useMyStickers()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  // Read after mount: the server cannot know whether this browser can read the clipboard.
  const canPaste = useSyncExternalStore(
    () => () => {},
    () => !!navigator.clipboard && 'read' in navigator.clipboard,
    () => false,
  )

  const addAll = async (files: Blob[]) => {
    if (!files.length) { setNote('No picture found. Copy a sticker first.'); return }
    setBusy(true); setNote('')
    let added = 0
    for (const f of files) {
      const res = await addStickerFile(f)
      if (res.ok) added++
      else setNote(res.error)
    }
    setBusy(false)
    if (added) setNote(added === 1 ? 'Sticker added.' : `${added} stickers added.`)
  }

  const paste = async () => {
    try { await addAll(await clipboardPictures()) } catch { setNote('The browser did not allow reading the clipboard. Paste into the message box instead.') }
  }

  const cell = 'relative flex aspect-square items-center justify-center rounded-xl p-1 transition-transform hover:bg-muted active:scale-95'
  return (
    <div className={`w-full ${className}`}>
      <div className="flex items-center gap-1 border-b border-border px-2 pb-1.5">
        <p className="flex-1 px-1 text-xs font-semibold">My stickers</p>
        {canPaste && (
          <button type="button" onClick={() => void paste()} disabled={busy} title="Add the sticker you copied"
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-muted px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50">
            <ClipboardPaste className="h-3.5 w-3.5" /> Paste
          </button>
        )}
        <label title="Add sticker files" className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-muted px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground ${busy ? 'pointer-events-none opacity-50' : ''}`}>
          <Plus className="h-3.5 w-3.5" /> Add
          <input type="file" accept="image/webp,image/png,image/gif,image/jpeg" multiple className="sr-only"
            onChange={e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void addAll(files) }} />
        </label>
        {!!stickers?.length && (
          <button type="button" onClick={() => setEditing(v => !v)} aria-pressed={editing} title={editing ? 'Done' : 'Remove stickers'}
            className={`inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium ${editing ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground'}`}>
            {editing ? 'Done' : <Pencil className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>
      <div className="h-52 overflow-y-auto overscroll-contain px-2 py-2">
        {busy && <p className="mb-2 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Adding…</p>}
        {(note || error) && <p className="mb-2 px-1 text-[11px] text-muted-foreground">{note || error}</p>}
        {stickers === null && !error ? (
          <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>
        ) : !stickers?.length ? (
          <div className="flex flex-col items-center gap-2 px-3 py-4 text-center text-xs text-muted-foreground">
            <StickerIcon className="h-8 w-8 opacity-50" />
            <p>No stickers yet.</p>
            <p>Copy a sticker in WhatsApp Desktop or Web, then paste it in the message box or tap Paste. You can also add sticker files, or press and hold a sticker someone sent and choose Save sticker.</p>
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-1">
            {stickers.map(s => (
              <button key={s.id} type="button" className={cell}
                aria-label={editing ? 'Remove sticker' : 'Send sticker'}
                onClick={() => { if (editing) void remove(s.id); else onPick(s) }}>
                {/* Signed short-lived URL; next/image cannot optimise it. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={s.url} alt="" className="h-full w-full object-contain" loading="lazy" draggable={false} />
                {editing && <span className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-white shadow"><X className="h-3 w-3" /></span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
