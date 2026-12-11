'use client'
/* eslint-disable @next/next/no-img-element -- blob: and data: pictures made in the browser; nothing for next/image to optimise */

import { useEffect, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import AppSelect from '@/components/ui/app-select'
import { SIZE_PRESETS, FORMATS, placeImage, formatBytes, outName, type FitMode, type OutFormat } from '@/lib/design-tools/sizes'
import { PANEL, Field, PictureDrop, loadImage, download } from './shared'

const GROUPS = [...new Set(SIZE_PRESETS.map(p => p.group))]

export default function ResizeTool() {
  const [file, setFile] = useState<File | null>(null)
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [presetId, setPresetId] = useState('ig-portrait')
  const [mode, setMode] = useState<FitMode>('fill')
  const [focusY, setFocusY] = useState(50)
  const [border, setBorder] = useState('#FFFFFF')
  const [format, setFormat] = useState<OutFormat>('image/jpeg')
  const [quality, setQuality] = useState(85)
  const [out, setOut] = useState<{ url: string; blob: Blob } | null>(null)
  const [error, setError] = useState('')

  const preset = SIZE_PRESETS.find(p => p.id === presetId) ?? SIZE_PRESETS[0]
  const fmt = FORMATS.find(f => f.id === format) ?? FORMATS[0]

  useEffect(() => () => { if (out) URL.revokeObjectURL(out.url) }, [out])

  const take = async (f: File) => {
    setError('')
    try { setImg(await loadImage(f)); setFile(f) } catch (e) { setError(e instanceof Error ? e.message : 'This picture could not be opened.') }
  }

  const rect = useMemo(() => img ? placeImage(img.naturalWidth, img.naturalHeight, preset.w, preset.h, mode, 0.5, focusY / 100) : null, [img, preset, mode, focusY])

  // Redraw the result whenever a choice changes, then let it be downloaded.
  useEffect(() => {
    if (!img || !rect) return
    let live = true
    const c = document.createElement('canvas')
    c.width = preset.w; c.height = preset.h
    const ctx = c.getContext('2d')
    if (!ctx) return
    // JPG has no transparency: give fitted pictures a real border colour.
    if (mode === 'fit' || format === 'image/jpeg') { ctx.fillStyle = border; ctx.fillRect(0, 0, c.width, c.height) }
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h)
    c.toBlob(b => {
      if (!live || !b) return
      setOut({ url: URL.createObjectURL(b), blob: b })
    }, format, format === 'image/png' ? undefined : quality / 100)
    return () => { live = false }
  }, [img, rect, preset, mode, border, format, quality])

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className={PANEL + ' space-y-3'}>
        <PictureDrop onFile={take} note="A poster, photo or banner. It never leaves this device." />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Field label="Size">
          <AppSelect value={presetId} onChange={e => setPresetId(e.target.value)} aria-label="Size">
            {GROUPS.map(g => (
              <optgroup key={g} label={g}>
                {SIZE_PRESETS.filter(p => p.group === g).map(p => <option key={p.id} value={p.id}>{p.label} · {p.w}×{p.h}</option>)}
              </optgroup>
            ))}
          </AppSelect>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="How it fits">
            <AppSelect value={mode} onChange={e => setMode(e.target.value as FitMode)} aria-label="Fit">
              <option value="fill">Fill and crop</option>
              <option value="fit">Show all, add a border</option>
            </AppSelect>
          </Field>
          <Field label={mode === 'fit' ? 'Border colour' : 'Background (JPG)'}>
            <input type="color" className="h-9 w-full rounded-lg border border-border bg-secondary" value={border} onChange={e => setBorder(e.target.value)} />
          </Field>
        </div>
        {mode === 'fill' && (
          <Field label={`Keep in view: ${focusY < 34 ? 'top' : focusY > 66 ? 'bottom' : 'middle'}`}>
            <input type="range" min={0} max={100} value={focusY} onChange={e => setFocusY(+e.target.value)} className="w-full accent-[var(--primary)]" aria-label="Crop position" />
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="File type">
            <AppSelect value={format} onChange={e => setFormat(e.target.value as OutFormat)} aria-label="File type">
              {FORMATS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </AppSelect>
          </Field>
          {format !== 'image/png' && (
            <Field label={`Quality: ${quality}%`}>
              <input type="range" min={50} max={100} value={quality} onChange={e => setQuality(+e.target.value)} className="w-full accent-[var(--primary)]" aria-label="Quality" />
            </Field>
          )}
        </div>
      </div>

      <div className={PANEL + ' flex flex-col gap-3'}>
        {out
          ? <img src={out.url} alt="Resized picture" className="w-full max-h-[60vh] object-contain rounded-lg border border-border bg-secondary" />
          : <div className="aspect-square rounded-lg border border-dashed border-border grid place-items-center text-sm text-muted-foreground">The result shows here</div>}
        {out && file && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground tabular-nums">{preset.w}×{preset.h} · {formatBytes(out.blob.size)} <span className="opacity-70">(was {formatBytes(file.size)})</span></span>
            <Button size="sm" onClick={() => download(out.blob, outName(file.name, preset.id, fmt.ext))}><Download className="w-4 h-4 mr-1.5" /> Download</Button>
          </div>
        )}
      </div>
    </div>
  )
}
