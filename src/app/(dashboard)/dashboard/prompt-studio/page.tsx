import { redirect } from "next/navigation";
import { createAdminClient, fetchAll } from "@/lib/supabase/server";
import { loadCurrentUser, hasPermission } from "@/lib/permissions/check";
import {
  LIBRARY_PAGE,
  type CustomTemplate,
  type SavedCard,
  type StudioClient,
  type LibraryItem,
} from "@/lib/prompt-studio/types";
import {
  STYLE_TEMPLATE_KEY,
  styleFromAnswer,
  type SavedStyle,
} from "@/lib/prompt-studio/style";
import PromptStudioClient from "./prompt-studio-client";
import { TEMPLATES } from "@/lib/prompt-studio/templates";
import { loadStudioScope } from "@/lib/prompt-studio/scope";
import { canSeeSaved, canUseClient, canUseGroup } from "@/lib/prompt-studio/departments";
import type { SavedQuickLook } from "@/lib/prompt-studio/quick-looks";

export const dynamic = "force-dynamic";

export default async function PromptStudioPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const me = await loadCurrentUser();
  if (!hasPermission(me, "prompt_studio.view")) redirect("/dashboard");
  // "Copy for AI" on a client's page links here as ?client=<id>&tab=cards.
  // "Make creative" on a plan item, request or task links here as
  // ?client=<id>&template=<key>; the post itself comes through browser storage.
  const sp = searchParams ? await searchParams : undefined;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || "";
  const db = createAdminClient();
  // Probe directly: fetchAll caches missing tables and intentionally suppresses PGRST205.
  // Two trips where there used to be five. The first carries the four "is it
  // installed" probes together with what is needed either way (the clients
  // and the viewer's scope); the second carries everything saved in Prompt
  // Studio, and is skipped on a database that does not have its tables yet.
  const tableMissing = (e: { code?: string; message?: string } | null) =>
    !!e && /PGRST205|does not exist|schema cache/i.test(`${e.code} ${e.message}`);
  const probesReady = Promise.all(
    ["prompt_client_cards", "prompt_templates", "prompt_library", "prompt_quick_looks"].map((table) =>
      db.from(table).select("id").limit(1),
    ),
  );
  const clientsReady = (async () =>
    fetchAll(
      db
        .from("clients")
        .select("id, name, phone, address")
        .eq("is_active", true)
        .order("name"),
    ))();
  const scopeReady = (async () => loadStudioScope(db, me, { groups: true }))();
  // The probes are judged first; a failure in the other two is reported when
  // they are awaited below, not as a stray rejection beside the probes' error.
  clientsReady.catch(() => undefined);
  scopeReady.catch(() => undefined);
  const probes = await probesReady;
  const missing = probes.some((r) => tableMissing(r.error));
  const unexpected = probes.find((r) => r.error && !tableMissing(r.error));
  if (unexpected?.error)
    throw new Error("Could not load Prompt Studio. Please try again.");
  const none = { data: [], error: null };
  const [clients, cards, templates, library, styles, looks] = await Promise.all([
    clientsReady,
    missing
      ? none
      : fetchAll(
          db.from("prompt_client_cards").select("client_id, card, updated_at"),
        ),
    missing
      ? none
      : fetchAll(
          db
            .from("prompt_templates")
            .select("*")
            .is("deleted_at", null)
            .order("name"),
        ),
    missing
      ? none
      : db
          .from("prompt_library")
          .select("*")
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(LIBRARY_PAGE),
    missing
      ? none
      : db
          .from("prompt_library")
          .select("id, title, ai_result, client_id")
          .eq("template_key", STYLE_TEMPLATE_KEY)
          .is("deleted_at", null)
          .not("ai_result", "is", null)
          .order("created_at", { ascending: false })
          .limit(100),
    missing
      ? none
      : db.from("prompt_quick_looks")
          .select("id, name, template_key, client_id, values, style_id, language")
          .is("deleted_at", null).order("name"),
  ]);
  if ([clients, cards, templates, library, styles].some((r) => r.error))
    throw new Error("Could not load Prompt Studio data. Please try again.");
  const scope = await scopeReady;
  const visibleClients = (clients.data as StudioClient[]).filter((c) => canUseClient(scope, c.id));
  const visibleCards = (cards.data as SavedCard[]).filter((c) => canUseClient(scope, c.client_id));
  if (looks.error) throw new Error("Could not load Quick looks. Please try again.");
  const allCustom: CustomTemplate[] = templates.data.map((t) => ({
    id: t.id,
    key: t.key,
    name: t.name,
    category: t.category,
    purpose: t.purpose || "",
    useIn: t.use_in || "",
    usesClientCard: t.uses_client_card,
    fields: t.fields,
    body: t.body,
    based_on: t.based_on,
  }));
  const custom = allCustom.filter((t) => canUseGroup(scope, t.category));
  const known = [...TEMPLATES, ...allCustom];
  return (
    <PromptStudioClient
      initialQuickLooks={((looks.data || []) as SavedQuickLook[]).filter((l) => canSeeSaved(scope, l, known))}
      clients={visibleClients}
      initialCards={visibleCards}
      initialTemplates={custom}
      initialLibrary={((library.data || []) as LibraryItem[]).filter((r) => canSeeSaved(scope, r, known))}
      groups={scope.groups}
      departments={scope.departments}
      restricted={!!scope.clientIds}
      installed={!missing}
      canManage={hasPermission(me, "prompt_studio.manage") && !me?.isViewAs}
      myId={me?.employeeId ?? null}
      initialStyles={((styles.data || []) as { id: string; title: string | null; ai_result: string; client_id: string | null }[])
        .filter((r) => canUseClient(scope, r.client_id))
        .map(
        (r): SavedStyle => ({
          id: r.id,
          title: r.title || styleFromAnswer(r.ai_result).name,
          recipe: styleFromAnswer(r.ai_result).recipe,
        }),
      )}
      aiEnabled={!!process.env.GROQ_API_KEY}
      initialClientId={one(sp?.client)}
      initialTab={one(sp?.tab)}
      initialTemplateKey={one(sp?.template)}
    />
  );
}
