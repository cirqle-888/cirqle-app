"use client";

/**
 * Client Flow — one screen that takes a client from an empty card to finished
 * creatives. Each step shows where it stands and has its prompt ready:
 * fill the card, plan the month, make the creatives, hand over to designers.
 * Nothing new is stored: it reads the card, the Social Calendar and the feed.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, CircleDashed } from "lucide-react";
import { ImportPlanButton } from "@/components/prompt-studio/import-plan";
import { monthLabel } from "@/lib/autopilot/social-rules";
import { cardFillPrompt, styleStudyPrompt } from "@/lib/prompt-studio/card-fill";
import {
  CREATIVE_OPTIONS_KEY,
  CREATIVE_STUDY_KEY,
  CREATIVE_TEXT_MODES,
  creativeValuesFromPost,
} from "@/lib/prompt-studio/creative";
import {
  CREATIVE_PACK_KEY,
  FLOW_DAYS_AHEAD,
  PACK_MAX_POSTS,
  cardProgress,
  defaultTextMode,
  flowSummary,
  nextFlowStep,
  packValues,
  type ClientFlow,
  type FlowPost,
  type FlowStep,
} from "@/lib/prompt-studio/flow";
import { renderPrompt } from "@/lib/prompt-studio/render";
import { templateByKey } from "@/lib/prompt-studio/templates";
import type { ClientCard, StudioClient } from "@/lib/prompt-studio/types";
import { contentTypeLabel } from "@/lib/content-brief";
import { loadClientFlow } from "./actions";
import Select from '@/components/ui/select'

const panel = "rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3";
const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

function StepHead({ n, title, done, current }: { n: number; title: string; done: boolean; current: boolean }) {
  return (
    <h2 className="flex items-center gap-2 font-semibold">
      {done ? <Check className="h-4 w-4 text-green-600" aria-label="Done" /> : <CircleDashed className="h-4 w-4 text-muted-foreground" aria-hidden />}
      {n}. {title}
      {current && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Next</span>}
    </h2>
  );
}

export function FlowTab({
  clients,
  clientId,
  onClient,
  card,
  showHelp,
  copy,
  onOpenCard,
  onOpenTemplate,
}: {
  clients: StudioClient[];
  clientId: string;
  onClient: (id: string) => void;
  /** The client's saved card, if any. */
  card: ClientCard | undefined;
  showHelp: boolean;
  /** The page's copy: it may say whether the copy worked, which the flow does not need. */
  copy: (text: string) => void | boolean | Promise<void | boolean>;
  /** Open this client's card in the Client Cards tab (where the AI answer is pasted). */
  onOpenCard: () => void;
  /** Open a template in Create with these values filled in. */
  onOpenTemplate: (key: string, values: Record<string, string>, title: string) => void;
}) {
  // Keyed by client, so a slow answer for the last client never shows under the next one.
  const [loaded, setLoaded] = useState<{ id: string; flow: ClientFlow | null; error: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [textChoice, setTextChoice] = useState("");

  useEffect(() => {
    if (!clientId) return;
    let live = true;
    loadClientFlow(clientId).then(
      (r) => {
        if (live) setLoaded({ id: clientId, flow: r.ok ? (r.data ?? null) : null, error: r.ok ? "" : r.error || "Could not load this client." });
      },
      () => {
        if (live) setLoaded({ id: clientId, flow: null, error: "Could not load this client. Please try again." });
      },
    );
    return () => {
      live = false;
    };
  }, [clientId, reload]);

  const client = clients.find((c) => c.id === clientId);
  const picker = (
    <section className={panel}>
      <h2 className="font-semibold">Client</h2>
      <Select className="field w-full sm:w-96" aria-label="Client" value={clientId} onChange={(e) => onClient(e.target.value)}>
        <option value="">Pick a client</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </Select>
      {showHelp && (
        <p className="text-sm text-muted-foreground">
          Four steps from a new client to finished posts. Each step has its prompt ready: copy it, paste it into the AI tool named, and bring the answer back.
        </p>
      )}
    </section>
  );
  if (!client) return <div className="space-y-5">{picker}</div>;

  const mine = loaded?.id === clientId ? loaded : null;
  const flow = mine?.flow ?? null;
  const progress = cardProgress(card);
  const step: FlowStep = nextFlowStep(card, flow);
  const textMode = textChoice || defaultTextMode(card);
  const waiting = (flow?.posts ?? []).filter((p) => !p.sent);
  const pack = waiting.slice(0, PACK_MAX_POSTS);
  const cardOptions = { name: client.name, links: card?.links ?? "", card: card ?? null };
  const monthTemplate = templateByKey("social-calendar-month");
  const packTemplate = templateByKey(CREATIVE_PACK_KEY);

  const postValues = (p: FlowPost, withFeed: boolean) => ({
    ...creativeValuesFromPost({ title: p.title, contentType: p.contentType, caption: p.caption, notes: p.notes }),
    textMode,
    ...(withFeed && flow ? Object.fromEntries(Object.entries(flow.context).filter(([, v]) => v)) : {}),
  });

  return (
    <div className="space-y-5">
      {picker}
      <p className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm font-medium">
        {mine ? flowSummary(step, flow) : "Loading this client…"}
      </p>
      {mine?.error && <p className="text-sm text-red-600">{mine.error}</p>}

      {/* ── 1. Client Card ── */}
      <section className={panel}>
        <StepHead n={1} title="Client Card" done={progress.ready} current={step === "card"} />
        <p className="text-sm text-muted-foreground">
          {card ? `${progress.filled} of ${progress.total} boxes filled.` : "No card yet."}
          {progress.missing.length > 0 && ` Still needed: ${progress.missing.join(", ")}.`}
          {progress.missing.length === 0 && progress.missingStyle.length > 0 && ` For creatives that match the feed, add: ${progress.missingStyle.join(", ")}.`}
        </p>
        <div className="flex flex-wrap gap-2">
          <button className={`studio-button ${step === "card" ? "primary" : ""}`} onClick={() => void copy(cardFillPrompt(cardOptions))}>
            Copy card prompt
          </button>
          <button className="studio-button" onClick={() => void copy(styleStudyPrompt(cardOptions))}>
            Copy feed-style prompt
          </button>
          <button className="studio-button" onClick={onOpenCard}>
            {card ? "Open card · paste the answer" : "Add card · paste the answer"}
          </button>
        </div>
        {showHelp && (
          <p className="text-xs text-muted-foreground">
            Paste the prompt into Claude, ChatGPT or Gemini with web search on. It reads the client’s Instagram, Facebook and website and answers with every box. Paste that answer under “Fill with AI” on the card, check it, and save.
            {!cardOptions.links && " Add the client’s page links to the card first, so the AI knows where to look."}
          </p>
        )}
      </section>

      {/* ── 2. Month plan ── */}
      <section className={panel}>
        <StepHead n={2} title="Month plan" done={!!flow?.plans.some((p) => p.posts > 0)} current={step === "plan"} />
        <div className="space-y-3">
          {(flow?.plans ?? []).map((p) => (
            <div key={p.month} className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center">
              <div className="flex-1 text-sm">
                <span className="font-medium">{monthLabel(p.month)}</span>{" "}
                <span className="text-muted-foreground">
                  {p.posts
                    ? `· ${p.posts} posts${p.status === "draft" ? " · Draft: mark it Active when it is right" : ""}${p.emptyTrendSlots ? ` · ${p.emptyTrendSlots} trend slots to fill` : ""}`
                    : "· not planned yet"}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {monthTemplate && (
                  <button className={`studio-button ${step === "plan" && !p.posts ? "primary" : ""}`}
                    onClick={() => void copy(renderPrompt(monthTemplate, { month: monthLabel(p.month) }, card))}>
                    Copy plan prompt
                  </button>
                )}
                <ImportPlanButton clientId={clientId} clientName={client.name} month={p.month.slice(0, 7)} label="Paste the answer" onDone={() => setReload((n) => n + 1)} />
                <Link className="studio-button inline-flex items-center" href={p.id ? `/dashboard/social-calendar?calendar=${p.id}` : `/dashboard/social-calendar?create=1&client=${clientId}`}>
                  {p.id ? "Open plan" : "Plan by hand"}
                </Link>
              </div>
            </div>
          ))}
        </div>
        {showHelp && (
          <p className="text-xs text-muted-foreground">
            The plan prompt needs web search (festival dates, trends). Its answer has a full brief for every post; “Paste the answer” adds them all to the Social Calendar. From the 10th, the autopilot also drafts next month by itself for clients with a card and an Active plan.
          </p>
        )}
      </section>

      {/* ── 3. Creatives ── */}
      <section className={panel}>
        <StepHead n={3} title={`Creatives · next ${FLOW_DAYS_AHEAD} days`} done={!!flow && flow.posts.length > 0 && waiting.length === 0} current={step === "creatives"} />
        <label className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:gap-2">
          <span className="text-muted-foreground">Words on the creatives</span>
          <Select className="field flex-1" value={textMode} onChange={(e) => setTextChoice(e.target.value)}>
            {CREATIVE_TEXT_MODES.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </Select>
        </label>
        {flow && !flow.posts.length && (
          <p className="text-sm text-muted-foreground">No dated posts in the next {FLOW_DAYS_AHEAD} days. Plan the month first, or give the posts their dates in the Social Calendar.</p>
        )}
        {pack.length > 1 && packTemplate && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/40 p-3">
            <button className={`studio-button ${step === "creatives" ? "primary" : ""}`}
              onClick={() => void copy(renderPrompt(packTemplate, { ...packValues(pack, flow?.context), textMode }, card))}>
              Copy creative pack · {pack.length} posts
            </button>
            <button className="studio-button" onClick={() => onOpenTemplate(CREATIVE_PACK_KEY, { ...packValues(pack, flow?.context), textMode }, `${client.name} pack`)}>
              Edit the pack first
            </button>
            <span className="text-xs text-muted-foreground">
              One chat makes them all in the same pattern. Attach 3 to 6 past posters and the logo, paste, then say “next” after each image.
              {waiting.length > pack.length && ` The first ${pack.length} of ${waiting.length}; copy again when these are sent.`}
            </span>
          </div>
        )}
        <ul className="divide-y divide-border">
          {(flow?.posts ?? []).map((p) => (
            <li key={p.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1 text-sm">
                <span className="text-muted-foreground">{shortDate(p.date)}{contentTypeLabel(p.contentType) ? ` · ${contentTypeLabel(p.contentType)}` : ""}</span>{" "}
                <span className="font-medium">{p.title}</span>
                {p.sent && <span className="ml-2 rounded-full bg-green-500/10 px-2 py-0.5 text-xs text-green-700 dark:text-green-300">With designer</span>}
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="studio-button" title="Several different ideas for this post, each with an image prompt"
                  onClick={() => onOpenTemplate(CREATIVE_OPTIONS_KEY, postValues(p, false), p.title)}>
                  Options
                </button>
                <button className="studio-button" title="One finished creative in the pattern of this client's past posters"
                  onClick={() => onOpenTemplate(CREATIVE_STUDY_KEY, postValues(p, true), p.title)}>
                  Study and match
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* ── 4. Designers ── */}
      <section className={panel}>
        <StepHead n={4} title="Designers" done={step === "designers"} current={step === "designers"} />
        <p className="text-sm text-muted-foreground">
          {flow
            ? `${flow.posts.filter((p) => p.sent).length} of ${flow.posts.length} posts due in the next ${FLOW_DAYS_AHEAD} days are with the designers. Posts in an Active plan go to Requests by themselves when their deadline comes; the designer opens the request, makes the creative with the same buttons, and only finishes it by hand (words, logo, checks).`
            : "Posts in an Active plan go to Requests by themselves when their deadline comes."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Link className="studio-button inline-flex items-center" href="/dashboard/requests">Open Requests</Link>
          <Link className="studio-button inline-flex items-center" href={flow?.plans.find((p) => p.id) ? `/dashboard/social-calendar?calendar=${flow.plans.find((p) => p.id)!.id}` : "/dashboard/social-calendar"}>Open Social Calendar</Link>
        </div>
      </section>
    </div>
  );
}
