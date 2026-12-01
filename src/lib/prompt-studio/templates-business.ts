/**
 * Prompt Studio — the business groups: Branding, Websites, Sales & Client
 * Messages, Accounts & Compliance, Team & Operations. Same house rules as
 * templates.ts; gathered into TEMPLATES there. Keys are stable ids.
 *
 * Two extra rules here:
 *   - A message to a client or a lead is a DRAFT: a person reads and approves
 *     it before it is sent. The app sends nothing.
 *   - Accounts templates never state a tax rate, section number or due date of
 *     their own (the law changes; the user types them in), never ask for a
 *     government-portal password, and mark their answer as a draft for the
 *     partner CA/CS to confirm.
 */
import type { PromptField, PromptTemplate } from './types'
import { AVOID_LINE, CHANNEL, DRAFT_RULE, NEED, TONE } from './template-parts'

const PASTE = (label: string, placeholder = 'Paste it here'): PromptField => ({ ...NEED, label, placeholder, help: undefined })
const CHAT_AI = 'Claude, ChatGPT or Gemini'
const MESSAGE_OUT = 'WhatsApp or email, after you approve it'
const WHO: PromptField = { key: 'who', label: 'Who it is for', type: 'text', placeholder: 'Name and business' }

// ── Branding ────────────────────────────────────────────────────────────────
const BRAND: PromptTemplate[] = [
  {
    key: 'brand-name-ideas', name: 'Name ideas', category: 'brand',
    purpose: 'Names for a new business, product or offer',
    useIn: CHAT_AI, usesClientCard: false,
    fields: [
      { ...NEED, label: 'The business and its customers', placeholder: 'A home bakery selling custom cakes to families and offices' },
      { key: 'feel', label: 'Feeling', type: 'select', options: ['Modern', 'Traditional', 'Premium', 'Friendly', 'Playful'] },
    ],
    body: `You are a brand naming specialist.

THE BUSINESS: {{need}}
Feeling: {{feel}}

Task: suggest names.
Rules:
- 12 names in 3 groups of 4: descriptive, invented, and local-flavour.
- Each under 3 words, easy to say and spell, with one line on why it fits.
- No names of famous brands or people.
- End with one line: "Check that the name and its web address are free before using it."
Output only the grouped names. No explanation.`,
  },
  {
    key: 'brand-tagline', name: 'Tagline options', category: 'brand',
    purpose: 'Short lines that say what the brand stands for',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [{ ...NEED, label: 'What makes this business different', placeholder: 'Fresh fish every morning, cleaned and delivered within an hour' }],
    body: `You write brand taglines. Use the CLIENT CARD above.

WHAT MAKES IT DIFFERENT: {{need}}

Task: write 10 taglines.
Rules:
- Under 6 words each. No "best", "No.1" or "quality you can trust".
- Mix: 4 about the benefit, 3 about the feeling, 3 playful.
- Client Card language, plus an English version if it is another language.
- Mark your top 2 and say why in one line each.
Output only the taglines and the two picks. No explanation.`,
  },
  {
    key: 'brand-logo-directions', name: 'Logo concept directions', category: 'brand',
    purpose: 'Three different logo directions with an image prompt for each',
    useIn: `${CHAT_AI}, then an image tool for rough ideas`, usesClientCard: true,
    fields: [
      { ...NEED, label: 'The business and the feeling it should give', placeholder: 'Organic vegetable shop; fresh, honest, a little premium' },
      { key: 'type', label: 'Logo type', type: 'select', options: ['Any', 'Wordmark (name only)', 'Symbol and name', 'Monogram (initials)', 'Emblem or badge'] },
    ],
    body: `You are a brand identity designer. Use the CLIENT CARD above.

THE BUSINESS: {{need}}
Logo type: {{type}}

Task: propose 3 clearly different logo directions.
Rules:
- For each: the idea in one line, shape, lettering style, 2 to 3 colours with hex codes, and where it works best.
- Then one image prompt per direction, under 60 words: flat vector look, plain background, no mock-up.
- Must work in one colour and at small size.
- These are rough ideas for a designer to draw properly, not final logos.
Output only the three directions with their prompts. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'brand-voice-guide', name: 'Brand voice guide', category: 'brand',
    purpose: 'How the brand talks: words to use, words to avoid, with examples',
    useIn: 'Brand kit, and the Client Card', usesClientCard: true,
    fields: [{ ...NEED, label: 'How the owner talks to customers', placeholder: 'Jokes with regulars, speaks Malayalam with some English, never pushy' }],
    body: `You write brand voice guides for small businesses. Use the CLIENT CARD above.

HOW THEY TALK: {{need}}

Task: write a one-page voice guide.
Rules:
- 3 voice words, each with one line on what it means in practice.
- "We say / We do not say": 5 pairs.
- 3 sample lines: an offer post, a reply to a complaint, a festival greeting.
- Under 220 words.
Output only the guide. No explanation.`,
    tip: 'Copy the voice words into the Client Card so every prompt follows them.',
  },
  {
    key: 'brand-kit-page', name: 'One-page brand kit', category: 'brand',
    purpose: 'Colours, fonts, logo rules and picture style on one page',
    useIn: 'Figma or a PDF for the client', usesClientCard: true,
    fields: [{ ...NEED, label: 'What is already decided', placeholder: 'Logo done; green #1B7F4B and cream; wants a modern look' }],
    body: `You are a brand designer writing a brand kit. Use the CLIENT CARD above.

ALREADY DECIDED: {{need}}

Task: write the content of a one-page brand kit.
Rules:
- Sections: Logo use (3 do, 3 do not), Colours (main, second, accent with hex codes), Fonts (heading and body, free fonts only), Picture style, Voice in one line.
- Keep what is already decided. Suggest only what is missing, and mark each suggestion "SUGGESTED".
- Short lines a shop owner can follow.
Output only the brand kit text. No explanation.`,
  },
  {
    key: 'brand-mockup-scenes', name: 'Mock-up scenes', category: 'brand',
    purpose: 'Show the logo on a shop board, bag, card and uniform',
    useIn: 'ChatGPT images or Gemini, with the logo attached', usesClientCard: true,
    fields: [
      { ...NEED, label: 'Where the logo should appear', placeholder: 'Shop front board, paper bag, delivery bike box' },
      { key: 'mood', label: 'Mood', type: 'select', options: ['Bright daylight', 'Clean studio', 'Warm evening', 'Busy street'] },
    ],
    body: `You write prompts for AI image tools. Use the CLIENT CARD above.

WHERE THE LOGO APPEARS: {{need}}
Mood: {{mood}}

Task: write one image prompt for each place.
Rules:
- The attached logo placed exactly as it is: same shape, colours and letters, not redrawn.
- A realistic photo, the logo clear and straight, nothing covering it.
- Each prompt under 60 words.
Output only the prompts, one per place. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'brand-stationery', name: 'Stationery set brief', category: 'brand',
    purpose: 'A designer’s brief for the card, letterhead, bill book and stickers',
    useIn: 'Brief for the designer', usesClientCard: true,
    fields: [
      { key: 'items', label: 'Items needed', type: 'multi', required: true, options: ['Business card', 'Letterhead', 'Bill book', 'Envelope', 'Sticker', 'Carry bag', 'ID card'] },
      { key: 'details', label: 'Details to print', type: 'textarea', placeholder: 'Name, phone, address, GSTIN, website' },
    ],
    body: `You brief designers on print stationery. Use the CLIENT CARD above.

ITEMS: {{items}}
Details to print: {{details}}

Task: write the brief.
Rules:
- For each item: standard size, what goes on the front and back, and one layout note.
- Print notes: colour mode, bleed, safe margin, file type to deliver.
- Use only the details I gave. Write "ASK CLIENT" for anything missing.
Output only the brief, one block per item. No explanation.`,
  },
]

// ── Websites ────────────────────────────────────────────────────────────────
const WEBSITE: PromptTemplate[] = [
  {
    key: 'website-brief', name: 'Website brief from a message', category: 'website',
    purpose: 'Turn a client’s loose request into a clear website brief',
    useIn: 'Quotation and the developer’s task', usesClientCard: true,
    fields: [PASTE('Paste the client’s message', 'We need a website for our clinic with booking')],
    body: `You scope small business websites. Use the CLIENT CARD above.

THE CLIENT'S MESSAGE:
{{need}}

Task: write the brief.
Rules:
- Goal of the site in one line. Who visits and what they want to do.
- Pages needed, features needed (forms, booking, shop, languages), and what the client must send us.
- "Not included" list, so the scope is clear.
- Questions to ask the client, at most 6.
- Use only what the message says. No prices or timelines.
Output only the brief. No explanation.`,
  },
  {
    key: 'website-sitemap', name: 'Site map and page list', category: 'website',
    purpose: 'The pages of the site and what each one holds',
    useIn: 'Planning, before design', usesClientCard: true,
    fields: [
      { ...NEED, label: 'The business and what the site should do', placeholder: 'Dental clinic, wants bookings and to show its doctors' },
      { key: 'size', label: 'Size', type: 'select', options: ['One page', 'Small (up to 5 pages)', 'Medium (6 to 12 pages)'] },
    ],
    body: `You plan small business websites. Use the CLIENT CARD above.

THE SITE: {{need}}
Size: {{size}}

Task: write the site map.
Rules:
- Each page: its name, its one job, and its sections from top to bottom.
- The main action (call, WhatsApp, book, buy) on every page.
- Menu order, and what goes in the footer.
Output only the page list as an outline. No explanation.`,
  },
  {
    key: 'website-home-copy', name: 'Home page copy', category: 'website',
    purpose: 'The words for the home page, section by section',
    useIn: 'The website builder or the developer', usesClientCard: true,
    fields: [
      { ...NEED, label: 'What the business offers and why people choose it', placeholder: 'Same-day AC service in the city, 15 years, fixed prices' },
      { key: 'action', label: 'Main action', type: 'select', options: ['Call us', 'WhatsApp us', 'Book a visit', 'Get a quote', 'Shop now'] },
    ],
    body: `You write website copy for local businesses. Use the CLIENT CARD above.

THE BUSINESS: {{need}}
Main action: {{action}}

Task: write the home page.
Rules:
- Sections: headline (under 9 words), one-line promise, 3 reasons to choose them, services in short, how it works in 3 steps, a closing line with the main action.
- Plain words, short sentences. Client Card language.
- No invented numbers, awards or customer quotes. Write "ADD REAL REVIEW" where a review should go.
Output only the copy, labelled by section. No explanation.`,
  },
  {
    key: 'website-service-page', name: 'Service or product page', category: 'website',
    purpose: 'The words for one service or product page',
    useIn: 'The website builder or the developer', usesClientCard: true,
    fields: [{ ...NEED, label: 'The service or product, and its details', placeholder: 'Bridal makeup package: trial, wedding day, 2 looks, travel within 30 km' }],
    body: `You write website copy for local businesses. Use the CLIENT CARD above.

THE SERVICE OR PRODUCT: {{need}}

Task: write the page.
Rules:
- Headline, who it is for, what is included (points), how it works, 4 common questions with answers, a closing action line.
- Only the details I gave. Write "ASK CLIENT" for a missing price, time or condition.
- Under 250 words.
Output only the copy, labelled by section. No explanation.`,
  },
  {
    key: 'website-search-titles', name: 'Search titles and descriptions', category: 'website',
    purpose: 'The title and description Google shows for each page',
    useIn: 'The page settings (SEO title and description)', usesClientCard: true,
    fields: [
      { ...NEED, label: 'The pages', placeholder: 'Home, About, Bridal makeup, Party makeup, Contact' },
      { key: 'area', label: 'Area served', type: 'text', placeholder: 'Kozhikode' },
    ],
    body: `You write search titles and descriptions for local business websites. Use the CLIENT CARD above.

THE PAGES: {{need}}
Area served: {{area}}

Task: write one title and one description per page.
Rules:
- Title under 60 characters: what it is, the area, the brand name last.
- Description under 155 characters: the benefit and one action.
- Words people really type when they search. No keyword stuffing, no repeated titles.
Output only a table: Page | Title | Description. No explanation.`,
  },
  {
    key: 'website-faq', name: 'FAQ', category: 'website',
    purpose: 'Common questions and short answers for the site',
    useIn: 'The FAQ section or page', usesClientCard: true,
    fields: [
      { ...NEED, label: 'What customers usually ask', placeholder: 'Delivery area, payment, returns, opening hours' },
      { key: 'facts', label: 'The real answers', type: 'textarea', placeholder: 'Delivery within 10 km, UPI and cash, exchange within 3 days with bill' },
    ],
    body: `You write FAQ sections for local businesses. Use the CLIENT CARD above.

WHAT CUSTOMERS ASK: {{need}}
The real answers: {{facts}}

Task: write the FAQ.
Rules:
- 8 to 10 questions in the customer's own words, each answer under 40 words.
- Answer only from the facts and the Client Card. Write "ASK CLIENT" where the answer is not given.
- The most asked question first.
Output only the questions and answers. No explanation.`,
  },
  {
    key: 'website-change-task', name: 'Change request to developer task', category: 'website',
    purpose: 'Turn a client’s "please change this" into a clear task',
    useIn: 'A task in the Cirqle app', usesClientCard: false,
    fields: [
      PASTE('Paste the client’s request', 'The contact form is not working on phone and please change the banner'),
      { key: 'site', label: 'Website', type: 'text', placeholder: 'example.com' },
    ],
    body: `You turn client requests into developer tasks.

THE CLIENT'S REQUEST:
{{need}}
Website: {{site}}

Task: write the tasks.
Rules:
- One task per change. Each: a short title, where on the site, what is wrong or wanted, and how we will know it is done.
- Separate bugs from new work. Mark anything unclear as a question for the client.
- Do not guess the cause of a bug.
Output only the task list. No explanation.`,
  },
]

// ── Sales & Client Messages ─────────────────────────────────────────────────
const SALES: PromptTemplate[] = [
  {
    key: 'sales-lead-reply', name: 'Reply to a new lead', category: 'sales',
    purpose: 'A first reply to someone who asked about our services',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      PASTE('Paste the lead’s message', 'Hi, how much for social media management?'),
      { key: 'offer', label: 'What we can offer them', type: 'textarea', placeholder: 'Monthly plan: 12 posts and 4 reels; a call this week' },
      TONE, CHANNEL,
    ],
    body: `You reply to new enquiries for a creative and digital agency.

THE LEAD'S MESSAGE:
{{need}}
What we can offer: {{offer}}
Tone: {{tone}}
Send by: {{channel}}

Task: write the reply.
Rules:
- Thank them, answer what they asked, ask 2 short questions that help us quote, and suggest one next step.
- Under 80 words. No prices unless I gave them. No pressure.
- The language the lead wrote in.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-follow-up', name: 'Follow-up series', category: 'sales',
    purpose: 'Three gentle follow-ups for a lead who went quiet',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What we discussed and sent', placeholder: 'Sent a quote for a monthly flyer plan on Monday; no reply' },
      WHO, TONE,
    ],
    body: `You write follow-up messages for an agency.

WHAT HAPPENED SO FAR: {{need}}
Who it is for: {{who}}
Tone: {{tone}}

Task: write 3 follow-ups for day 2, day 5 and day 10.
Rules:
- Each under 45 words and different: a reminder, something useful, a polite last check.
- The last one makes it easy to say no.
- No guilt, no fake urgency, no discounts I did not offer.
- ${DRAFT_RULE}
Output only the three messages, labelled by day. No explanation.`,
  },
  {
    key: 'sales-proposal-note', name: 'Proposal note from a quotation', category: 'sales',
    purpose: 'A short covering note to send with a quotation',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      PASTE('Paste the quotation items', 'Monthly social media: 12 posts, 4 reels. Offer flyers: 4 a month.'),
      WHO,
      { key: 'goal', label: 'What the client wants to achieve', type: 'text', placeholder: 'More walk-ins on weekends' },
    ],
    body: `You write proposal notes for an agency.

THE QUOTATION:
{{need}}
Who it is for: {{who}}
Their goal: {{goal}}

Task: write the covering note.
Rules:
- Start from their goal, then say in plain words what they get and how the work will run each month.
- What we need from them, and the next step to start.
- Under 130 words. Use only the items and amounts I pasted. No promised results.
- ${DRAFT_RULE}
Output only the note. No explanation.`,
  },
  {
    key: 'sales-package-explainer', name: 'Package explained simply', category: 'sales',
    purpose: 'Explain a plan or package to someone who is not technical',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      PASTE('Paste what the package includes', 'Growth plan: 16 posts, 6 reels, 4 flyers, ads management, monthly report'),
      { key: 'ask', label: 'What the client asked or doubted', type: 'text', placeholder: 'Why do I need reels?' },
    ],
    body: `You explain agency packages to local business owners.

THE PACKAGE:
{{need}}
Their question: {{ask}}

Task: explain it.
Rules:
- One line on what the package is for, then each item as "what it is → what it does for you".
- Answer their question directly.
- No marketing terms, or explain the term in the same line. Under 120 words.
- Use only what I pasted. No prices unless given.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-approval-request', name: 'Approval request', category: 'sales',
    purpose: 'Ask a client to approve a design, clearly and quickly',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What needs approval', placeholder: 'Friday offer flyer, 2 pages' },
      { key: 'by', label: 'Needed by', type: 'text', placeholder: 'Today 6 pm, to post tomorrow morning' },
      TONE,
    ],
    body: `You write short client messages for an agency.

WHAT NEEDS APPROVAL: {{need}}
Needed by: {{by}}
Tone: {{tone}}

Task: write the approval request.
Rules:
- Under 50 words. Say what it is, what to check (prices, dates, spelling), and how to reply ("Approved" or the changes in one message).
- State the time needed by, once, politely.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-payment-reminder', name: 'Payment reminder', category: 'sales',
    purpose: 'A reminder for an unpaid invoice that keeps the relationship good',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'Invoice details', placeholder: 'Invoice 214, November social media, 12,000, due 5 Dec' },
      WHO,
      { key: 'stage', label: 'Which reminder', type: 'select', options: ['First, gentle', 'Second, clear', 'Third, firm'] },
      { key: 'pay', label: 'How to pay', type: 'text', placeholder: 'UPI or bank transfer, details on the invoice' },
    ],
    body: `You write payment reminders for an agency.

THE INVOICE: {{need}}
Who it is for: {{who}}
Which reminder: {{stage}}
How to pay: {{pay}}

Task: write the reminder.
Rules:
- Under 60 words. The invoice number, amount and due date exactly as I gave them.
- Gentle assumes they forgot; clear asks for a date; firm states what happens next, without threats.
- Always polite. Never shame the client. Ask them to ignore it if already paid.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-delay-apology', name: 'Delay apology', category: 'sales',
    purpose: 'Tell a client their work is late, honestly, with a new time',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What is late and why', placeholder: 'The reel is late because the voiceover needed redoing' },
      { key: 'when', label: 'New delivery time', type: 'text', required: true, placeholder: 'Tomorrow 11 am' },
      TONE,
    ],
    body: `You write honest client updates for an agency.

WHAT IS LATE AND WHY: {{need}}
New delivery time: {{when}}
Tone: {{tone}}

Task: write the message.
Rules:
- Say sorry once, give the real reason in one line, and state the new time clearly.
- Say what we are doing so it does not happen again, in one line.
- Under 60 words. No excuses, no blaming the client or a team member.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-upsell', name: 'Upsell note', category: 'sales',
    purpose: 'Suggest one more service to a client, based on their results',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What they have now, and how it is going', placeholder: 'Monthly posts for 4 months; reels get the most messages' },
      { key: 'idea', label: 'What to suggest', type: 'text', required: true, placeholder: 'Add 4 extra reels a month' },
      WHO,
    ],
    body: `You suggest useful add-on services to an agency's existing clients.

WHAT THEY HAVE NOW: {{need}}
What to suggest: {{idea}}
Who it is for: {{who}}

Task: write the note.
Rules:
- Start with something that is working for them, then the suggestion and what it would do for them.
- One suggestion only. Offer a quick call or a small trial.
- Under 80 words. No pressure, no promised numbers, no prices unless given.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-review-request', name: 'Review request', category: 'sales',
    purpose: 'Ask a happy client for a Google review or a short testimonial',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What we did for them', placeholder: 'New logo and shop board, delivered last week' },
      { key: 'link', label: 'Review link', type: 'text', placeholder: 'Paste the Google review link' },
      WHO,
    ],
    body: `You write review requests for an agency.

WHAT WE DID: {{need}}
Review link: {{link}}
Who it is for: {{who}}

Task: write the request.
Rules:
- Under 55 words. Thank them, ask for one or two honest lines, and give the link.
- Offer 2 easy prompts they can answer ("What changed after…", "Would you recommend…").
- Never offer a gift or discount for a review. Never write the review for them.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'sales-welcome', name: 'Welcome message', category: 'sales',
    purpose: 'Welcome a new client and tell them how work will run',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What they signed up for', placeholder: 'Monthly social media and offer flyers, starting 1 January' },
      WHO,
      { key: 'contact', label: 'Their contact person here', type: 'text', placeholder: 'Name and number' },
    ],
    body: `You welcome new clients to an agency.

WHAT THEY SIGNED UP FOR: {{need}}
Who it is for: {{who}}
Their contact person: {{contact}}

Task: write the welcome message.
Rules:
- Warm first line, then 4 short points: what happens first, what we need from them, how approvals work, who to contact.
- Under 110 words. Use only what I gave.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
]

// ── Accounts & Compliance ───────────────────────────────────────────────────
const CA_DRAFT = 'Start the answer with this line: "DRAFT: a partner CA/CS must confirm this before it is used."'
const NO_LAW = 'Do not state any tax rate, section number, form number, penalty or due date that I did not give. If one is needed, write "CONFIRM WITH CA".'
const PRIVATE = 'Before pasting, remove PAN, Aadhaar, bank account numbers and any password. Never include a government-portal password.'

const ACCOUNTS: PromptTemplate[] = [
  {
    key: 'accounts-document-request', name: 'Monthly document request', category: 'accounts',
    purpose: 'Ask a client for this month’s papers, as a clear checklist',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'Documents needed', placeholder: 'Sales bills, purchase bills, bank statement, expense bills' },
      { key: 'period', label: 'For which period', type: 'text', required: true, placeholder: 'November 2026' },
      { key: 'by', label: 'Send by', type: 'text', placeholder: '5 December' },
      WHO,
    ],
    body: `You write document requests for an accounts service.

DOCUMENTS NEEDED: {{need}}
Period: {{period}}
Send by: {{by}}
Who it is for: {{who}}

Task: write the request.
Rules:
- A short greeting, then the documents as a numbered checklist, each with a few words on what exactly to send.
- How to send them (photos or PDF) and the date, once.
- Under 100 words. Simple words, no tax terms.
- Never ask for a password or a one-time code.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
    tip: PRIVATE,
  },
  {
    key: 'accounts-month-report', name: 'Monthly accounts in simple words', category: 'accounts',
    purpose: 'Explain the month’s figures to an owner who is not an accountant',
    useIn: 'A note with the monthly report, after the CA confirms', usesClientCard: false,
    fields: [
      PASTE('Paste the month’s figures', 'Sales 8,40,000; purchases 5,10,000; expenses 1,95,000; cash in bank 2,30,000; customers owe 1,10,000'),
      { key: 'period', label: 'Period', type: 'text', required: true, placeholder: 'November 2026' },
      { key: 'last', label: 'Last month’s figures (optional)', type: 'textarea', placeholder: 'Sales 7,90,000; expenses 1,80,000' },
    ],
    body: `You explain monthly accounts to a small business owner who is not an accountant.

THE FIGURES:
{{need}}
Period: {{period}}
Last month: {{last}}

Task: write the summary.
Rules:
- ${CA_DRAFT}
- What came in, what went out, what is left, who owes money: one plain line each.
- 2 things that went well and 2 to watch, each tied to a figure I gave.
- Use only my figures and do the sums carefully. Show any sum you make.
- ${NO_LAW}
- No advice on tax, loans or investments. Under 160 words.
Output only the summary. No explanation.`,
    tip: PRIVATE,
  },
  {
    key: 'accounts-bank-categories', name: 'Bank line category helper', category: 'accounts',
    purpose: 'Suggest a category for each bank statement line, for a person to check',
    useIn: 'Bookkeeping, before entries are posted', usesClientCard: false,
    fields: [
      PASTE('Paste the bank lines (narration and amount only)', '05/11 UPI-RELIANCE FRESH 4,200 Dr\n06/11 NEFT-ABC TRADERS 55,000 Cr'),
      { key: 'cats', label: 'Your category list', type: 'textarea', required: true, placeholder: 'Sales, Purchases, Rent, Salary, Electricity, Bank charges, Owner drawings, Other' },
    ],
    body: `You help a bookkeeper sort bank statement lines.

THE BANK LINES:
{{need}}
Categories to use: {{cats}}

Task: suggest a category for each line.
Rules:
- Use only my categories. If a line is unclear, write "CHECK" and say what to ask.
- Never guess that money is income or a loan: mark those "CHECK".
- Keep the date, narration and amount exactly as given.
- These are suggestions: a person approves each one.
Output only a table: Date | Narration | Amount | Suggested category | Sure? (Yes / CHECK). No explanation.`,
    tip: PRIVATE,
  },
  {
    key: 'accounts-due-reminder', name: 'Due-date reminder', category: 'accounts',
    purpose: 'Remind a client of an upcoming tax or filing date you have confirmed',
    useIn: MESSAGE_OUT, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What is due (as confirmed by the CA)', placeholder: 'Advance tax, third instalment' },
      { key: 'date', label: 'Due date (as confirmed by the CA)', type: 'text', required: true, placeholder: '15 December 2026' },
      { key: 'todo', label: 'What the client must do or send', type: 'textarea', placeholder: 'Send sales figures up to November; keep funds ready' },
      WHO,
    ],
    body: `You write reminders for an accounts service.

WHAT IS DUE: {{need}}
Due date: {{date}}
What the client must do: {{todo}}
Who it is for: {{who}}

Task: write the reminder.
Rules:
- Under 70 words. What is due, the date exactly as I gave it, and what they need to do, as short points.
- ${NO_LAW}
- Calm and helpful. No scare words.
- ${DRAFT_RULE}
Output only the message. No explanation.`,
  },
  {
    key: 'accounts-notice-plain', name: 'Notice in plain words', category: 'accounts',
    purpose: 'Summarise an official notice for the client and for the CA’s review',
    useIn: 'Internal note for the partner CA, then the client', usesClientCard: false,
    fields: [PASTE('Paste the notice text (remove ID numbers first)')],
    body: `You summarise official notices for a small business owner. You are not giving legal or tax advice.

THE NOTICE:
{{need}}

Task: summarise it.
Rules:
- ${CA_DRAFT}
- Who sent it, what it is about, what it asks for, and any date printed on it, quoted exactly.
- A list of the documents it seems to need.
- Questions for the CA, at most 5.
- Do not say whether the notice is right or wrong, and do not draft a reply. ${NO_LAW}
Output only the summary under those four headings. No explanation.`,
    tip: PRIVATE,
  },
  {
    key: 'accounts-company-checklist', name: 'Yearly company filing checklist', category: 'accounts',
    purpose: 'A working checklist of what to collect for a company’s or LLP’s yearly filings',
    useIn: 'A task list, after the CA/CS confirms it', usesClientCard: false,
    fields: [
      { ...NEED, label: 'The filings the CA/CS has listed for this client', placeholder: 'Annual return and financial statements for a private limited company' },
      { key: 'year', label: 'For which year', type: 'text', required: true, placeholder: 'Year ended 31 March 2026' },
    ],
    body: `You organise yearly company filing work for an accounts service.

THE FILINGS (as listed by the CA/CS): {{need}}
Year: {{year}}

Task: write a working checklist.
Rules:
- ${CA_DRAFT}
- For each filing I listed: the papers to collect from the client, who usually signs, and what to keep as proof after filing.
- Only the filings I listed. Do not add others; put any you think are missing under "Ask the CA/CS".
- ${NO_LAW}
Output only the checklist as tick-box lines. No explanation.`,
  },
]

// ── Team & Operations ───────────────────────────────────────────────────────
const OPS: PromptTemplate[] = [
  {
    key: 'ops-steps-guide', name: 'Steps guide from a voice note', category: 'ops',
    purpose: 'Turn a spoken explanation of a job into a clear step-by-step guide',
    useIn: 'Team guide or a pinned chat message', usesClientCard: false,
    fields: [
      PASTE('Paste the voice note text or rough notes', 'First you open the offer, then check the price list...'),
      { key: 'reader', label: 'Who will follow it', type: 'text', placeholder: 'A new flyer designer' },
    ],
    body: `You write simple work guides.

THE ROUGH NOTES:
{{need}}
Who will follow it: {{reader}}

Task: write the guide.
Rules:
- A title, what you need before starting, then numbered steps with one action each.
- A "Check before you finish" list of 3 to 5 points, and common mistakes if the notes mention any.
- Simple words. Keep the app and button names exactly as said.
- Do not add steps that are not in the notes; list gaps under "To confirm".
Output only the guide. No explanation.`,
  },
  {
    key: 'ops-meeting-tasks', name: 'Meeting notes to tasks', category: 'ops',
    purpose: 'Turn meeting notes into decisions and tasks with owners',
    useIn: 'Tasks in the Cirqle app', usesClientCard: false,
    fields: [
      PASTE('Paste the meeting notes'),
      { key: 'people', label: 'Who was there', type: 'text', placeholder: 'Names' },
    ],
    body: `You turn meeting notes into clear action.

THE NOTES:
{{need}}
People: {{people}}

Task: write the outcome.
Rules:
- Decisions made, as short lines.
- Tasks as: what, who, by when. If the notes do not say who or when, write "NOT SET".
- Open questions nobody answered.
- Only what the notes say. Do not invent owners or dates.
Output only the three lists: Decisions, Tasks, Open questions. No explanation.`,
  },
  {
    key: 'ops-job-post', name: 'Job post', category: 'ops',
    purpose: 'A clear, honest job post for a role we are hiring',
    useIn: 'Instagram, WhatsApp, job sites', usesClientCard: false,
    fields: [
      { ...NEED, label: 'The role and what the person will do', placeholder: 'Flyer designer, full time, supermarket offer flyers in Figma' },
      { key: 'terms', label: 'Place, hours and pay (if you want to show it)', type: 'textarea', placeholder: 'Office, 9.30 to 6, Monday to Saturday' },
      { key: 'apply', label: 'How to apply', type: 'text', placeholder: 'Send portfolio on WhatsApp' },
    ],
    body: `You write job posts for a creative and digital agency.

THE ROLE: {{need}}
Place, hours and pay: {{terms}}
How to apply: {{apply}}

Task: write the job post.
Rules:
- Title, 2 lines on the work, "You will" (4 to 5 points), "You should have" (3 to 4 points), terms, how to apply.
- Honest and specific. No "rockstar" or "ninja". Under 150 words.
- Nothing about age, gender, religion, marital status or home town.
- Only the terms I gave.
Output only the job post. No explanation.`,
  },
  {
    key: 'ops-interview-questions', name: 'Interview questions', category: 'ops',
    purpose: 'Questions and a small test for a role, with what a good answer looks like',
    useIn: 'The interview', usesClientCard: false,
    fields: [
      { ...NEED, label: 'The role and the level', placeholder: 'Social media executive, 1 to 2 years’ experience' },
      { key: 'focus', label: 'What matters most', type: 'text', placeholder: 'Reliability, Malayalam writing, speed' },
    ],
    body: `You prepare interviews for a creative and digital agency.

THE ROLE: {{need}}
What matters most: {{focus}}

Task: write the interview plan.
Rules:
- 8 questions: 3 about past work, 3 about how they handle real situations, 2 about how they work with others.
- Under each: what a good answer shows, in one line.
- One practical test that takes under 30 minutes.
- Nothing about age, family, religion, marriage plans or health.
Output only the questions with their notes, then the test. No explanation.`,
  },
  {
    key: 'ops-feature-guide', name: 'Feature guide for staff', category: 'ops',
    purpose: 'A short how-to for one feature of the Cirqle app or another tool',
    useIn: 'Team guide', usesClientCard: false,
    fields: [
      { ...NEED, label: 'The feature and how it works', placeholder: 'Requests: where client work arrives; open it, assign, set status' },
      { key: 'reader', label: 'Who it is for', type: 'text', placeholder: 'Designers' },
    ],
    body: `You write short how-to guides for a small team.

THE FEATURE: {{need}}
Who it is for: {{reader}}

Task: write the guide.
Rules:
- What it is for, in one line. When to use it. Then the steps, numbered, one action each.
- "If something goes wrong": 2 to 3 lines.
- Under 150 words. Button and page names exactly as I wrote them.
- Do not describe screens or buttons I did not mention.
Output only the guide. No explanation.`,
  },
  {
    key: 'ops-weekly-summary', name: 'Weekly owner summary', category: 'ops',
    purpose: 'One short page on the week: done, late, money, and what needs a decision',
    useIn: 'Monday review', usesClientCard: false,
    fields: [PASTE('Paste the week’s notes or numbers', 'Tasks done 42, late 5; invoices sent 6, paid 3; new leads 4; problems: ...')],
    body: `You write a weekly summary for the owner of a small agency.

THE WEEK:
{{need}}

Task: write the summary.
Rules:
- Four parts: Done, Late or stuck, Money, Needs your decision.
- Each point one line, with its number. The most important first.
- Only what I gave. Do not guess causes or add advice I did not ask for.
- Under 140 words.
Output only the summary. No explanation.`,
  },
]

export const BUSINESS_TEMPLATES: PromptTemplate[] = [...BRAND, ...WEBSITE, ...SALES, ...ACCOUNTS, ...OPS]
