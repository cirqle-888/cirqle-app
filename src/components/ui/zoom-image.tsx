'use client'

import { usePinchZoom } from '@/lib/ui/use-pinch-zoom'

/**
 * A picture you can double-tap (or double-click), pinch and drag: the one
 * picture every full-screen preview shows. Give it a `key` per picture so the
 * next one starts unzoomed.
 */
export function ZoomImage({ src, alt, className = 'max-h-full max-w-full', onError, onZoomChange }: {
  src: string
  alt: string
  /** Size limits for the picture inside its stage. */
  className?: string
  onError?: () => void
  /** Told when the picture is zoomed in, and when it is back to fit. */
  onZoomChange?: (zoomed: boolean) => void
}) {
  const { ref, handlers } = usePinchZoom<HTMLImageElement>(onZoomChange)
  return (
    // Signed short-lived URL — next/image cannot optimize these.
    // eslint-disable-next-line @next/next/no-img-element
    <img ref={ref} src={src} alt={alt} draggable={false} onError={onError} {...handlers}
      className={`${className} cursor-zoom-in touch-none select-none object-contain will-change-transform`} />
  )
}
