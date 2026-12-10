"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Combobox from "@/components/ui/combobox";
import Header from "@/components/layout/header";
import { copyToClipboard } from "@/lib/clipboard";
import { useToast, ToastContainer } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { TEMPLATES, CATEGORIES } from "@/lib/prompt-studio/templates";
import {
  CLIENT_CARD_FIELDS,
  CARD_GROUPS,
  CARD_PREFILL_FROM_CLIENT,
} from "@/lib/prompt-studio/client-card";
import { COLOR_USE_OPTIONS, swatches } from "@/lib/prompt-studio/colors";
import { CopyForAi } from "@/components/prompt-studio/copy-for-ai";
import { LogoUpload } from "./logo-upload";
import { LogoCopy } from "./logo-copy";
import { shortList } from "@/lib/prompt-studio/departments";
import { CardFillPanel } from "./card-fill-panel";
import { ImportPlanButton } from "@/components/prompt-studio/import-plan";
import {
  renderPrompt,
  renderClientCard,
  missingRequired,
  estimateTokens,
  placeholdersIn,
  withDefaults,
} from "@/lib/prompt-studio/render";
import { answerField, cardFromAnswer } from "@/lib/prompt-studio/answer";
import { rollDesign } from "./roll-design";
import {
  CREATIVE_CONTEXT_KEYS,
  HANDOFF_STORAGE_KEY,
  readHandoff,
  usesCreativeContext,
  type CreativeContext,
} from "@/lib/prompt-studio/creative";
import {
  STYLE_TEMPLATE_KEY,
  styleFromAnswer,
  styleTemplate,
  type SavedStyle,
} from "@/lib/prompt-studio/style";
import type {
  StudioClient,
  SavedCard,
  CustomTemplate,
  LibraryItem,
  PromptTemplate,
  PromptField,
  ClientCard,
  CategoryId,
  ActionResult,
} from "@/lib/prompt-studio/types";
import { FIELD_TYPES, CUSTOM_CATEGORY_IDS } from "@/lib/prompt-studio/types";
import * as actions from "./actions";
import { StudioFields, GrowingTextarea, mainFieldKeys } from "./studio-fields";
import { SkillsTab } from "./skills-tab";
import { NotInstalled } from "./_not-installed";
import { LibraryTab } from "./library-tab";
import { FlowTab } from "./flow-tab";
import { LivePreview } from "./live-preview";

import { applyQuickLook, quickLookValues, type SavedQuickLook } from "@/lib/prompt-studio/quick-looks";
import Select from '@/components/ui/select'

const LANGUAGES =
  CLIENT_CARD_FIELDS.find((f) => f.key === "language")?.options || [];

const tabs = [
  "Create",
  "Client Flow",
  "Client Cards",
  "My Templates",
  "Library",
  "Skills",
] as const;
type Tab = (typeof tabs)[number];
/** The three tabs everyone uses; the rest open from the More menu. */
const MAIN_TABS: readonly Tab[] = ["Create", "Library", "Client Cards"];
const MORE_TABS: readonly Tab[] = ["Client Flow", "My Templates", "Skills"];
const TAB_LABEL: Record<Tab, string> = {
  Create: "Make",
  Library: "History",
  "Client Cards": "Clients",
  "Client Flow": "Client Flow",
  "My Templates": "My Templates",
  Skills: "Skills",
};
const TASK_ICON: Record<string, string> = {
  flyer: "🏷️", social: "📱", ad: "🎬", film: "🎞️", product: "📦", agency: "🏢", business: "📣", fix: "🛠️", custom: "🧩", favorites: "⭐",
};
/** Where a copied prompt is pasted. */
const AI_APPS = [
  { name: "ChatGPT", url: "https://chatgpt.com/" },
  { name: "Claude", url: "https://claude.ai/new" },
  { name: "Gemini", url: "https://gemini.google.com/app" },
] as const;
/** One-tap second tries: what is sent after a first result that is close but not right. */
const CHANGES = [
  { label: "Shorter", say: "Make it shorter. Keep everything else the same." },
  { label: "More detail", say: "Add more detail. Keep the same idea and style." },
  { label: "Different look", say: "Give a clearly different look for the same brief." },
  { label: "Simpler words", say: "Use simpler, everyday words. Keep the meaning the same." },
] as const;
/** Placeholders that are instructions, not sample answers. */
const NOT_AN_EXAMPLE = /^(Paste|Filled from|Write it|What to)/;
/** Sample answers for the questions shown first, from their own placeholders. */
function exampleValues(t: PromptTemplate): Record<string, string> {
  const main = mainFieldKeys(t.fields);
  const out: Record<string, string> = {};
  for (const f of t.fields)
    if (
      (f.type === "text" || f.type === "textarea") &&
      main.has(f.key) &&
      f.placeholder &&
      !NOT_AN_EXAMPLE.test(f.placeholder)
    )
      out[f.key] = f.placeholder;
  return out;
}
const cardMeter = (card?: ClientCard) =>
  `${CLIENT_CARD_FIELDS.filter((f) => (card?.[f.key] || "").trim()).length} of ${CLIENT_CARD_FIELDS.length} details filled`;
/** The app's records placed in the boxes that are still empty: what the person typed is never replaced. */
function fillEmpty(values: Record<string, string>, ctx: CreativeContext): Record<string, string> {
  const next = { ...values };
  for (const k of CREATIVE_CONTEXT_KEYS) if (ctx[k] && !(next[k] ?? "").trim()) next[k] = ctx[k];
  return next;
}
/** A card as the editor opens it: the saved one, or a new one started from the client's own record. */
function cardDraftFor(id: string, cards: SavedCard[], clients: StudioClient[]): ClientCard {
  const saved = cards.find((c) => c.client_id === id);
  const client = clients.find((c) => c.id === id);
  return (
    saved?.card ||
    Object.fromEntries(
      Object.entries(CARD_PREFILL_FROM_CLIENT).map(([k, v]) => [k, client?.[v] || ""]),
    )
  );
}
const panel =
  "bg-card border border-border rounded-xl p-4 sm:p-6 space-y-4 min-w-0";
const blank = (): CustomTemplate => ({
  id: "",
  key: "",
  name: "",
  category: "flyer",
  purpose: "",
  useIn: "",
  usesClientCard: true,
  fields: [],
  body: "",
});

export default function PromptStudioClient({
  clients,
  initialCards,
  initialTemplates,
  initialLibrary,
  installed,
  canManage,
  aiEnabled,
  myId = null,
  initialStyles = [],
  initialQuickLooks = [],
  initialClientId = "",
  initialTab = "",
  groups = null,
  departments = [],
  restricted = false,
  initialTemplateKey = "",
}: {
  clients: StudioClient[];
  initialCards: SavedCard[];
  initialTemplates: CustomTemplate[];
  initialLibrary: LibraryItem[];
  installed: boolean;
  canManage: boolean;
  aiEnabled: boolean;
  myId?: string | null;
  initialStyles?: SavedStyle[];
  initialQuickLooks?: SavedQuickLook[];
  /** From a "Copy for AI" link on another page: open on this client… */
  initialClientId?: string;
  /** …and, with "cards", straight in that client's card. */
  initialTab?: string;
  /** The template groups of this person's departments; null = every group. */
  groups?: readonly CategoryId[] | null;
  /** Their department names, to say what the page is showing. */
  departments?: readonly string[];
  /** The client list is narrowed to their departments. */
  restricted?: boolean;
  /** "Make creative" on a plan item, request or task opens this template (?template=<key>). */
  initialTemplateKey?: string;
}) {
  const toast = useToast();
  /** A template group this person's departments work with (every group when not narrowed). */
  const inGroups = (id: string) => !groups || (groups as readonly string[]).includes(id);
  const firstGroup = groups?.[0] ?? CATEGORIES[0].id;
  const [quickLooks, setQuickLooks] = useState(initialQuickLooks);
  const [lookName, setLookName] = useState("");
  const [deleteLookId, setDeleteLookId] = useState<string | null>(null);
  const linked = clients.some((c) => c.id === initialClientId) ? initialClientId : "";
  const toCard = !!linked && initialTab === "cards";
  // ?tab=flow opens the Client Flow (with or without a client picked).
  const [tab, setTab] = useState<(typeof tabs)[number]>(
    toCard ? "Client Cards" : initialTab === "flow" ? "Client Flow" : "Create",
  );
  // Help: the hints and explanations. Advanced: template building, styles, Quick looks, skills.
  const [help, setHelp] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [colorUse, setColorUse] = useState("");
  const [cardMore, setCardMore] = useState(false);
  const [cards, setCards] = useState(initialCards);
  const [custom, setCustom] = useState(initialTemplates);
  const [library, setLibrary] = useState(initialLibrary);
  const [clientId, setClientId] = useState(linked);
  const [category, setCategory] = useState<string>(firstGroup);
  const [templateKey, setTemplateKey] = useState(
    () => (TEMPLATES.find((t) => inGroups(t.category)) ?? TEMPLATES[0]).key,
  );
  const [search, setSearch] = useState("");
  /** Make: "home" asks what to make; "make" is the questions with the result beside them. */
  const [step, setStep] = useState<"home" | "make">("home");
  const [groupOpen, setGroupOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [aiApp, setAiApp] = useState<string>(AI_APPS[0].name);
  const [tourSeen, setTourSeen] = useState(true);
  const [changeText, setChangeText] = useState("");
  const [resultBox, setResultBox] = useState(false);
  const [qIndex, setQIndex] = useState(0);
  const [allFields, setAllFields] = useState(false);
  /** The History row of the prompt on screen ("client|template|prompt" it was saved for). */
  const [saved, setSaved] = useState({ sig: "", id: "" });
  const savedRef = useRef(saved);
  const saving = useRef<Promise<void> | null>(null);
  const restored = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const askRef = useRef<HTMLDivElement | null>(null);
  const [stars, setStars] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  /** The AI's answer: from "Generate here" or pasted back by the user. */
  const [answer, setAnswer] = useState("");
  /** "client:template" whose prompt was just copied: the logo is the next thing to paste. */
  const [logoNextFor, setLogoNextFor] = useState("");
  /** Saved styles, and the one mixed into this prompt ("" = none). */
  const [styles, setStyles] = useState(initialStyles);
  const [styleId, setStyleId] = useState("");
  /** Overrides the card's language for this prompt ("" = use the card's). */
  const [language, setLanguage] = useState("");
  /** Local pictures (object URLs) per field; never uploaded. */
  const [attachments, setAttachments] = useState<Record<string, string>>({});
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [cardClient, setCardClient] = useState(toCard ? linked : "");
  const [cardDraft, setCardDraft] = useState<ClientCard>(() =>
    toCard ? cardDraftFor(linked, initialCards, clients) : {},
  );
  /** updated_at of the card as opened, so a save can't overwrite someone else's newer one. */
  const [cardBase, setCardBase] = useState<string | null>(() =>
    toCard ? (initialCards.find((c) => c.client_id === linked)?.updated_at ?? null) : null,
  );
  const [cardSearch, setCardSearch] = useState("");
  const [editor, setEditor] = useState<CustomTemplate | null>(null);
  const [samples, setSamples] = useState<Record<string, string>>({});
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const pending = useRef(false);
  // Built-in templates outside the person's departments are left out. A
  // template or group remembered from before falls back to the first allowed.
  const templates: PromptTemplate[] = [...TEMPLATES.filter((t) => inGroups(t.category)), ...custom];
  const template = templates.find((t) => t.key === templateKey) || templates[0] || TEMPLATES[0];
  const shownCategory = category === "custom" || category === "favorites" || inGroups(category) ? category : firstGroup;
  const card = cards.find((c) => c.client_id === clientId);
  const logoNext = logoNextFor === `${clientId}:${template.key}`;
  const mixed = styles.find((x) => x.id === styleId);
  const prompt = renderPrompt(template, values, card?.card, {
    language,
    style: mixed?.recipe,
    colorUse,
  });
  const shown = withDefaults(template, values);
  const missing = missingRequired(template, values);
  const sig = `${clientId}|${template.key}|${prompt}`;
  const savedRow = saved.sig === sig ? library.find((r) => r.id === saved.id) : undefined;
  /** "Generate" answers here; templates for an image tool or needing web search are copied out instead. */
  const canGenerate = aiEnabled && !template.direct && !template.web;
  const app = AI_APPS.find((a) => a.name === aiApp) ?? AI_APPS[0];
  const example = exampleValues(template);
  // The simple way: one question at a time, only what has to be typed. Every
  // other choice is left to the AI (see bestChoiceBlock) unless asked for.
  const mainKeys = mainFieldKeys(template.fields);
  const asks = template.fields.filter(
    (f) =>
      !f.showIf &&
      f.type !== "toggle" &&
      (f.required || (mainKeys.has(f.key) && (f.type === "text" || f.type === "textarea" || f.type === "number"))),
  );
  const stepMode = !advanced && !allFields && asks.length > 0;
  const ask: PromptField | undefined = asks[qIndex];
  const askFilled = !!ask && !!(shown[ask.key] || "").trim();
  /** "Fill in: …" is a way back: it opens the first unanswered question and brings it on screen. */
  const goFill = () => {
    const first = template.fields.find((f) => f.required && !(shown[f.key] || "").trim());
    const at = first ? asks.findIndex((f) => f.key === first.key) : -1;
    if (stepMode && at >= 0) setQIndex(at);
    setTimeout(() => {
      const box = askRef.current;
      box?.scrollIntoView({ behavior: "smooth", block: "start" });
      box?.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
    }, 50);
  };
  const receivers = templates.filter(
    (t) => t.key !== template.key && answerField(t),
  );
  // Local pictures are object URLs: free them when they are replaced or the page closes.
  const attachRef = useRef(attachments);
  useEffect(() => {
    attachRef.current = attachments;
  }, [attachments]);
  useEffect(
    () => () => Object.values(attachRef.current).forEach((u) => URL.revokeObjectURL(u)),
    [],
  );
  function attach(key: string, file: File | null) {
    setAttachments((s) => {
      if (s[key]) URL.revokeObjectURL(s[key]);
      const next = { ...s };
      if (file) next[key] = URL.createObjectURL(file);
      else delete next[key];
      return next;
    });
  }
  useEffect(() => {
    // Restore browser preferences after hydration; cancel if the page unmounts.
    const frame = requestAnimationFrame(() => {
      // Once only: saving to History refreshes the page's data, which must not
      // put the remembered template (and a fresh shuffle) back over the form.
      if (restored.current) return;
      restored.current = true;
      try {
        const saved = JSON.parse(localStorage.getItem("prompt-studio") || "{}");
        if (AI_APPS.some((a) => a.name === saved.aiApp)) setAiApp(saved.aiApp);
        if (saved.tourSeen !== true) setTourSeen(false);
        // A link from a client's page names its client: that wins over the last one used here.
        if (!linked && clients.some((c) => c.id === saved.clientId))
          setClientId(saved.clientId);
        if (saved.help === true) setHelp(true);
        if (saved.advanced === true) setAdvanced(true);
        if (
          [...CATEGORIES.map((c) => c.id), "custom", "favorites"].includes(
            saved.category,
          )
        )
          setCategory(saved.category);
        const asked = [...TEMPLATES, ...initialTemplates].find(
          (t) => t.key === initialTemplateKey,
        );
        const last = asked || [...TEMPLATES, ...initialTemplates].find(
          (t) => t.key === saved.templateKey,
        );
        if (asked) {
          // Opened from a post: its template, with the post already filled in.
          setTemplateKey(asked.key);
          setStep("make");
          setCategory(initialTemplates.some((t) => t.key === asked.key) ? "custom" : asked.category);
          const handoff = readHandoff(localStorage.getItem(HANDOFF_STORAGE_KEY), Date.now(), linked, asked.key);
          if (handoff) {
            localStorage.removeItem(HANDOFF_STORAGE_KEY);
            setValues(handoff.values);
            setTitle(handoff.title);
            // The post has just arrived: bring in this client's records for the boxes it left empty.
            if (linked && usesCreativeContext(asked))
              void actions.loadCreativeContext(linked, handoff.title).then(
                (r) => {
                  const ctx = r.ok ? r.data : undefined;
                  if (ctx) setValues((s) => fillEmpty(s, ctx));
                },
                () => { /* The button on the form does the same by hand. */ },
              );
          }
        } else if (last) {
          setTemplateKey(last.key);
          if (last.shuffle?.length)
            setValues(rollDesign(last, {}, linked || saved.clientId || ""));
        }
        if (Array.isArray(saved.stars))
          setStars(saved.stars.filter((s: unknown) => typeof s === "string"));
      } catch {
        /* Storage may be disabled. */
      }
      setReady(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [clients, initialTemplates, linked, initialTemplateKey]);
  useEffect(() => {
    if (ready) {
      try {
        localStorage.setItem(
          "prompt-studio",
          JSON.stringify({ clientId, category, templateKey, stars, help, advanced, aiApp, tourSeen }),
        );
      } catch {
        /* Storage may be full or disabled. */
      }
    }
  }, [ready, clientId, category, templateKey, stars, help, advanced, aiApp, tourSeen]);
  const copy = useCallback(
    async (text: string, message = "Copied — paste into Claude, ChatGPT or Gemini") => {
      try {
        if (!(await copyToClipboard(text))) throw new Error("Clipboard unavailable");
        toast.success(message);
        return true;
      } catch {
        toast.error("Could not copy. Select the text and copy it manually.");
        return false;
      }
    },
    [toast],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        tab === "Create" &&
        (e.ctrlKey || e.metaKey) &&
        e.key === "Enter" &&
        missing.length === 0
      ) {
        e.preventDefault();
        void copy(prompt);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [tab, missing.length, copy, prompt]);
  async function run<T>(
    action: () => Promise<ActionResult<T>>,
    done: (data: T) => void,
    message?: string,
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const r = await action();
      if (!r.ok) toast.error(r.error || "Please try again.");
      else {
        done(r.data as T);
        if (message) toast.success(message);
      }
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  /** Fills the "from the app" boxes that are still empty: what the person typed is never replaced. */
  function bringInFromApp(postTitle: string) {
    if (!clientId) return;
    void run(
      () => actions.loadCreativeContext(clientId, postTitle),
      (ctx) => {
        setValues((s) => fillEmpty(s, ctx));
        if (CREATIVE_CONTEXT_KEYS.some((k) => ctx[k])) toast.success("Brought in from the app");
        else toast.error("Nothing found in the app for this client yet. Connect their Instagram, plan their posts, or save competitor ads in the Ad Library.");
      },
    );
  }
  /** History fills itself: the prompt on screen is kept once, and its result added when there is one. */
  function remember(result?: string) {
    if (!installed || missing.length) return;
    const row = {
      client_id: clientId || null,
      template_key: template.key,
      template_name: template.name,
      title: title.trim() || null,
      inputs: values,
      prompt,
      ai_result: result?.trim() || null,
    };
    const job = (saving.current ?? Promise.resolve()).then(async () => {
      try {
        const have = savedRef.current;
        if (have.sig === sig && have.id) {
          if (!result?.trim()) return;
          const r = await actions.setLibraryResult(have.id, result);
          if (r.ok) setLibrary((s) => s.map((x) => (x.id === have.id ? { ...x, ai_result: result.trim() } : x)));
          return;
        }
        const r = await actions.saveToLibrary(row);
        if (r.ok && r.data) {
          const data = r.data;
          savedRef.current = { sig, id: data.id };
          setSaved(savedRef.current);
          setLibrary((s) => [data, ...s]);
        }
      } catch {
        /* History is a convenience: the prompt itself was already copied or shown. */
      }
    });
    saving.current = job;
  }
  async function copyPrompt() {
    if (missing.length) return;
    if (!(await copy(prompt, `Copied — paste it in ${template.direct ? "the image tool" : app.name}`))) return;
    if (template.usesClientCard && card?.card.logo?.trim()) setLogoNextFor(`${clientId}:${template.key}`);
    remember();
  }
  function generate(text: string) {
    void run(
      () => actions.generateWithAI(text),
      (data) => {
        setAnswer(data);
        remember(data);
      },
    );
  }
  /** A second try: rewrites the result here, or copies a follow-up to send in the same chat. */
  function change(say: string) {
    if (canGenerate && answer.trim())
      generate(`${prompt}\n\n---\nYour previous answer:\n${answer}\n\n---\nChange request: ${say}\nReply with the full revised answer only.`);
    else void copy(say, "Copied — send it in the same chat, after the first result");
  }
  function rate(value: 1 | -1) {
    if (!savedRow) return;
    const id = savedRow.id;
    const next = savedRow.rating === value ? null : value;
    setLibrary((s) => s.map((x) => (x.id === id ? { ...x, rating: next } : x)));
    actions.rateLibraryItem(id, next).then(
      (r) => { if (!r.ok) toast.error(r.error || "Could not save your rating."); },
      () => toast.error("Could not save your rating."),
    );
  }
  /** Do again: a past prompt back on the form with its answers. */
  function reopen(r: LibraryItem) {
    const t = templates.find((t) => t.key === r.template_key);
    if (!t) {
      toast.error("This template was deleted. You can still copy the saved prompt.");
      return;
    }
    choose(t);
    setCategory(custom.some((c) => c.key === t.key) ? "custom" : t.category);
    setClientId(clients.some((c) => c.id === r.client_id) ? r.client_id! : "");
    setValues(r.inputs);
    // Already answered: open on the summary, where any one answer can be changed.
    setQIndex(99);
    setAnswer(r.ai_result || "");
    setTitle(r.title || "");
    setSearch("");
    setTab("Create");
  }
  function choose(t: PromptTemplate) {
    setStep("make");
    setQIndex(0);
    setAllFields(false);
    setResultBox(false);
    setChangeText("");
    setTemplateKey(t.key);
    // A shuffle template opens with a design already picked.
    setValues(t.shuffle?.length ? rollDesign(t, {}, clientId) : {});
    setAnswer("");
    setTitle("");
  }
  /** The card editor beside (wide screens) or below (narrower) the client list. */
  const cardEditorRef = useRef<HTMLElement | null>(null);
  function openCard(id: string, fill?: ClientCard, fromList = false) {
    if (fromList) {
      // Below 1024px the list and the card stack, so the card opens under the
      // whole list, off screen — clicking a client looked like it did nothing.
      // Bring it into view, but only when it is not already on screen.
      requestAnimationFrame(() => {
        const el = cardEditorRef.current;
        if (!el || el.getBoundingClientRect().top < window.innerHeight * 0.6) return;
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      });
    }
    setCardClient(id);
    setCardBase(cards.find((c) => c.client_id === id)?.updated_at ?? null);
    setCardDraft({ ...cardDraftFor(id, cards, clients), ...(fill || {}) });
    setCardMore(false);
    setTab("Client Cards");
  }
  /** Start another template with this answer already in its input box. */
  function sendAnswerTo(key: string) {
    const t = templates.find((x) => x.key === key);
    const field = t && answerField(t);
    if (!t || !field) return;
    const text = answer;
    choose(t);
    setCategory(custom.some((c) => c.key === t.key) ? "custom" : t.category);
    setSearch("");
    setValues({ [field]: text });
    toast.success(`Answer placed in “${t.fields.find((f) => f.key === field)?.label}”`);
  }
  function editBody(body: string) {
    if (editor)
      setEditor({
        ...editor,
        body,
        fields: placeholdersIn(body).map(
          (key) =>
            editor.fields.find((f) => f.key === key) || {
              key,
              label: key.replace(/_/g, " "),
              type: "textarea",
            },
        ),
      });
  }
  function editField(key: string, patch: Partial<PromptField>) {
    if (editor)
      setEditor({
        ...editor,
        fields: editor.fields.map((f) =>
          f.key === key ? { ...f, ...patch } : f,
        ),
      });
  }
  const mine = library.filter((r) => !r.created_by || r.created_by === myId);
  /** How often this person used each template: the ones they use most come first. */
  const used = new Map<string, number>();
  for (const r of mine) used.set(r.template_key, (used.get(r.template_key) || 0) + 1);
  const recent = mine.filter((r) => templates.some((t) => t.key === r.template_key)).slice(0, 3);
  const searching = !!search.trim();
  // A search looks in every group; otherwise the list is the opened tile's.
  const visibleTemplates = templates
    .filter((t) =>
      searching
        ? `${t.name} ${t.purpose}`.toLowerCase().includes(search.trim().toLowerCase())
        : shownCategory === "custom"
          ? custom.some((c) => c.key === t.key)
          : shownCategory === "favorites"
            ? stars.includes(t.key)
            : t.category === shownCategory,
    )
    .map((t, i) => ({ t, i }))
    .sort(
      (a, b) =>
        Number(stars.includes(b.t.key)) - Number(stars.includes(a.t.key)) ||
        (used.get(b.t.key) || 0) - (used.get(a.t.key) || 0) ||
        a.i - b.i,
    )
    .map((x) => x.t);
  const listedTemplates = searching || showAll ? visibleTemplates : visibleTemplates.slice(0, 5);
  const tiles = [
    ...CATEGORIES.filter((c) => inGroups(c.id)),
    ...(custom.length ? [{ id: "custom", name: "My templates", description: "Made by your team" }] : []),
    ...(stars.length ? [{ id: "favorites", name: "Starred", description: "The ones you starred" }] : []),
  ];
  return (
    <>
      <Header
        title="Prompt Studio"
        subtitle="Adds the client’s brand details and the right structure, so the AI gets it right first time."
      />
      <main className="prompt-studio mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <style>{`.prompt-studio .studio-button { min-height:44px; padding:10px 14px; border:1px solid var(--border); border-radius:8px; font-size:14px; font-weight:500; } .prompt-studio .studio-button:hover { background:var(--secondary); } .prompt-studio button:disabled { opacity:.45; cursor:not-allowed; } .prompt-studio .field { min-height:44px; } .prompt-studio .primary { background:var(--primary); color:var(--primary-foreground); } .prompt-studio .studio-button.primary:hover { background:var(--primary); filter:brightness(1.08); }` +
          // `.field` was used for every input, select and textarea on this page
          // but never defined anywhere, so they rendered with no border or
          // background — a search box looked like loose text. The selected
          // client used Tailwind's border-primary, which the 1px border rule
          // above always out-ranked, so the chosen card never looked chosen.
          ` .prompt-studio .field { border:1px solid var(--border); border-radius:8px; background:var(--background); color:var(--foreground); padding:8px 12px; font-size:14px; } .prompt-studio .field::placeholder { color:var(--muted-foreground); } .prompt-studio .field:focus { outline:none; border-color:var(--primary); box-shadow:0 0 0 3px color-mix(in oklab, var(--primary) 22%, transparent); } .prompt-studio .studio-button.is-selected { border-color:var(--primary); background:color-mix(in oklab, var(--primary) 10%, transparent); }`}</style>
        {!installed && <NotInstalled />}
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Prompt Studio">
          {MAIN_TABS.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={`studio-button ${tab === t ? "primary" : ""}`}
              onClick={() => {
                // "Make" again, while making, goes back to "What do you want to make?".
                if (t === "Create" && tab === "Create") setStep("home");
                setTab(t);
              }}
            >
              {TAB_LABEL[t]}
            </button>
          ))}
          {MORE_TABS.includes(tab) && (
            <button role="tab" aria-selected className="studio-button primary">
              {TAB_LABEL[tab]}
            </button>
          )}
          <div className="relative ml-auto">
            <button
              type="button"
              className="studio-button text-muted-foreground"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
            >
              More ▾
            </button>
            {moreOpen && (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-2 w-60 space-y-1 rounded-xl border border-border bg-card p-2 shadow-lg"
              >
                {MORE_TABS.map((t) => (
                  <button
                    key={t}
                    role="menuitem"
                    className="studio-button block w-full text-left"
                    onClick={() => {
                      setTab(t);
                      setMoreOpen(false);
                    }}
                  >
                    {TAB_LABEL[t]}
                  </button>
                ))}
                <button
                  role="menuitem"
                  className="studio-button block w-full text-left"
                  onClick={() => {
                    setTourSeen(false);
                    setTab("Create");
                    setStep("home");
                    setMoreOpen(false);
                  }}
                >
                  How it works
                </button>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm">
                  <input type="checkbox" checked={help} onChange={(e) => setHelp(e.target.checked)} />
                  Show all hints
                </label>
                <label
                  className="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm"
                  title="Template building, saved styles, saved looks and the full prompt"
                >
                  <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
                  Advanced options
                </label>
              </div>
            )}
          </div>
        </div>
        {tab === "Create" && (
          <div className="space-y-5">
            <section className={panel}>
              <h2 className="font-semibold">Client</h2>
              {restricted && (
                <p className="text-sm text-muted-foreground" title={departments.join(", ")}>
                  {!clients.length
                    ? "No clients yet: you have no department, or yours has no clients. An admin can set this in Settings."
                    : departments.length
                      ? `Your department${departments.length > 1 ? "s" : ""}: ${shortList(departments)}. You see only ${departments.length > 1 ? "their" : "its"} clients${groups ? " and templates" : ""}.`
                      : "You see only the clients you work with."}
                </p>
              )}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <Select
                  className="field flex-1 min-w-0"
                  aria-label="Client"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                >
                  <option value="">No client</option>
                  {clients
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </Select>
                {clientId &&
                  (card ? (
                    <span
                      tabIndex={0}
                      title={renderClientCard(card.card)}
                      className="rounded-full bg-green-500/10 px-3 py-2 text-sm text-green-700 dark:text-green-300"
                    >
                      Details saved
                    </span>
                  ) : (
                    <button
                      className="studio-button text-amber-700 dark:text-amber-300"
                      onClick={() => openCard(clientId)}
                    >
                      No client details yet · Add
                    </button>
                  ))}
                {clientId && advanced && (
                  <CopyForAi
                    clientId={clientId}
                    card={card?.card ?? null}
                    onEditCard={() => openCard(clientId)}
                  />
                )}
                <Select
                  className="field sm:w-56"
                  aria-label="Language for voice and text"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                >
                  <option value="">
                    {card?.card.language
                      ? `Language: ${card.card.language} (card)`
                      : "Language: not set"}
                  </option>
                  {LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      Language: {l}
                    </option>
                  ))}
                </Select>
              </div>
              {(help || step === "make") && template.usesClientCard && !card && (
                <p className="text-sm text-muted-foreground">
                  {clientId
                    ? "This client has no details saved yet, so the prompt goes without brand details."
                    : "No client picked, so the prompt goes without brand details."}
                  {!language && " Pick a language so voice and on-screen text come out right."}
                </p>
              )}
            </section>
            {step === "home" && (
              <section className={panel}>
                {!tourSeen && (
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <b>How it works:</b> 1. Pick what to make. 2. Answer a few questions. 3. Copy or generate.
                    </span>
                    <button className="studio-button" onClick={() => setTourSeen(true)}>
                      Got it
                    </button>
                  </div>
                )}
                <h2 className="text-lg font-semibold">What do you want to make?</h2>
                <input
                  className="field w-full"
                  aria-label="Search what to make"
                  placeholder="Search: flyer, reel, product photo…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {!searching && recent.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium text-muted-foreground">Continue</h3>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {recent.map((r) => (
                        <button key={r.id} className="studio-button min-w-0 text-left" onClick={() => reopen(r)}>
                          <span className="block truncate">{r.title || r.template_name}</span>
                          <span className="block truncate text-xs font-normal text-muted-foreground">
                            {clients.find((c) => c.id === r.client_id)?.name || "No client"} ·{" "}
                            {new Date(r.created_at).toLocaleDateString()}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {!searching && (
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {tiles.map((c) => {
                      const on = groupOpen && shownCategory === c.id;
                      return (
                        <button
                          key={c.id}
                          aria-pressed={on}
                          className={`rounded-xl border p-4 text-left ${on ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"}`}
                          onClick={() => {
                            setCategory(c.id);
                            setGroupOpen(!on);
                            setShowAll(false);
                            // On a phone the list opens below every tile: bring it into view.
                            if (!on)
                              requestAnimationFrame(() => {
                                const el = listRef.current;
                                if (el && el.getBoundingClientRect().top > window.innerHeight * 0.6)
                                  el.scrollIntoView({ behavior: "smooth", block: "start" });
                              });
                          }}
                        >
                          <span className="block text-2xl" aria-hidden>{TASK_ICON[c.id]}</span>
                          <span className="mt-1 block font-medium">{c.name}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{c.description}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {(searching || groupOpen) && (
                  <div ref={listRef} className="scroll-mt-28 space-y-2">
                    {listedTemplates.map((t) => (
                      <div key={t.key} className="flex rounded-xl border border-border hover:border-primary/50">
                        <button className="min-w-0 flex-1 p-3 text-left" onClick={() => choose(t)}>
                          <span className="font-medium">{t.name}</span>
                          {custom.some((c) => c.key === t.key) && (
                            <span className="ml-2 rounded bg-secondary px-1.5 text-xs">Custom</span>
                          )}
                          <span className="mt-0.5 block text-sm text-muted-foreground">{t.purpose}</span>
                        </button>
                        <button
                          className="w-11 shrink-0 self-start py-3 text-xl"
                          aria-label={`${stars.includes(t.key) ? "Unstar" : "Star"} ${t.name}`}
                          aria-pressed={stars.includes(t.key)}
                          onClick={() =>
                            setStars((s) => (s.includes(t.key) ? s.filter((k) => k !== t.key) : [...s, t.key]))
                          }
                        >
                          {stars.includes(t.key) ? "★" : "☆"}
                        </button>
                      </div>
                    ))}
                    {listedTemplates.length < visibleTemplates.length && (
                      <button className="studio-button w-full" onClick={() => setShowAll(true)}>
                        Show all {visibleTemplates.length}
                      </button>
                    )}
                    {!visibleTemplates.length && (
                      <EmptyState title="Nothing found" body="Try another word, or pick one of the tiles." compact />
                    )}
                  </div>
                )}
              </section>
            )}
            {step === "make" && (
              <>
            <div className="flex flex-wrap items-center gap-3">
              <button className="studio-button" onClick={() => setStep("home")}>
                ← Back
              </button>
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-semibold">{template.name}</h2>
                <p className="text-sm text-muted-foreground">{template.purpose}</p>
              </div>
            </div>
            <div className="grid gap-5 lg:grid-cols-2 items-start">
              <section className={panel}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-semibold">Your answers</h2>
                  {Object.keys(example).length > 0 && (
                    <button
                      className="text-sm text-primary underline underline-offset-2"
                      onClick={() =>
                        setValues((s) => {
                          const next = { ...s };
                          for (const [k, v] of Object.entries(example)) if (!(next[k] || "").trim()) next[k] = v;
                          return next;
                        })
                      }
                    >
                      Try an example
                    </button>
                  )}
                </div>
                {help && (
                  <p className="text-sm text-muted-foreground">
                    {template.direct
                      ? `Paste this prompt with the photo into: ${template.useIn}`
                      : template.web
                        ? `Paste this prompt into: ${template.useIn}`
                        : `Paste the result into: ${template.useIn}`}
                  </p>
                )}
                {!stepMode && (
                  <>
                {!!template.shuffle?.length && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className="studio-button font-medium"
                      onClick={() => setValues(rollDesign(template, values, clientId))}
                    >
                      🎲 Shuffle design
                    </button>
                    {help && (
                      <span className="text-xs text-muted-foreground">
                        Picks a new backdrop, stage, lettering, elements and colours. Change any one by hand below.
                      </span>
                    )}
                  </div>
                )}
                {!!template.presets?.length && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">Saved looks</h3>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {template.presets.map((p) => (
                        <button
                          key={p.name}
                          className="studio-button text-left"
                          onClick={() =>
                            setValues((s) => {
                              // A Quick look replaces the last one's ticks instead of adding to them.
                              const next = { ...s };
                              for (const f of template.fields)
                                if (f.type === "toggle") next[f.key] = "";
                              return { ...next, ...p.values };
                            })
                          }
                        >
                          <span className="block font-medium">{p.name}</span>
                          {help && p.note && (
                            <span className="block text-xs text-muted-foreground">{p.note}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="space-y-2">
                  {quickLooks.filter(p => p.template_key === template.key && (!p.client_id || p.client_id === clientId)).map(p => (
                    <div key={p.id} className="flex gap-2">
                      <button className="studio-button text-left flex-1" onClick={() => {
                        setValues(s => applyQuickLook(template, s, p.values));
                        setLanguage(p.language);
                        setStyleId(styles.some(s => s.id === p.style_id) ? p.style_id! : "");
                      }}>
                        <span className="block font-medium">{p.name}</span>
                        <span className="text-xs text-muted-foreground">{p.client_id ? "Saved look for this client" : "Saved look for the team"}</span>
                      </button>
                      {canManage && <button className="studio-button" disabled={busy} aria-label={`Delete ${p.name}`} onClick={() => setDeleteLookId(p.id)}>Delete</button>}
                    </div>
                  ))}
                  {advanced && canManage && installed && <div className="space-y-2 rounded-lg border border-border p-3">
                    <label className="block text-sm font-medium" htmlFor="quick-look-name">Save as a look</label>
                    <div className="flex gap-2">
                      <input id="quick-look-name" className="field min-w-0 flex-1" maxLength={120} value={lookName} onChange={e => setLookName(e.target.value)} placeholder="Name this look" />
                      <button className="studio-button" disabled={busy || !lookName.trim()} onClick={() => run(
                        () => actions.saveQuickLook({ name: lookName, template_key: template.key, client_id: clientId || null, values: quickLookValues(template, values), style_id: styleId || null, language }),
                        p => { setQuickLooks(s => [...s, p]); setLookName(""); }, "Look saved",
                      )}>Save look</button>
                    </div>
                    {help && <p className="text-xs text-muted-foreground">{clientId ? `For ${clients.find(c => c.id === clientId)?.name || "this client"}` : "For the whole team"}. Remembers choices, notes, style and language. Leaves out product names, headline text and pictures.</p>}
                  </div>}
                </div>
                  </>
                )}
                {usesCreativeContext(template) && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className="studio-button font-medium"
                      disabled={busy || !clientId}
                      onClick={() => bringInFromApp(title)}
                    >
                      Bring in from the app
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {clientId
                        ? "Fills the empty boxes below with this client’s best posts, recent posts and saved competitor ads."
                        : "Pick a client first."}
                    </span>
                  </div>
                )}
                <div ref={askRef} className="scroll-mt-28" />
                {stepMode && (
                  <div className="space-y-4">
                    {ask ? (
                      <>
                        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          Question {qIndex + 1} of {asks.length}
                        </p>
                        <div
                          className="h-1.5 overflow-hidden rounded-full bg-secondary"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={asks.length}
                          aria-valuenow={qIndex}
                        >
                          <div className="h-full bg-primary" style={{ width: `${(qIndex / asks.length) * 100}%` }} />
                        </div>
                        <div
                          className="text-base"
                          onKeyDown={(e) => {
                            // Enter moves on from a one-line box; a big box keeps Enter for new lines.
                            if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && askFilled) {
                              e.preventDefault();
                              setQIndex(qIndex + 1);
                            }
                          }}
                        >
                          <StudioFields
                            key={ask.key}
                            fields={[ask]}
                            values={shown}
                            onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
                            attachments={attachments}
                            onAttach={attach}
                            showHelp
                          />
                        </div>
                        <div className="flex gap-2">
                          {qIndex > 0 && (
                            <button className="studio-button" onClick={() => setQIndex(qIndex - 1)}>
                              Back
                            </button>
                          )}
                          <button
                            className="studio-button primary flex-1"
                            disabled={!!ask.required && !askFilled}
                            onClick={() => setQIndex(qIndex + 1)}
                          >
                            {!askFilled && !ask.required ? "Skip" : qIndex + 1 === asks.length ? "Done" : "Next"}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="font-medium">All set. Copy the prompt.</p>
                        <div className="space-y-2">
                          {asks.map((f, i) => (
                            <button
                              key={f.key}
                              className="studio-button block w-full text-left"
                              onClick={() => setQIndex(i)}
                            >
                              <span className="block text-xs font-normal text-muted-foreground">{f.label}</span>
                              <span className="block truncate">{(shown[f.key] || "").trim() || "Skipped"}</span>
                            </button>
                          ))}
                        </div>
                        <button
                          className="studio-button primary w-full"
                          disabled={!!missing.length}
                          onClick={() => void copyPrompt()}
                        >
                          Copy prompt
                        </button>
                      </>
                    )}
                    <button
                      className="text-left text-sm text-primary underline underline-offset-2"
                      onClick={() => setAllFields(true)}
                    >
                      Show every option
                    </button>
                  </div>
                )}
                {!stepMode && (
                <StudioFields
                  key={template.key}
                  fold={!advanced}
                  fields={template.fields}
                  values={shown}
                  onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
                  attachments={attachments}
                  onAttach={attach}
                  showHelp={help}
                />
                )}
                {help && template.tip && (
                  <p className="text-sm text-muted-foreground">
                    {template.tip}
                  </p>
                )}
              </section>
              <section className={`${panel} lg:sticky lg:top-4`}>
                {template.livePreview && (
                  <LivePreview
                    kind={template.livePreview}
                    values={shown}
                    image={
                      template.livePreview === "product-photo"
                        ? attachments.product
                        : attachments.space
                    }
                  />
                )}
                <div className="flex justify-between gap-2">
                  <h2 className="font-semibold">Result</h2>
                  {advanced && (
                    <span className="text-xs text-muted-foreground">
                      ≈ {estimateTokens(prompt)} tokens
                    </span>
                  )}
                </div>
                {template.usesClientCard && card && (advanced || !!colorUse) && (
                  <label className="block space-y-1 text-sm">
                    <span className="font-medium">Colours for this prompt</span>
                    <Select
                      className="field w-full"
                      aria-label="Colours for this prompt"
                      value={colorUse}
                      onChange={(e) => setColorUse(e.target.value)}
                    >
                      <option value="">
                        {card.card.colorUse ? `As on the card (${card.card.colorUse})` : "As on the card (no rule)"}
                      </option>
                      {COLOR_USE_OPTIONS.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </Select>
                  </label>
                )}
                {template.key !== STYLE_TEMPLATE_KEY && (advanced || !!styleId) && (
                  <label className="block space-y-1 text-sm">
                    <span className="font-medium">Use a saved style (optional)</span>
                    <Select
                      className="field w-full"
                      aria-label="Use a saved style"
                      value={styleId}
                      onChange={(e) => setStyleId(e.target.value)}
                      disabled={!styles.length}
                    >
                      <option value="">
                        {styles.length
                          ? "No style"
                          : "No saved styles yet — make one with “Style from a picture”"}
                      </option>
                      {styles.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.title}
                        </option>
                      ))}
                    </Select>
                  </label>
                )}
                {missing.length > 0 && (
                  <button type="button" onClick={goFill} className="text-left text-sm text-amber-700 underline underline-offset-2 dark:text-amber-300">
                    Fill in: {missing.join(", ")} ↑
                  </button>
                )}
                {canGenerate ? (
                  <>
                    <button
                      className="studio-button primary w-full"
                      disabled={busy || !!missing.length}
                      onClick={() => generate(prompt)}
                    >
                      {busy ? "Working…" : "Generate"}
                    </button>
                    <p className="text-xs text-muted-foreground">
                      Free AI — check Malayalam wording before use.
                    </p>
                    <button className="studio-button w-full" disabled={!!missing.length} onClick={() => void copyPrompt()}>
                      Copy prompt
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="studio-button primary w-full"
                      disabled={!!missing.length}
                      onClick={() => void copyPrompt()}
                    >
                      Copy prompt
                    </button>
                    <div className="flex gap-2">
                      <a
                        className={`studio-button min-w-0 flex-1 text-center ${missing.length ? "pointer-events-none opacity-45" : ""}`}
                        href={app.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-disabled={!!missing.length}
                        onClick={(e) => {
                          if (missing.length) e.preventDefault();
                          else void copyPrompt();
                        }}
                      >
                        Copy and open {app.name}
                      </a>
                      <Select
                        className="field w-32"
                        aria-label="AI app to open"
                        value={app.name}
                        onChange={(e) => setAiApp(e.target.value)}
                      >
                        {AI_APPS.map((a) => (
                          <option key={a.name} value={a.name}>
                            {a.name}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      1. Copy the prompt. 2.{" "}
                      {template.direct
                        ? "Paste it in the image tool with the photo or logo, and send."
                        : `Paste it in ${app.name} and send.`}
                    </p>
                  </>
                )}
                {template.usesClientCard && clientId && card && (
                  <LogoCopy
                    key={`${clientId}:${card.card.logo ?? ""}`}
                    logo={card.card.logo ?? ""}
                    next={logoNext}
                    onCopied={() => setLogoNextFor("")}
                    onAddLogo={() => openCard(clientId)}
                  />
                )}
                {help && template.direct && (
                  <p className="text-sm text-muted-foreground">
                    {usesCreativeContext(template)
                      ? "This prompt goes straight into the image tool: attach 3 to 6 of the client’s past posters and the logo there, paste, and send."
                      : template.usesClientCard
                        ? "This prompt goes straight into the image tool: paste it, then the logo and any photo you picked, and send."
                      : "This prompt goes straight into the image tool: attach the client’s photo there, paste, and send."}
                  </p>
                )}
                {template.web && (
                  <p className="text-xs text-muted-foreground">
                    Needs web search: paste into Claude, ChatGPT or Gemini.
                  </p>
                )}
                <details open={advanced || undefined} className="text-sm">
                  <summary className="min-h-11 cursor-pointer py-2 text-muted-foreground">See the prompt</summary>
                  <textarea
                    aria-label="Prompt preview"
                    readOnly
                    value={prompt}
                    className="field w-full font-mono text-sm"
                    // The page's own .field rule sets a 44px minimum, which beats min-h-80.
                    style={{ minHeight: 320 }}
                  />
                </details>
                {!template.direct && (canGenerate || resultBox || !!answer.trim() || advanced) ? (
                  <>
                <h3 className="text-sm font-medium">{canGenerate ? "Result" : "Result from the AI"}</h3>
                <GrowingTextarea
                  label="Result"
                  value={answer}
                  onChange={setAnswer}
                  placeholder={
                    canGenerate
                      ? "Press Generate. You can also paste a result from Claude, ChatGPT or Gemini."
                      : "Paste the result from Claude, ChatGPT or Gemini here to keep it or use it next."
                  }
                />
                {answer.trim() && (
                  <div className="flex flex-wrap gap-2">
                    <button className="studio-button" onClick={() => copy(answer)}>
                      Copy result
                    </button>
                    {installed && !missing.length && answer.trim() !== (savedRow?.ai_result || "") && (
                      <button
                        className="studio-button"
                        onClick={() => {
                          remember(answer);
                          toast.success("Result kept in History");
                        }}
                      >
                        Keep result in History
                      </button>
                    )}
                    {template.category === "social" && clientId && (
                      <ImportPlanButton
                        clientId={clientId}
                        clientName={clients.find((c) => c.id === clientId)?.name}
                        text={answer}
                        label="Add to Social Calendar"
                      />
                    )}
                    {template.key === STYLE_TEMPLATE_KEY && installed && (
                      <button
                        className="studio-button primary"
                        disabled={busy}
                        onClick={() => {
                          const { name, recipe } = styleFromAnswer(answer);
                          void run(
                            () =>
                              actions.saveToLibrary({
                                client_id: clientId || null,
                                template_key: template.key,
                                template_name: template.name,
                                title: (title.trim() || name).slice(0, 200),
                                inputs: values,
                                prompt,
                                ai_result: answer.trim(),
                              }),
                            (data) => {
                              setLibrary((s) => [data, ...s]);
                              setStyles((s) => [
                                { id: data.id, title: data.title || name, recipe },
                                ...s,
                              ]);
                            },
                            `Style “${title.trim() || name}” saved — pick it under “Use a saved style” in any template`,
                          );
                        }}
                      >
                        Save as a style
                      </button>
                    )}
                    {template.key === STYLE_TEMPLATE_KEY && installed && canManage && (
                      <button
                        className="studio-button"
                        disabled={busy}
                        onClick={() => {
                          const { name, recipe } = styleFromAnswer(answer);
                          void run(
                            () => actions.saveCustomTemplate(styleTemplate(title.trim() || name, recipe)),
                            (data) => {
                              setCustom((s) => [...s.filter((t) => t.id !== data.id), data]);
                              choose(data);
                              setCategory("custom");
                              setSearch("");
                            },
                            "Your text template is ready under My templates",
                          );
                        }}
                      >
                        Make a text template from it
                      </button>
                    )}
                    {template.key === "fix-brief-to-card" && clientId && (
                      <button
                        className="studio-button"
                        onClick={() => {
                          const parsed = cardFromAnswer(answer);
                          const n = Object.keys(parsed).length;
                          if (!n) {
                            toast.error("No card fields found in the answer.");
                            return;
                          }
                          openCard(clientId, parsed);
                          toast.success(`${n} card fields filled — check them and save.`);
                        }}
                      >
                        Fill client details from result
                      </button>
                    )}
                    {receivers.length > 0 && (
                      <Select
                        className="field min-w-0 flex-1"
                        aria-label="Use this answer in another template"
                        value=""
                        onChange={(e) => e.target.value && sendAnswerTo(e.target.value)}
                      >
                        <option value="">Use this result in…</option>
                        {CATEGORIES.map((c) => {
                          const list = receivers.filter((t) => t.category === c.id && !custom.some((x) => x.key === t.key));
                          return list.length ? (
                            <optgroup key={c.id} label={c.name}>
                              {list.map((t) => (
                                <option key={t.key} value={t.key}>
                                  {t.name}
                                </option>
                              ))}
                            </optgroup>
                          ) : null;
                        })}
                        {receivers.some((t) => custom.some((x) => x.key === t.key)) && (
                          <optgroup label="My templates">
                            {receivers
                              .filter((t) => custom.some((x) => x.key === t.key))
                              .map((t) => (
                                <option key={t.key} value={t.key}>
                                  {t.name}
                                </option>
                              ))}
                          </optgroup>
                        )}
                      </Select>
                    )}
                  </div>
                )}
                  </>
                ) : (
                  !template.direct && (
                    <button
                      className="text-left text-sm text-primary underline underline-offset-2"
                      onClick={() => setResultBox(true)}
                    >
                      Paste the AI’s result here to keep it or use it next
                    </button>
                  )
                )}
                {!missing.length && (
                  <div className="space-y-2 border-t border-border pt-4">
                    <h3 className="text-sm font-medium">Not right? Change it</h3>
                    <div className="flex flex-wrap gap-2">
                      {CHANGES.map((c) => (
                        <button
                          key={c.label}
                          className="min-h-11 rounded-full border border-border px-3 py-2 text-sm hover:bg-secondary"
                          disabled={busy}
                          onClick={() => change(c.say)}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input
                        className="field min-w-0 flex-1"
                        aria-label="Say what to change"
                        placeholder="Or say what to change…"
                        maxLength={500}
                        value={changeText}
                        onChange={(e) => setChangeText(e.target.value)}
                      />
                      <button
                        className="studio-button"
                        disabled={busy || !changeText.trim()}
                        onClick={() => {
                          change(changeText.trim());
                          setChangeText("");
                        }}
                      >
                        {canGenerate && answer.trim() ? "Change" : "Copy"}
                      </button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {canGenerate && answer.trim()
                        ? "Rewrites the result above."
                        : "Copies a short follow-up. Send it in the same chat, after the first result."}
                    </p>
                  </div>
                )}
                {savedRow && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Saved to History. Was the result good?</span>
                    <button
                      className={`studio-button ${savedRow.rating === 1 ? "is-selected" : ""}`}
                      aria-pressed={savedRow.rating === 1}
                      onClick={() => rate(1)}
                    >
                      👍 Yes
                    </button>
                    <button
                      className={`studio-button ${savedRow.rating === -1 ? "is-selected" : ""}`}
                      aria-pressed={savedRow.rating === -1}
                      onClick={() => rate(-1)}
                    >
                      👎 No
                    </button>
                  </div>
                )}
                {installed && template.key === STYLE_TEMPLATE_KEY && (
                  <input
                    className="field w-full"
                    aria-label="Style name"
                    placeholder="Name for this style (optional)"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                )}
                <div className="flex flex-wrap gap-2">
                  {advanced && canManage && (
                    <button
                      className="studio-button"
                      onClick={() => {
                        setEditor({
                          ...template,
                          id: "",
                          key: "",
                          name: `${template.name} (copy)`,
                          // Built-in-only categories are filed under Agency Services when copied.
                          category: CUSTOM_CATEGORY_IDS.includes(template.category) ? template.category : "agency",
                          based_on: template.key,
                        });
                        setSamples({});
                        setTab("My Templates");
                      }}
                    >
                      Duplicate as my template
                    </button>
                  )}
                  <button
                    className="studio-button"
                    onClick={() => {
                      setValues({});
                      setAnswer("");
                      setTitle("");
                      setColorUse("");
                      Object.values(attachments).forEach((u) => URL.revokeObjectURL(u));
                      setAttachments({});
                    }}
                  >
                    Start over
                  </button>
                </div>
              </section>
            </div>
            {/* The page's one job is this button: it stays in reach however far the form scrolls. */}
            <div className="sticky bottom-[calc(var(--bottom-nav-h,0px)+0.5rem)] z-20 flex items-center gap-3 rounded-xl border border-border bg-card/95 p-2 shadow-lg backdrop-blur">
              <span className="min-w-0 flex-1 truncate pl-2 text-sm text-muted-foreground">
                {missing.length ? (
                  <button type="button" onClick={goFill} className="max-w-full truncate text-amber-700 underline underline-offset-2 dark:text-amber-300">
                    Fill in: {missing.join(", ")} ↑
                  </button>
                ) : (
                  template.name
                )}
              </span>
              {canGenerate && (
                <button className="studio-button" disabled={busy || !!missing.length} onClick={() => generate(prompt)}>
                  {busy ? "Working…" : "Generate"}
                </button>
              )}
              <button className="studio-button primary" disabled={!!missing.length} onClick={() => void copyPrompt()}>
                Copy prompt
              </button>
            </div>
              </>
            )}
          </div>
        )}
        {tab === "Client Flow" && (
          <FlowTab
            clients={clients}
            clientId={clientId}
            onClient={setClientId}
            card={card?.card}
            showHelp={help}
            copy={copy}
            onOpenCard={() => openCard(clientId)}
            onOpenTemplate={(key, filled, postTitle) => {
              const t = templates.find((x) => x.key === key);
              if (!t) return;
              choose(t);
              setCategory(custom.some((c) => c.key === t.key) ? "custom" : t.category);
              setSearch("");
              setValues(filled);
              setTitle(postTitle);
              setTab("Create");
            }}
          />
        )}
        {tab === "Client Cards" && (
          <div className="grid gap-5 lg:grid-cols-[1fr_2fr]">
            <section className={panel}>
              <h2 className="font-semibold">Clients</h2>
              <p className="text-sm text-muted-foreground">Add a client’s details once and every prompt uses them.</p>
              {/* Phones and tablets: one searchable dropdown, the same picker
                  Tasks and the Social Calendar use, instead of a list of 29
                  tall buttons the card has to open underneath. */}
              {clients.length > 0 && (
                <div className="lg:hidden">
                  <Combobox
                    options={clients.map((c) => {
                      const saved = cards.find((s) => s.client_id === c.id);
                      return {
                        id: c.id,
                        label: c.name,
                        sub: cardMeter(saved?.card),
                      };
                    })}
                    value={cardClient}
                    onChange={(id) => { if (id) openCard(id); }}
                    placeholder="Choose a client…"
                  />
                </div>
              )}
              <div className="hidden lg:block space-y-4">
              <input
                aria-label="Search clients"
                className="field w-full"
                placeholder="Search clients…"
                value={cardSearch}
                onChange={(e) => setCardSearch(e.target.value)}
              />
              {clients
                .filter((c) =>
                  c.name.toLowerCase().includes(cardSearch.toLowerCase()),
                )
                .map((c) => {
                  const saved = cards.find((s) => s.client_id === c.id);
                  return (
                    <button
                      key={c.id}
                      className={`studio-button block w-full text-left ${cardClient === c.id ? "is-selected" : ""}`}
                      aria-pressed={cardClient === c.id}
                      onClick={() => openCard(c.id, undefined, true)}
                    >
                      <span className="block">{c.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {cardMeter(saved?.card)}
                      </span>
                    </button>
                  );
                })}
              </div>
              {!clients.length && (
                <EmptyState
                  title="No active clients"
                  body="Add an active client to save their details."
                  compact
                />
              )}
            </section>
            <section ref={cardEditorRef} className={`${panel} scroll-mt-28`}>
              {cardClient ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-semibold">
                      {clients.find((c) => c.id === cardClient)?.name}
                    </h2>
                    <CopyForAi clientId={cardClient} card={cardDraft} />
                  </div>
                  {!canManage && (
                    <p className="text-sm text-muted-foreground">
                      You can view these details. Ask a manager to update them.
                    </p>
                  )}
                  {installed && canManage && (
                    <CardFillPanel
                      key={cardClient}
                      clientName={clients.find((c) => c.id === cardClient)?.name ?? cardDraft.brand ?? ""}
                      card={cardDraft}
                      showHelp={help}
                      onCopy={(t) => void copy(t)}
                      onLinks={(v) => setCardDraft((s) => ({ ...s, links: v }))}
                      onFill={(values) => setCardDraft((s) => ({ ...s, ...values }))}
                    />
                  )}
                  {CARD_GROUPS.map((g) => {
                    // In the group's own order (logo and colours before the look), not the card's print order.
                    const fields = g.keys.flatMap((k) => CLIENT_CARD_FIELDS.filter((f) => f.key === k));
                    const filled = fields.filter((f) => (cardDraft[f.key] || "").trim()).length;
                    // "More details" stays folded until asked for, so a new card is a short form.
                    const openGroup = !g.advanced || cardMore;
                    return (
                      <div key={g.id} className="space-y-4 border-t border-border pt-4 first:border-t-0 first:pt-0">
                        {g.advanced ? (
                          <button
                            type="button"
                            className="flex w-full items-center justify-between text-left font-medium"
                            aria-expanded={openGroup}
                            onClick={() => setCardMore((v) => !v)}
                          >
                            <span>{g.name}</span>
                            <span className="text-xs font-normal text-muted-foreground">
                              {filled ? `${filled} filled · ` : ""}{openGroup ? "Hide" : "Show"}
                            </span>
                          </button>
                        ) : (
                          <h3 className="font-medium">{g.name}</h3>
                        )}
                        {openGroup && (
                          <StudioFields
                            fields={fields}
                            values={cardDraft}
                            onChange={(k, v) => setCardDraft((s) => ({ ...s, [k]: v }))}
                            readOnly={!canManage}
                            showHelp={help}
                          />
                        )}
                        {g.id === "brand" && installed && canManage && (
                          <LogoUpload
                            clientId={cardClient}
                            current={cardDraft.logo ?? ""}
                            onUploaded={(url) => setCardDraft((s) => ({ ...s, logo: url }))}
                          />
                        )}
                        {g.id === "brand" && swatches(cardDraft.colors, cardDraft.colorUse).length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5" aria-label="Colours the AI will be told to use">
                            {swatches(cardDraft.colors, cardDraft.colorUse).map((c) => (
                              <span key={c} title={c} className="h-7 w-7 rounded-md border border-border" style={{ background: c }} />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {advanced && (
                    <>
                      <h3 className="font-medium">How it will appear</h3>
                      <pre className="whitespace-pre-wrap break-words rounded-lg bg-secondary p-4 text-sm">
                        {renderClientCard(cardDraft)}
                      </pre>
                    </>
                  )}
                  {installed && canManage && (
                    <button
                      className="studio-button primary"
                      disabled={busy || !cardDraft.brand?.trim()}
                      onClick={() =>
                        run(
                          () =>
                            actions.saveClientCard(cardClient, cardDraft, cardBase),
                          (data) => {
                            setCards((s) => [
                              ...s.filter(
                                (c) => c.client_id !== data.client_id,
                              ),
                              data,
                            ]);
                            setCardBase(data.updated_at);
                          },
                          "Client details saved",
                        )
                      }
                    >
                      Save client details
                    </button>
                  )}
                  <button
                    className="studio-button"
                    onClick={() => {
                      const t = TEMPLATES.find(
                        (t) => t.key === "fix-brief-to-card",
                      )!;
                      choose(t);
                      setCategory(t.category);
                      setClientId(cardClient);
                      setSearch("");
                      setTab("Create");
                    }}
                  >
                    Fill from a client message
                  </button>
                </>
              ) : (
                <EmptyState
                  title="Choose a client"
                  body="Save their details once and include them in every prompt."
                />
              )}
            </section>
          </div>
        )}
        {tab === "My Templates" && (
          <div className="grid gap-5 lg:grid-cols-[1fr_2fr]">
            <section className={panel}>
              <div className="flex flex-wrap justify-between gap-2">
                <h2 className="font-semibold">My Templates</h2>
                {canManage && (
                  <button
                    className="studio-button"
                    onClick={() => {
                      setEditor(blank());
                      setSamples({});
                    }}
                  >
                    New template
                  </button>
                )}
              </div>
              {custom.map((t) => (
                <button
                  className="studio-button w-full text-left"
                  key={t.id}
                  onClick={() => {
                    setEditor(t);
                    setSamples({});
                  }}
                >
                  {t.name}
                </button>
              ))}
              {!custom.length && (
                <EmptyState
                  title="No custom templates yet"
                  body="Duplicate a template from Create, or start a new one here."
                  compact
                />
              )}
            </section>
            <section className={panel}>
              {editor ? (
                <>
                  <h2 className="font-semibold">
                    {editor.id ? "Edit template" : "New template"}
                  </h2>
                  <fieldset disabled={!canManage} className="space-y-4">
                    <label className="block text-sm">
                      Name
                      <input
                        className="field w-full mt-1"
                        value={editor.name}
                        onChange={(e) =>
                          setEditor({ ...editor, name: e.target.value })
                        }
                      />
                    </label>
                    <label className="block text-sm">
                      Category
                      <Select
                        className="field w-full mt-1"
                        value={editor.category}
                        onChange={(e) =>
                          setEditor({
                            ...editor,
                            category: e.target.value as CategoryId,
                          })
                        }
                      >
                        {CATEGORIES.filter((c) => CUSTOM_CATEGORY_IDS.includes(c.id)).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <label className="block text-sm">
                      Purpose
                      <input
                        className="field w-full mt-1"
                        value={editor.purpose}
                        onChange={(e) =>
                          setEditor({ ...editor, purpose: e.target.value })
                        }
                      />
                    </label>
                    <label className="block text-sm">
                      Paste into
                      <input
                        className="field w-full mt-1"
                        value={editor.useIn}
                        onChange={(e) =>
                          setEditor({ ...editor, useIn: e.target.value })
                        }
                      />
                    </label>
                    <label className="flex min-h-11 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={editor.usesClientCard}
                        onChange={(e) =>
                          setEditor({
                            ...editor,
                            usesClientCard: e.target.checked,
                          })
                        }
                      />
                      Add client card
                    </label>
                    <label className="block text-sm space-y-1">
                      <span>Body · use {"{{placeholders}}"} for fields</span>
                      <GrowingTextarea
                        label="Template body"
                        value={editor.body}
                        onChange={editBody}
                      />
                    </label>
                    {editor.fields.map((f) => (
                      <div
                        key={f.key}
                        className="rounded-lg border border-border p-3 space-y-2"
                      >
                        <p className="text-xs font-mono">{`{{${f.key}}}`}</p>
                        <label className="block text-sm">
                          Label
                          <input
                            className="field w-full"
                            value={f.label}
                            onChange={(e) =>
                              editField(f.key, { label: e.target.value })
                            }
                          />
                        </label>
                        <label className="block text-sm">
                          Type
                          <Select
                            className="field w-full"
                            value={f.type}
                            onChange={(e) =>
                              editField(f.key, {
                                type: e.target.value as PromptField["type"],
                              })
                            }
                          >
                            {FIELD_TYPES.map((t) => (
                              <option key={t}>{t}</option>
                            ))}
                          </Select>
                        </label>
                        {(f.type === "select" || f.type === "choice" || f.type === "multi") && (
                          <label className="block text-sm">
                            Options (one per line)
                            <textarea
                              className="field w-full"
                              value={(f.options || []).join("\n")}
                              onChange={(e) =>
                                editField(f.key, {
                                  options: e.target.value.split("\n"),
                                })
                              }
                            />
                          </label>
                        )}
                        <label className="flex min-h-11 gap-2 items-center text-sm">
                          <input
                            type="checkbox"
                            checked={!!f.required}
                            onChange={(e) =>
                              editField(f.key, { required: e.target.checked })
                            }
                          />
                          Required
                        </label>
                      </div>
                    ))}
                  </fieldset>
                  <h3 className="font-medium">Try sample values</h3>
                  <StudioFields
                    fields={editor.fields}
                    values={samples}
                    onChange={(k, v) => setSamples((s) => ({ ...s, [k]: v }))}
                  />
                  <pre className="whitespace-pre-wrap break-words rounded-lg bg-secondary p-4 text-sm">
                    {renderPrompt(editor, samples, card?.card, { language })}
                  </pre>
                  {installed && canManage && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="studio-button primary"
                        disabled={
                          busy || !editor.name.trim() || !editor.body.trim()
                        }
                        onClick={() =>
                          run(
                            () => actions.saveCustomTemplate(editor),
                            (data) => {
                              setCustom((s) => [
                                ...s.filter((t) => t.id !== data.id),
                                data,
                              ]);
                              setEditor(data);
                            },
                            "Template saved",
                          )
                        }
                      >
                        Save template
                      </button>
                      {editor.id && (
                        <button
                          className="studio-button"
                          disabled={busy}
                          onClick={() =>
                            setConfirmation(editor.id)
                          }
                        >
                          Delete template
                        </button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <EmptyState
                  title="Make a template your own"
                  body="Choose a template to view it, or create one using placeholders for the details that change."
                />
              )}
            </section>
          </div>
        )}
        <div hidden={tab !== "Library"}>
          <LibraryTab
            clients={clients}
            templates={templates}
            library={library}
            setLibrary={setLibrary}
            myId={myId}
            canManage={canManage}
            busy={busy}
            run={run}
            copy={copy}
            onOpen={reopen}
          />
        </div>
        {tab === "Skills" && <SkillsTab copy={copy} error={toast.error} />}
      </main>
      {deleteLookId && <ConfirmDialog title="Delete this look?" danger body="This removes the saved look for everyone on the team." confirmLabel="Delete" onCancel={() => setDeleteLookId(null)} onConfirm={() => {
        const id = deleteLookId;
        setDeleteLookId(null);
        void run(() => actions.deleteQuickLook(id), () => setQuickLooks(s => s.filter(p => p.id !== id)), "Look deleted");
      }} />}
      {confirmation && (
        <ConfirmDialog
          title="Delete custom template?"
          body="This removes the template from Prompt Studio. Built-in templates are kept."
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            const id = confirmation;
            setConfirmation(null);
            void run(
              () => actions.deleteCustomTemplate(id),
              () => {
                setCustom((s) => s.filter((t) => t.id !== id));
                setEditor(null);
              },
              "Template deleted",
            );
          }}
        />
      )}
      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </>
  );
}
