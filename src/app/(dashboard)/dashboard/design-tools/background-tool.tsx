'use client'
/* eslint-disable @next/next/no-img-element -- blob: and data: pictures made in the browser; nothing for next/image to optimise */

import { useEffect, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PANEL, PictureDrop, download } from './shared'

/** A checkerboard, so a transparent background is visible. */
const CHECKER = { backgroundImage: 'repeating-conic-gradient(#e5e7eb 0% 25%, #ffffff 0% 50%)', backgroundSize: '16px 16px' }

export default function BackgroundTool() {
  const [name, setName] = useState('')
  const [before, setBefore] = useState('')
  const [after, setAfter] = useState<{ url: string; blob: Blob } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => () => { if (after) URL.revokeObjectURL(after.url) }, [after])

  const take = async (file: File) => {
    setError(''); setAfter(null); setName(file.name)
    setBefore(URL.createObjectURL(file))
    setBusy(true)
    try {
      // The same on-device model the Portfolio uses: free, private, ~18 MB the first time.
      const { removeBackground } = await import('@/lib/images/remove-background')
      const blob = await removeBackground(file)
      setAfter({ url: URL.createObjectURL(blob), blob })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The background could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  const base = (name || 'image').replace(/\.[^.]+$/, '')

  return (
    <div className="space-y-4">
      <div className={PANEL}>
        <PictureDrop onFile={take} note="Best for one product or person on a plain background. The first time downloads about 18 MB; after that it takes a few seconds." />
        {error && <p className="text-sm text-destructive mt-2">{error}</p>}
      </div>
      {before && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className={PANEL}>
            <p className="text-xs text-muted-foreground mb-2">Before</p>
            <img src={before} alt="Original picture" className="w-full max-h-[50vh] object-contain rounded-lg" />
          </div>
          <div className={PANEL}>
            <p className="text-xs text-muted-foreground mb-2">After</p>
            <div className="rounded-lg overflow-hidden min-h-40 grid place-items-center" style={CHECKER}>
              {busy && <span className="text-sm text-muted-foreground inline-flex items-center gap-2 p-6"><Loader2 className="w-4 h-4 animate-spin" /> Removing the background…</span>}
              {after && <img src={after.url} alt="Picture with the background removed" className="w-full max-h-[50vh] object-contain" />}
            </div>
            {after && (
              <div className="flex justify-end mt-3">
                <Button size="sm" onClick={() => download(after.blob, `${base}-no-background.png`)}><Download className="w-4 h-4 mr-1.5" /> PNG</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
