'use client'
/* eslint-disable @next/next/no-img-element -- blob: and data: pictures made in the browser; nothing for next/image to optimise */

import { useState } from 'react'
import { Copy, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { dominantColours, harmonies, fromHex, textOn, type Swatch } from '@/lib/design-tools/palette'
import { PANEL, INPUT, Field, PictureDrop, loadImage, copyText } from './shared'

export default function PaletteTool() {
  const [src, setSrc] = useState('')
  const [swatches, setSwatches] = useState<Swatch[]>([])
  const [base, setBase] = useState('#D7261E')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')

  const take = async (file: File) => {
    setError('')
    try {
      const img = await loadImage(file)
      // 160 px is plenty to find the main colours, and fast on any phone.
      const scale = Math.min(1, 160 / Math.max(img.naturalWidth, img.naturalHeight))
      const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale))
      const c = document.createElement('canvas')
      c.width = w; c.height = h
      const ctx = c.getContext('2d')
      if (!ctx) throw new Error('This browser cannot read the picture.')
      ctx.drawImage(img, 0, 0, w, h)
      const found = dominantColours(ctx.getImageData(0, 0, w, h).data, 6)
      setSrc(img.src)
      setSwatches(found)
      if (found[0]) setBase(found[0].hex)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This picture could not be read.')
    }
  }

  const copy = async (text: string) => { if (await copyText(text)) { setCopied(text); setTimeout(() => setCopied(''), 1500) } }
  const allHex = swatches.map(s => s.hex).join(', ')
  const sets = harmonies(base)

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-[300px_minmax(0,1fr)]">
        <div className={PANEL + ' space-y-3'}>
          <PictureDrop onFile={take} note="A logo, a shop photo or a sample the client sent." />
          {src && <img src={src} alt="The picture the colours came from" className="w-full max-h-56 object-contain rounded-lg border border-border bg-secondary" />}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <div className={PANEL}>
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold">Main colours</h3>
            {swatches.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => copy(allHex)}>
                {copied === allHex ? <Check className="w-4 h-4 mr-1.5" /> : <Copy className="w-4 h-4 mr-1.5" />} Copy all
              </Button>
            )}
          </div>
          {swatches.length === 0
            ? <p className="text-sm text-muted-foreground">Add a picture to see its colours, biggest first. Tap a colour to copy its code, then paste it in the Client Card or Figma.</p>
            : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {swatches.map(s => (
                  <button key={s.hex} type="button" onClick={() => { copy(s.hex); setBase(s.hex) }}
                    className="h-20 rounded-lg border border-border text-left p-2 flex flex-col justify-end transition-transform active:scale-[0.98]"
                    style={{ background: s.hex, color: textOn(s.rgb) }} aria-label={`Copy ${s.hex}`}>
                    <span className="text-sm font-semibold tabular-nums">{copied === s.hex ? 'Copied' : s.hex}</span>
                    <span className="text-xs opacity-80">{Math.round(s.share * 100)}% of the picture</span>
                  </button>
                ))}
              </div>
            )}
        </div>
      </div>

      <div className={PANEL}>
        <div className="flex flex-wrap items-end gap-3 mb-3">
          <h3 className="text-sm font-semibold mr-auto">Colours that go with</h3>
          <Field label="Colour">
            <div className="flex gap-2">
              <input type="color" aria-label="Pick a colour" className="h-9 w-12 rounded-lg border border-border bg-secondary" value={fromHex(base) ? base : '#000000'} onChange={e => setBase(e.target.value.toUpperCase())} />
              <input className={INPUT + ' w-28'} value={base} onChange={e => setBase(e.target.value)} aria-label="Colour code" />
            </div>
          </Field>
        </div>
        {sets.length === 0
          ? <p className="text-sm text-muted-foreground">Type a colour code like #D7261E.</p>
          : (
            <div className="space-y-2">
              {sets.map(set => (
                <div key={set.name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 items-center">
                  <span className="text-sm">{set.name}</span>
                  <div className="flex h-10 rounded-lg overflow-hidden border border-border">
                    {set.colours.map((c, i) => {
                      const rgb = fromHex(c)!
                      return (
                        <button key={c + i} type="button" onClick={() => copy(c)} className="flex-1 grid place-items-center text-[11px] font-medium tabular-nums"
                          style={{ background: c, color: textOn(rgb) }} aria-label={`Copy ${c}`}>
                          {copied === c ? 'Copied' : c}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
      </div>
    </div>
  )
}
