# Page speed, 30 November 2026: chat, long lists, and the pages added since

Follows `2026-11-15-hidden-rerenders.md`. This time production was measured
too, from the signed-in app at app.cirqle.work, because the question was what
people actually feel.

## What was measured

**Production, server side** (full RSC fetch of each route, warm, Kerala → Vercel
`bom1`): most pages answer in 0.3–0.7 s. The slow ones were Contributions
(1.1–2.5 s), Dashboard (1.1–1.4 s), Payroll (1.0–1.1 s), and the first request
after a quiet spell — Tasks took 6.2 s once, then 0.6–0.9 s.

**Production, in the browser** (clicking through the sidebar on a MacBook):
0.1–0.5 s per page. On a fast computer the app is already quick.

So the lag people report is mostly not the server. It was in three places:

### 1. Chat made its checks one after another

Every chat opened and every message sent first asks "is this person a member,
and does a unit line close this conversation to them?". Since units went live
that second question read seven small tables in **up to six trips in a row** —
five of them even for an admin, whom no line holds. Sending a message then
read the conversation three more times (is it open, is the direct chat
allowed, may this person post) before storing anything: about ten trips.

Opening a chat also made **three requests from the browser** (messages,
starred, mark read), and a browser answers one page's requests one at a time,
so each waited for the one before. On the chat page two more were queued ahead
of the first chat anyone opened: the floating widget's own copy of the chat
list, and the @department list.

### 2. Long lists were drawn whole, twice

The Cash Book holds its entries in two layouts — cards for a phone, a table for
a desk — and hides one with CSS. A hidden layout is still built. With 489
entries on screen the page built **44,880 elements** before it could be
scrolled; on a phone that is seconds of a frozen page. Tasks did the same with
its table and cards (about 8,000 elements).

### 3. Pages added since the last pass awaited reads in a row

- Units (`loadShares`, behind the dashboard's "Units this month", the Units
  pages and Cirqle HQ): **twelve trips in a row**.
- Requests: six. My Work: five, and it read the viewer's own board twice.
- Prompt Studio: five.
- Invoices, Cash Book, Leads, Requests, Social, Advertising: the brand lens was
  read after everything else on the page, though it depends on none of it.
- Contributions: the task scope after the main batch, then the evidence for
  unscored tasks one chunk of 200 after another.

## What changed

| Change | Where |
|---|---|
| Unit lines: the office team, unit teams, units, rules and admins are read in one trip, together with the conversation's members | `lib/chat/access-load.ts`, `lib/chat/unit-lines.ts` |
| Membership and the unit line are asked together; "conversation open" reads the person's archive marker beside the conversation | `lib/chat/guards.ts` |
| `requirePostAccess`: everything a new message needs settled, in one trip. Text, file and voice messages use it | `lib/chat/guards.ts`, `chat/actions.ts` |
| Opening a chat is one request: messages, starred ids, and "mark read" after the reply has gone. The page is read while membership is checked and discarded unread if the check fails | `chat/actions.ts` (`getMessages`, `writeRead`) |
| Attachment links for a page of messages are signed in one request to storage, not one per file | `chat/actions.ts` (`enrichMessages`) |
| A thread's parent and replies are read together | `chat/actions.ts` (`getThread`) |
| Chat list: memberships, personal markers, rules and the unit-line probe leave together; the access rules load while the conversations are read; the client-link repair no longer re-reads the rooms and runs beside the summaries | `chat/actions.ts` (`listConversationView`) |
| Going back to a chat shows what it last showed at once, then brings it up to date | `chat/chat-client.tsx` |
| The @department list arrives with the chat page; the floating widget does not ask for the chat list while the chat page is open | `chat/page.tsx`, `chat-client.tsx`, `comms/floating-comms-widget.tsx` |
| Long lists are drawn a part at a time: 60 rows, then 120 more as the reader nears the end, with "Show all". Totals, filters and search still see every row | `lib/hooks/use-progressive-list.ts`, `components/ui/progressive-more.tsx`, Cash Book |
| Only the layout that can be seen is built (both for the first paint, so server and browser agree) | `lib/hooks/use-wide-layout.ts`, Cash Book, Tasks |
| `loadShares`: each read starts as soon as what it depends on is known — about four trips | `lib/units/load.ts`, `lib/units/dashboard-strip.ts`, `units/[slug]/page.tsx` |
| Requests, My Work, Prompt Studio: independent reads leave together | the three `page.tsx` files |
| Brand lens started at the top of the six pages that awaited it last | six `page.tsx` files |
| Contributions: task scope joins the batch; evidence chunks are asked for together | `contributions/page.tsx`, `lib/contributions/evidence.ts` |

Nothing here changes what anyone may see. The unit-line check is stricter than
before in one respect: its "does anyone stand behind a line" probe used to
swallow a read error and carry on as if no line existed; the check now fails
closed on any read error. `lib/chat/unit-lines-load.test.ts` pins both the
single trip and the refusals.

## Before → after

Same dev server, same live database, old code then new code, warm. Full RSC
fetch, milliseconds, in the order taken.

| | Before | After |
|---|---|---|
| Chat page | 1,466 · 1,317 · 1,351 · 1,429 | 853 · 692 · 718 · 801 |
| Prompt Studio | 634 · 704 · 592 · 725 | 431 · 420 · 402 · 397 |
| Cash Book | 850 · 835 · 855 · 992 | 588 · 567 · 610 · 563 |
| Invoices | 1,147 · 929 · 994 · 1,051 | 868 · 945 · 813 · 784 |
| Requests | 1,263 · 1,116 · 1,869 · 1,436 | 915 · 920 · 930 · 922 ¹ |
| Contributions | 1,407 · 1,232 · 1,355 · 1,418 | 1,058 · 1,055 · 1,173 · 1,103 |

¹ Taken with only the brand lens moved. Requests' other five reads were put
side by side after this run, and so were My Work's and the Units figures
(twelve trips to about four). Those later changes were checked for identical
data (below) but not timed: the laptop ran out of memory during the final
checks and the dev server had to be stopped.

Opening one chat, from the dev server's own log of each request:

| | Before | After |
|---|---|---|
| Messages | 1,131 – 2,535 | 716 · 823 |
| Starred (the messages wait for it too) | 116 – 367 | in the same request |
| Mark read (the next click waits for it) | 1,368 · 1,475 | after the reply has gone |

In the browser:

| | Before | After |
|---|---|---|
| Cash Book, elements built on arrival | 44,880 | 4,292 (desk) · 4,415 (phone) |
| Tasks, elements built on arrival | about 8,000 (table and cards) | one of the two; not counted again |
| Requests made by the browser to open a chat | 3, one after another | 1 |
| Trips to the database to send a message | about 10 in a row | 3 |
| Going back to a chat already opened | empty pane until the server answers | shown at once |

### Same data, checked

Each page whose loading changed was fetched with the old code and the new on
the same live data, and every word and number in the two answers counted:
Units, Dashboard (with "Units this month"), Requests, My Work, Prompt Studio,
Cash Book, Invoices and Leads are identical. The only differences are React's
own reference numbers, which change on every request. Contributions is the
same size to the kilobyte (2,733 KB).

Typecheck clean; 4,737 tests pass; lint 0 errors (2,124 warnings, cap 2,128);
the employee-name privacy gate passes.

## The trades accepted

- **Mark read** is written after the reply has been sent, so "seen" reaches the
  sender a moment later than before. The reader's own list is updated at once.
- **A list drawn in parts** cannot be searched with the browser's own Ctrl+F
  beyond what is drawn. Each page's search and filters work on everything, and
  "Show all" draws the rest. A deep link to an entry draws as far as that entry;
  coming back to a list draws as far as it was drawn, so the kept scroll
  position still lands.

## The desktop and Android apps

Both are shells around app.cirqle.work: the Android app's `server.url` and
every desktop pane load the live site. Nothing in either shell changed here,
and neither has unreleased commits (desktop `0.12.1` and Android `0.10.0`
build 5 are what `latest.json` already offers). They get everything above the
moment the web app is deployed — there is no new installer to build or send.

## What is still on the table

- **The first request after a quiet spell** (Tasks: 6.2 s once). That is a
  serverless function starting cold on the Hobby plan, not a query. Keeping one
  warm needs either a paid plan or a ping more often than Hobby's once-a-day
  cron allows.
- **Payload size** is unchanged: Contributions 2.7 MB, Payroll 2.7 MB, Reports
  1.5 MB, Tasks 1.2 MB uncompressed. Over the wire these are 100–300 KB, so the
  cost is the server building them and a phone parsing them. Contributions
  sends 24 months of tasks, each carrying its client and service again.
- **Cash Book will stop at its newest 1,000 entries.** It has 489 today. The
  query asks for up to 5,000, but the database returns 1,000 rows per request,
  so once there are more, the oldest would silently not appear. Not a speed
  matter; noted because it was found here.
- **Payroll and Field Marketing** also hold two layouts at once. Their lists
  are short, so they were left alone.
- **Local dev only:** a route's first compile on the external drive takes
  20–55 s. Production is unaffected.
