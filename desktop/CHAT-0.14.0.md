# Chat update — Desktop 0.14.0 · Android 0.13.0 (build 8)

Both apps are shells around the live web app, so the chat changes below are
already live. These releases carry the shell changes that go with them.

## What the chat now does (web, desktop and phone alike)

- Swipe-to-reply no longer snaps back on its own, and a quick second touch
  cannot leave a message stuck in "held".
- Voice notes play reliably on iPhone: one note at a time, a correct length
  on every recording, and the microphone opens on the first tap.
- Pictures: switch on "Send in full quality" for a photo, or let a room keep
  every picture's original (About → Keep pictures in full quality). Open a
  picture for Share and Save / Save HD; the same from the message menu.
- Opening a room no longer flashes its photos while fresh links are fetched.

## Desktop shell

- Print (⌘P) and the print windows the web app opens now work.
- A file link (a voice note's download, a signed storage link) is saved to the
  download shelf instead of opening signed-out in the browser.
- WhatsApp voice and video calls: the app asks macOS for the microphone and
  camera the first time, then allows them for WhatsApp only.

## Android shell

- The microphone permission the voice recorder needs is finally declared, so
  Android shows its Allow prompt instead of refusing silently.
- No cloud backup of the app's sign-in; `cirqle://` links open the app; an
  offline page instead of Chrome's grey sheet when there is no connection.
- Build 8 so every installed phone is offered the update.
