/**
 * The logic behind the app's standard dropdown (components/ui/select.tsx),
 * kept free of the DOM so it can be tested on its own: reading a native
 * <select>'s <option>/<optgroup> children, the change event its onChange
 * handlers expect, search, and where the arrow keys land.
 */
import { Children, Fragment, isValidElement, type ChangeEvent, type ReactNode } from 'react'

export interface SelectOption {
  value: string
  label: string
  disabled: boolean
  /** <option hidden>: never listed, but still the label when it is the value (a placeholder). */
  hidden: boolean
  /** The <optgroup> label it sits under. */
  group?: string
}

/** The text inside an <option>: strings and numbers, however they are nested. */
export function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

interface OptionProps {
  children?: ReactNode
  value?: unknown
  label?: unknown
  disabled?: boolean
  hidden?: boolean
}

/** The options of a native-style select's children, in order, with groups flattened. */
export function optionsFrom(
  children: ReactNode,
  group?: string,
  groupDisabled = false,
  out: SelectOption[] = [],
): SelectOption[] {
  Children.forEach(children, child => {
    if (!isValidElement<OptionProps>(child)) return
    const p = child.props
    if (child.type === Fragment) {
      optionsFrom(p.children, group, groupDisabled, out)
    } else if (child.type === 'optgroup') {
      optionsFrom(p.children, p.label == null ? undefined : String(p.label), groupDisabled || !!p.disabled, out)
    } else if (child.type === 'option') {
      // As the browser does: no value attribute means the text is the value.
      const text = textOf(p.children).replace(/\s+/g, ' ').trim()
      const label = text || (p.label == null ? '' : String(p.label))
      out.push({
        value: p.value == null ? label : String(p.value),
        label,
        disabled: groupDisabled || !!p.disabled,
        hidden: !!p.hidden,
        group,
      })
    }
  })
  return out
}

/**
 * What a native select's onChange receives, for handlers written for one:
 * e.target.value (and name, id, selectedIndex), with the usual event methods.
 */
export function changeEvent(
  value: string,
  info: { name?: string; id?: string; index: number },
): ChangeEvent<HTMLSelectElement> {
  const target = {
    value, name: info.name ?? '', id: info.id ?? '', type: 'select-one', selectedIndex: info.index,
    blur() {}, focus() {},
  }
  return {
    target, currentTarget: target, type: 'change', bubbles: true, cancelable: false,
    defaultPrevented: false, eventPhase: 2, isTrusted: true, timeStamp: Date.now(),
    nativeEvent: typeof Event === 'function' ? new Event('change', { bubbles: true }) : undefined,
    preventDefault() {}, stopPropagation() {}, persist() {},
    isDefaultPrevented: () => false, isPropagationStopped: () => false,
  } as unknown as ChangeEvent<HTMLSelectElement>
}

/** Above this many options the list gets a search box; short lists stay plain. */
export const SEARCH_FROM = 9

/** The options the open list shows: none hidden, and only those matching the search. */
export function shownOptions(options: readonly SelectOption[], query: string): SelectOption[] {
  const q = query.trim().toLowerCase()
  return options.filter(o => !o.hidden && (!q || o.label.toLowerCase().includes(q)))
}

/** The tallest the open list gets: a search box over a list that scrolls past 240px. */
export const PANEL_MAX_H = 300

/** About how tall the open list will be (rows, group titles, search box), so a short one opens below the box when it fits. */
export function panelHeight(list: readonly SelectOption[], searchable: boolean): number {
  const groups = new Set(list.map(o => o.group).filter(Boolean)).size
  return Math.min(PANEL_MAX_H, (searchable ? 50 : 0) + 10 + list.length * 36 + groups * 26)
}

const usable = (o: SelectOption | undefined) => !!o && !o.disabled

/** The first (or, from the end, last) option that can be picked; -1 when none can. */
export function firstUsable(list: readonly SelectOption[], fromEnd = false): number {
  if (fromEnd) {
    for (let i = list.length - 1; i >= 0; i--) if (usable(list[i])) return i
    return -1
  }
  return list.findIndex(o => !o.disabled)
}

/**
 * Where the arrow keys (by ±1) or Page Up/Down (by ±8) land: the nearest
 * option that can be picked in that direction, stopping at the ends.
 */
export function step(list: readonly SelectOption[], from: number, by: number): number {
  if (from < 0) return firstUsable(list, by < 0)
  const dir = Math.sign(by)
  let landed = from
  for (let i = from + dir, moved = 0; i >= 0 && i < list.length; i += dir) {
    if (!usable(list[i])) continue
    landed = i
    if (++moved >= Math.abs(by)) break
  }
  return landed
}

/** Type-to-jump in a short list: the next option, after `from`, whose label starts with `typed`. */
export function matchFrom(list: readonly SelectOption[], typed: string, from: number): number {
  const t = typed.toLowerCase()
  if (!t) return from
  for (let k = 1; k <= list.length; k++) {
    const i = (Math.max(from, -1) + k) % list.length
    if (usable(list[i]) && list[i].label.toLowerCase().startsWith(t)) return i
  }
  return from
}
