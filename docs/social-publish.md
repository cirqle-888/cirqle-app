# Chat-ൽ നിന്ന് social publishing — implementation note

Approved design (chat bubble) → **Schedule** → ഒരു sheet → ഒരു button → server കൃത്യസമയത്ത് Instagram / Facebook Page-ൽ post ചെയ്യുന്നു. എല്ലാ app-ഉം അടച്ചിരുന്നാലും.

> ഈ branch-ൽ live database, live account, real post ഒന്നും തൊട്ടിട്ടില്ല. എല്ലാ test-ഉം fake clock + mock Meta ഉപയോഗിച്ചാണ്. Live-ൽ ഒന്നും verify ചെയ്തിട്ടില്ല.

## 1. Tap sequence

1. Chat-ൽ design **Approved** ആയ bubble-ൽ **Schedule** chip അമർത്തുക (approval മാത്രം ഒരിക്കലും post ചെയ്യില്ല).
2. Sheet തുറക്കും (desktop: വലതുവശത്ത് panel, phone: bottom sheet): preview, client, account handles, format, caption + hashtags, suggested time (client-ന്റെ time zone).
3. **Schedule 2 posts · Today 7:30 PM IST** അമർത്തുക. അതുതന്നെ confirmation.
4. Bubble-ൽ "Scheduled · Today 7:30 PM IST" + IG/FB icons + **Manage**.
- **Publish now…** വേറെ button ആണ്: accounts list കാണിച്ച് ഒരിക്കൽ കൂടി confirm ചെയ്യണം.
- `social.approve` ഇല്ലാത്തവർക്ക് **Save draft** / **Send for approval** മാത്രം.

## 2. Permissions (server-ൽ check ചെയ്യുന്നു)

| Permission | എന്ത് |
|---|---|
| `social.view` | bubble status കാണാം |
| `social.publish` | sheet തയ്യാറാക്കാം, draft, send for approval, caption generate |
| `social.approve` | Schedule, Publish now, cancel, retry |
| `social.connect` | accounts connect ചെയ്യൽ (ഇപ്പോഴുള്ള Social settings) |

Admin "view as" preview-ൽ എല്ലാ write-ഉം refuse ചെയ്യും.

## 3. Formats (capability matrix, `src/lib/social-publish/capabilities.ts`)

| | Instagram | Facebook Page |
|---|---|---|
| Image post | auto | auto (photos) |
| Carousel | auto (image + video) | auto (photos മാത്രം; video ഉണ്ടെങ്കിൽ refuse) |
| Reel (9:16 video) | auto | auto (`video_reels` start → upload → finish, 3–90 s) |
| Image Story | auto | **Manual posting required** (default) |
| Video Story | auto | **Manual posting required** (default) |

FB Page Stories: test account-ൽ check ചെയ്ത ശേഷം മാത്രം `META_FB_PAGE_STORIES=1` env വെക്കുക. അതുവരെ ആ സമയത്ത് "Manual posting required" reminder മാത്രം.

## 4. Activation (ക്രമത്തിൽ, owner അനുവദിച്ച ശേഷം മാത്രം)

1. **Backup:** `npm run db:backup`.
2. **Migration:** Supabase SQL editor-ൽ `supabase/migrations/20261225120000_chat_social_publishing.sql` run ചെയ്യുക. (പുതിയ tables: `social_publish_groups`, `social_publish_presets`, `social_caption_cache`, `social_dispatch_heartbeat`; `social_posts`-ൽ പുതിയ columns; RPC `claim_due_social_posts`, `social_dispatch_backlog`; `messages`-ൽ trigger — approval മാറിയാൽ / message delete ആയാൽ pending posts → Needs review.)
3. **Deploy** (main-ലേക്ക് push — Farooq പറയുമ്പോൾ മാത്രം).
4. **Minute scheduler:** `supabase/optional/social_dispatch_minute.sql` run ചെയ്യുക (pg_cron + pg_net, secrets Vault-ൽ: `cirqle_app_url`, `cirqle_cron_secret`). ഇത് ഇല്ലെങ്കിൽ sheet-ലെ Schedule button off ആയിരിക്കും ("scheduler is off"), daily cron (07:00 UTC) safety net മാത്രം.
5. **Check:** `select * from social_dispatch_heartbeat;` — `last_run_at` ഓരോ മിനിറ്റിലും മാറണം.
6. Meta app-ന് `instagram_content_publish`, `pages_manage_posts`, `pages_read_engagement`, `pages_show_list` permissions (App Review) വേണം.
7. Client accounts: Social settings-ൽ `publishing_enabled` on, ശരിയായ client-ന് link ചെയ്തത്. Cirqle-ന്റെ സ്വന്തം accounts ഒരിക്കലും client post-ന് fallback ആകില്ല.

## 5. Controlled live test (dedicated test accounts, owner-ന്റെ വ്യക്തമായ അനുമതിയോടെ മാത്രം)

1. ഒരു test client + test IG business account + test FB Page (public reach ഇല്ലാത്തത്).
2. Test chat-ൽ fictional poster approve ചെയ്യുക → Schedule → 10 മിനിറ്റ് കഴിഞ്ഞുള്ള custom time.
3. `social_posts` rows: `status=scheduled`, `dispatch_stage=queued` → സമയത്ത് `published`, `provider_ids`-ൽ media id.
4. Bubble "Published" ആകുന്നു, View link ശരി, posting queue-ൽ item "Posted".
5. Undo approval test: വേറൊന്ന് schedule ചെയ്ത് approval undo ചെയ്യുക → "Needs review", post പോകരുത്.
6. ഓരോ format-ഉം (carousel, Reel, IG Story) ഒന്നൊന്നായി. FB Page Story ആദ്യം manual ആയി തന്നെ വിടുക.

## 6. സുരക്ഷ ക്രമീകരണങ്ങൾ

- ഒരു delivery = ഒരു `social_posts` row (account + placement). `idempotency_key` unique; Schedule രണ്ടുപേർ ഒരുമിച്ച് അമർത്തിയാലും ഒന്ന്.
- Worker lease (`FOR UPDATE SKIP LOCKED`, 270 s) + version; public POST-ന് മുൻപ് `submitting` save ചെയ്യുന്നു. Timeout ആയാൽ retry-ക്ക് മുൻപ് Meta-യിൽ reconcile; ഉറപ്പില്ലെങ്കിൽ "Needs review", വീണ്ടും post ഇല്ല. Public publish calls `retries: 0`.
- Media: private bucket-ൽ നിന്ന് dispatch-ന് തൊട്ടുമുൻപ് signed URL (6 h). Chat preview copy അല്ല, original file.
- Caption AI: Client Card facts + approved design text മാത്രം; full chat history, credentials, internal comments അയക്കില്ല. Facts-ൽ ഇല്ലാത്ത phone/URL/price വന്നാൽ നീക്കും. Human edit ഒരിക്കലും overwrite ചെയ്യില്ല. Rate limit 6/min/staff, cache.

## 7. Rollback

1. `select cron.unschedule('cirqle-social-dispatch');` (scheduler നിർത്തുക).
2. Pending chat posts cancel: `update social_posts set status='cancelled', lease_owner=null, lease_until=null where group_id is not null and status in ('scheduled','draft','needs_review');`
3. Code revert (deploy ചെയ്ത commit).
4. ആവശ്യമെങ്കിൽ `supabase/rollback/20261225120000_chat_social_publishing_down.sql` (published rows-ന്റെ history കളയും — backup ആദ്യം).

## 8. Verify ചെയ്തത് / ചെയ്യാത്തത്

- ✅ Lint, `lint:privacy`, typecheck, full Vitest suite, `next build`, native-app tests + typecheck. Social publishing tests: `src/lib/social-publish/scenarios.test.ts`, `units.test.ts`.
- ✅ Fictional data-യിൽ UI screenshots (desktop, 390 px, 320 px, dark).
- ❌ Live scheduler, real Meta API, App Review, real posts, FB `photo_stories` / `video_stories` flow (docs sandbox-ൽ block ആയിരുന്നു), native app-ൽ inline Schedule (PR 108 native chat-ൽ ഉള്ളതുകൊണ്ട് തൊട്ടില്ല; native-ൽ നിന്ന് web chat link വഴി).

## 9. Files

- Rules: `src/lib/social-publish/` (capabilities, time, copy, plan, resolve, service, dispatch, meta-adapter, caption, health, supabase-store, supabase-repo, run)
- Server actions: `src/app/(dashboard)/dashboard/chat/social-publish-actions.ts`
- UI: `src/components/chat/social-publish/`
- Cron: `src/app/api/cron/social-dispatch` (മിനിറ്റ്), `social-publisher` (daily safety net)
- DB: migration + rollback + `supabase/optional/social_dispatch_minute.sql`
