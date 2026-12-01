# Prompt Studio — build spec

**What it is:** a page in the Cirqle app where anyone on the team picks a client and a template, fills a few boxes in plain words, and gets a ready-to-paste prompt. They paste it into any AI (Claude, ChatGPT, Gemini), or press "Generate here" to get the final prompt inside the app. Each client's details are saved once as a **Client Card** and added to every prompt automatically.

**Already written (do not rewrite, only integrate):**

| File | What it holds |
|---|---|
| `src/lib/prompt-studio/types.ts` | `PromptTemplate`, `PromptField`, `ClientCard`, categories |
| `src/lib/prompt-studio/client-card.ts` | `CLIENT_CARD_FIELDS` (13 fields) and `CARD_PREFILL_FROM_CLIENT` |
| `src/lib/prompt-studio/templates.ts` | `CATEGORIES` (5) and `TEMPLATES` (48 built-in templates) |
| `src/lib/prompt-studio/render.ts` | `renderPrompt`, `renderBody`, `renderClientCard`, `missingRequired`, `placeholdersIn`, `estimateTokens` |
| `src/lib/prompt-studio/prompt-studio.test.ts` | Library and renderer tests (10, passing) |
| `skills/*/SKILL.md` | 4 reusable skills: video-ad-production, video-prompt-writer, video-finishing, prompt-template-builder |
| `src/lib/prompt-studio/skills.ts` + `skills.test.ts` | Skills as data for the Skills tab (generated; tests passing) |
| `scripts/sync-prompt-skills.mjs` | Regenerates `skills.ts` after a SKILL.md is edited or added |

Built-in templates live in code. The database only holds what people save: client cards, their own custom templates, and the prompt library.

---

## 1. House rules to follow

- Read `AGENTS.md`. This Next.js version differs from training data. Check `node_modules/next/dist/docs/` before writing routes or server actions.
- **Reads are server-side only.** Use `createAdminClient()` and `fetchAll()` in `page.tsx`, the way `quote-planner/page.tsx` does. The browser never calls `.from()`; `rls-grants.test.ts` fails if it does.
- **Writes go through `'use server'` actions** guarded by `requirePermission(...)` from `@/lib/permissions/check`. A `'use server'` file may export **only** async functions. Put shared types in `src/lib/prompt-studio/types.ts`.
- Reuse the existing UI: the `Header` component, `.field` inputs, `bg-card border border-border rounded-xl` sections, `useToast`/`ToastContainer`, `ConfirmDialog`, `EmptyState`.
- "Not set up yet" pattern: copy `finance/profit-sharing/_not-installed.tsx` and the missing-table detection in its `_shared.ts` (`PGRST205` / "does not exist").

## 2. Database — `supabase/migrations/20261028120000_prompt_studio.sql`

Wrap it in `BEGIN; … COMMIT;` and make it safe to re-run (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`).

```
prompt_client_cards
  id uuid pk default gen_random_uuid()
  client_id uuid not null unique references clients(id) on delete cascade
  card jsonb not null default '{}'          -- keys = CLIENT_CARD_FIELDS[].key
  updated_by uuid references employees(id) on delete set null
  created_at, updated_at timestamptz not null default now()

prompt_templates                            -- custom templates only
  id uuid pk
  key text not null unique                  -- 'custom-<slug>-<short id>'
  name text not null
  category text not null check (category in ('ad','film','product','agency','fix'))
  purpose text, use_in text
  uses_client_card boolean not null default true
  fields jsonb not null default '[]'        -- PromptField[]
  body text not null
  based_on text                             -- built-in key it was duplicated from
  created_by uuid references employees(id) on delete set null
  created_at, updated_at, deleted_at

prompt_library                              -- saved prompts
  id uuid pk
  client_id uuid references clients(id) on delete set null
  template_key text not null, template_name text not null
  title text
  inputs jsonb not null default '{}'
  prompt text not null
  ai_result text
  is_favorite boolean not null default false
  created_by uuid references employees(id) on delete set null
  created_at timestamptz not null default now(), deleted_at timestamptz
  index (created_at desc) where deleted_at is null; index (client_id)
```

- **Security:** follow the `20261022100000_profit_sharing.sql` pattern. Enable RLS, `REVOKE ALL … FROM anon, authenticated`, `GRANT ALL … TO service_role`, no policies.
- **Permissions:**
  - `prompt_studio.view` (label "Use Prompt Studio"): open the page, build, copy, generate, and save to the library.
  - `prompt_studio.manage` (label "Manage Prompt Studio"): edit Client Cards and create, edit or delete custom templates.
  - Grant both to designations where `is_admin = TRUE`.
- **Rollback:** `supabase/rollbacks/20261028120000_prompt_studio_down.sql`.
- **APPLIED.md:** add a row under "Waiting to be applied".

## 3. Wiring

- `src/lib/permissions/keys.ts`: add `PROMPT_STUDIO_VIEW` and `PROMPT_STUDIO_MANAGE` with doc comments. Not financial, not critical.
- `src/lib/supabase/middleware.ts` `ROUTE_PERMS`: add `[/^\/dashboard\/prompt-studio/, 'prompt_studio.view']`.
- `src/lib/nav-sections.ts`, **Marketing** section, right after Social:
  - Label `Prompt Studio`, href `/dashboard/prompt-studio`, icon `Wand2`, `requiredPerm: 'prompt_studio.view'`.
  - Keywords: `prompt, ai video, veo, kling, script, voiceover, music, client card, template, film, series, product video, reel`.
- `src/components/layout/header.tsx` `ROUTE_LABELS`: `'prompt-studio': 'Prompt Studio'`.

## 4. Files — `src/app/(dashboard)/dashboard/prompt-studio/`

- **`page.tsx`** (server, `dynamic = 'force-dynamic'`)
  - Gate with `prompt_studio.view` (admin always).
  - Load: active clients (`id, name, phone, address`), all cards, custom templates (not deleted), and the latest 200 library rows.
  - Pass `canManage` and `aiEnabled = !!process.env.GROQ_API_KEY`.
  - If the tables are missing, render `NotInstalled` above a working Create tab. Built-in templates and Copy still work; saving is hidden.
- **`actions.ts`**, each action returning `{ ok, error?, data? }`:
  - Manage permission: `saveClientCard(clientId, card)`, `saveCustomTemplate(t)`, `deleteCustomTemplate(id)` (soft delete).
  - View permission: `saveToLibrary(row)`, `toggleFavorite(id)`, `deleteLibraryItem(id)` (soft delete).
  - `generateWithAI(prompt)`, view permission, using `callGroqJSON` from `@/lib/ai/groq`:
    - System prompt: `Follow the user's instructions exactly. Reply ONLY with JSON {"result": "<your full answer as plain text>"}.`
    - Options: `{ maxTokens: 1500 }`.
    - Return `result`. Show a friendly error if it is empty.
- **`prompt-studio-client.tsx`**: the UI below.

## 5. UI — simple first, power second

Five tabs across the top: **Create · Client Cards · My Templates · Library · Skills**. On a phone everything stacks into one column with large tap targets.

### Create (the default tab)

1. **Client**
   - A searchable picker with "No client" first. Next to it is a chip showing the card's state:
     - Green "Card saved": hovering shows the card.
     - Amber "No card yet · Add": opens the Client Cards tab on that client.
2. **Template**
   - Category chips (the 5 from `CATEGORIES`, plus "My templates" and "Favorites"). Add a search box that matches name and purpose.
   - Template cards show the name and the purpose line. Custom templates get a small "Custom" badge.
   - Starring a template keeps it at the top. Store stars in localStorage, wrapped in try/catch.
3. **Fill**
   - The form is built from `template.fields`:
     - `textarea` auto-grows, `select` uses the given options, `number` uses a small input.
     - Required fields show an asterisk; `help` appears as grey text under its field.
   - Above the form, show "Paste the answer into: {useIn}". Below it, show the tip.
4. **Result**, a live preview updated as the user types:
   - Read-only monospace box showing `renderPrompt(template, values, card)`, with "≈ N tokens" from `estimateTokens`.
   - **Copy prompt** (primary button):
     - Disabled until `missingRequired` is empty; while disabled, list the missing labels.
     - Ctrl/Cmd+Enter copies.
     - After copying: toast "Copied — paste into Claude, ChatGPT or Gemini".
   - **Generate here** (only if `aiEnabled`):
     - Runs `generateWithAI` and shows the answer in a second box with its own Copy button.
     - Small note under it: "Free AI — check Malayalam wording before use."
   - **Save to Library**: saves the prompt, inputs and AI result, with an optional title.
   - **Duplicate as my template** (manage permission only): opens My Templates prefilled with this template.
   - **Clear**: empties the form.
- Remember the last client, category and template in localStorage, wrapped in try/catch.

### Client Cards

- A list of active clients with search. Each row shows "Card saved · updated <date>" or "No card".
- Clicking a row opens a form of the 13 `CLIENT_CARD_FIELDS`.
  - With no card yet, prefill brand, contact and location from the client record (`CARD_PREFILL_FROM_CLIENT`).
  - Show a live "How it will appear" preview from `renderClientCard`.
- Save requires manage permission; without it the form is read-only.
- Button **"Fill from a client message"**: switches to Create with the `fix-brief-to-card` template and this client selected.

### My Templates

- A list of custom templates, plus **New template**.
- Editor fields: name, category, purpose, "paste into", "add client card" toggle, and body.
- Fields are **detected automatically** from the `{{placeholders}}` in the body using `placeholdersIn()`:
  - Each detected field gets editable label, type and required settings, and defaults to a textarea.
  - Fields are added or removed as the body changes, keeping settings already chosen.
- Live preview with sample values. Saving requires manage permission.

### Library

- Saved prompts, newest first. Filters: client, template, favorites only; plus search.
- Each row shows title, client, template and date, with these actions:
  - Copy prompt and Copy AI result.
  - Favorite toggle.
  - **Open in Create**, which restores the template, client and inputs.
  - Delete, behind `ConfirmDialog`.

### Skills

The reusable Claude skills for video work. They are already written; the tab only lists them and offers downloads.

- **Source of truth:** `skills/<name>/SKILL.md` at the repo root (4 skills, committed).
- **Generated module:** `src/lib/prompt-studio/skills.ts` is generated from those files by `node scripts/sync-prompt-skills.mjs`. `skills.test.ts` fails if the two drift apart.
- **Make Claude Code load them:** copy each `skills/<name>/` folder into `.claude/skills/<name>/`, or symlink `.claude/skills` → `../skills`. `.claude/` is git-ignored, so this stays local; do it once on this Mac.
- **The tab:**
  - One card per skill from `PROMPT_SKILLS`, showing the title and summary plus four buttons:
    - **Download .zip** builds `<name>.zip` containing `<name>/SKILL.md` in the browser with `jszip` (already a dependency). This is the format claude.ai uses for uploading a skill.
    - **Download SKILL.md** saves the plain file.
    - **Copy** copies the text.
    - **View** expands it read-only.
  - At the top: **Download all (.zip)** with every skill in one zip.
  - A short "How to use" box in plain words:
    1. In Claude (web or desktop), go to Settings → Capabilities → Skills, upload the .zip, and switch it on.
    2. Claude Code needs nothing more; the skills are already in this project.
    3. To add or improve a template, ask Claude: "use prompt-template-builder to add templates for …".
- **Permissions:** visible to anyone with `prompt_studio.view`. The skills are static text with no secrets, and there is no database.

## 6. Done when

- [ ] Work is on a new branch `feature/prompt-studio`.
- [ ] `npm run typecheck`, `npm test` and `npm run lint` pass.
- [ ] I can open `/dashboard/prompt-studio` locally, pick a client, fill "Video clip" and copy a prompt. Check it at phone width and desktop width.
- [ ] Without the migration applied, the page still loads, Copy works, and the setup banner shows.
- [ ] Everything is committed on the branch. **Do not push or run the migration.** Tell me the SQL file to run in Supabase and the checks to do after.

---

## 7. Added 31 Oct 2026 — Offer Flyer and fixes

- **Offer Flyer category** (first tab), two built-in templates:
  - **3D text effect** (`flyer-text-effect`): offer words as 3D lettering. Effect, letter shape and angle are picture cards; depth, light, extra effects, background and size are quick choices; four one-click looks; a live preview of the typed text; an optional reference picture with ticks for what to copy (effect, colours, letter shape, lighting, whole design). Based on the team's old "auto-generate prompts" sheet.
  - **Product photo fix** (`flyer-product-photo`): edits a client's WhatsApp product photo — clean standard shot, new angle, complete missing parts, fix quality, 3D/premium, falling or floating, several units, match the other products, remove clutter. Angle, pose and shadow are picture cards; defaults give a transparent 4K PNG; four "Quick looks" give every product in a flyer the same look. The client's photo can be added for a live preview (it stays in the browser).
- New field types `choice` (picture cards) and `multi` (tick several, joined with `"; "`), plus `preview`, `attach`, `defaults`, `presets` and `livePreview` on templates (see `types.ts`).
- Migration `20261031090000_prompt_studio_flyer.sql` lets custom templates use the Offer Flyer category.
- Fixes: "Generate here" asks for plain text (`callGroqText`); no dangling "Use the CLIENT CARD above" when there is no card; a Language picker per prompt; the Library loads 50 at a time with server-side search and "Show older prompts"; only the person who saved a prompt (or a manager) can delete it; title/answer size checks; Client Card saves refuse to overwrite a newer version; an editable **Answer** box that can be saved, sent to the next template, or used to fill a Client Card; Malayalam-aware token estimate; `sync-prompt-skills.mjs` also refreshes `.claude/skills` and `.agents/skills`.

### Update — 3D text effect matched to real flyers
- **Space for the text**: picture cards for Wide banner, Wide, Square, Tall, Small corner badge, or **Fit the coloured box in my layout** — paint the text space in the flyer layout white or one solid colour, add the picture, and the AI fills exactly that box.
- **Styles from the team's flyers**: bubble 3D with thick outline, glossy two-colour on a shape, cartoon sticker, gold and red festive, wooden sign board, food texture, water splash, cloud white (20 effects in all), and eight Quick looks named after them.
- **Things around the text** (optional): shape plate, ribbon, confetti, stars, splashes, leaves, fruit and veg, water, cart, megaphone, gifts, balloons, emoji, trumpets, diyas, fireworks, clouds, chain and lock, snacks. Nothing ticked gives clean text only.
- **Lines** (1, 2, 3 stacked, or one big word), a **small ribbon line**, **Letters** (English, Malayalam, Arabic) and a "My typed text" reference so Malayalam letters stay correct.

### Update — Style from a picture (reusable styles)
- **Style from a picture** (`flyer-style-recipe`, Offer Flyer): add any picture — another flyer, a scene, weather, a photo — or just describe it, tick what to take (text effect, colours, elements, scenery, weather, lighting, whole design), and the AI answers with a STYLE RECIPE: NAME, STYLE, COLOURS, ELEMENTS, Avoid. No client details, so it works for anyone.
- **Save as a style**: saves the answer to the Library (title = its name). Saved styles appear in **Mix in a saved style** on every template, which adds the recipe between the Client Card and the task.
- **Make a text template from it** (manage permission): creates a custom Offer Flyer template — text, lines, ribbon line, space, background — with the recipe built in, under My templates.
- Code: `src/lib/prompt-studio/style.ts`; the page loads the latest 100 saved styles.

### Update — Product 3D look (direct)
- **Product 3D look (direct)** (`flyer-product-direct`, Offer Flyer): a finished image-edit prompt pasted straight into ChatGPT images or Gemini together with the client's photo — no chat AI in between.
- It locks the product (shape, model, size, every colour, every word and logo letter for letter, material) and changes only the photography: angle, pose, light, shadow and reflection, units, clean-up (background, hands, stickers, glare, creases, blur). Transparent 4K PNG by default.
- Its four Quick looks use the same "same look" wording as **Product photo fix**, so products made with either template match in one flyer.
- New template flag `direct: true` hides "Generate here" and the Answer box and tells the user to paste the prompt with the photo.

### Update — Product photo (general)
- `flyer-product-direct` is now **Product photo (general)**: one direct prompt for any client product photo. With nothing filled in, Copy gives a complete general prompt (same product, realistic 3D studio look, soft shadow, transparent background, upscaled).
- Eleven optional properties, each a tick box: angle, pose, light, shadow, finish, units, clean-up, fix or complete, background, size and sharpness, match the other products. Ticking one shows its choices (with pictures where useful), "say it in your words" and a reference picture; unticking returns to the general words without losing what was typed.
- New field type `toggle` and `showIf` (fields behind a tick box count as empty while it is unticked), and placeholders with general words: `{{key|default words}}`. Custom templates may include tick boxes (they are not in the body).
- In Figma: edit with the prompt, then click Remove background for a real transparent PNG.

---

## 8. Added 29 Nov 2026 — Creatives from the plan, and Client Flow

- **Three creative templates** (Social Media):
  - **Creative: quick options** (`social-creative-options`): one post idea in, several different concepts out, each with an image prompt.
  - **Creative: study and match** (`social-creative-study`, direct): one finished post in the pattern of the client's past posters, from the card's audience, the posts that did well, competitors, and the recent posts it must not repeat.
  - **Creative: pack of posts** (`social-creative-pack`, direct): several planned posts in one chat, one image each, same pattern, no two alike.
- **Make creative from a post**: the brief on a Social Calendar item, a request and a task has **Creative options** and **Study and match** next to "Copy AI prompt". They open Prompt Studio in a new tab with the post filled in. The post travels through browser storage (`prompt-studio-handoff`, 10 minutes), not the link.
- **Bring in from the app**: fills the empty "Posts that did well", "Recent posts" and "Competitors" boxes from the client's synced Instagram posts, the Social Calendar and the Ad Library (saved ads only for people with Advertising access). Code: `creative.ts` (pure), `creative-load.ts` (reads).
- **Client Flow tab** (`?tab=flow`, also linked from every "Copy for AI" menu): one screen per client with four steps and the prompt for each.
  1. Client Card: how full it is, what is missing, the card prompt and the feed-style prompt, and a jump to the card to paste the answer.
  2. Month plan: this month and next, the plan prompt, "Paste the answer" (imports into the Social Calendar).
  3. Creatives: the posts due in the next 14 days, each with Options and Study and match, and **Copy creative pack** for all of them at once.
  4. Designers: what is already in Requests.
  - Words on the creatives default to "the AI writes them" for English clients and "picture only" for every other language.
  - Nothing new is stored; no migration. Code: `flow.ts` (pure), `flow-tab.tsx`, `loadClientFlow` in `actions.ts`.
- **AI connector**: tools `client_flow` and `build_creative_prompt` (options, study, pack), and prompts `client_flow` and `make_creatives`.

---

## 9. Added 1 Dec 2026 — 65 more templates, five business groups, strict department view

- **65 new built-in templates** (137 in all), in the house format:
  - 29 in the groups that already existed, in `src/lib/prompt-studio/templates-more.ts`: Offer Flyer 5, Social Media 7, Ad Video 6, Film & Series 2, Product 4, Agency Services 2, Fix & Reuse 3.
  - 36 in five new groups, in `src/lib/prompt-studio/templates-business.ts`: **Branding** (`brand`, 7), **Websites** (`website`, 7), **Sales & Client Messages** (`sales`, 10), **Accounts & Compliance** (`accounts`, 6), **Team & Operations** (`ops`, 6).
  - Shared pieces (`NEED`, `SOCIAL_SAFE`, `AVOID_LINE`, `TONE`, `CHANNEL`, `DRAFT_RULE`) moved to `template-parts.ts`, so the template files do not import each other.
- **Rules for the new groups:**
  - Every message to a lead or client says it is a draft for a person to approve. The app sends nothing.
  - Accounts templates open their answer with "DRAFT: a partner CA/CS must confirm this before it is used", never state a tax rate, section number or due date of their own (the user types what the CA confirmed), and never ask for a government-portal password. Their tip reminds the user to remove ID and bank numbers before pasting.
- **Strict department view** (`departments.ts`, `scope.ts`): a person narrowed to their department sees its template groups and nothing else.
  - A department or team the lists do not know adds no groups; before, it opened every group.
  - A narrowed person with no department on the lists, or whose departments cannot be read, sees Fix & Reuse only.
  - Admins and people who see every client still see every group.
  - New groups by department: Branding → Branding & Identity, General Design, Print Collateral; Websites → Digital Setup. **Sales & Client Messages, Accounts & Compliance and Team & Operations belong to no department**, so only admins and people who see every client see them. To give one to a department, add it to `GROUPS_BY_DEPARTMENT` or `GROUPS_BY_TEAM`.
- **Migration** `20261201120000_prompt_studio_business_groups.sql`: lets team templates ("My templates") be saved under the new groups. Built-in templates need no SQL. Until it runs, saving a team template under a new group shows a plain message instead of a database error.
- **Not in this change** (next): History on every copy, the Recent row, remembered answers and Recipes.
