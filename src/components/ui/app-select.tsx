'use client'

import { cn } from '@/lib/utils'
import Select, { FIELD_LOOK, type SelectProps } from './select'

// ─── AppSelect ────────────────────────────────────────────────────────────────
// The app's standard dropdown (./select) with the field look AppSelect has
// always had, inside its own wrapper: `wrapperClassName` sizes the wrapper and
// the box fills it, as before. Its list is the standard panel, not the
// operating system's menu.
// Usage:
//   <AppSelect value={x} onChange={e => setX(e.target.value)}>
//     <option value="a">Option A</option>
//   </AppSelect>

interface AppSelectProps extends SelectProps {
  wrapperClassName?: string
}

export default function AppSelect({ className, wrapperClassName, ...props }: AppSelectProps) {
  return (
    <div className={cn('relative', wrapperClassName)}>
      <Select {...props} className={cn(FIELD_LOOK, className)} />
    </div>
  )
}
