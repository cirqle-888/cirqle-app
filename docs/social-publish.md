# Chat-ൽ നിന്ന് social publishing — implementation note

Approved design (chat bubble) → **Schedule** → ഒരു sheet → ഒരു button → server കൃത്യസമയത്ത് Instagram / Facebook Page-ൽ post ചെയ്യുന്നു. എല്ലാ app-ഉം അടച്ചിരുന്നാലും.

> ഈ branch-ൽ live database, live account, real post ഒന്നും തൊട്ടിട്ടില്ല. എല്ലാ test-ഉം fake clock + mock Meta ഉപയോഗിച്ചാണ്. Live-ൽ ഒന്നും verify ചെയ്തിട്ടില്ല.

> **27 Dec 2026-ലെ പരിശോധന:** chat വഴിയും Social > Calendar വഴിയും ഉള്ള posting ഒരു local database-ലും fake Meta-യിലും browser-ൽ ഓടിച്ചു നോക്കി. 16 defects കണ്ടു, എല്ലാം fix ചെയ്തു (താഴെ section 10; വിശദമായി `docs/AUDIT-2026-12-25.md`, rows 98 മുതൽ 113 വരെ). Owner-ന്റെ അനുമതിയോടെ സ്വന്തം page-ലേക്ക് രണ്ട് test posts live-ൽ schedule ചെയ്തു. Chat-ലെ Schedule live-ൽ ഇപ്പോഴും off ആണ്: migration run ചെയ്തിട്ടില്ല.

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
2. **Deploy:** കഴിഞ്ഞു. 27 Dec-ലെ fixes ഉള്ള code 27 Dec 2026, 12:10 PM IST മുതൽ live ആണ് (pull request #124, `76d2ab3`).
3. **Migrations:** Supabase SQL editor-ൽ രണ്ടും run ചെയ്യുക:
   - `supabase/migrations/20261225120000_chat_social_publishing.sql` (പുതിയ tables: `social_publish_groups`, `social_publish_presets`, `social_caption_cache`, `social_dispatch_heartbeat`; `social_posts`-ൽ പുതിയ columns; RPC `claim_due_social_posts`, `social_dispatch_backlog`; `messages`-ൽ trigger — approval മാറിയാൽ / message delete ആയാൽ pending posts → Needs review). **27 Dec-ന് മുൻപുള്ള copy run ചെയ്യരുത്:** അത് `changes_requested` status ഒഴിവാക്കിയിരുന്നു, "Request changes" പിന്നെ work ചെയ്യില്ലായിരുന്നു.
   - `supabase/migrations/20261227090000_cron_caller_sync.sql` (ഒരു function മാത്രം: `sync_cron_caller`).
   ഇത് കഴിഞ്ഞാൽ: chat-ൽ Schedule chip കാണും, **Publish now** work ചെയ്യും, daily job എല്ലാ scheduled posts-ഉം പുതിയ dispatcher വഴി അയക്കും. **Schedule** button "scheduler is off" എന്ന് പറഞ്ഞ് off ആയിരിക്കും, step 5 വരെ.
4. **Minute scheduler:** `supabase/optional/social_dispatch_minute.sql` run ചെയ്യുക (pg_cron + pg_net).
5. **ഒന്നും paste ചെയ്യേണ്ട.** Minute job-ന് app-ന്റെ address-ഉം cron token-ഉം വേണം (Vault-ൽ `cirqle_app_url`, `cirqle_cron_secret`). Vercel ആ token ആർക്കും കാണിക്കില്ല, അതുകൊണ്ട് app തന്നെ രണ്ടും Vault-ൽ എഴുതും: ദിവസവും `/api/cron/tick`-ന്റെ daily run-ൽ (00:15 UTC, ആ മണിക്കൂറിനുള്ളിൽ; ഏകദേശം 6:20 AM IST). ആ run കഴിഞ്ഞാൽ minute job work ചെയ്യാൻ തുടങ്ങും.
6. **Check:**
   - `select summary -> 'caller' from cron_runs where cron_name = 'tick' order by ran_at desc limit 1;` → `updated (address and token)` (പിന്നീടുള്ള ദിവസങ്ങളിൽ `unchanged`).
   - `select * from social_dispatch_heartbeat;` — `last_run_at` ഓരോ മിനിറ്റിലും മാറണം. അപ്പോൾ Schedule button on ആകും.
7. Meta app-ന് `instagram_content_publish`, `pages_manage_posts`, `pages_read_engagement`, `pages_show_list` permissions വേണം (27 Dec-ന് live connection-ൽ ഇവ ഉണ്ട്).
8. Accounts: Social settings-ൽ `publishing_enabled` on. Client-ന്റെ design client-ന്റെ accounts-ലേക്ക് മാത്രം; Cirqle-ന്റെ സ്വന്തം brand-ന്റെ design ആ brand-ന്റെ സ്വന്തം pages-ലേക്ക് മാത്രം. ഒന്ന് മറ്റേതിന് ഒരിക്കലും fallback ആകില്ല.

Minute job വീണ്ടും work ചെയ്യുമ്പോൾ പുതുതായി കാണാവുന്ന ഒന്ന്: WhatsApp listener working hours-ൽ നിശ്ശബ്ദമാണെങ്കിൽ admins-ന് ഒരു alert വരും (ഓരോ outage-നും ഒന്ന്). ആ check 3 Dec മുതൽ ഓടിയിട്ടില്ല.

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
- Media: private bucket-ൽ നിന്ന് dispatch-ന് തൊട്ടുമുൻപ് signed URL (6 h). Chat pictures മിക്കതും WebP ആണ്; Instagram JPEG മാത്രം എടുക്കും. അതുകൊണ്ട് അയക്കുന്നതിന് തൊട്ടുമുൻപ് original file-ൽ നിന്ന് ഒരു JPEG copy ഉണ്ടാക്കുന്നു (sRGB, നേരെ, 2048 px വരെ, 4 MB-ൽ താഴെ; `rendition.ts`). Picture ഒരിക്കലും crop ചെയ്യില്ല: Instagram feed-ന് പറ്റാത്ത shape ആണെങ്കിൽ sheet അത് പറയും (Story ആയോ Facebook-ലേക്കോ പോകാം).
- Caption AI: Client Card facts + approved design text മാത്രം; full chat history, credentials, internal comments അയക്കില്ല. Facts-ൽ ഇല്ലാത്ത phone/URL/price വന്നാൽ നീക്കും. Human edit ഒരിക്കലും overwrite ചെയ്യില്ല. Rate limit 6/min/staff, cache.

## 7. Rollback

1. `select cron.unschedule('cirqle-social-dispatch');` (scheduler നിർത്തുക).
2. Pending chat posts cancel: `update social_posts set status='cancelled', lease_owner=null, lease_until=null where group_id is not null and status in ('scheduled','draft','needs_review');`
3. Code revert (deploy ചെയ്ത commit).
4. ആവശ്യമെങ്കിൽ `supabase/rollback/20261225120000_chat_social_publishing_down.sql` (published rows-ന്റെ history കളയും — backup ആദ്യം).
5. `supabase/rollback/20261227090000_cron_caller_sync_down.sql` function മാത്രം നീക്കും. Vault-ലെ രണ്ട് values അതേപടി നിൽക്കും, minute jobs തുടരും; അവ നിർത്താൻ `select cron.unschedule('cirqle-tick');`.

## 8. Verify ചെയ്തത് / ചെയ്യാത്തത്

- ✅ Lint, `lint:privacy`, typecheck, full Vitest suite. Social publishing tests: `src/lib/social-publish/*.test.ts`, `src/lib/integrations/meta/publish.test.ts`, `src/lib/cron/caller-sync.test.ts`.
- ✅ (27 Dec) Local PostgreSQL 16 (live-ന്റെ അതേ table shapes) + fake Instagram/Facebook, browser-ൽ sign in ചെയ്ത്: chat sheet 63 checks, Social > Calendar 58 checks, migration കഴിഞ്ഞ database-ൽ 60 checks. Migration-ഉം rollback-ഉം 47 checks. Daily job രണ്ട് database-ലും. Minute scheduler-ന്റെ fix 22 + 23 checks.
- ✅ (27 Dec) Live, read-only: ഏത് migrations ഉണ്ട്, table shapes, job logs.
- ✅ (27 Dec) Live-ൽ ആദ്യത്തെ real posts: owner-ന്റെ അനുമതിയോടെ സ്വന്തം Instagram account-ലേക്കും Facebook Page-ലേക്കും ഓരോ test picture post, daily job വഴി. ഫലം `docs/AUDIT-2026-12-25.md`-ലെ "Eighth round" table-ൽ.
- ❌ Chat വഴി live-ൽ ഒരു post (migration run ചെയ്തിട്ടില്ല), live minute scheduler, video / Reel / carousel / Story real Meta-യിൽ, FB `photo_stories` / `video_stories` flow, native app-ൽ inline Schedule (native-ൽ നിന്ന് web chat link വഴി).

## 9. Files

- Rules: `src/lib/social-publish/` (capabilities, time, copy, plan, resolve, service, dispatch, meta-adapter, caption, health, supabase-store, supabase-repo, run)
- Server actions: `src/app/(dashboard)/dashboard/chat/social-publish-actions.ts`
- UI: `src/components/chat/social-publish/`
- Cron: `src/app/api/cron/social-dispatch` (മിനിറ്റ്), `social-publisher` (daily safety net)
- DB: migration + rollback + `supabase/optional/social_dispatch_minute.sql`; `20261227090000_cron_caller_sync.sql` + rollback
- Picture copy: `src/lib/social-publish/rendition.ts`; device draft: `device-draft.ts`
- Social > Calendar: `src/app/(dashboard)/dashboard/social/calendar/`, പഴയ publisher `src/lib/integrations/meta/publish.ts`, `src/lib/social-hub/publish-messages.ts`
- Minute job-ന്റെ address/token: `src/lib/cron/caller-sync.ts` (`/api/cron/tick`-ൽ നിന്ന്)

## 10. 27 Dec 2026-ൽ കണ്ടതും fix ചെയ്തതും (ചുരുക്കം)

**ഇന്ന് live-ൽ ഉള്ള Social > Calendar-ൽ:**

- ഒരേ post രണ്ടുതവണ പോകാവുന്ന നാല് വഴികൾ അടച്ചു. Meta ഉത്തരം തരാതിരുന്നാൽ post "failed, page-ൽ ഉണ്ടാകാം" എന്ന് കാണിക്കും; "I looked: it is not on the page" tick ചെയ്യാതെ വീണ്ടും അയക്കാൻ പറ്റില്ല (screen-ലും server-ലും).
- Meta refuse ചെയ്ത "Publish now" post ഇനി കാണാതാകില്ല: failed ആയി, കാരണത്തോടെ, Calendar-ലെ പുതിയ **Unscheduled** strip-ൽ കാണും.
- Calendar-ലെ ദിവസങ്ങൾ ഇനി India-യുടെ ദിവസങ്ങളാണ് (അർദ്ധരാത്രിക്കടുത്തുള്ള posts തെറ്റായ ദിവസത്തിൽ കാണിച്ചിരുന്നു).
- "Send for approval" saved draft-ൽ work ചെയ്യുന്നു; സ്വന്തം page-ന്റെ post തുറക്കുമ്പോൾ account കാണും; status chips-ന് പേരുണ്ട്, light theme-ൽ വായിക്കാം.
- Scheduled posts എപ്പോൾ പോകും എന്ന് form പറയുന്നു: ദിവസം ഒരിക്കൽ, 12:30 നും 1:30 PM IST നും ഇടയിൽ.

**Chat വഴി (migration run ചെയ്യുന്ന ദിവസം കാണുമായിരുന്നവ):**

- Chat-ൽ നിന്ന് Cirqle-ന്റെ സ്വന്തം brands-ന്റെ pages-ലേക്ക് post ചെയ്യാൻ പറ്റില്ലായിരുന്നു. ഇപ്പോൾ പറ്റും: design ഏത് brand-ന്റേതാണോ ആ brand-ന്റെ pages മാത്രം.
- WebP pictures Instagram-ഉം Facebook-ഉം refuse ചെയ്യുമായിരുന്നു. ഇപ്പോൾ JPEG copy പോകും.
- Migration "Request changes" തകർക്കുമായിരുന്നു. ശരിയാക്കി.
- Calendar-ൽ ഉണ്ടാക്കിയ Facebook text / link posts dispatcher fail ആക്കുമായിരുന്നു, Facebook video Reel ആയി പോകുമായിരുന്നു. ശരിയാക്കി.
- Publish ആയ design-ൽ "Manage" ശൂന്യമായ form തുറന്നിരുന്നു. ഇപ്പോൾ "Already posted" കാണിക്കും.

**രണ്ടിലും പെടാത്തത്:** database-ന്റെ minute job 3 Dec 2026 മുതൽ ഓരോ മിനിറ്റിലും fail ആകുന്നുണ്ടായിരുന്നു (Vault-ൽ token-ന് പകരം placeholder). Chat reminders, scheduled chat messages, chat-ലെ Schedule എല്ലാം അതിനെ ആശ്രയിക്കുന്നു. Fix: app തന്നെ ആ രണ്ട് values എഴുതുന്നു (section 4, step 5).
