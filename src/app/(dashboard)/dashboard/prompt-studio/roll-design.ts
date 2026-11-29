import {
  shuffleValues,
  rollOf,
  avoidFrom,
  RECENT_ROLLS,
} from "@/lib/prompt-studio/shuffle";
import type { PromptTemplate } from "@/lib/prompt-studio/types";

/**
 * Shuffle in the browser: a new random design for a template that lists
 * `shuffle` fields. The client's last few rolls are kept in this browser and
 * skipped, so one client never gets the same stage or colours twice running.
 */
export function rollDesign(
  t: PromptTemplate,
  current: Record<string, string>,
  clientId: string,
): Record<string, string> {
  const key = `prompt-studio-shuffle:${t.key}:${clientId || "team"}`;
  let recent: Record<string, string>[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(saved)) recent = saved;
  } catch {
    /* Storage may be disabled. */
  }
  const next = shuffleValues(t, current, { avoid: avoidFrom(recent) });
  try {
    localStorage.setItem(key, JSON.stringify([rollOf(t, next), ...recent].slice(0, RECENT_ROLLS)));
  } catch {
    /* Storage may be full or disabled. */
  }
  return next;
}
