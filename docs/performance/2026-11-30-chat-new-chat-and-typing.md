# Chat, 30 November 2026: starting a chat, typing, and the limits

Follows `2026-11-30-chat-and-long-lists.md` (the same day's server-side pass).
This one is about how the chat page feels in the hand: starting a
conversation, typing, and what the page can and cannot hold.

## What was wrong

### Starting a chat took three requests and a form

"New conversation" opened with two tabs, a second row of three tabs, two text
boxes and two checkboxes. Opening it sent three requests (people, clients,
departments), answered one at a time, and the people list was empty until the
first came back.

Picking a person then sent three more, in a row: find-or-create the direct
chat (about five trips to the database), reload the whole chat list, load the
messages. That happened even when the chat was already in the list on screen.

### Every letter typed re-drew the whole chat page

The message box told the page about every keystroke, so the "Draft" mark in
the chat list could be kept. The page is one large component, and no message
row was memoised: each letter re-drew every message in the open chat, both
chat lists, and every open panel. In a chat of a few hundred messages that is
the lag between pressing a key and seeing the letter.

The same happened for anything else that changed on the page: a toast, a
message arriving in another chat, the 90-second list refresh, typing in the
chat search.

### Two chat lists were built, one hidden

The phone's single list and the wide screen's grouped sidebar were both
built on every drawing, one hidden with CSS.

### A burst of incoming messages queued ahead of my reply

Each message arriving in the open chat sent its own "mark read" request. A
page's requests are answered one at a time, so five quick messages put five
writes ahead of whatever was sent next.

### The chat list had a ceiling nobody had hit yet

The list asked for "my conversations" in one request with every conversation
id in its address. Every task, request and plan that is discussed adds a
conversation, so that address grows without limit; at a few hundred
conversations it is longer than an address may be, the request is refused,
and the chat list does not load at all. The account measured has 4
conversations today, so this was found by reading, not by failing.

## What changed

| Change | Where |
|---|---|
| "New chat" is one sheet: search, tap a person, the chat is open. Arrow keys and Enter work. People already talked to come first, most recent on top | `components/chat/plus/new-chat-sheet.tsx`, `lib/chat/new-chat.ts` |
| A person I already have a chat with opens it with no request at all (the list on screen already holds it) | same |
| "New channel" is a row in the same sheet. A name is enough. Who it is for, adding people at creation (new), topic, private and announcements stay folded away until wanted. Clients and departments are asked for only when their tab is chosen | same |
| "My notes" is in the sheet too, and opens with no request once it exists | `chat/chat-client.tsx` |
| The people list comes with the page (CQIDs only), so the sheet opens full. The Members dialog reuses it | `chat/page.tsx`, `chat-client.tsx` |
| A chat just created opens at once from what is already known; the list is read again underneath | `chat-client.tsx` (`handleCreated`), `lib/chat/new-chat.ts` |
| The message box tells the page only when a draft appears or goes | `chat-client.tsx` (`Composer`) |
| Message rows are memoised, with one stable set of actions: a row is drawn again only when its own message changes | `chat-client.tsx` (`MessageItem`, `rowActions`) |
| Only the chat list that can be seen is built | `chat-client.tsx`, `lib/hooks/use-wide-layout.ts` |
| Incoming messages in the open chat are marked read once per burst | `chat-client.tsx` (`markReadSoon`) |
| The chat list asks for conversations a hundred ids at a time, side by side | `chat/actions.ts` (`idChunks`) |
| Finding an existing direct chat reads my chats while the access check runs | `chat/actions.ts` (`getOrCreateDm`) |

Nothing changes who may chat with whom: the people list is the same
`listChatEmployees` answer, and creating a chat or channel still goes through
the same server checks.

## Measured

Local dev server on live data.

| | Before | After |
|---|---|---|
| Message rows drawn while typing 17 characters, in a chat showing 10 messages | 40 | 0 |
| Message rows drawn while typing in the chat search | every row, every letter | 0 |
| Requests to open a chat with someone I already talk to, from "New chat" | 3, one after another | 1 (the messages, 343 ms) |
| Requests when "New chat" opens | 3 | 0 |
| Chat lists built | 2 | 1 |
| Chat page, full fetch, ms | 853 · 692 · 718 · 801 | 685 · 759 · 642 · 707 |

The chat page now also carries the people list; its time did not move.

Not exercised: creating a new direct chat or a channel. The local preview is
live data, and an empty chat would appear in a colleague's list. The pieces
behind it (what the new chat looks like before the server sends it back, who
is listed and in what order) are covered by `lib/chat/new-chat.test.ts`.

## The limits, as the code has them

| What | Limit | What happens past it |
|---|---|---|
| Messages loaded on opening a chat | 50 | Earlier ones load on scrolling to the top, 50 at a time |
| Jumping to an old message (from search, starred, pinned, a reply) | 400 messages back | "That message is too far back to open from here" |
| Replies in one thread | 200 | Later replies are not shown, with no notice |
| Message search | 20 results (mentions: 50), at least 2 letters | Older matches are not listed |
| Starred messages | latest 100 | Older stars are not listed |
| Shared media / files / links in chat details | 120 / 80 / 100 | Older ones are not listed |
| Attachments | 10 per send, 10 MB each | Refused with a message |
| Voice note | 5 minutes | Refused with a message |
| Forward | 20 messages to 10 chats | Trimmed |
| Poll | 10 options | Refused with a message |
| Scheduled messages | 50 listed per chat; 20 sent per sweep | The rest go on the next sweep |
| Read receipts written on opening | latest 200 messages | Older messages keep no "seen by" detail |
| Instant re-open | 12 chats, 50 messages each, this visit only | The chat opens after the server answers (about 0.35–0.5 s) |
| Picture and file links | 60 minutes | In a chat left open longer, pictures stop loading until it is reopened |
| My conversations in the list | 1,000 | Later ones would not appear |
| Chat list address length | was a few hundred conversations | Fixed here |

## What is still on the table

- **The first open of a chat still waits for the server.** A phone messenger
  opens at once because the messages are stored on the device. Keeping the
  last messages of each chat in the browser's own storage would do the same
  here, but it leaves message text on whatever computer was used, including
  a shared one. That is a privacy decision, not a speed one.
- **Thread replies past 200** disappear without a word. It needs paging like
  the main list has.
- **A chat scrolled far back** keeps every loaded message in the page. Rows
  are now cheap to keep, but a chat read back several thousand messages will
  still grow heavy; that would need a windowed list.
- **Marking read** re-sends up to 200 receipts on every open, most of them
  already stored. It runs after the reply has gone, so nobody waits for it,
  but it is a write per open that mostly changes nothing.
