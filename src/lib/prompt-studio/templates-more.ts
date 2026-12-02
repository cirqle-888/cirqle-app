/**
 * Prompt Studio — more templates for the groups that already exist (Offer
 * Flyer, Social Media, Ad Video, Film & Series, Product, Agency Services,
 * Fix & Reuse). Same house rules as templates.ts; gathered into TEMPLATES
 * there. Keys are stable ids: never rename one.
 */
import type { PromptField, PromptTemplate } from './types'
import { AVOID_LINE, NEED, SOCIAL_SAFE } from './template-parts'

const PASTE = (label: string, placeholder = 'Paste it here'): PromptField => ({ ...NEED, label, placeholder, help: undefined })
const CHAT_AI = 'Claude, ChatGPT or Gemini'
const IMAGE_AI = 'ChatGPT images or Gemini'

// ── Offer Flyer ─────────────────────────────────────────────────────────────
const FLYER_MORE: PromptTemplate[] = [
  {
    key: 'flyer-festival-pack', name: 'Festival theme pack', category: 'flyer',
    purpose: 'Title artwork, background and cut-out elements for one festival, in one go',
    useIn: `${CHAT_AI}, then ${IMAGE_AI}`, usesClientCard: true,
    fields: [
      { ...NEED, label: 'Festival and offer', placeholder: 'Onam, "Onam Mega Sale", fresh vegetables and groceries' },
      { key: 'space', label: 'Flyer size', type: 'select', options: ['A4 tall', 'Square', 'Story 9:16', 'Wide banner'] },
    ],
    body: `You are a retail flyer art director. Use the CLIENT CARD above.

FESTIVAL AND OFFER: {{need}}
Flyer size: {{space}}

Task: write three image prompts that belong to one design, so the flyer looks like one piece.
Rules:
- PROMPT 1, title artwork: the offer words as bold lettering in the festival's style.
- PROMPT 2, background: an empty scene with clear space for products and prices, no text.
- PROMPT 3, elements: 6 to 8 festival cut-outs on a transparent background, no text.
- Same colours, light and mood in all three. Client Card colours first.
- No religious figures, no people's faces, no brand names. No invented prices.
- Each prompt under 70 words.
Output only the three prompts, labelled PROMPT 1, PROMPT 2 and PROMPT 3. No explanation.`,
    tip: 'Run prompt 2 first, then give its picture to prompts 1 and 3 so the colours match.',
  },
  {
    key: 'flyer-other-sizes', name: 'Other sizes from one flyer', category: 'flyer',
    purpose: 'Turn a finished flyer into story, status and square sizes without changing it',
    useIn: `${IMAGE_AI}, with the finished flyer attached`, usesClientCard: false, direct: true,
    fields: [
      { key: 'sizes', label: 'Sizes you need', type: 'multi', required: true, options: ['Story 9:16', 'WhatsApp status 9:16', 'Square 1:1', 'Portrait 4:5', 'Wide 16:9'] },
      { key: 'keep', label: 'Must stay readable', type: 'text', placeholder: 'offer dates, phone number, logo' },
    ],
    body: `Remake the attached flyer in these sizes: {{sizes}}.
Keep exactly the same design: same products, same prices, same words letter for letter, same colours and logo.
Only move and resize the parts so each size is filled well, with nothing cut off and no empty bands.
Must stay readable: {{keep}}
Do not add, remove or change any product, price, date or word. Do not redraw the logo.
Output only the finished images, one per size. No explanation.`,
    tip: 'Check every price against the original before sending: image tools sometimes change a digit.',
  },
  {
    key: 'flyer-badge-set', name: 'Offer badges and price tags', category: 'flyer',
    purpose: 'A matching set of offer badges and price tags for one flyer',
    useIn: IMAGE_AI, usesClientCard: true,
    fields: [
      { ...NEED, label: 'Words on the badges', placeholder: 'Save 20%, Buy 1 Get 1, Today only, New' },
      { key: 'shape', label: 'Shape', type: 'select', options: ['Burst star', 'Round sticker', 'Ribbon', 'Price tag with string', 'Rounded box'] },
    ],
    body: `You write prompts for AI image tools. Use the CLIENT CARD above.

WORDS ON THE BADGES: {{need}}
Shape: {{shape}}

Task: write one prompt for a sheet of matching offer badges.
Rules:
- One badge per phrase, all the same style, spaced apart on a transparent background.
- Words exactly as given, large and easy to read. Client Card colours.
- Flat or soft 3D, clean edges, no shadows on the background.
- Maximum 80 words.
Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'flyer-check', name: 'Check before sending', category: 'flyer',
    purpose: 'Compare a finished flyer with the client’s price list and find mistakes',
    useIn: `${CHAT_AI}, with the flyer attached`, usesClientCard: false,
    fields: [
      PASTE('Paste the client’s price list', 'Tomato 1kg 29\nOnion 1kg 35\nOffer 5 to 8 Dec'),
      { key: 'dates', label: 'Offer dates', type: 'text', placeholder: '5 to 8 December' },
    ],
    body: `You are a careful proofreader for supermarket flyers. The finished flyer is attached.

PRICE LIST FROM THE CLIENT:
{{need}}
Offer dates: {{dates}}

Task: compare the flyer with the list, item by item.
Rules:
- Check every product name, weight or size, price and the offer dates.
- Check spelling in every language on the flyer.
- List anything on the flyer that is not in the list, and anything in the list that is missing.
- If you cannot read something clearly, say so. Do not guess.
Output only a table: Item | On the list | On the flyer | Problem. Then one line: "OK to send" or "Fix first". No explanation.`,
  },
  {
    key: 'flyer-offer-wording', name: 'Offer wording', category: 'flyer',
    purpose: 'Short offer titles and lines in Malayalam, Arabic or English',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [
      { ...NEED, label: 'The offer', placeholder: 'Weekend sale on vegetables and fish, Friday to Sunday' },
      { key: 'lang', label: 'Write in', type: 'select', options: ['Malayalam', 'Arabic', 'English', 'Malayalam and English', 'Arabic and English'] },
    ],
    body: `You write offer lines for retail flyers. Use the CLIENT CARD above.

THE OFFER: {{need}}
Write in: {{lang}}

Task: write the words for the flyer.
Rules:
- 5 title options, each 2 to 4 words, easy to read from far away.
- 3 small ribbon lines under the title, each under 8 words.
- Everyday spoken words, the way local shoppers talk. No stiff translation.
- No prices or dates that I did not give.
Output only the titles, then the ribbon lines. No explanation.`,
  },
]

// ── Social Media ────────────────────────────────────────────────────────────
const SOCIAL_MORE: PromptTemplate[] = [
  {
    key: 'social-carousel', name: 'Carousel script', category: 'social',
    purpose: 'Slide-by-slide words and picture notes for a swipe post',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [
      { ...NEED, label: 'What the carousel is about', placeholder: '5 reasons to buy fish from us' },
      { key: 'slides', label: 'Number of slides', type: 'number', placeholder: '6' },
    ],
    body: `You are a social media writer. Use the CLIENT CARD above.

TOPIC: {{need}}
Slides: {{slides}}

Task: write the carousel.
Rules:
- Slide 1 is a hook under 8 words. The last slide tells people what to do next.
- One idea per slide, under 15 words, plus one line saying what picture to show.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only the slides as "Slide N: words / Picture: note", then a caption. No explanation.`,
  },
  {
    key: 'social-story-sequence', name: 'Story sequence', category: 'social',
    purpose: 'A short run of stories with stickers and a clear ask',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [
      { ...NEED, label: 'What the stories are about', placeholder: 'New stock arrived today' },
      { key: 'count', label: 'Number of stories', type: 'select', options: ['3', '4', '5'] },
    ],
    body: `You plan Instagram and WhatsApp stories. Use the CLIENT CARD above.

TOPIC: {{need}}
Stories: {{count}}

Task: plan the stories in order.
Rules:
- For each story: what to show, the words on screen (under 10 words), and one sticker (poll, question, countdown or link).
- The first story stops the thumb; the last one asks for one action.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only the numbered stories. No explanation.`,
  },
  {
    key: 'social-repurpose', name: 'One post into five', category: 'social',
    purpose: 'Reuse one good post as a reel, story, carousel, status and Google post',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [PASTE('Paste the post that worked', 'The caption or a short description of the post')],
    body: `You are a social media planner. Use the CLIENT CARD above.

THE POST THAT WORKED:
{{need}}

Task: turn it into five new pieces: a reel idea, a 3-story run, a carousel outline, a WhatsApp status line and a Google Business Profile post.
Rules:
- Keep the same message; change the angle each time so nothing feels repeated.
- Each piece in under 60 words.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only the five pieces under their names. No explanation.`,
  },
  {
    key: 'social-reply-set', name: 'Replies to comments and messages', category: 'social',
    purpose: 'Ready replies to the questions customers ask most',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [
      PASTE('Paste the comments or questions', 'Price? / Do you deliver? / Is it open on Sunday?'),
      { key: 'facts', label: 'Facts to answer with', type: 'textarea', placeholder: 'Delivery within 5 km, open 9 to 9, closed Friday noon' },
    ],
    body: `You reply to customers for a local business. Use the CLIENT CARD above.

COMMENTS OR QUESTIONS:
{{need}}
Facts I can use: {{facts}}

Task: write one reply for each.
Rules:
- Under 25 words each, friendly, in the language the customer used.
- Answer from the facts and the Client Card only. If the answer is not there, write [ask client].
- For a complaint: say sorry once, ask them to message privately, never argue.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only "Question → Reply" lines. No explanation.`,
  },
  {
    key: 'social-google-post', name: 'Google Business Profile post', category: 'social',
    purpose: 'A short update for the client’s Google listing',
    useIn: 'Google Business Profile', usesClientCard: true,
    fields: [
      { ...NEED, label: 'What to announce', placeholder: 'New branch timings' },
      { key: 'kind', label: 'Post type', type: 'select', options: ['Update', 'Offer', 'Event'] },
    ],
    body: `You write Google Business Profile posts. Use the CLIENT CARD above.

ANNOUNCEMENT: {{need}}
Post type: {{kind}}

Task: write the post.
Rules:
- 60 to 100 words, plain and useful, the area name once so local searches find it.
- No hashtags, no emoji rows. End with one clear action.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only the post text, then one line "Button: <Call / Learn more / Order / Book>". No explanation.`,
  },
  {
    key: 'social-bio-refresh', name: 'Profile and bio refresh', category: 'social',
    purpose: 'A clearer name line, bio and highlights for the client’s page',
    useIn: 'Instagram and Facebook profile', usesClientCard: true,
    fields: [{ ...NEED, label: 'The bio now, and what is wrong with it', placeholder: 'Paste the current bio. It does not say where we are.' }],
    body: `You improve social media profiles for local businesses. Use the CLIENT CARD above.

THE PROFILE NOW: {{need}}

Task: rewrite the profile.
Rules:
- Name line with what they do and where, under 30 characters.
- 3 bio options, each under 150 characters: what, where, why choose them, one action.
- 5 highlight names, one word each.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only the name line, the three bios and the highlight names. No explanation.`,
  },
  {
    key: 'social-month-report', name: 'Month report in simple words', category: 'social',
    purpose: 'Turn the month’s numbers into a short note the client understands',
    useIn: 'WhatsApp or email to the client', usesClientCard: true,
    fields: [
      PASTE('Paste the month’s numbers', 'Posts 14, reach 18,200, new followers 96, messages 41, best post: Friday fish offer'),
      { key: 'next', label: 'Plan for next month', type: 'textarea', placeholder: 'More reels, Christmas offers' },
    ],
    body: `You explain social media results to a local business owner who is not technical. Use the CLIENT CARD above.

THE NUMBERS:
{{need}}
Plan for next month: {{next}}

Task: write the month report as a message.
Rules:
- Under 120 words. No jargon: say "people who saw it", not "reach".
- What we did, what worked best, one thing that did not, what we do next.
- Use only the numbers I gave. Do not round up or guess.
- ${SOCIAL_SAFE.split('\n').join('\n- ')}
Output only the message. No explanation.`,
  },
]

// ── Ad Video ────────────────────────────────────────────────────────────────
const AD_MORE: PromptTemplate[] = [
  {
    key: 'ad-copy-set', name: 'Ad copy set', category: 'ad',
    purpose: 'Main text, headline and description variations for a Meta ad',
    useIn: 'Meta Ads Manager', usesClientCard: true,
    fields: [
      { ...NEED, label: 'The offer or message', placeholder: 'Free delivery on orders above 500 this week' },
      { key: 'goal', label: 'Goal', type: 'select', options: ['Messages on WhatsApp', 'Calls', 'Store visits', 'Website orders', 'Leads'] },
    ],
    body: `You write Meta ad copy for local businesses. Use the CLIENT CARD above.

THE OFFER: {{need}}
Goal: {{goal}}

Task: write the ad copy.
Rules:
- 3 main texts (under 40 words, the benefit first), 5 headlines (under 6 words), 3 descriptions (under 12 words).
- Each main text takes a different angle: price, convenience, trust.
- No "best", "No.1" or promises that cannot be proved. No invented prices.
- Client Card language.
Output only the three lists. No explanation.`,
  },
  {
    key: 'ad-hooks', name: 'First 3 seconds', category: 'ad',
    purpose: 'Opening lines and opening shots that stop people scrolling',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [{ ...NEED, label: 'What the ad is about', placeholder: 'Weekend fish offer' }],
    body: `You are a short-video ad director. Use the CLIENT CARD above.

THE AD: {{need}}

Task: write 8 openings for the first 3 seconds.
Rules:
- Each one: the spoken or on-screen line (under 8 words) and the opening shot in one line.
- Mix the types: a question, a surprising fact, a problem, a price, a close-up, a sound.
- Nothing misleading. No invented prices.
Output only the numbered openings. No explanation.`,
  },
  {
    key: 'ad-audience-brief', name: 'Audience brief', category: 'ad',
    purpose: 'Who to show the ad to, in the words Ads Manager uses',
    useIn: 'Meta Ads Manager', usesClientCard: true,
    fields: [
      { ...NEED, label: 'What is being sold, and to whom', placeholder: 'Bridal wear, families planning a wedding within 6 months' },
      { key: 'area', label: 'Area', type: 'text', placeholder: 'Within 15 km of the shop' },
    ],
    body: `You plan Meta ad audiences for local businesses. Use the CLIENT CARD above.

WHAT AND WHO: {{need}}
Area: {{area}}

Task: suggest 3 audiences to test.
Rules:
- For each: a name, location and radius, age range, 4 to 6 interests or behaviours, and why it may work.
- One broad audience, one interest audience, one that reaches people who already know the business.
- These are suggestions to test. Say so in one line.
Output only the three audiences. No explanation.`,
  },
  {
    key: 'ad-ab-test', name: 'A/B test plan', category: 'ad',
    purpose: 'A simple plan to test one thing in an ad at a time',
    useIn: CHAT_AI, usesClientCard: false,
    fields: [
      { ...NEED, label: 'The ad now, and what you want to improve', placeholder: 'Video ad for a salon; many views, few messages' },
      { key: 'budget', label: 'Daily budget', type: 'text', placeholder: '500 a day' },
    ],
    body: `You are a careful ads tester.

THE AD AND THE PROBLEM: {{need}}
Daily budget: {{budget}}

Task: write a test plan.
Rules:
- Test one thing only (opening, offer, audience or button). Say which and why.
- Version A and version B in one line each.
- How many days to run, what number decides the winner, and what to do after.
- Plain words. Do not promise a result.
Output only the plan as five short lines. No explanation.`,
  },
  {
    key: 'ad-competitor-breakdown', name: 'Competitor ad breakdown', category: 'ad',
    purpose: 'What a competitor’s ad does well, and what to try differently',
    useIn: CHAT_AI, usesClientCard: true,
    fields: [PASTE('Paste the competitor’s ad text, or describe the ad', 'From the Ad Library: the text, what the video shows, how long it has run')],
    body: `You study competitor ads for a local business. Use the CLIENT CARD above.

THE COMPETITOR'S AD:
{{need}}

Task: break it down.
Rules:
- Hook, offer, proof, action: one line each on what they did.
- 3 things worth learning and 3 ideas for our client that are clearly different.
- Do not copy their words, design or music. Do not make claims about the competitor.
Output only the breakdown and the ideas. No explanation.`,
  },
  {
    key: 'ad-results-note', name: 'Ad results for the client', category: 'ad',
    purpose: 'Explain the week’s ad numbers to the client in simple words',
    useIn: 'WhatsApp or email to the client', usesClientCard: true,
    fields: [PASTE('Paste the numbers', 'Spent 3,500, seen by 21,000 people, 64 messages, 9 orders')],
    body: `You explain ad results to a local business owner who is not technical. Use the CLIENT CARD above.

THE NUMBERS:
{{need}}

Task: write a short results note.
Rules:
- Under 90 words. Money spent, how many people saw it, how many acted, cost for each action.
- Say plainly what was good and what was weak, and one thing we change next.
- Use only the numbers I gave. Do the sums carefully. Do not guess sales.
Output only the note. No explanation.`,
  },
]

// ── Film & Series ───────────────────────────────────────────────────────────
const FILM_MORE: PromptTemplate[] = [
  {
    key: 'film-call-sheet', name: 'Shoot-day call sheet', category: 'film',
    purpose: 'Who comes when, where, and what to bring on the shoot day',
    useIn: 'WhatsApp group or a printed sheet', usesClientCard: false,
    fields: [
      { ...NEED, label: 'The shoot', placeholder: 'Saturday, textile shop ad, 6 shots, owner and two models, shop opens at 10' },
      { key: 'crew', label: 'People and their jobs', type: 'textarea', placeholder: 'Anas camera, Riya makeup, Shop owner on screen' },
    ],
    body: `You are a production coordinator.

THE SHOOT: {{need}}
People: {{crew}}

Task: write the call sheet.
Rules:
- Date, place, and a time for each person to arrive.
- The shots in the order that saves the most time, with a time for each.
- What each person brings. Food and break times.
- Use only what I gave. Write "TO CONFIRM" for anything missing.
Output only the call sheet. No explanation.`,
  },
  {
    key: 'film-schedule-budget', name: 'Shoot schedule and cost list', category: 'film',
    purpose: 'Days needed and every cost to think about, before quoting',
    useIn: CHAT_AI, usesClientCard: false,
    fields: [{ ...NEED, label: 'The video and what it needs', placeholder: '60-second brand film, two locations, one actor, drone shot' }],
    body: `You plan small video shoots.

THE VIDEO: {{need}}

Task: write the schedule and the cost list.
Rules:
- Steps before, during and after the shoot, with the number of days for each.
- A list of every cost to think about (people, travel, place, equipment, music, editing), with the amount left blank for me to fill.
- Flag anything that needs permission (drone, location, music).
- Do not invent prices.
Output only the schedule, then the cost list. No explanation.`,
  },
]

// ── Product ─────────────────────────────────────────────────────────────────
const PRODUCT_MORE: PromptTemplate[] = [
  {
    key: 'product-listing-text', name: 'Product listing text', category: 'product',
    purpose: 'Title, short description and details for a shop page or WhatsApp catalogue',
    useIn: 'Website shop page, WhatsApp catalogue, Instagram shop', usesClientCard: true,
    fields: [
      { ...NEED, label: 'The product and its details', placeholder: 'Wooden photo frame, 8x10 inch, engraved name, ships in 3 days' },
      { key: 'place', label: 'Where it will be listed', type: 'select', options: ['Website shop page', 'WhatsApp catalogue', 'Instagram shop'] },
    ],
    body: `You write product listings. Use the CLIENT CARD above.

THE PRODUCT: {{need}}
Listed on: {{place}}

Task: write the listing.
Rules:
- A title under 60 characters, a description of 2 to 3 short lines, then 4 to 6 detail points.
- Only the details I gave. No invented sizes, materials, prices or delivery promises.
- Plain words a shopper would search for.
Output only the title, the description and the detail points. No explanation.`,
  },
  {
    key: 'product-turntable', name: 'Turntable clip', category: 'product',
    purpose: 'A slow full turn of the product for a shop page or reel',
    useIn: 'Veo, Kling or another video tool, with the product photo attached', usesClientCard: true,
    fields: [
      { ...NEED, label: 'The product', placeholder: 'Glass perfume bottle with gold cap' },
      { key: 'surface', label: 'Surface and background', type: 'text', placeholder: 'white marble, soft grey background' },
    ],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

THE PRODUCT: {{need}}
Surface and background: {{surface}}

Task: write one prompt for a turntable clip.
Rules:
- The product turns one full slow circle; the camera does not move.
- Same product as the attached photo: shape, colours, label words unchanged.
- Soft studio light, a gentle shadow, 6 seconds, no text in the video.
- Maximum 70 words.
Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'product-variants', name: 'Colour and size set', category: 'product',
    purpose: 'The same product shot in each colour or size, matching exactly',
    useIn: `${IMAGE_AI}, with the product photo attached`, usesClientCard: false, direct: true,
    fields: [
      { key: 'variants', label: 'Colours or sizes to make', type: 'text', required: true, placeholder: 'red, navy blue, olive green' },
      { key: 'look', label: 'Background', type: 'select', options: ['Transparent', 'Pure white', 'Same as the attached photo'] },
    ],
    body: `Make one image for each of these versions of the attached product: {{variants}}.
Keep the product exactly the same in every image: shape, size on the canvas, angle, light, shadow, material and every word and logo letter for letter.
Change only the colour or size named.
Background: {{look}}
Do not add props, text or people.
Output only the finished images, one per version. No explanation.`,
  },
  {
    key: 'product-gift-mockup', name: 'Personalised gift mock-up', category: 'product',
    purpose: 'Show a customer how their name or photo will look on the gift',
    useIn: `${IMAGE_AI}, with the product photo attached`, usesClientCard: true,
    fields: [
      { ...NEED, label: 'The gift and what goes on it', placeholder: 'Wooden frame, the name "Aisha & Rahman", date 12.12.2026' },
      { key: 'scene', label: 'Where to show it', type: 'select', options: ['Plain studio', 'On a shelf at home', 'Gift-wrapped on a table', 'In someone’s hands'] },
    ],
    body: `You write prompts for AI image tools. Use the CLIENT CARD above.

THE GIFT: {{need}}
Scene: {{scene}}

Task: write one prompt for a realistic mock-up.
Rules:
- The same product as the attached photo; only the personal words or picture are added.
- Words spelled exactly as given, placed where they would really be printed or engraved.
- Warm natural light, close enough to read the words.
- Maximum 80 words.
Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Tell the customer it is a preview: the real print can look slightly different.',
  },
]

// ── Agency Services ─────────────────────────────────────────────────────────
const AGENCY_MORE: PromptTemplate[] = [
  {
    key: 'agency-onboarding-questions', name: 'Client onboarding questions', category: 'agency',
    purpose: 'The questions to ask a new client, so the Client Card can be filled',
    useIn: 'WhatsApp or a call with the client', usesClientCard: false,
    fields: [
      { ...NEED, label: 'The business and the service they bought', placeholder: 'A new bakery; monthly social media and offer flyers' },
      { key: 'known', label: 'What you already know', type: 'textarea', placeholder: 'Location, logo, opening date' },
    ],
    body: `You onboard new clients for a creative agency.

THE CLIENT AND THE SERVICE: {{need}}
Already known: {{known}}

Task: write the questions to ask.
Rules:
- 10 to 12 short questions a busy owner can answer by voice note.
- Cover: customers, best sellers, offers, colours and style they like, competitors, what to never show, who approves work, how fast they reply.
- Skip anything already known. Plain words, no marketing terms.
Output only the numbered questions. No explanation.`,
    tip: 'Paste the answers into "Client message to Client Card" to fill the card.',
  },
  {
    key: 'agency-case-study', name: 'Case study from a finished job', category: 'agency',
    purpose: 'A short story of a finished job for the portfolio or a proposal',
    useIn: 'Website portfolio, proposal, LinkedIn', usesClientCard: true,
    fields: [
      { ...NEED, label: 'What the job was and what happened', placeholder: 'Monthly reels for a supermarket for 3 months; messages went from 20 to 60 a week' },
      { key: 'length', label: 'Length', type: 'select', options: ['Short (80 words)', 'Medium (150 words)'] },
    ],
    body: `You write case studies for a creative agency. Use the CLIENT CARD above.

THE JOB: {{need}}
Length: {{length}}

Task: write the case study.
Rules:
- Three parts: the problem, what we did, what changed.
- Only the numbers I gave. No invented results or quotes.
- Plain words. End with one line a new client would care about.
Output only the case study with a title. No explanation.`,
    tip: 'Ask the client before publishing their name or numbers.',
  },
]

// ── Fix & Reuse ─────────────────────────────────────────────────────────────
const FIX_MORE: PromptTemplate[] = [
  {
    key: 'fix-translate-tone', name: 'Translate, keep the tone', category: 'fix',
    purpose: 'Translate a caption, script or message so it sounds natural, not word for word',
    useIn: CHAT_AI, usesClientCard: false,
    fields: [
      PASTE('Paste the text'),
      { key: 'to', label: 'Translate to', type: 'select', options: ['Malayalam', 'English', 'Arabic', 'Hindi', 'Tamil'] },
    ],
    body: `You are a translator for advertising.

TEXT:
{{need}}
Translate to: {{to}}

Task: translate it.
Rules:
- Natural spoken language, the way people in that place talk. Not word for word.
- Keep names, prices, dates and phone numbers exactly.
- Keep the same length and feeling. Keep line breaks.
Output only the translation. No explanation.`,
  },
  {
    key: 'fix-humanize', name: 'Make it sound human', category: 'fix',
    purpose: 'Rewrite stiff or AI-sounding text so it reads like a person wrote it',
    useIn: CHAT_AI, usesClientCard: false,
    fields: [
      PASTE('Paste the text'),
      { key: 'voice', label: 'Who is speaking', type: 'text', placeholder: 'a shop owner talking to regular customers' },
    ],
    body: `You are an editor who makes text sound like a real person.

TEXT:
{{need}}
Who is speaking: {{voice}}

Task: rewrite it.
Rules:
- Short everyday words. Mixed sentence lengths. No grand openings or summing-up lines.
- Remove empty praise, lists of three and repeated ideas.
- Keep every fact, name, price and date. Same language as the text. Do not make it longer.
Output only the rewritten text. No explanation.`,
  },
  {
    key: 'fix-compare-pick', name: 'Compare two results', category: 'fix',
    purpose: 'Choose the better of two AI results and say what to fix in it',
    useIn: CHAT_AI, usesClientCard: false,
    fields: [
      { ...NEED, label: 'What you asked for', placeholder: 'A festive Onam title, gold and green' },
      { key: 'results', label: 'Paste both results, or attach both pictures', type: 'textarea', placeholder: 'A: ...\nB: ...' },
    ],
    body: `You are a strict creative reviewer. Two results are given, A and B (pasted below or attached).

WHAT WAS ASKED FOR: {{need}}
The results: {{results}}

Task: pick the better one.
Rules:
- Judge against what was asked: is it correct, clear, on brand, free of mistakes?
- Name the winner in the first line.
- Then 2 reasons, and up to 3 small fixes for the winner.
- If neither is usable, say "Neither" and why.
Output only the verdict, the reasons and the fixes. No explanation.`,
  },
]

export const MORE_TEMPLATES: PromptTemplate[] = [
  ...FLYER_MORE, ...SOCIAL_MORE, ...AD_MORE, ...FILM_MORE, ...PRODUCT_MORE, ...AGENCY_MORE, ...FIX_MORE,
]
