'use client'

import { useRef, useState, type ReactNode } from 'react'
import { ImageUp } from 'lucide-react'

export const INPUT = 'w-full h-9 px-3 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'
export const AREA = 'w-full px-3 py-2 rounded-lg bg-secondary text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary'
export const PANEL = 'rounded-xl border border-border bg-card p-4'

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-muted-foreground mb-1">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground mt-1">{hint}</span>}
    </label>
  )
}

/** Save a blob or a data URL as a file. */
export function download(data: Blob | string, name: string) {
  const url = typeof data === 'string' ? data : URL.createObjectURL(data)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Copy text, falling back quietly when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { return false }
}

/** Load a picture file into an <img> so it can be drawn on a canvas. */
export function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be opened as a picture.')) }
    img.src = url
  })
}

/** A drop zone that also opens the file picker, for one picture. */
export function PictureDrop({ onFile, note }: { onFile: (f: File) => void; note?: string }) {
  const ref = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (files: FileList | null) => { const f = files?.[0]; if (f && f.type.startsWith('image/')) onFile(f) }
  return (
    <div
      onDragOver={e => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); take(e.dataTransfer.files) }}
      className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${over ? 'border-primary bg-primary/5' : 'border-border'}`}>
      <ImageUp className="w-6 h-6 mx-auto text-muted-foreground mb-2" />
      <button type="button" onClick={() => ref.current?.click()} className="text-sm font-medium text-primary underline-offset-2 hover:underline">
        Choose a picture
      </button>
      <span className="text-sm text-muted-foreground"> or drop it here</span>
      {note && <p className="text-xs text-muted-foreground mt-1">{note}</p>}
      <input ref={ref} type="file" accept="image/*" className="hidden" onChange={e => { take(e.target.files); e.target.value = '' }} />
    </div>
  )
}
