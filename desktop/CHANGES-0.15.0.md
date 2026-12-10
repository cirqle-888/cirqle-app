# Desktop 0.15.0 — updates no longer depend on GitHub

Everyone needs this version. It is the one that knows where to look for
updates once the Cirqle code is no longer public.

## What changed

- The app now learns about new versions from Cirqle itself
  (`https://app.cirqle.work/desktop/latest.json`). Until now it read a file
  on GitHub, which stops answering the day the code repository goes private.
  An app older than 0.15.0 would then never be told about an update again.
- If Cirqle's address does not answer, the app tries the old GitHub address
  before giving up, so a failed deploy does not stop update checks.
- "Open download" in the update prompt goes to `https://app.cirqle.work/download`.
- Installers are now downloaded from `cirqle-888/cirqle-desktop-releases`, a
  public repository that holds only the installers.

Nothing else in the app changes. Mac and Windows are both 0.15.0.

## How to check your version

Click the ••• button in the toolbar. The last line reads
"Cirqle Desktop 0.15.0". "Check for updates…" is in the same menu.

## Installing

Download from `https://app.cirqle.work/download` and replace the app, as for
any update. Your sign-in, layout and WhatsApp sessions are kept.
