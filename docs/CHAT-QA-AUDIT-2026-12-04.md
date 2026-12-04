# Cirqle Chat, Android app and Desktop app — QA and UX audit

**Date:** 4 December 2026 · **Scope:** Team Chat (web, in the Android/iOS shell and in the Mac desktop shell), the Android Capacitor shell (`mobile/`), the Electron desktop shell (`desktop/`) · **Method:** code audit of the repository at commit `14a8d439` (branch `claude/affectionate-brown-yl817j`, which includes main `03457843`), plus platform-behaviour checks against vendor documentation. Nothing in this report is a guess from memory: every finding cites the file and line it was read from. Items that can only be confirmed on a device are marked **(verify on device)**.

> **Assumptions made instead of asking.** "Latest builds" is taken to mean today's web deploy (main `03457843`) inside Android build 5 (0.10.0) and the iPhone build installed through Xcode, and Mac Desktop 0.13.0. "Original quality" is taken to mean the bytes the sender picked, not a re-encode. If any of that is wrong, the fixes below still apply; only the priorities might move.

---

## 1. Overview

The chat is feature-rich and much of the engineering is sound (secure Electron defaults, a tested native-files bridge on Android, realtime with optimistic text sends, careful push plumbing). The "not smooth" feeling comes from a small number of root causes that each touch many symptoms:

| # | Root cause | Symptoms people see |
|---|---|---|
| 1 | An enter animation with `fill-mode: both` overrides the swipe transform on every message that arrived after the chat was opened | "Swipe to reply does nothing" (it actually fires, but the row never moves) |
| 2 | The original picture is thrown away at send time; only a 1600 px WebP is stored | "Pictures don't download in original quality" on every device |
| 3 | No `<video>` rendering in chat; non-image files are plain `target="_blank"` links | Videos open in the phone's browser / leave the app |
| 4 | No share action in chat, although the native share bridge already exists | Posters cannot go to Instagram or a client from the app |
| 5 | Voice: mic opened on every press, no optimistic bubble, sender's own bubble loses its URL to a realtime race, 1-hour signed URLs never refreshed, duration `Infinity` on WebM | Recording feels dead for up to a second; sent note shows no Play until reopen; stale notes stop playing; frozen progress bar |
| 6 | Chat open: empty pane slides in, bottom nav hidden one frame later, 50 rows committed in one blocking render, images with no reserved size, native scroll anchoring disabled | Jumpy, delayed opening; content hops while reading |
| 7 | Android shell: microphone permission never declared; CI builds skip the native patch and Firebase file; two incompatible `versionCode` schemes | Mic denied on Android **(verify on device)**; a CI APK would crash on launch; updates can be refused as "downgrade" |
| 8 | Desktop shell: every `window.open` is denied, WhatsApp panes have no permission handler | All Print buttons silently do nothing in the Mac app; a WhatsApp video call can terminate the app |

Fixing causes 1, 3, 5 (partly), 7 (mic) and 8 (print) is a matter of hours each. Causes 2, 4 and 6 are a few days of focused work and are what will make the chat feel like WhatsApp/Telegram.

---

## 2. Detected issues

Severity: **Critical** = crashes, data loss or a core feature unusable · **High** = a named feature broken or badly degraded · **Medium** = noticeable quality/UX problem · **Low** = polish.

### 2.1 Chat — gestures

| Sev | Issue | Where | Fix |
|---|---|---|---|
| **High** | Swipe-to-reply gives no visual feedback: `.chat-row-in` is `animation … 220ms … both`; the `to { transform: none }` fill state out-ranks the inline `translateX(dx)` the gesture writes, so the row and the reply badge never move. `entering` is applied to every message with `createdAt > openedAt` for as long as the chat stays open, and to anything inside device/server clock skew. The callback still fires on release ≥ 56 px, so some swipes "mysteriously" set a reply. | `src/app/globals.css:196-200`; `chat-client.tsx:2084` (`fresh`), `:3208` (class), `:3205` (inline transform); `use-press.ts:78-81` | Change `both` → `backwards` (the end state equals the natural state, so nothing visible changes), or remove the class in `onAnimationEnd`. |
| Medium | A finger that rests ≥ 420 ms before moving opens the hold menu; the swipe that follows is ignored. Slow, deliberate swipes become "the menu opened instead". | `use-press.ts:50-58, 62, 66-69` | Cancel the hold timer on any movement > 6 px; consider `HOLD_MS` 500. |
| Medium | After a hold, `touchend` schedules `mode='idle'` 350 ms later without keeping the handle; a new swipe inside that window is reset mid-gesture. A second finger leaves the hold timer running. | `use-press.ts:95, 44` | Store and clear the timeout in `onTouchStart`; call `clear()` before the multi-touch early return. |
| Low | Received messages sit against the left edge; a swipe-right that starts in the OS gesture zone (Android nav / iOS back) goes to the OS and closes the chat. | `chat-client.tsx:2045, 3227, 420-424` | Ignore swipe-right when `start.x < 24`, or accept and document. |
| Info | A per-device setting (`chat-swipe-actions`, right = `none`) disables the swipe entirely. Worth checking on the phone that reported it. | `swipe-actions.ts:31`; `use-press.ts:67-68` | Settings → Swipe actions. |

Ruled out after checking: the new drag-hides-keyboard hook (passive, vertical-only), `pointer-coarse:select-none`, the selection clearing on hold, today's `overflow-x-hidden`, and `onMenu` — none of them block the swipe.

### 2.2 Chat — pictures, posters, video, sharing

| Sev | Issue | Where | Fix |
|---|---|---|---|
| **Critical** | The original image is discarded on the sender's device. Every image ≥ 300 KB is resized to a 1600 px long edge, re-encoded to WebP q0.82 (JPEG fallback) and **only that** is uploaded. EXIF/ICC are stripped. There is no "original" anywhere to download. | `chat-client.tsx:817-824`; `src/lib/chat/shrink-image.ts:14-19, 65-68` | See §6 Media handling: store two renditions. |
| **High** | Videos never play in the app: there is no `video/*` branch; anything not `image/*` is the generic file card `<a href target="_blank">`. A cross-origin `_blank` link is not intercepted by the native bridge and the shell has no `allowNavigation` for the storage host, so Android opens Chrome. In Electron, ≤ 10 MB videos are *downloaded*, > 10 MB (R2 host) go to the system browser. | `chat-client.tsx:3347-3357`; `native-files.ts:108-109`; `desktop/src/main.js:113-120`, `menus.js:18` | Render `<video controls playsInline preload="metadata" poster>` in the bubble and a viewer case; capture a poster frame at send. |
| **High** | No Share action exists in chat, although `deliverFile()`/`navigator.share({files})` is already polyfilled on Android/iOS and `@capacitor/share` + `@capacitor/filesystem` are installed. | `image-viewer.tsx:42`; `native-files.ts:166-190, 355-373`; `native-capabilities.ts:42-61` | Add Share (and Save HD) to the image viewer and the message menu. |
| **High** | Desktop browser / Electron "Download" opens the picture in a tab instead of saving: cross-origin `download` attribute is ignored, and the signed URL is served `inline` (Supabase default; R2 explicitly `inline`). | `image-viewer.tsx:42`; `actions.ts:264, 1492`; `src/lib/r2/objects.ts:46` | Sign with `{ download: fileName }` (Supabase) / `contentDisposition(name, false)` (R2) for the save path; drop `target="_blank"` on that link so Electron's `will-download` and browsers save. |
| Medium | Signed URLs last 3600 s and are never refreshed in the room (only the Files tab re-signs). The message cache replays stale URLs on reopen. After an hour open, images/voice fail silently. | `actions.ts:264, 1492`; `chat-client.tsx:437-443`; `dialogs.tsx:208` | Re-sign on `<img>/<audio>/<video> onError` via `getAttachmentUrl`; or sign for 12 h like stickers (`actions.ts:301`). |
| Medium | HEIC from iPhones: on Chrome/Android the decode throws and the HEIC is sent untouched, which then does not render on non-Apple clients. | `shrink-image.ts:71-73` | Convert HEIC server-side (or refuse with a clear message on Android senders). |
| Medium | PNG screenshots become lossy WebP; text/UI screenshots visibly soften. | `shrink-image.ts:17` | Keep PNG as PNG (lossless) when the source is PNG and ≤ 1600 px, or use WebP lossless for PNG sources. |
| Low | Electron routes R2-hosted files (10–200 MB, different host) to the system browser because `FILE_URL_RE` and the `/storage/v1/object/` test miss them. | `desktop/src/main/menus.js:18`; `main.js:115` | Add the R2 host and `webp|mp4|mov|heic` to the test. |

### 2.3 Chat — voice notes

| Sev | Issue | Where | Fix |
|---|---|---|---|
| **High** | Sender's own voice/file bubble has no URL until the chat is reopened: the realtime INSERT echo of my own row is inserted with `attachments: []` and is never hydrated (only `!mine` rows call `getMessage`); the later `sendVoiceMessage` result is then dropped by `prev.some(m => m.id === res.data.id) ? prev : …`. Play is disabled on `url=null`. Same shape for files. | `chat-client.tsx:612-648, 859, 829`; `voice.tsx:417` | Always replace the same-id row with the server result; or hydrate own non-text echoes too. |
| **High** | Recording feels dead: `getUserMedia` is requested on every press and nothing visible changes until it resolves (300–1000 ms on phones). New `AudioContext` per recording, never `resume()`d (on iOS a suspended context yields a flat waveform). | `voice.tsx:127-139, 151, 193, 216-225` | Show a "mic opening" state synchronously on pointer-down; keep one module-level `AudioContext` and `resume()` inside the gesture; pre-warm the stream after the first grant. |
| **High** | No optimistic bubble for voice (text has one): three serial round-trips (`createAttachmentUploadUrl` → upload → `sendVoiceMessage` with a `storage.list`, two inserts and signing) before anything appears; the recorder resets instantly, so the composer looks empty for 1.5–4 s. | `chat-client.tsx:845-861`; `actions.ts:1872-1953` | Push a `tmp-` bubble with `URL.createObjectURL(blob)`, peaks and duration; replace on success; show a sending tick. |
| Medium | Progress bar frozen on Chrome/Android: MediaRecorder WebM has no duration header, so `audio.duration` is `Infinity`; `VoiceBubble` guards on `isFinite()` and ignores its own `durationMs` prop (the preview player gets this right). | `voice.tsx:407, 486` vs `:331, 356` | Fall back to `durationMs / 1000`. |
| Medium | Every voice bubble mounts `<audio preload="metadata">` → one storage request per bubble on render and on scroll-back; multiple notes can play at once. | `voice.tsx:473-490` | `preload="none"`; one shared `Audio`; pause others on play; keep `play()` synchronous (it already is). |
| Medium | Cross-platform format: Android/Chrome/Electron record WebM/Opus, iOS records MP4/AAC. No transcoding. Safari before 17.4 cannot play WebM/Opus; nothing checks `canPlayType` on the receiver, so an unplayable note is a dead Play button. | `voice-recording.ts:13-22` | Transcode in `after()` to AAC/M4A (one universal file), or at least check `canPlayType` and show "Download" instead of a dead button. |
| Medium | Progress drawn from `timeupdate` (~4 Hz) with `transition-colors` on 40 bars → stepped waveform. | `voice.tsx:430, 484-487` | Drive from `requestAnimationFrame` while playing; drop the transition. |
| Low | Transcription failure path overwrites metadata with only `{transcriptStatus:'failed'}`, dropping `durationMs`/`peaks`; no language hint; no retry on 429. | `actions.ts:1962-1963, 1988`; `src/lib/ai/transcribe.ts` | Merge instead of replace; pass `language`; retry once on 429. |
| **High** | Android: the microphone permission is never declared. Capacitor's WebView asks for `RECORD_AUDIO` at runtime, Android auto-denies an undeclared permission, `getUserMedia` rejects → "Allow the microphone to record." **(verify on device)** iOS has no `NSMicrophoneUsageDescription` managed anywhere in `mobile/`. | `mobile/scripts/patch-android-native.mjs` (no `uses-permission`); Capacitor `BridgeWebChromeClient.java:102-124` | Add `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS` to the manifest in the patch script; add an iOS Info.plist step. |

### 2.4 Chat — opening a chat, scrolling

| Sev | Issue | Where | Fix |
|---|---|---|---|
| **High** | The pane slides in empty (no skeleton), then the whole page re-renders once the 50 rows arrive. Because the `setState`s run after an `await`, React 19 treats them as urgent, non-interruptible updates: one blocking commit of 50 `MessageRow`s + Composer + the hidden chat list. | `chat-client.tsx:455-466, 1896`; `globals.css:229-232` | Fixed-height skeleton while pending; wrap the post-await updates in `startTransition`; defer `setConversations(unread:0)`. |
| **High** | Images have no intrinsic size (`<img class="max-h-72 object-cover">`, no width/height stored), link-preview images and approval cards grow after mount. The list is scrolled to the bottom *before* these load; native scroll anchoring is disabled (`[overflow-anchor:none]`) and the hook only re-pins when already at the bottom → content hops while you read. | `chat-client.tsx:3344, 2044`; `use-chat-scroll.ts:62-64, 85-88`; `message-extras.tsx:122`; `approval-card.tsx:62-65` | Store `width/height` at upload (already computed in `shrinkImageForChat`) and render aspect-ratio boxes; compensate `scrollTop` for growth above the viewport when not at bottom. |
| Medium | The bottom nav is hidden in a post-paint `useEffect` (`data-chat-open`), one frame after the pane starts sliding → the pane grows and the composer drops mid-animation (visible hop). | `chat-client.tsx:229-233`; `globals.css:441-447` | Set the attribute in a `useLayoutEffect`, or hide the nav with the same class that hides the header. |
| Medium | Cached re-open: cached rows paint instantly, then the server response replaces every message object with **new** signed URLs → every `<img src>` changes; iOS Safari blanks the box until the new URL loads. Also the "New messages" marker scroll never happens on a cached open (`markerId` arrives after `opened` was consumed). | `chat-client.tsx:443, 459-466`; `use-chat-scroll.ts:49-61` | Keep the old `url` when the attachment id matches; sign with a stable expiry bucket (round to the day) so URLs repeat and the HTTP cache hits. |
| Medium | `MessageItem` memo is defeated for every row whenever `conversations` changes (on open, every realtime insert elsewhere, the 90 s poll) because `mentionInfo` depends on it. | `chat-client.tsx:1366-1392, 466, 655, 410` | Build `mentionInfo` from refs (as `rowActions` already does at `:1310`). |
| Medium | `getMessages` does 4–6 serial server hops: auth → membership → page → enrich (`Promise.all` of 7) → `createSignedUrls` → stickers. | `actions.ts:1059-1112, 216-240, 264, 300-302` | Fetch attachments first and sign in parallel with the enrich batch; fold approval summaries into `enrichMessages`. |
| Low | Voice bubbles `preload` audio on open, competing with images. | `voice.tsx:353, 473` | `preload="none"`. |

Confirmed **not** causes: realtime channel is subscribed once per mount (not per open); no global `scroll-behavior: smooth`; history rows never get the enter animation; `markRead` is already deferred.

### 2.5 Android shell (`mobile/`, Capacitor 8.5)

| Sev | Issue | Where | Fix |
|---|---|---|---|
| **Critical** | CI workflow never runs `patch-android-native.mjs` and never writes `google-services.json`, yet stamps `versionCode = run_number`. Any CI APK with run number ≥ 4 passes the `PUSH_MIN_ANDROID_BUILD` gate and calls Firebase on an uninitialised app → **crash on launch**. CI builds also lack `adjustResize`, the day/night window colour and the Android 12 splash. | `.github/workflows/mobile-android.yml:71-91, 88`; `src/lib/native-push.ts:150-159` | Add a `GOOGLE_SERVICES_JSON` secret → write the file; run the patch script after `cap sync`; refuse builds ≥ 4 without Firebase (mirror `build-android.sh:50-67`). Or call `build-android.sh` from CI. |
| **High** | Two `versionCode` schemes: CI uses `run_number`, local/publish use `app-version.json` (7). A phone that once installed a CI APK will refuse local builds as a downgrade; CI's `latest.json` carries the run number. | workflow `:88, 127-134`; `mobile/app-version.json` | One source of truth: CI reads `versionCode` from `app-version.json`. |
| **High** | Microphone permission not declared (see §2.3). | `patch-android-native.mjs` | Add the manifest permissions. |
| **High** | Signing-key ambiguity: local builds sign with `mobile/cirqle-release.keystore`; the CI docs describe a separate `upload.keystore`. If the CI secret is not the same key, CI and local APKs cannot update each other. | `gen-keystore.sh:15`; `docs/ANDROID_RELEASE.md:27-41` | Document that the secret must be the same keystore; print the cert SHA-256 in both build paths and compare. |
| Medium | Deep links are dead on Android: `appUrlOpen` is listened for, but no `cirqle://` or `https://app.cirqle.work` intent filter is ever added. Shared Cirqle links open Chrome. | `mobile-shell.tsx:110-113`; template manifest | Add VIEW/BROWSABLE filters (+ `assetlinks.json` for App Links) in the patch script. |
| Medium | Offline cold start shows Chrome's grey `ERR_INTERNET_DISCONNECTED` page: no `server.errorPath`; `www/index.html` claims to be the fallback but is never loaded when `server.url` is set. | `capacitor.config.json`; `mobile/www/index.html:17-18` | `server.errorPath: "index.html"` and make it a real "You're offline — Retry" page. |
| Medium | Hardware back with a dialog/sheet open navigates away from the page underneath (back never sends Escape); at root it exits with no "press again" guard; after route restore, history length is 1 so back from the restored chat exits. | `mobile-shell.tsx:104-107` | Close the topmost open dialog first; require a second press within 2 s at root. |
| Medium | Status-bar colour follows the **OS** theme (window colour from the patch) while the app theme comes from `localStorage` → app dark + OS light = white strip. `StatusBar.setBackgroundColor` is a no-op on Android 15 / targetSdk 36. | `patch-android-native.mjs`; `public/theme-init.js:3-5` | Make the status area part of the page (safe-area padding with `bg-background`) instead of a native colour. |
| Medium | iOS config: `contentInset: "always"` + `scrollEnabled: false` + `viewport-fit=cover` risks a double top inset; no Info.plist usage strings; no APNs path (push correctly reports unavailable on iOS). | `capacitor.config.json`; `layout.tsx:40`; `native-push.ts:163` | Before an iOS build: `contentInset: never`, an iOS patch step for Info.plist strings and the Push capability, Firebase iOS SDK or APNs. |
| Medium | `android:allowBackup="true"` (template default) backs up the Supabase session cookies, the push token and last route to Google and restores them on another device. | template manifest | `allowBackup="false"` in the patch script. |
| Low | Push token rotation during a session is dropped (`registration` listener removed after the first token). No foreground presentation options → a push for another chat shows nothing while the app is open. | `native-push.ts:79-98` | Keep a long-lived `registration` listener; set `presentationOptions` or an in-app toast. |
| Low | `window.open('')`/same-origin `_blank` fallback can replace the app with a raw file response; no fullscreen `<video>` (`onShowCustomView` hides immediately); `backgroundColor` fixed light → dark cold-start flash; `minifyEnabled false`. | `native-files.ts:224, 310`; Capacitor `BridgeWebChromeClient.java:86-88`; `capacitor.config.json:12,18,33` | Cross-origin only for native `window.open`; accept no-fullscreen or subclass; leave `backgroundColor` unset; enable R8 after a device test. |
| Info | `app-version.json` = 0.12.0 build 7 but `public/mobile/latest.json` = 0.10.0 build 5. Build 7 does not exist yet; the downloads page correctly offers build 5. | `docs/MOBILE_NATIVE.md:93-99` | Build and publish 0.12.0 on the Mac (needs the keystore and `google-services.json`). |

### 2.6 Desktop shell (`desktop/`, Electron 43.4.1)

| Sev | Issue | Where | Fix |
|---|---|---|---|
| **High** | Every `window.open` is denied, so all Print flows (`window.open('', '_blank')`) silently do nothing in the Mac app: invoices, quotations, payroll, statements, funds, contribution analysis. The chat Files tab's "open" also fails with "Allow popups". | `desktop/src/main.js:113-120`; `security.js:28`; `invoices-client.tsx:2996`, `quotation-editor.tsx:396`, `payroll-client.tsx:811`, `statements-client.tsx:198`, `funds-client.tsx:576`, `contribution-analysis-client.tsx:974`; `dialogs.tsx:202-211` | Allow `about:blank` from app origins with a sandboxed window (no preload), or add a `⌘P` → `webContents.print()` menu item and an iframe-print path when `inDesktopShell()`. |
| **High** | WhatsApp panes (`persist:whatsapp:<id>`) have **no** permission handler → Electron auto-grants camera, geolocation, clipboard-read to web.whatsapp.com. A WhatsApp video call requests the camera; there is no `NSCameraUsageDescription` → macOS terminates the app. | `whatsapp.js:212`; `main.js:343, 989`; `electron-builder.yml:32-33` | Install a handler on each WhatsApp partition allowing `notifications` and audio-only `media`; add the camera string only if calls are wanted. |
| Medium | `permission === 'media'` is granted without checking `details.mediaTypes` (camera allowed at the Chromium layer for app origins). | `main.js:993` | Require `mediaTypes.every(t => t === 'audio')`. |
| Medium | Cross-origin `<a download>` without `_blank` (voice-note download) navigates and is sent to the system browser rather than the download shelf. | `voice.tsx:443`; `security.js:31-35` | In `protectNavigation`, route file-looking URLs to `webContents.downloadURL`. |
| Medium | Same-origin `_blank`/`window.open` (any Cirqle page, Offer Studio) goes to the external browser, logged out, even though the shell has panes for both. | `main.js:118`; `capture-client.tsx:102` | Route `CIRQLE_URL` to a pane, `STUDIO_URL` to the studio pane. |
| Medium | Electron 43 is two majors behind (45.6.1); it leaves the supported window when 46 ships. ~4 Chromium milestones of security fixes behind. | `desktop/package-lock.json` | Bump to `^45` before the next tag; add Dependabot for `desktop/`. |
| Medium | `globalShortcut` `⌘⇧N` is system-wide: it hijacks Finder "New Folder" and Chrome's Incognito while Cirqle runs, and reads the clipboard from any app. | `main.js:1030` | Make it opt-in or pick a rarer chord; check the return value. |
| Medium | Update nag: `notifiedVersion` is in-memory, so the parentless dialog reappears 15 s after **every** launch until the user updates. | `updates.js:8, 69-70` | Persist the dismissed version; parent the dialog to the window. |
| Medium | Window bounds not persisted (fixed 1440×900). No auto-retry when offline (`-106` error page waits for manual Retry). No `uncaughtException` handler or crash reporter. | `main.js:1010`; `pane-health.js:26` | Save/restore bounds; retry on `online`/`powerMonitor.resume`; add a crash handler. |
| Medium | Hidden views (`cirqle2`, `studio`, `studio2`) are never destroyed and keep `backgroundThrottling:false`; dropping a file into WhatsApp inlines up to 60 MB as base64 (≈3× transient memory). | `main.js:160-166, 247, 266, 281`; `whatsapp.js:165-168` | Destroy on close; re-enable throttling when hidden; serve the drop via a custom `protocol.handle` URL. |
| Medium | Chrome UA pinned to Chrome/126 (mid-2024): WhatsApp Web / Google will eventually show "update your browser". | `whatsapp.js:37-38`; `main.js:339` | Build the UA from `process.versions.chrome`. |
| Medium | Ad-hoc signature, no notarization: every install **and every update** needs Privacy & Security → Open Anyway; macOS TCC keys the mic grant to the signature, so each build re-prompts for the microphone. | `electron-builder.yml:19` | Developer ID + notarize via `electron-builder.signed.cjs`; until then, document the mic re-prompt on `/download`. |
| Medium | Windows CI builds unsigned NSIS/MSI on every tag but never publishes them; `latest.json` has no Windows entry; node 20 vs 22 across workflows. | `desktop-windows.yml:9, 39`; `desktop-mac.yml:42` | Unify on node 22; publish Windows or make the job manual. |
| Low | No CSP on bundled pages; push toggle renders in the shell but cannot subscribe; native notifications have no reply/mark-read actions despite the 0.13.0 notes; no zoom/Print menu items; `downloads:open` runs any saved file including executables. | `host.html:203`; `push-toggle.tsx:33-60`; `notifications.js:43-54`; `menus.js:107-137`; `main.js:599` | As listed per item. |

---

## 3. Recommendations — step by step

Ordered for impact per hour. Each item names the files to touch.

### Phase 1 — the quick wins (1–2 days)

1. **Swipe-to-reply:** `globals.css:200` → `animation: chat-row-in 220ms cubic-bezier(…) backwards;`. In `use-press.ts`: cancel the hold timer on movement > 6 px; keep the 350 ms `idle` timeout handle and clear it on the next `touchstart`; `clear()` before the multi-touch return.
2. **Own voice/file bubble:** in `chat-client.tsx:859` and `:829` replace the same-id row unconditionally (`prev.map(m => m.id === res.data.id ? res.data : m)` with an append fallback), or hydrate own non-text echoes at `:643-648` the way others' are.
3. **Voice duration:** `voice.tsx:407, 486` — use `durationMs / 1000` when `!isFinite(a.duration)` (copy `:331, 356`).
4. **Voice start feel:** set a visible "opening mic" state synchronously in `onPointerDown`; create one module-level `AudioContext`, `resume()` it inside the gesture; after the first successful grant keep the stream warm for ≤ 30 s and reuse it in `open()`.
5. **Video bubble:** in the attachment map at `chat-client.tsx:3347` add `a.mimeType?.startsWith('video/')` → `<video src controls playsInline preload="metadata" className="max-h-72 rounded-xl">`; add a viewer case; drop `target="_blank"` for it.
6. **Android microphone:** in `patch-android-native.mjs` add a manifest step for `RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS`; bump the build. Until then hide the mic button on Android builds below that code.
7. **Chat-open hop:** move `document.documentElement.dataset.chatOpen` (`chat-client.tsx:229-233`) into a `useLayoutEffect`.
8. **Desktop Print:** allow `about:blank` windows from app origins in `makeWindowOpenHandler` with `overrideBrowserWindowOptions: { webPreferences: { sandbox: true, contextIsolation: true, preload: undefined } }`, and add `⌘P` → `print()`.
9. **Desktop WhatsApp permissions:** `session.fromPartition('persist:whatsapp:'+id).setPermissionRequestHandler(...)` allowing `notifications` and audio-only `media`; check `details.mediaTypes` in the default handler too.
10. **Signed-URL expiry:** `onError` on `<img>/<audio>/<video>` → `getAttachmentUrl(id)` and swap `src`; and/or sign chat attachments for 12 h.

### Phase 2 — smoothness and media (1–2 weeks)

11. **Optimistic voice and file sends:** push a `tmp-` message with an object URL, peaks, duration, `transcriptStatus: 'pending'` and a sending indicator; replace by temp id on success; keep the failed state retryable.
12. **Reserve image space:** store `width`/`height` in `message_attachments` (the values already exist in `shrinkImageForChat`); render `<img width height style={{aspectRatio}} loading="lazy" decoding="async">` inside a fixed box; give link previews and approval cards a `min-height`.
13. **Skeleton and non-blocking commit:** a fixed-height skeleton while `pending`; wrap the post-await `setMessages` etc. in `startTransition`; defer `setConversations(unread: 0)`.
14. **Stable attachment URLs:** sign with an expiry rounded to the day so the same URL repeats within a day (HTTP cache hits, no `src` swap on cached re-open); keep the old `url` when the attachment id matches.
15. **Keep rows memoised:** derive `mentionInfo` from refs; memoise the `MobileChatList` input.
16. **Scroll anchoring:** when not at bottom, add growth above the viewport to `scrollTop` in the `ResizeObserver` callback; only disable `overflow-anchor` during the older-page prepend.
17. **Media two-rendition design and Share/Save HD** — see §6.
18. **Android CI parity:** run the patch script and write `google-services.json` from a secret in `mobile-android.yml`; `versionCode` from `app-version.json`; print the signing cert SHA-256 in both paths.
19. **Android offline and back:** `server.errorPath` with a real offline page; dialog-aware back button with a double-press exit.

### Phase 3 — platform hygiene (as capacity allows)

20. **Voice universal format:** transcode to AAC/M4A in `after()` (ffmpeg on a worker, or a small transcode function) and store that path/mime so every device plays every note; until then `canPlayType` gate with a Download fallback.
21. **Server batching:** sign attachments in parallel with the enrich batch; prefetch the top 3 unread chats' last page after the list renders.
22. **Electron:** bump to 45, persist window bounds, auto-retry offline, crash handler, UA from `process.versions.chrome`, persist the update nag, destroy hidden views, opt-in global shortcut.
23. **Notarization:** Developer ID + notarize; this also stops the microphone re-prompt on every build.
24. **iOS:** `contentInset: never`, Info.plist usage strings via a patch step, Push capability + Firebase iOS SDK (or APNs), Apple Developer Program for TestFlight.
25. **Deep links on Android:** `cirqle://` and verified `https://app.cirqle.work` intent filters + `assetlinks.json`.

---

## 4. UX/UI enhancements

- **Gesture feedback parity with WhatsApp:** the row must follow the finger (fix 1), the reply badge should fade in from 20 px and "lock" with a light haptic (`@capacitor/haptics` is cheap to add) at the 56 px threshold; release below the threshold springs back.
- **Hold vs swipe:** cancel the hold on movement so a slow swipe never opens the menu; keep hold ≥ 450 ms.
- **Opening a chat:** show the cached last page instantly (already there), a skeleton when nothing is cached, hide the bottom nav in the same frame, and start the pane slide only when there is something to show (or shorten it to ~150 ms).
- **Voice:** instant red dot + timer on press (before the mic resolves), waveform that moves with the finger scrub, "sending…" tick, and a visible error with Retry rather than a blocking `alert()` (`chat-client.tsx:860`).
- **Media:** tap a picture → full-screen viewer with **Save HD**, **Share**, **Forward**; long-press a poster → Share sheet; a small "HD" badge on bubbles whose original is stored; captions preserved on share.
- **Video:** inline poster + play; tap → full-screen with native controls; show duration and size on the bubble before play.
- **Offline:** a one-line "No connection" strip (shipped today for actions) plus a real offline page in the Android shell.
- **Downloads page:** shipped today (device-aware notes). Add the microphone re-prompt note for the Mac app until notarized.
- **Desktop:** `⌘P` print, zoom in/out/reset, persisted window size, a non-nagging update banner.

---

## 5. Performance optimisation

| Area | Today | Target | How |
|---|---|---|---|
| Chat open (cached) | rows paint, then every `img src` swaps | paint once, no swap | stable URLs (14), keep old `url` on match |
| Chat open (cold) | empty pane → one 50-row blocking commit → images reflow | skeleton → interruptible commit → no reflow | 12, 13 |
| Server `getMessages` | 4–6 serial hops | 2–3 | 21 |
| Per-keystroke render | whole page re-render avoided for drafts (good); rows re-render on any `conversations` change | rows stable | 15 |
| Images | eager, fresh URL each open, no size | lazy below the fold, cached, sized | 12, 14 |
| Voice | every bubble preloads; 4 Hz progress | preload none; rAF progress; one player | §2.3 |
| Scroll | anchoring off; hop when not at bottom | compensated | 16 |
| Long rooms | 50 rows + load older | same, with `content-visibility: auto` on rows above the fold | CSS only |
| Android cold start | remote URL each launch; grey error page offline | branded offline page; instant resume | 19 |
| Desktop memory | hidden views alive and unthrottled | destroyed/throttled | 22 |

Instrumentation to add (cheap, decisive): log `performance.now()` deltas for tap → first paint → data → scrolled in the chat client (sampled), and the `getMessages` server time per hop; keep them in the `[client-error]` log channel or a `chat_perf` table for a week before and after Phase 2.

---

## 6. Media handling plan — fast by default, client-quality when it matters

**Principle:** compress what people *look at*; keep what people *deliver*.

| Rendition | When | Size / format | Where | Used for |
|---|---|---|---|---|
| **Preview** | every image | long edge 1600 px (1920 px for posters), WebP q0.82–0.85; PNG sources lossless | Supabase `chat-attachments` | bubbles, viewer, quick share to the team |
| **Original** | images ≥ 300 KB (the ones that were shrunk), all videos, all documents | untouched bytes, original name and type | Supabase ≤ 10 MB, R2 above | Save HD, Share to client/Instagram, printing |
| **Poster** | every video | one JPEG frame ≤ 640 px captured client-side at send | alongside the video | bubble placeholder, viewer |

Implementation points (all in existing files):

1. `chat-client.tsx:815-824`: keep `shrinkImageForChat` for the preview; when the source was actually shrunk, also `uploadChatFile` the original (a second unique path from `createAttachmentUploadUrl`) and pass `originalStoragePath`, `originalSizeBytes`, `width`, `height` to `sendFileMessage`.
2. `actions.ts:1450-1456`: new columns `original_storage_path`, `width`, `height`, `poster_path` on `message_attachments`; sign the original with `createSignedUrl(path, ttl, { download: fileName })` (Supabase) or `contentDisposition(name, false)` (R2); expose `originalUrl`/`posterUrl` on `ChatAttachment` (`actions.ts:276-281`) and in `getAttachmentUrl(id, { variant })`.
3. **Send options:** a per-send toggle "Send original (HD)" for client deliverables (default off; remembered per chat for client rooms), and an admin setting per client room "always keep originals".
4. **Save HD / Share:** `image-viewer.tsx` buttons → native: `deliverFile(await fetch(originalUrl).blob(), name)` (goes to the Android/iOS share sheet where Instagram Feed/Stories, WhatsApp, Drive and Save to Photos appear); web/Electron: an `<a download>` to the attachment-disposition URL (no `_blank`) so it saves instead of opening. Instagram requires the file in the app cache folder, which `deliverFile` already uses ([Capacitor Share](https://capacitorjs.com/docs/apis/share)).
5. **Printing:** always use the original; in the desktop shell use the `⌘P` path (fix 8).
6. **Video:** `<video playsInline controls preload="metadata" poster>`; R2 already serves `inline` with the right content-type so range requests/streaming work; add the R2 host to Electron's file test so a video never bounces to the system browser.
7. **HEIC:** convert server-side (or on Apple devices client-side, which already works) so Android recipients can view iPhone photos; keep the HEIC as the original.
8. **Voice:** one universal format (AAC/M4A) by transcoding after send; keep the recording's native format until the transcode lands. Platform facts: Safari/iOS plays WebM-Opus only from 17.4 and records it only from 18.4 ([WebKit MediaRecorder](https://webkit.org/blog/11353/mediarecorder-api/), [WebKit bug 238546](https://bugs.webkit.org/show_bug.cgi?id=238546)).
9. **Expiry:** refresh any media URL on error; sign previews with a day-bucketed expiry so they cache.

---

## 7. In-app video, swipe-to-reply and smooth opening — the exact rules

- **Video stays in the app** only when there is a `<video>` element in the bubble. Links to the storage host must never be plain `_blank` anchors in the WebView (they leave the app by design: Capacitor opens off-host URLs in the system browser; the repo documents this at `mobile/scripts/publish-android.mjs:10-11` and `native-files.ts:219-221`). Do **not** add `allowNavigation` for the storage host as a workaround: it would load raw files in place of the app.
- **Swipe-to-reply** is pure touch events + CSS `touch-action: pan-y`. Anything that animates `transform` on the row with a fill mode will break it; keep the row's transform owned by the gesture only (fix 1), and never add `transition`/`animation` with `forwards`/`both` fill to `MessageRow`.
- **Smooth opening** = (a) something on screen in the same frame as the tap (cached rows or skeleton), (b) layout changes (bottom nav, composer) in the same commit as `activeId`, (c) no `src` swaps on cached data, (d) every media element with a reserved size, (e) the heavy 50-row commit marked as a transition so the slide animation keeps its frames.

---

## 8. Critical missing checks and safeguards

1. **Release gates for Android:** CI must run the native patch, require Firebase for builds ≥ 4, take `versionCode` from one file, and print the signing certificate fingerprint. Today a CI APK would crash on launch.
2. **Permission declarations as code:** a test that asserts the generated manifest contains `RECORD_AUDIO` (and no permission the policy doc says is absent) — the policy doc (`docs/MOBILE_NATIVE.md:18-20`) and the shipped feature currently disagree.
3. **Error visibility:** `/api/client-error` is logged to Vercel, which keeps only 1 hour on the current plan. Persist client errors (a small table or an external error service) so recurring phone crashes can be seen.
4. **Device matrix before each release:** Android 10/12/14 (Chrome WebView current and one old), iPhone (iOS 17 and current), Apple-Silicon Mac app, Intel Mac in a browser, Windows browser. Scripted checks are in §9.
5. **Signed-URL lifetime vs session length:** every media element needs an `onError` refresh path; today a chat left open for an hour silently breaks.
6. **Realtime echo hydration for own messages:** a test for "my own file/voice message has a URL immediately after send".
7. **Image dimensions in the schema:** without them no scroll logic can be stable.
8. **Electron:** add `check:permissions` to the build gates (every partition has a handler; `media` is audio-only); bump cadence tied to Electron's three-version support window.
9. **Desktop/Android version parity:** one script that reads `desktop/latest.json`, `public/mobile/latest.json`, GitHub release assets and the storage bucket and fails when any advertised file is missing (the Android manifest already trailed the repo by two versions).

---

## 9. Final checklist — verify before calling the chat "smooth, fast and correct"

**Gestures (phone)**
- [ ] Swipe right on a message that arrived *after* the chat was opened: the row follows the finger, the badge appears, release ≥ 56 px sets Reply.
- [ ] Swipe right on an old message: same.
- [ ] Rest the finger 1 s, then swipe: swipe wins, no menu.
- [ ] Hold 0.5 s without moving: menu opens, no iOS Copy/Look Up bar.
- [ ] Drag the list down with the keyboard open: keyboard closes, list scrolls, no swipe triggered.

**Pictures and posters**
- [ ] Send a 4 MB poster from an iPhone and from Android: bubble shows in < 1 s (optimistic), preview is sharp, "HD" badge present.
- [ ] Save HD on Android (Chrome WebView): the share sheet opens; Save to Photos stores a file byte-identical to the original.
- [ ] Share to Instagram from the viewer: Instagram opens with the image.
- [ ] Desktop browser Download: a file is saved (not opened in a tab).
- [ ] Mac app Download: the file lands in the download shelf.
- [ ] iPhone HEIC photo renders on Android.
- [ ] PNG screenshot with small text stays crisp.

**Video**
- [ ] Send a 30 MB MP4: poster shows, tap plays inline on Android, iPhone and Mac app; nothing opens the system browser.

**Voice**
- [ ] Press the mic: red dot and timer appear within 100 ms.
- [ ] Release: bubble appears immediately with waveform, then the tick; Play works on the sender's phone without reopening.
- [ ] A note recorded on Android plays on an iPhone and vice versa.
- [ ] Progress bar moves smoothly; scrub works; only one note plays at a time.
- [ ] Leave the chat open 65 minutes, play an old note: it plays (URL refreshed).
- [ ] Android first-time mic: the system permission prompt appears (not an instant denial).

**Opening a chat**
- [ ] Tap a chat with 50 messages and 10 pictures: content visible within one frame (cached or skeleton); no hop when the bottom nav hides; no jump as images load; "New messages" marker honoured on a cached open.
- [ ] Reopen the same chat: no image flicker.
- [ ] Measure: tap → scrolled < 300 ms on a mid-range Android; `getMessages` server time < 250 ms.

**Android shell**
- [ ] Cold start offline: branded offline page with Retry.
- [ ] Back with a sheet open closes the sheet; back at the list asks for a second press.
- [ ] App dark + OS light: status bar matches the app.
- [ ] Install a CI-built APK over a locally built one and vice versa: both install (same key, same `versionCode` scheme).
- [ ] Tap a push for another chat while the app is open: something is shown.
- [ ] Share `https://app.cirqle.work/dashboard/chat?c=…` from WhatsApp: it opens in the app.

**Desktop app**
- [ ] Print an invoice: a print dialog appears.
- [ ] Files tab "open": the file opens or downloads.
- [ ] Voice-note download from a bubble: lands in the shelf.
- [ ] Start a WhatsApp video call: the app does not quit; camera is either allowed with a usage string or cleanly denied.
- [ ] Update prompt appears once per version, not on every launch.
- [ ] Window size is remembered.

**Release**
- [ ] `desktop/latest.json`, `public/mobile/latest.json`, GitHub release assets and the storage bucket all agree (automated check).
- [ ] Android 0.12.0 (build 7) built on the Mac with the release keystore and Firebase file, published, `latest.json` committed, downloads page shows 0.12.0.

---

## 10. Open questions (answer when convenient; nothing above is blocked on them)

1. Which Android device and OS version reported the swipe problem, and does Settings → Swipe actions on it show "Reply" for swipe right?
2. Did anyone record a voice note successfully on an Android phone (not iPhone)? The code says the microphone should be denied there; a device check settles it.
3. For client delivery, do you want "Send original" to be a per-message toggle, a per-room default, or both?
4. Is a WhatsApp video call from the Mac app something people do? It decides whether to add the camera permission or deny it cleanly.

---

*Platform references used:* [WebKit MediaRecorder API](https://webkit.org/blog/11353/mediarecorder-api/) · [WebKit WebM/Opus playback bug](https://bugs.webkit.org/show_bug.cgi?id=238546) · [Safari recording formats guide](https://blog.addpipe.com/record-high-quality-audio-in-safari-with-alac-and-pcm-support-via-mediarecorder/) · [Capacitor Share](https://capacitorjs.com/docs/apis/share) · [MDN navigator.share](https://developer.mozilla.org/docs/Web/API/Navigator/share) · [Ionic forum: sharing images to Instagram](https://forum.ionicframework.com/t/capacitor-share-plugin-not-working-with-android-to-share-image-files/229825) · [Android WebView DownloadListener](https://dev.to/boryanz/webviews-download-listener-on-android-how-it-works-5a01) · [Capacitor issue 4240 (blob downloads)](https://github.com/ionic-team/capacitor/issues/4240) · [Blob downloads in Android WebView](https://proandroiddev.com/blob-downloads-not-working-in-android-web-view-heres-the-real-fix-243144a2a426)
