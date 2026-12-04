/** `@social-media` — how a department is written in a mention. */
export function departmentSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** Does a message's metadata @mention this person? */
export function mentionsMe(metadata: unknown, employeeId: string): boolean {
  const list = (metadata as { mentions?: unknown } | null)?.mentions
  return Array.isArray(list) && list.includes(employeeId)
}
