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
| Sync | `src/sync.ts` | One question for all chats: what changed after this position? Sends the outbox in order, and tries again by itself |
| Whose phone | `src/account.ts` | What stays on the phone when someone signs out, is refused, or changes |
| Server calls | `src/api.ts` | Calls `/api/native/v1/*` on the Cirqle server as the signed-in person |
| Sign-in | `src/supabase.ts`, `src/session-store.ts` | Supabase Auth, renewed by the app and kept in the phone's own safe (Keystore, Keychain) |
| Screens | `App.tsx` | Sign in, chat list, chat |

The server side is one route in the web project, `src/app/api/native/v1/[op]/route.ts`.
It runs the same functions the website runs, so the chat rules are the same.

This version needs a server that has this version's route, and the database
change `supabase/migrations/20261222100000_chat_change_log.sql`. Without the
database change it still works, but only the open chat is kept up to date.

## Check a change

    cd native-app && npm ci && npm run typecheck && npm test

The tests run the sync, outbox, sign-in and phone database rules without a
phone. Screens are not tested.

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
