# Cirqle Mobile — Native Capabilities

The mobile app is the **live web app** loaded inside a Capacitor shell
(`mobile/capacitor.config.json` → `server.url: https://app.cirqle.work`). Every
`src/` change ships to web, desktop, and both mobile platforms at once. Native
features are layered on top through runtime-injected Capacitor plugins — the web
bundle stays dependency-free (`src/lib/native.ts` reads `window.Capacitor`).

## Capability layer (all `src/lib`)

| Module | Exports | Native plugin | Web / desktop fallback |
|---|---|---|---|
| `native.ts` | `isNative`, `getPlatform`, `capPlugin` | — | `window.Capacitor` undefined → no-op |
| `native-capabilities.ts` | `shareContent`, `writeClipboard`, `saveBase64File` | Share, Clipboard, Filesystem | Web Share / Clipboard API / download |
| `native-push.ts` | `startNativePush`, `nativePushState`, `enableNativePush`, `forgetNativePush` | PushNotifications | no-op (web uses VAPID `<PushToggle>`) |
| `deep-link.ts` | `routeForDeepLink` | — (used by `MobileShell` App listener) | pure function |

**What the phone app can touch — keep this list short.** The app declares only
what it uses: the internet, notifications, and the microphone for chat voice
notes (`RECORD_AUDIO`, declared by `scripts/patch-android-native.mjs`; Android
asks the person the first time they press the mic). It has no camera,
location, contacts or storage permission, and no plugin that could add one.
Local notifications, biometrics, the camera and haptics were removed in 0.10.0:
nothing called them, and they made the app ask Android for start-at-boot,
exact-alarm, wake-lock, fingerprint and vibrate permissions it had no use for.
Add a plugin only together with the feature that needs it. Notification
permission is asked only after the person taps **Turn on** (`NotifyPrompt`),
never on launch.

`MobileShell` (`src/components/mobile/mobile-shell.tsx`) wires the app lifecycle:
status bar theming, splash hide, Android hardware **back button**, `cirqle://`
**deep links**, and **refresh-on-resume**. All gated by `isNative()`.

Every helper is SSR-safe and never throws; off-native callers get a boolean/null
or a graceful web fallback. Import them anywhere.

## How the phone app behaves (keyboard, Back, files, banners)

Written 2026-12-05, after a report from a Poco M3 (MIUI, Android below 15). None of
this was tested on a device or an emulator: this Mac has no Android toolchain.
The web parts were checked in a phone-sized browser; the native parts are read
from the Capacitor source.

**Keyboard.** The typing box jumped to the top of the screen with a blank strip
above the keys. Cause: on WebView 140+ with `viewport-fit=cover`, Capacitor's
SystemBars plugin pads the WebView by the keyboard's height, while Android
(`adjustResize`, below Android 15) has already shortened the window: resized
twice. Two fixes, either is enough:
- web, live on deploy for every installed build: `public/theme-init.js` takes
  `viewport-fit` out of the viewport tag on Android below 15, before the plugin
  reads it;
- native, from the next APK: `MainActivity` (written by
  `mobile/scripts/patch-android-native.mjs`) trims that padding to what the
  keyboard really still covers.

**Light mode.** MIUI's forced dark mode darkened a page that asked for light.
The page now declares `color-scheme: only light` (web, live on deploy), and the
next APK also sets `android:forceDarkAllowed=false` and
`webView.setForceDarkAllowed(false)`.

**Back.** `MobileShell` answers Android's Back in this order: close what is open
on top, then go back a page, then (at the first page) leave the app.
`src/lib/mobile/back-stack.ts` holds the "open on top" list. A new sheet, viewer
or full-screen panel calls `useBackClose(open, onClose)`; `ModalOverlay`,
`ConfirmDialog`, `ActionSheet`, both picture viewers, the file viewer, the
sidebar drawer and Me sheet, the notification panel, the chat thread, and the
invoice and contribution detail screens already do. Anything else marked
`role="dialog"` or `role="menu"` gets an Escape key press as a fallback.
Dropdowns do the same (the chat box's attach menu and emoji panel, `Select`,
`Combobox`, the filter, date and overflow menus, the brand, workspace and
profile menus), and a popup that only lays an empty full-screen tap-away layer
under itself is closed by tapping that layer.
A filter or period change uses `router.replace`, not `push`, so Back leaves the
page instead of stepping through every filter that was tried.

**Motion.** Nothing waits on an animation; each one starts in the frame the
change happens and uses transform and opacity only. Popups ease in (`menu-pop`
drops from its button, `pop-up` rises from it, both in `globals.css`). On a
phone a new page fades in (`PageEnter`). When the keyboard opens or closes in a
chat, the messages and the typing box slide to their new place together instead
of landing in one frame (`useChatScroll` with `lib/chat/resize-glide.ts`; the
list's frame is marked `data-chat-list-frame`). All of it switches off when the
phone has "Remove animations" on (the WebView then reports reduced motion).
The slide was checked by resizing a test page, never against a real keyboard.

**Chat list.** The filter chips stay stuck under the search box and the section
headings stick under the chips; both turn solid only while stuck (`useStuck`
sets `data-stuck`). A sticky offset counts from inside the scroller's padding,
which is why the bar sits at `-top-1`: at `top-0` rows showed through the 4px
above it. Styled scrollbars are for a mouse only (`pointer: fine`): on Android a
styled scrollbar is a permanent bar, and it covered the chips.

**Files open in the app.** A link to a stored file (Supabase Storage, or any
address ending in a known file extension) used to be handed to the phone's
browser. `native-files.ts` now sends it to `FileViewerHost`
(`src/components/mobile/file-viewer.tsx`): pictures (pinch and double-tap zoom),
video, audio and text are shown; anything else, and PDFs on Android (its WebView
has no PDF reader), gets a card with **Open or save** (share sheet). Give a link
`data-file-name` / `data-file-type` when its address does not carry the real
name; `data-open-outside` opts a link out. There is no in-app PDF reader yet:
that needs a PDF library (pdf.js) added to the web app.

**Banners.** The "new message / notification" card (`InAppBanner`, rules in
`src/lib/comms/banner.ts`) comes down from the top on a phone and stays
bottom-right on a computer. One card at a time; more messages from the same chat
count up on it; a plain message is not announced while the chat list is on
screen; nothing is raised while the app is in the background. Toasts sit above
the bottom tab bar on a phone.

## Push notifications — server setup required

The client abstraction (`native-push.ts`) requests permission, registers with
APNs/FCM, and persists the device token via the `saveNativePushToken` server
action into the `native_push_tokens` table (migration `025`). **Delivery** — the
server actually sending a push to a stored token — needs platform credentials
that only the account owner can provision:

### Android (FCM)
1. Create a Firebase project; add an Android app with id `work.cirqle.app`.
2. Download `google-services.json` → `mobile/google-services.json` (git-ignored).
   `mobile/scripts/build-android.sh` copies it into the generated `android/`
   project on every build, and refuses to build version code 4 or later
   without it.
3. Let the server prove itself to Google. Production does this **without a
   key** (the `cirqle.work` Google organisation blocks downloadable
   service-account keys): Vercel gives each function a signed identity token,
   and Google is set up to accept it — see `src/lib/push/google-auth.ts`.
   - In Google Cloud (project of the Firebase app): enable the *IAM Service
     Account Credentials API* and *Security Token Service API*; create a
     Workload Identity pool with an OIDC provider whose issuer is
     `https://oidc.vercel.com/<vercel-team-slug>` and allowed audience
     `https://vercel.com/<vercel-team-slug>`, mapping `google.subject` to
     `assertion.sub`; then give the subject
     `owner:<team-slug>:project:<project>:environment:production` the
     *Workload Identity User* role on the Firebase Admin SDK service account.
   - In Vercel (Production): `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`,
     `GCP_SERVICE_ACCOUNT_EMAIL`, `GCP_WORKLOAD_IDENTITY_POOL_ID`,
     `GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID`. These are identifiers, not
     secrets.
   - On a host with no identity token of its own, the fallback is the service
     account JSON (or its base64) in `FCM_SERVICE_ACCOUNT`.

   Sending is wired through `src/lib/push/native-send.ts`, called from
   `sendWebPush`, so every alert that reaches a browser also reaches the phone
   app. A refusal from Google is logged as `[push] …` in the function logs.
4. Build and hand out the new app (version code 4+). The web app registers a
   phone only when its build number is at least `PUSH_MIN_ANDROID_BUILD`
   (`src/lib/native-push.ts`): on an older build, which has no Firebase inside,
   `PushNotifications.register()` would close the app. Registration runs from
   `MobileShell` once the user is inside `/dashboard`; signing out removes the
   phone's token first.

### iOS (APNs) — blocked until an Apple Developer account exists
1. In the Apple Developer portal create an **APNs Auth Key** (`.p8`).
2. Register the App ID `work.cirqle.app` with Push Notifications enabled.
3. Upload the APNs key to Firebase (or call APNs directly) and store the key id
   + team id in backend env.

Until these are set nothing registers and no push is delivered. Nothing
crashes — older builds are skipped by build number, the table write is graceful
pre-migration and the whole path no-ops on web.


## Notification sounds (Android)

From build 9 the app carries its own sounds in `mobile/native/android/res/raw`
and makes its notification channels with them: Messages → Done, Mentions →
Glass, Urgent → Morse (long), Reminders → Roll (long). The mapping is
`ANDROID_CHANNEL_SOUND` in `src/lib/notifications/alert-kinds.ts`.

Android fixes a channel's sound when the channel is created, so these builds
use a second set of channel ids (`messages_s1`, …). The app says which build it
is when it registers for push (saved as the token's `user_agent`), and the
server names the channel that build really has. Older builds keep the first
channels and the phone's default sound. To change a sound later, add the new
file and raise `SOUND_SET` — editing a file in place changes nothing on phones
that already made the channel. A person can still pick another sound for any
channel in Android's settings.

## Releasing a new Android build

Ordinary changes need no release: the app loads the live web app. A new build
is only for a change to the native shell (a plugin, the icon, Firebase).

1. Raise `versionCode` (and `versionName`) in `mobile/app-version.json`.
2. `bash mobile/scripts/build-android.sh` — the signed APK lands in
   `mobile/dist/`.
3. `node mobile/scripts/publish-android.mjs --notes "…"` — uploads the APK as a
   GitHub Release asset on the public repo `cirqle-888/cirqle-desktop-releases`
   (tag `android-v<versionName>-<versionCode>`) and writes
   `public/mobile/latest.json`. Needs the GitHub CLI signed in (`gh auth
   status`) with write access to that repo.
4. Commit `public/mobile/latest.json` and deploy. Every installed app with a
   lower build number then shows **Update available**; Download opens the APK
   in the phone's browser and it installs over the old app (same signing key).

The CI workflow (**Mobile Android build**) does step 3 by itself when the
`RELEASES_REPO_TOKEN` secret is set and the build is signed: its
`mobile/latest.json` artifact is then the file to commit as
`public/mobile/latest.json`.

The APK is deliberately not served from `app.cirqle.work`: the app's WebView
keeps links to its own host inside the WebView, where a download does nothing.

**Why GitHub and not Supabase Storage.** APKs used to go to the public
`app-releases` Supabase bucket. Each download is ~26 MB of Supabase egress,
and the free plan allows 5 GB a month for everything the app does. A GitHub
Release download costs nothing. Rules for the changeover:

- Builds up to 0.13.0 (build 8) were published to Supabase, and
  `public/mobile/latest.json` still points there until the next build is
  published. **Leave `app-releases/android/Cirqle-0.13.0-8.apk` in the bucket**
  until every phone is on a newer build — a phone that is offered 0.13.0 must
  still be able to download it.
- From the next build on, the manifest points at GitHub. Once every phone has
  updated past build 8, the old file can be deleted from the bucket (Supabase
  dashboard → Storage → `app-releases`).
- Emergency only (GitHub unreachable):
  `node --env-file=.env.local mobile/scripts/publish-android.mjs --supabase`
  publishes to the bucket as before.

### Tapping a notification

A tap is handed to the web app by the push plugin and opens the notification's
page (`startNativePush` in `src/lib/native-push.ts`). There is no other window
into the phone app, so each tap leaves one `[push-tap] {…}` line in the server
log: the fields the phone handed over, the page asked for, where the app was and
where it ended up, and whether the page had to be loaded outright because the
in-app navigation did not arrive. No tap line at all after a tap means the phone
never passed the tap to the page.

## Opening with no connection (`public/push-sw.js`, `src/lib/offline/shell.ts`)

Step 1 of the native app plan. The service worker keeps the app's own files
(`/_next/static/`) and the last Chat page on the device. With a connection
every page still comes from the server first. Without one, Chat opens from
what is kept and any other app page leads to Chat.

- `OfflineShell` (dashboard layout) registers the worker for every signed-in
  person, not only those who turned on browser notifications, and tells it
  which files each page uses.
- The kept page is removed on sign out and while an admin views as someone.
- Only production builds: a development server's files change under one name.
- Not on iPhone yet: a Capacitor webview has no service worker there unless
  the app is limited to its own domain. Planned with the first iPhone build.
- Parts of Chat that load their code on first use (for example the emoji
  panel) work offline only after they were opened once online.
- Checked: unit tests against a stand-in worker scope, and a real Chromium
  run against a stand-in site. **Not checked:** the signed-in Chat page itself
  with no connection, and any phone or desktop build.

## Offline queue & sync (`src/lib/offline`)

A persistent mutation queue that replays Server Actions when connectivity
returns — **without modifying any action or business logic**.

| File | Role |
|---|---|
| `engine.ts` | Pure, dependency-injected queue + sync core (unit-tested, `engine.test.ts`) |
| `storage.ts` | Durable K/V — Preferences (native) / localStorage (web) |
| `network.ts` | Connectivity — Network plugin (native) / `navigator.onLine` (web) |
| `index.ts` | Public API: `registerOfflineOp`, `runOrQueue`, `enqueueMutation`, `flushQueue`, `subscribeQueue`, `subscribeOnline` |
| `../components/mobile/offline-indicator.tsx` | Offline/sync status pill (native-only; null on web) |

**Retry contract.** A handler that *resolves* means the server responded
(success or a business rejection) → the op is dequeued, never retried. A handler
that *throws a transport error* → the op stays queued, `attempts` increments, and
a backoff retry is scheduled up to `maxAttempts` (8) before it is dead-lettered.
Ops sharing a `dedupeKey` collapse to the newest.

**Adoption recipe** (opt-in, per mutation — the action itself is untouched):

```ts
// boot (client): register once
import { registerOfflineOp } from '@/lib/offline'
import { createCashbookEntry } from '@/app/(dashboard)/dashboard/cashbook/actions'
registerOfflineOp('cashbook.create', createCashbookEntry)

// call site: replace a bare `await createCashbookEntry(args)` with
import { runOrQueue } from '@/lib/offline'
const { queued } = await runOrQueue('cashbook.create', args, { optimistic: draftRow })
if (queued) toast('Saved offline — will sync when back online')
```

Call-site adoption is intentionally left per-flow: each mutation whose result the
UI consumes needs an optimistic-state decision, so wiring is done deliberately
rather than globally. The engine, adapters, indicator, and API are production-
ready and fully tested; nothing changes behavior until a call site opts in.

## Applying migration 025

`migrations/025_native_push_tokens.sql` follows the `push_subscriptions` (021)
security shape: employees `SELECT` only their own rows; all writes go through the
service-role server action. Apply it manually with the other pending migrations.
