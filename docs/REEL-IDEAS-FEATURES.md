# Features from saved reels

**11 December 2026.** Farooq had about 1,100 Instagram posts and reels saved or sent to himself over five years. Of these,
457 are about AI, marketing, design, fonts or tech, so they are relevant to Cirqle. They were grouped by the feature each
one describes, and the app was checked for what already exists. Counts are approximate: the grouping used captions and
account names, not the videos themselves.

Cost guardrail kept: everything in phase 1 runs in the browser or in Prompt Studio's existing templates. Phase 1 adds no
tables, makes no API calls and has no running cost.

## Phase 1: built in `feat/reel-ideas-tools`

### Design Tools page (`/dashboard/design-tools`, a tab beside Prompt Studio)

Gated on `prompt_studio.view`, like Prompt Studio. All pure logic is in `src/lib/design-tools/` and covered by
`design-tools.test.ts`.

| Tool | Reels behind it | What it saves |
| --- | --- | --- |
| QR code: link, WhatsApp chat with a message typed in, phone, UPI payment, Wi-Fi, text. PNG and print SVG | 2, plus every offer flyer | No third-party QR sites with ads or expiring links. A WhatsApp QR that names the offer shows the shop which flyer brought the customer |
| Colours: the main colours of a logo or photo, and colours that go with one colour | 21 | Brand colours for a Client Card or Figma in seconds |
| Resize: 17 platform and print sizes, fill-and-crop or fit-with-border, JPG/PNG/WebP with quality | 9 | One picture made ready for every platform without opening Photoshop |
| Remove background: the on-device model the Portfolio already uses | 7 | Transparent product PNGs for flyers at no cost |
| Caption check: hook length, call to action, hashtags, AI-sounding words, emoji, capitals; links to the two new templates | 10 (hooks, captions, Instagram agent skill) | Fewer weak or AI-sounding posts reach clients |

### Prompt Studio: 11 new templates

| Key | Category | Reels behind it |
| --- | --- | --- |
| `flyer-characters-3d` | Offer Flyers | Poster characters to 3D |
| `flyer-title-replace` | Offer Flyers | Title and typography replacement (5) |
| `ad-organic-test` | Ad Videos | Test as organic reels before spending (4) |
| `ad-targeting-check` | Ad Videos | Kozhikode targeting, leads from Kolkata (1) |
| `ad-competitor-study` | Ad Videos | Finding competitors' ads (2) |
| `agency-reel-hooks` | Agency | Hook scoring (Instagram agent skill) |
| `agency-instagram-audit` | Agency | Instagram audits with Claude (5) |
| `agency-2d-to-3d` | Agency | 2D plans and designs to 3D renders (6) |
| `business-search-visibility` | Business | SEO, GEO and AEO: being found on Google and in ChatGPT (8) |
| `business-new-business-outreach` | Business | Supermarket and new-shop outreach (4) |
| `fix-humanize` | Fix | Making ChatGPT text not sound like AI (6) |

They appear in the Cirqle connector's `list_prompt_templates` automatically.

## Phase 2: needs a decision or a table

| Feature | Reels | Fits into | Why it is not in phase 1 |
| --- | --- | --- | --- |
| Design Kit: a shared, searchable library of fonts (including Malayalam), mockup sites, free assets and logo, UI and brand inspiration, each with a licence note | ~150 | Roadmap Wave E, Knowledge Base | Needs a `design_resources` table. Migrations are run by hand |
| Design Academy: one technique tip a week per designer (Photoshop, Illustrator, Figma), ticked off and visible in Performance | 44 | Performance scorecards | Needs product decisions on how it is scored |
| Lead location guard: flag leads whose phone or city is outside the ad's target area, and link to `ad-targeting-check` | 1 + Leads data | Leads | Needs a look at the lead fields that real forms store |
| Organic-test tracker in Social: tag reels as tests, compare their numbers after 48 hours, and turn the winner into an ad plan | 4 | Social insights, Advertising | Needs the insights refresh timing confirmed |
| "AI search visibility" as a sold service: a Pricing Matrix line and a monthly recurring task using the new template | 8 | Pricing Matrix, task templates | A pricing decision |
| New-business source in Field Marketing (shops seen in local news) with the outreach template one tap away | 4 | Field Marketing | Small UI change, after the outreach template has been used |

## Phase 3: later, or not app features

- **AI media tools (50 reels):** free video generation, voice cloning, AI music and sound effects. Prompt Studio and the
  Creative Claw connector already cover these. At most, add a "which tool for what" card to the Skills tab.
- **Automation and dev helpers (14 reels):** n8n-style flows. Compare with Autopilot (`docs/AUTOPILOT.md`) before
  adding anything.
- **Staff IT help (85 reels):** Windows, phone, Wi-Fi and WhatsApp tips. These are not features. Put them on an IT tips
  page in the Knowledge Base if Wave E is built.
- **Business ideas (33 reels):** for the Cirqle opportunity research, not the app.

## Checks run

- `npm test`: every new test passes. One test was already failing on `main`
  (`vault/boundaries.test.ts` names `supabase/reference-rules.test.ts`), and this branch does not touch it.
- `npm run typecheck`: clean.
- Lint: 0 problems in the changed files. Full `npm run lint`: 0 errors and 2,127 warnings, inside the 2,128 budget.
- `npm run build`: the privacy gate passes. `next build` could not fetch Google Fonts in the sandbox where this was
  written, so it was not run to the end there.
