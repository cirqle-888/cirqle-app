# Store release checklist (native apps, phase 6)

Each store, what is ready in the repo, and what only the account owner can do.

## Google Play (Android)

Ready: `CIRQLE_STORE=play bash mobile/scripts/build-android.sh` (or double-click
`mobile/scripts/build-play.command`) builds the Play bundle
`mobile/dist/Cirqle-<version>-<code>-play.aab`. Details in `ANDROID_RELEASE.md`.

Farooq:
1. Finish the identity check in Play Console.
2. **Closed testing** → create a track → upload the `.aab` → add at least **12
   testers** (their Gmail addresses or a Google Group) → they must opt in from
   the link and keep the app installed. Google needs **14 days in a row** with
   12 or more opted-in testers before production can be requested.
3. Store listing: app name, short description (80 characters), full description,
   icon 512×512, feature graphic 1024×500, at least 2 phone screenshots.
4. App content: privacy policy URL (https://app.cirqle.work/privacy if it exists,
   otherwise one has to be published), data safety form (chat messages, voice,
   photos, push token; encrypted in transit; account deletion route), content
   rating questionnaire, target audience (18+, business).
5. A **reviewer login**: a test staff account with a few chats, written in App
   access.
6. After the 14 days: Production → Apply for production access.

## Apple App Store (iPhone)

TestFlight first: `docs/IOS_TESTFLIGHT.md`. For the public App Store: wait until
the chat is bundled in the app (phase 5). Guideline 4.2 rejects apps that are a
website in a frame. Then: listing, screenshots (6.9" and 6.5" iPhone), privacy
labels, reviewer login, Submit for Review.

## Mac (signed and notarised, automatic updates)

Ready: `npm run release:signed` in `desktop/` (`electron-builder.signed.cjs`):
hardened runtime, notarisation, dmg + zip, automatic updates through
`electron-updater`. Needs the Apple Developer account above, then:
1. Xcode → Settings → Accounts → Manage Certificates → + → **Developer ID
   Application**.
2. App-specific password at https://account.apple.com → Sign-In and Security.
3. Set `CIRQLE_SIGN_IDENTITY`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`,
   `APPLE_TEAM_ID` and run the release (see `desktop/RELEASE.md`).

## Microsoft Store (Windows)

Ready: `desktop/electron-builder.store.cjs` builds an MSIX/APPX package that
Microsoft signs, so no "unknown publisher" warning. A Store copy leaves updates
to the Store and does not register itself to start at login (Windows manages
that for Store apps).

Farooq:
1. Register as an individual developer (free): https://storedeveloper.microsoft.com
2. Partner Center → Apps and games → New product → MSIX or PWA app → reserve
   the name "Cirqle Desktop".
3. Product identity: copy Package/Identity/Name, Publisher and
   PublisherDisplayName.
4. On a Windows PC, in `desktop/`:
   ```
   set CIRQLE_STORE_IDENTITY=<Name>
   set CIRQLE_STORE_PUBLISHER=<Publisher>
   set CIRQLE_STORE_PUBLISHER_NAME=<PublisherDisplayName>
   npx electron-builder --win appx -c electron-builder.store.cjs
   ```
5. Upload the `.appx` from `desktop/dist/`, fill in the listing, privacy policy
   and age rating, then submit. Review usually takes 1 to 3 days.
