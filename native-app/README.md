# Cirqle native app (React Native)

The phone app built the way WhatsApp, Slack and Teams are: the screens are
inside the app, chats live in a database on the phone, and the server is only
asked for what changed. Android and iPhone from one codebase (Expo, React
Native). It installs beside the older Capacitor app (`mobile/`), under its own
id `work.cirqle.chat`.

## How it works

| Part | File | What it does |
| --- | --- | --- |
| Phone database | `src/db.ts` | SQLite: chats, messages, the outbox. Every screen reads from here first |
| Sync | `src/sync.ts` | Asks the server for changes since the chat's last position; sends the outbox in order |
| Server calls | `src/api.ts` | Calls `/api/native/v1/*` on the Cirqle server as the signed-in person |
| Sign-in | `src/supabase.ts` | Supabase Auth, session kept on the phone and renewed by the app |
| Screens | `App.tsx` | Sign in, chat list, chat |

The server side is one route in the web project, `src/app/api/native/v1/[op]/route.ts`.
It runs the same functions the website runs, so the chat rules are the same.

## What works in this first version

Sign in, chat list with unread counts and search, opening a chat from the
phone's database, older messages on scroll, sending text (shown at once, queued
with no connection, sent in order when back), live updates, read marks.

## Not yet

Voice notes, pictures and files, reactions, replies and threads, mentions,
starting a new chat, push notifications, the iPhone build.

## Build an Android APK

    bash native-app/scripts/build-android.sh

It builds from `~/cirqle-native-build` (a path with no spaces) with its own
Android SDK folder at `~/Library/Android/sdk`. The APK is signed with the debug
key, for testing only. A release needs the Cirqle keystore.

The app talks to `https://app.cirqle.work`. To test against another server,
set `EXPO_PUBLIC_API_BASE` before building.
