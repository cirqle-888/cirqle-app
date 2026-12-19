import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomTemplate, LibraryInput } from "@/lib/prompt-studio/types";
const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  read: vi.fn(),
  db: vi.fn(),
  groq: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("@/lib/permissions/check", () => ({
  requirePermission: mocks.guard,
  requireReadPermission: mocks.read,
  loadCurrentUser: vi.fn(),
}));
vi.mock("@/lib/scope/department-clients", () => ({ loadDepartmentClientScope: mocks.scope }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: mocks.db }));
vi.mock("@/lib/ai/groq", () => ({ callGroqText: mocks.groq }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import * as actions from "./actions";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: false, error: "Permission denied." });
  mocks.read.mockResolvedValue({ ok: false, error: "Permission denied." });
  // Everyone here sees every client, unless a test narrows it.
  mocks.scope.mockResolvedValue({ restricted: false, departmentIds: new Set(), clientIds: new Set() });
});
describe("Prompt Studio action authorization", () => {
  const calls: [string, () => Promise<unknown>][] = [
    ["prompt_studio.manage", () => actions.saveQuickLook({ name: "Test", template_key: "x", client_id: null, values: {}, style_id: null, language: "" })],
    ["prompt_studio.manage", () => actions.deleteQuickLook("id")],
    ["prompt_studio.manage", () => actions.saveClientCard("id", {})],
    ["prompt_studio.manage", () => actions.prepareLogoUpload("11111111-1111-4111-8111-111111111111", "logo.png", "image/png")],
    [
      "prompt_studio.manage",
      () => actions.saveCustomTemplate({} as CustomTemplate),
    ],
    ["prompt_studio.manage", () => actions.deleteCustomTemplate("id")],
    ["prompt_studio.view", () => actions.saveToLibrary({} as LibraryInput)],
    ["prompt_studio.view", () => actions.toggleFavorite("id")],
    ["prompt_studio.view", () => actions.deleteLibraryItem("id")],
    ["prompt_studio.view", () => actions.generateWithAI("prompt")],
  ];
  it.each(calls)(
    "requires %s before accessing storage or AI (%#)",
    async (permission, call) => {
      expect(await call()).toEqual({ ok: false, error: "Permission denied." });
      expect(mocks.guard).toHaveBeenCalledWith(permission);
      expect(mocks.db).not.toHaveBeenCalled();
      expect(mocks.groq).not.toHaveBeenCalled();
    },
  );
});
it("rejects a custom template with undeclared placeholders before writing", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  const result = await actions.saveCustomTemplate({
    id: "",
    key: "",
    name: "Test",
    category: "ad",
    purpose: "",
    useIn: "",
    usesClientCard: false,
    body: "{{need}}",
    fields: [],
  });
  expect(result.ok).toBe(false);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("loading a card for Copy for AI needs view permission (a read) before touching storage", async () => {
  expect(await actions.loadClientCard("11111111-1111-4111-8111-111111111111")).toEqual({ ok: false, error: "Permission denied." });
  expect(mocks.read).toHaveBeenCalledWith("prompt_studio.view");
  expect(mocks.db).not.toHaveBeenCalled();
});
it("Copy for AI gets the card, or null when the client has none yet", async () => {
  mocks.read.mockResolvedValue({ ok: true, employeeId: "actor" });
  mocks.scope.mockResolvedValue({ restricted: false, departmentIds: new Set(), clientIds: new Set() });
  const rows: Record<string, unknown> = { clients: { name: "Sea Star" }, prompt_client_cards: { card: { brand: "Sea Star" } } };
  const from = (table: string) => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table] ?? null, error: null }) };
    return q;
  };
  mocks.db.mockReturnValue({ from });
  const id = "11111111-1111-4111-8111-111111111111";
  expect(await actions.loadClientCard(id)).toEqual({ ok: true, data: { name: "Sea Star", card: { brand: "Sea Star" } } });
  delete rows.prompt_client_cards;
  expect(await actions.loadClientCard(id)).toEqual({ ok: true, data: { name: "Sea Star", card: null } });
  expect((await actions.loadClientCard("not-an-id")).ok).toBe(false);
  delete rows.clients;
  expect(await actions.loadClientCard(id)).toEqual({ ok: false, error: "Client not found." });
});
it("Copy for AI refuses a client outside the viewer's departments", async () => {
  mocks.read.mockResolvedValue({ ok: true, employeeId: "actor" });
  const mine = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  mocks.scope.mockResolvedValue({ restricted: true, departmentIds: new Set(["social"]), clientIds: new Set([mine]) });
  const from = () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { name: "X", card: { brand: "X" } }, error: null }) };
    return q;
  };
  mocks.db.mockReturnValue({ from });
  expect((await actions.loadClientCard(mine)).ok).toBe(true);
  expect(await actions.loadClientCard(other)).toEqual({ ok: false, error: "This client is not in your department." });
});
it("the Client cards picker lists only the viewer's clients, marking which have a card", async () => {
  expect(await actions.listCardClients()).toEqual({ ok: false, error: "Permission denied." });
  expect(mocks.db).not.toHaveBeenCalled();
  mocks.read.mockResolvedValue({ ok: true, employeeId: "actor" });
  const mine = "11111111-1111-4111-8111-111111111111";
  const bare = "33333333-3333-4333-8333-333333333333";
  const other = "22222222-2222-4222-8222-222222222222";
  mocks.scope.mockResolvedValue({ restricted: true, departmentIds: new Set(["social"]), clientIds: new Set([mine, bare]) });
  const rows: Record<string, unknown[]> = {
    clients: [
      { id: mine, name: "Sea Star", code: "C001" },
      { id: bare, name: "Kiswa", code: null },
      { id: other, name: "Hidden", code: "C009" },
    ],
    prompt_client_cards: [{ client_id: mine }, { client_id: other }],
  };
  const from = (table: string) => {
    const q = { select: () => q, eq: () => q, order: () => q, limit: async () => ({ data: rows[table], error: null }) };
    return q;
  };
  mocks.db.mockReturnValue({ from });
  expect(await actions.listCardClients()).toEqual({
    ok: true,
    data: [
      { id: mine, name: "Sea Star", code: "C001", hasCard: true },
      { id: bare, name: "Kiswa", code: "", hasCard: false },
    ],
  });
});
it("a logo upload takes images only, under that client's folder", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  const paths: string[] = [];
  const bucket = {
    createSignedUploadUrl: async (p: string) => { paths.push(p); return { data: { signedUrl: "https://s.example/put" }, error: null }; },
    getPublicUrl: (p: string) => ({ data: { publicUrl: `https://s.example/public/${p}` } }),
  };
  mocks.db.mockReturnValue({ storage: { createBucket: async () => ({}), from: () => bucket } });
  const id = "11111111-1111-4111-8111-111111111111";
  const bad = await actions.prepareLogoUpload(id, "logo.html", "text/html");
  expect(bad.ok).toBe(false);
  expect(paths).toEqual([]);
  expect((await actions.prepareLogoUpload("not-an-id", "logo.png", "image/png")).ok).toBe(false);
  const ok = await actions.prepareLogoUpload(id, "anything.html", "image/png");
  expect(ok.ok).toBe(true);
  expect(paths[0]).toMatch(new RegExp(`^logos/${id}/[0-9a-f-]{36}\\.png$`));
  expect(ok.data?.publicUrl).toContain(paths[0]);
});
it("a copy of a social template cannot be saved under a category the database refuses", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  const r = await actions.saveCustomTemplate({ id: "", key: "", name: "Copy", category: "social", purpose: "", useIn: "", usesClientCard: true, body: "{{need}}", fields: [{ key: "need", label: "Need", type: "textarea" }] });
  expect(r.ok).toBe(false);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("loading the library needs view permission (a read) before touching storage", async () => {
  expect(await actions.loadLibrary({})).toEqual({ ok: false, error: "Permission denied." });
  expect(mocks.read).toHaveBeenCalledWith("prompt_studio.view");
  expect(mocks.db).not.toHaveBeenCalled();
});
it("returns a friendly error for an empty AI response", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  mocks.groq.mockResolvedValue("   ");
  expect(await actions.generateWithAI("A short clip")).toEqual({
    ok: false,
    error: "The AI returned an empty answer. Please try again.",
  });
});
it("asks for plain text (not JSON) so long answers with quotes survive", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  mocks.groq.mockResolvedValue('```\nA "quoted" prompt\nline two\n```');
  expect(await actions.generateWithAI("A short clip")).toEqual({
    ok: true,
    data: 'A "quoted" prompt\nline two',
  });
  const [system, user, opts] = mocks.groq.mock.calls[0];
  expect(system).not.toMatch(/JSON/);
  expect(user).toBe("A short clip");
  expect(opts).toEqual({ maxTokens: 1500, temperature: 0.4 });
});

/** A chainable fake of the Supabase query builder; each from() gets the next result. */
function fakeDb(results: Record<string, unknown>[]) {
  const calls: { table: string; ops: [string, unknown[]][] }[] = [];
  let n = 0;
  return {
    calls,
    client: {
      from(table: string) {
        const entry = { table, ops: [] as [string, unknown[]][] };
        calls.push(entry);
        const result = results[n++] ?? { data: null, error: null };
        const q: Record<string, unknown> = {};
        for (const op of ["select", "insert", "update", "eq", "is", "in", "lt", "or", "order", "limit"])
          q[op] = (...args: unknown[]) => {
            entry.ops.push([op, args]);
            return q;
          };
        q.single = q.maybeSingle = () => Promise.resolve(result);
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
        return q;
      },
    },
  };
}
describe("Client Card saves never overwrite a newer card", () => {
  beforeEach(() => mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" }));
  it("updates only the version it was opened from", async () => {
    const db = fakeDb([{ data: { client_id: "c", card: {}, updated_at: "t2" }, error: null }]);
    mocks.db.mockReturnValue(db.client);
    const r = await actions.saveClientCard("c", { brand: "Seastar" }, "t1");
    expect(r.ok).toBe(true);
    expect(db.calls[0].ops).toContainEqual(["eq", ["updated_at", "t1"]]);
  });
  it("says someone else changed it when that version is gone", async () => {
    mocks.db.mockReturnValue(fakeDb([{ data: null, error: null }]).client);
    const r = await actions.saveClientCard("c", { brand: "Seastar" }, "t1");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Someone else changed this Client Card/);
  });
  it("a new card someone else created first is a conflict, not a crash", async () => {
    mocks.db.mockReturnValue(
      fakeDb([{ data: null, error: { code: "23505", message: "duplicate key" } }]).client,
    );
    const r = await actions.saveClientCard("c", { brand: "Seastar" }, null);
    expect(r.error).toMatch(/Someone else changed this Client Card/);
  });
});
describe("deleting a saved prompt", () => {
  it("the person who saved it can delete it", async () => {
    mocks.guard.mockResolvedValue({ ok: true, employeeId: "me", isAdmin: false });
    const db = fakeDb([{ data: { created_by: "me" }, error: null }, { data: null, error: null }]);
    mocks.db.mockReturnValue(db.client);
    expect(await actions.deleteLibraryItem("p1")).toEqual({ ok: true });
    expect(db.calls[1].ops[0][0]).toBe("update");
  });
  it("someone else's needs the manage permission", async () => {
    mocks.guard
      .mockResolvedValueOnce({ ok: true, employeeId: "me", isAdmin: false })
      .mockResolvedValueOnce({ ok: false, error: "Permission denied." });
    const db = fakeDb([{ data: { created_by: "other" }, error: null }]);
    mocks.db.mockReturnValue(db.client);
    const r = await actions.deleteLibraryItem("p1");
    expect(r.ok).toBe(false);
    expect(mocks.guard).toHaveBeenLastCalledWith("prompt_studio.manage");
    expect(db.calls).toHaveLength(1);
  });
});
it("rejects an over-long title or answer before writing", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  const row: LibraryInput = {
    client_id: null,
    template_key: "ad-video-clip",
    template_name: "Video clip",
    title: "x".repeat(201),
    inputs: {},
    prompt: "p",
    ai_result: null,
  };
  expect((await actions.saveToLibrary(row)).ok).toBe(false);
  expect((await actions.saveToLibrary({ ...row, title: null, ai_result: "x".repeat(100001) })).ok).toBe(false);
  expect(mocks.db).not.toHaveBeenCalled();
});
it("accepts a custom template with picture-card and tick-box fields", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  mocks.db.mockReturnValue(fakeDb([{ data: { id: "i", key: "custom-x" }, error: null }]).client);
  const r = await actions.saveCustomTemplate({
    id: "",
    key: "",
    name: "Offer text",
    category: "flyer",
    purpose: "",
    useIn: "",
    usesClientCard: true,
    body: "{{effect}} {{extras}}",
    fields: [
      { key: "effect", label: "Effect", type: "choice", preview: "text-effect", options: ["Neon glow", " "] },
      { key: "extras", label: "Extras", type: "multi", options: ["Glow"] },
    ],
  });
  expect(r.ok).toBe(true);
  expect(r.data?.fields[0].options).toEqual(["Neon glow"]);
});
it("accepts a custom template with tick boxes that are not in the body", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  mocks.db.mockReturnValue(fakeDb([{ data: { id: "i", key: "custom-y" }, error: null }]).client);
  const r = await actions.saveCustomTemplate({
    id: "",
    key: "",
    name: "Product",
    category: "flyer",
    purpose: "",
    useIn: "",
    usesClientCard: false,
    body: "Shadow: {{shadow|soft}}",
    fields: [
      { key: "shadowOn", label: "Change the shadow", type: "toggle" },
      { key: "shadow", label: "Choose", type: "select", options: ["Soft"], showIf: "shadowOn" },
    ],
  });
  expect(r.ok).toBe(true);
});

it("rejects malformed Quick looks before opening storage", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  const r = await actions.saveQuickLook({ name: " ", template_key: "flyer-product-direct", client_id: null, values: {}, style_id: null, language: "" });
  expect(r.ok).toBe(false);
  expect(mocks.db).not.toHaveBeenCalled();
});

it("saves reusable choices without the current product name", async () => {
  mocks.guard.mockResolvedValue({ ok: true, employeeId: "actor" });
  const insert = vi.fn((_row: { name: string; values: Record<string, string>; created_by: string }) => ({ select: () => ({ single: async () => ({ data: { id: "saved" }, error: null }) }) }));
  mocks.db.mockReturnValue({ from: () => ({ insert }) });
  const r = await actions.saveQuickLook({ name: " Team standard ", template_key: "flyer-product-direct", client_id: null, values: { product: "Rice", angleWords: "slightly left" }, style_id: null, language: "Malayalam" });
  expect(r.ok).toBe(true);
  const row = insert.mock.calls[0][0];
  expect(row.name).toBe("Team standard");
  expect(row.values.product).toBeUndefined();
  expect(row.values.angleWords).toBe("slightly left");
  expect(row.created_by).toBe("actor");
});
describe("only the clients and template groups of the person's departments", () => {
  const mine = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const refused = { ok: false, error: "This client is not in your department." };
  beforeEach(() => {
    mocks.guard.mockResolvedValue({ ok: true, employeeId: "me", isAdmin: false });
    mocks.read.mockResolvedValue({ ok: true, employeeId: "me" });
    mocks.scope.mockResolvedValue({ restricted: true, departmentIds: new Set(["dept-social"]), clientIds: new Set([mine]) });
  });

  it("will not save a card, a logo, a prompt or a Quick look for another department's client", async () => {
    const db = fakeDb([]);
    mocks.db.mockReturnValue(db.client);
    expect(await actions.saveClientCard(other, { brand: "X" }, null)).toEqual(refused);
    expect(await actions.prepareLogoUpload(other, "logo.png", "image/png")).toEqual(refused);
    expect(await actions.saveToLibrary({
      client_id: other, template_key: "social-ready-post", template_name: "Ready-to-post design",
      title: null, inputs: {}, prompt: "p", ai_result: null,
    })).toEqual(refused);
    expect(await actions.saveQuickLook({
      name: "Look", template_key: "social-ready-post", client_id: other, values: {}, style_id: null, language: "",
    })).toEqual(refused);
    expect(db.calls).toEqual([]);
  });

  it("still saves their own client's card", async () => {
    mocks.db.mockReturnValue(fakeDb([{ data: { client_id: mine, card: {}, updated_at: "t" }, error: null }]).client);
    expect((await actions.saveClientCard(mine, { brand: "Mine" }, null)).ok).toBe(true);
  });

  it("will not star or delete another department's saved prompt, or delete its Quick look", async () => {
    let db = fakeDb([{ data: { is_favorite: false, client_id: other }, error: null }]);
    mocks.db.mockReturnValue(db.client);
    expect(await actions.toggleFavorite("p1")).toEqual(refused);
    expect(db.calls).toHaveLength(1);
    db = fakeDb([{ data: { created_by: "me", client_id: other }, error: null }]);
    mocks.db.mockReturnValue(db.client);
    expect(await actions.deleteLibraryItem("p1")).toEqual(refused);
    expect(db.calls).toHaveLength(1);
    db = fakeDb([{ data: { client_id: other }, error: null }]);
    mocks.db.mockReturnValue(db.client);
    expect(await actions.deleteQuickLook("l1")).toEqual(refused);
    expect(db.calls).toHaveLength(1);
  });

  it("lists only their clients' saved prompts, made with their departments' templates", async () => {
    const db = fakeDb([
      { data: [{ slug: "social-media", name: "Social Media" }], error: null },
      { data: [
        { id: "mine", client_id: mine, template_key: "social-ready-post" },
        { id: "flyer", client_id: null, template_key: "flyer-text-effect" },
        { id: "fix", client_id: null, template_key: "fix-shorten-prompt" },
        { id: "gone", client_id: mine, template_key: "a-template-since-deleted" },
      ], error: null },
      { data: [], error: null },
    ]);
    mocks.db.mockReturnValue(db.client);
    const r = await actions.loadLibrary({});
    expect(r.data?.map((x) => x.id)).toEqual(["mine", "fix", "gone"]);
    expect(db.calls.map((c) => c.table)).toEqual(["service_categories", "prompt_library", "prompt_templates"]);
    expect(db.calls[1].ops).toContainEqual(["or", [`client_id.is.null,client_id.in.(${mine})`]]);
  });

  it("asking the library for another department's client returns nothing", async () => {
    const db = fakeDb([{ data: [], error: null }]);
    mocks.db.mockReturnValue(db.client);
    expect(await actions.loadLibrary({ clientId: other })).toEqual({ ok: true, data: [] });
    expect(db.calls.map((c) => c.table)).toEqual(["service_categories"]);
  });
});
