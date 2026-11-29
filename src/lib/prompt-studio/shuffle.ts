/**
 * Prompt Studio — Shuffle: a fresh random design from a template's option lists.
 *
 * A template lists the fields Shuffle may pick (`PromptTemplate.shuffle`). Each
 * of them is a select whose options are the "deck" for one part of the design
 * (backdrop, stage, lettering…). A roll picks one option per field, skipping
 * the ones used in the client's last few rolls so two weeks in a row never
 * look alike. Pure functions: the random source is passed in for tests.
 */
import type { PromptTemplate } from './types'

export type Rand = () => number

export interface ShuffleOptions {
  /** Field key → values to skip (recent rolls). Skipped only while other options remain. */
  avoid?: Record<string, string[]>
  /** Only fill fields that are empty; filled ones are kept (the connector uses this). */
  onlyEmpty?: boolean
  /** Field keys to keep as they are (the user locked them). */
  keep?: string[]
  rand?: Rand
}

/** The fields of a template that Shuffle picks, with their options. */
export function shuffleFields(t: PromptTemplate) {
  return (t.shuffle || [])
    .map(k => t.fields.find(f => f.key === k))
    .filter((f): f is NonNullable<typeof f> => !!f && !!f.options?.length)
}

/** One random option, skipping `avoid` and the current value while anything else is left. */
export function pick(options: string[], avoid: string[] = [], rand: Rand = Math.random): string {
  const fresh = options.filter(o => !avoid.includes(o))
  const pool = fresh.length ? fresh : options
  return pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))]
}

/** A new set of values with every shuffle field rolled (or only the empty ones). */
export function shuffleValues(t: PromptTemplate, values: Record<string, string>, opts: ShuffleOptions = {}): Record<string, string> {
  const next = { ...values }
  for (const f of shuffleFields(t)) {
    const current = (values[f.key] ?? '').trim()
    if (opts.keep?.includes(f.key)) continue
    if (opts.onlyEmpty && current) continue
    const avoid = [...(opts.avoid?.[f.key] || []), ...(current ? [current] : [])]
    next[f.key] = pick(f.options!, avoid, opts.rand)
  }
  return next
}

/** The shuffle part of a set of values, to remember as a recent roll. */
export function rollOf(t: PromptTemplate, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of shuffleFields(t)) if (values[f.key]) out[f.key] = values[f.key]
  return out
}

/** Field key → values used in these recent rolls, ready for `avoid`. */
export function avoidFrom(recent: Record<string, string>[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const roll of recent) for (const [k, v] of Object.entries(roll)) (out[k] ||= []).push(v)
  return out
}

/** How many recent rolls per client are remembered and avoided. */
export const RECENT_ROLLS = 3
