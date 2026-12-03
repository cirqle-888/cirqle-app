/**
 * CQID-first employee display.
 *
 * An employee's real name is private: people are identified by `CQID00X`.
 * The one exception is deliberate and admin-controlled — Settings → Name
 * visibility maps, per viewer, whose names they may see. Those names (and
 * only those) reach the browser through PermissionProvider, which registers
 * them here with setVisibleNames(); displayEmployee() then shows the name for
 * a mapped CQID and the CQID for everyone else. Nothing a row carries in a
 * `name` field is ever shown — only the mapping decides.
 *
 * The strongest protection is upstream: do not load `name` from the database
 * at all (scripts/check-name-privacy.mjs fails the build on a new read). This
 * helper is the second line — if a name does arrive in a row, it still is not
 * shown.
 */
export interface EmployeeLike {
  cqid?: string | null
  /** Accepted for compatibility with older row shapes. Never read. */
  name?: string | null
}

let visible: Readonly<Record<string, string>> = {}

/** The names this viewer may see, by CQID. Set by PermissionProvider; empty on the server. */
export function setVisibleNames(names: Readonly<Record<string, string>> | null | undefined): void {
  visible = names ?? {}
}

/** What to call a person: their name if this viewer may see it, else the CQID. */
export function nameFor(cqid: string | null | undefined): string {
  if (!cqid) return '—'
  return visible[cqid] ?? cqid
}

export function displayEmployee(
  emp: EmployeeLike | null | undefined,
  _opts?: { revealNames?: boolean; canReveal?: boolean },
): string {
  void _opts // accepted for older call sites; the mapping alone decides
  return nameFor(emp?.cqid)
}

/** The CQID beside a name, when a name is shown — so the identifier is never lost. */
export function employeeTooltip(
  emp: EmployeeLike | null | undefined,
  _opts?: { revealNames?: boolean; canReveal?: boolean },
): string {
  void _opts
  const cqid = emp?.cqid
  return cqid && visible[cqid] ? cqid : ''
}
