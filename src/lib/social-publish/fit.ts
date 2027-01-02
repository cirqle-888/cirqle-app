/**
 * "Fit to 4:5": a poster that is taller than Instagram's 4:5 limit (the usual
 * 3:4 design, 1080 × 1440) made into a 4:5 picture by CROPPING a band off the
 * top and/or bottom. Never by padding: a flat strip added to the sides showed
 * as a visible band on a live post (Sea Star, 31 Dec 2026).
 *
 * Which band is cut is `y`, from 0 (keep the top, cut only the bottom) to 1
 * (keep the bottom, cut only the top); 0.5 cuts evenly. The sheet picks the
 * place where the design is plainest (bestCropY over per-row detail scores),
 * shows the result, and the person can move it. The same `y` is what the
 * server cuts (rendition.ts), so the preview is what goes out.
 *
 * Pure: no I/O, used by the sheet, the planner and the server.
 */

import { FIT_MAX_CUT, fitHeight, canFit45 } from './capabilities'

export { FIT_MAX_CUT, fitHeight, canFit45 }

export interface FitRect { left: number; top: number; width: number; height: number }

export function clampY(y: unknown): number {
  const n = typeof y === 'number' && Number.isFinite(y) ? y : 0.5
  return Math.min(1, Math.max(0, n))
}

/** The part of the picture that is kept, in its own pixels (upright). Null when no crop applies. */
export function cropRect(width: number, height: number, y: number): FitRect | null {
  const keep = fitHeight(width, height)
  if (keep == null) return null
  const top = Math.round(clampY(y) * (height - keep))
  return { left: 0, top, width, height: keep }
}

/** The picture's size once fitted (unchanged when no crop applies). */
export function fittedSize(width: number | null | undefined, height: number | null | undefined, fit: boolean): { width: number | null | undefined; height: number | null | undefined } {
  if (!fit || !width || !height) return { width, height }
  const keep = fitHeight(width, height)
  return keep == null ? { width, height } : { width, height: keep }
}

/**
 * Where to cut so the least detail is lost. `rows` is a detail score per row
 * (top to bottom, any scale: 0 = flat background); `keep` is how many rows
 * stay. Answers `y` in 0..1. Ties go to the even cut (0.5).
 */
export function bestCropY(rows: number[], keep: number): number {
  const n = rows.length
  const cut = n - keep
  if (n === 0 || cut <= 0) return 0.5
  const prefix = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + Math.max(0, rows[i] || 0)
  const total = prefix[n]
  let best = Math.round(cut / 2)
  let bestLost = Infinity
  for (let o = 0; o <= cut; o++) {
    // Rows [0, o) and [o + keep, n) are cut.
    const lost = prefix[o] + (total - prefix[o + keep])
    if (lost < bestLost - 1e-9 || (Math.abs(lost - bestLost) <= 1e-9 && Math.abs(o - cut / 2) < Math.abs(best - cut / 2))) {
      bestLost = lost
      best = o
    }
  }
  return best / cut
}

/**
 * Whether the cut at `y` takes away real design (text, a logo, a face) rather
 * than plain background: true when a cut row is at least a quarter as busy as
 * the busiest rows of the design. The sheet then asks the person to check.
 */
export function cutsDetail(rows: number[], keep: number, y: number): boolean {
  const n = rows.length
  const cut = n - keep
  if (n === 0 || cut <= 0) return false
  const o = Math.round(clampY(y) * cut)
  const sorted = [...rows].sort((a, b) => b - a)
  const busy = sorted[Math.floor(n * 0.1)] ?? 0
  if (busy <= 0) return false
  const limit = busy * 0.25
  for (let i = 0; i < n; i++) {
    if (i >= o && i < o + keep) continue
    if (rows[i] > limit) return true
  }
  return false
}

/**
 * A detail score per row from RGBA pixels (a small copy of the picture is
 * enough): how much the colours in the row differ from one another. A plain
 * or gradient background scores near 0; text and pictures score high.
 */
export function rowDetail(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): number[] {
  const out: number[] = new Array(height).fill(0)
  for (let yy = 0; yy < height; yy++) {
    let sum = 0, sumSq = 0, edges = 0
    let prev = -1
    for (let x = 0; x < width; x++) {
      const i = (yy * width + x) * 4
      const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
      sum += l; sumSq += l * l
      if (prev >= 0) edges += Math.abs(l - prev)
      prev = l
    }
    const mean = sum / width
    const sd = Math.sqrt(Math.max(0, sumSq / width - mean * mean))
    out[yy] = sd + edges / width
  }
  return out
}
