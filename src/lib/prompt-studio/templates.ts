/**
 * Prompt Studio — the built-in template library.
 *
 * Each template is a "prompt that writes a prompt". The user writes what they
 * want in plain words; the template adds the client card and tight rules; any
 * AI turns that into a short, ready-to-use prompt for the video, image, voice
 * or music tool.
 *
 * House rules every template follows (they are what keep outputs short and
 * tokens low):
 *   - One job per template, one answer per run.
 *   - A hard word limit on the produced prompt.
 *   - "Output only … No explanation." so the AI never chats back.
 *   - Optional fields sit on their own line, so an empty one costs nothing.
 *
 * Keys are stable ids: saved library rows point at them, so never rename one.
 * Add new templates at the end of their category.
 */
import type { PromptCategory, PromptField, PromptTemplate } from './types'
import { CREATIVE_FORMATS, CREATIVE_TEXT_MODES } from './creative'

export const CATEGORIES: PromptCategory[] = [
  { id: 'flyer',   name: 'Offer Flyer',         description: '3D offer text and clean product photos for flyers' },
  { id: 'social',  name: 'Social Media',        description: 'Ready-to-post designs, today’s trends, monthly calendars, post ideas and briefs' },
  { id: 'ad',      name: 'Ad Video',            description: 'Offer and promotion reels, step by step' },
  { id: 'film',    name: 'Film & Series',       description: 'Stories, episodes, characters and scenes' },
  { id: 'product', name: 'Product Videography', description: 'Packshots, hero clips, UGC and food' },
  { id: 'agency',  name: 'Agency Services',     description: 'Real estate, events, festivals, explainers and more' },
  { id: 'business', name: 'Business & Marketing', description: 'Brand names, logos, website text, Meta ad copy, WhatsApp, reviews, proposals and reports' },
  { id: 'fix',     name: 'Fix & Reuse',         description: 'Repair, shorten, convert and review' },
]

// ── Shared fields ────────────────────────────────────────────────────────────
const NEED: PromptField = {
  key: 'need', label: 'What you need (your own words)', type: 'textarea', required: true,
  placeholder: 'Write it like you would tell a friend. English or Malayalam is fine.',
  help: 'Who is in it, where, what happens, the feeling, and what to avoid.',
}
const REFS: PromptField = {
  key: 'refs', label: 'Reference images you will attach', type: 'text',
  placeholder: 'bride, groom, wedding hall',
}
const SHOTS: PromptField = {
  key: 'shots', label: 'Shot list (paste from the shot list template)', type: 'textarea',
  placeholder: 'Paste the table here',
}
const RATIO: PromptField = {
  key: 'ratio', label: 'Size', type: 'select', options: ['9:16 vertical', '16:9 wide', '1:1 square', '4:5 portrait'],
}
const SECONDS: PromptField = {
  key: 'seconds', label: 'Total length (seconds)', type: 'number', placeholder: '45',
}
const VIDEO_TOOL: PromptField = {
  key: 'tool', label: 'Video tool', type: 'select',
  options: ['Veo 3.1 (Flow)', 'Kling', 'Seedance', 'Sora', 'Runway', 'Any'],
}

const AVOID_LINE = 'Then one line starting "Avoid:" with 5 short things to avoid.'

// ── Campaign title kit ──────────────────────────────────────────────────────
// Styles, occasions and treatments from flyer benchmarks around the world.
// The same list is in Offer Studio (src/lib/parity/title-kit.ts) and its
// Figma plugin; keep the names in step when one changes.
const TITLE_STYLE_OPTIONS = [
  'Gulf 3D gold — glossy gold 3D letters, red ribbon, sparkles and light rays',
  'Chirashi burst — huge red and yellow letters, thick outlines, jagged starburst',
  'Discounter block — heavy condensed letters on flat yellow and blue blocks, red arrow',
  'US circular clean — white letters on a colour band, one ribbon tag, lots of space',
  'Price-drop red — white letters on bright red, big down arrow, yellow tag',
  'Arabesque lantern — gold calligraphy-style letters, lanterns, crescent, arabesque pattern',
  'Market chalkboard — hand-lettered chalk on dark green, fruit doodles, wooden frame',
  'Leafy organic — rounded green letters, real leaves and herbs, water drops, cream',
  'Pookalam festive — yellow and orange letters, flower-carpet ring, marigolds, banana leaves',
  'Diya glow — glowing golden letters, oil lamps, rangoli, deep purple and magenta',
  'Winter festive — red and white letters, snowy tops, pine, baubles, bokeh lights',
  'Neon night — pink and cyan neon tube letters on a dark wall',
  'Paper cut — layered paper letters with soft shadows, pastel shapes',
  'Sticker pop — die-cut sticker letters with a thick white border, bright flat colours',
  'Comic pop-art — comic letters, halftone dots, speech-bubble burst, primary colours',
  'Premium minimal — refined serif in deep green or black, thin gold lines, lots of space',
  'Fresh splash — bold letters with water and juice splashes, flying fruit',
  'Big number — a giant number or % as the hero, title smaller beside it',
  'Celebration ribbon — golden ribbon around the title, confetti, balloons, years badge',
  'Crayon school — hand-drawn crayon letters, pencils and notebooks, lined paper',
]
const TITLE_OCCASIONS = [
  'Ramadan', 'Eid', 'UAE National Day', 'Saudi National Day', 'Onam', 'Vishu', 'Diwali', 'Christmas', 'New Year',
  'Back to school', 'Summer', 'Monsoon', 'Weekend', 'Fresh week', 'Mega or clearance sale', 'Anniversary or opening',
]
const TITLE_TREATMENTS = [
  '3D extruded letters with a ribbon for the subline', 'Title inside a badge or seal', 'Stacked block letters with a burst behind',
  'Script and bold word pair', 'Ribbon banner across the title', 'Neon outline letters', 'Die-cut sticker letters',
  'Gold foil embossed letters', 'Arched text', 'Split two-colour letters', 'Title inside a price burst', 'Hand-lettered title',
]
const TITLE_SPACE_OPTIONS = [
  'Cover title, 2:1 landscape', 'Full-width cover band, 8:3 landscape', 'Title strip, 5:1 wide banner', 'Square post or badge, 1:1', 'Story or status, 9:16 vertical',
]

// Product background scene sets — the same list as Offer Studio's
// /backgrounds page and the plugin (offer-studio src/lib/parity/flyer-look.ts).
// Every product on a flyer shares one: the same table, light and backdrop.
const SCENE_SET_OPTIONS = [
  'Fresh market: a light oak wooden table with fine grain, in front of a soft cream wall, out of focus',
  'Gulf gold: white marble with soft grey veins and a thin gold edge, in front of a warm beige to gold gradient',
  'Kerala harvest: a fresh banana leaf laid on dark wood, in front of soft yellow with a light marigold bokeh',
  'Clean modern: a matte pastel counter with a rounded front edge, in front of the same pastel one shade lighter',
  'Cold aisle: a frosted white surface with a few small ice crystals, in front of an icy light blue',
  'Kraft deal: a sheet of brown kraft paper, in front of a plain warm grey',
  'Festive night: dark navy velvet, in front of deep navy with soft golden lights out of focus',
]
const CATEGORY_PROP_OPTIONS = [
  'Vegetables: two mint leaves and a few water drops', 'Fruits: one green leaf and a cut fruit slice', 'Dairy: a small milk splash',
  'Frozen: a few ice cubes', 'Bakery: a little flour dust and two wheat ears', 'Spices and staples: a small wooden scoop of spice powder',
  'Cleaning: a few soap bubbles', 'Drinks: condensation drops and two ice cubes', 'Snacks: a few loose pieces of the snack',
  'Personal care: a small folded white towel and a green leaf',
]
const BACKDROP_SHAPE_OPTIONS = [
  'Soft rounded blob', 'Tall arch (for bottles and cartons)', 'Upright rounded rectangle (for boxes and packs)',
  'Circle (for fruit, tins and jars)', 'Oval (for wide packs)', 'Low pill (for bars and multipacks)',
]
const SCENE_CAMERA_LIGHT = `Camera: front view, about 15 degrees from above, 50 mm lens look.
Light: soft main light from the top left, gentle shadow falling to the bottom right.`

// ── Title shuffle decks ─────────────────────────────────────────────────────
// The five parts of a flyer's title area. Shuffle picks one from each, so every
// week gets a new design. The first options come from the team's own flyers
// (Hyper Happy Mart's വ്യാഴം ചന്ത series); add new ones at the end of a list.
const SHUFFLE_BACKDROPS = [
  'Supermarket blur — a bright supermarket aisle, softly out of focus',
  'Blue sky — clear blue sky with soft white clouds and sun rays',
  'Water splash — a fresh blue water splash with flying drops',
  'Purple glow — a deep purple gradient with soft round bokeh lights',
  'Fresh green — a light green gradient with a few floating leaves',
  'Sunrise warm — a warm orange to yellow morning glow',
  'Monsoon fresh — soft rain drops and wet green leaves on a misty background',
  'Village market — a busy morning vegetable market, softly out of focus',
  'Studio pastel — a smooth pastel gradient with soft round shapes',
  'Festive night — deep navy with golden bokeh lights',
  'Sand and gold — warm sand tones with a soft golden glow',
  'Sun rays burst — bright radiating rays from behind the title',
]
const SHUFFLE_STAGES = [
  'Hanging wooden signboard — a carved wooden board hanging from two ropes, the title on and over it',
  'Market awning — a striped shop awning above the title, a woven basket below it',
  'Splash ring — a ring of water splashing around the title',
  'Marquee ring — a glowing ring of bulb lights with a shopping trolley beside it',
  'Marquee board — a rectangular sign framed with glowing bulbs',
  'Bubble cloud — a soft puffy 3D cloud shape behind the title',
  'Ribbon banner — a wide folded ribbon across the title',
  'Chalkboard — a framed market chalkboard on a small easel',
  'Paper-cut badge — a layered paper-cut seal behind the title',
  'Fruit crate — the front of a wooden crate with vegetables spilling over its top',
  'Starburst — a big bright starburst shape behind the title',
  'Calendar flip — a big tear-off calendar page behind the title',
]
const SHUFFLE_LETTERING = [
  'White 3D — chunky white letters with a deep coloured extrusion',
  'Gold 3D — glossy gold letters with a red outline',
  'Two-tone — first word white, the next word yellow, thick dark outline',
  'Candy gloss — shiny rounded bubble letters with bright highlights',
  'Chrome shine — polished metal letters with soft reflections',
  'Sticker cut — flat bold letters with a thick white sticker border',
  'Outline pop — bold letters with a double outline and a long drop shadow',
  'Leafy fresh — green letters with small leaves and water drops on them',
]
const SHUFFLE_ELEMENTS = [
  'Vegetable piles — tomatoes, carrots, onions and leafy greens at both sides',
  'Fruit mix — bananas, oranges and grapes at both sides',
  'Basket and trolley — a woven basket and a small shopping trolley',
  'Leaves and drops — flying green leaves and water drops',
  'Burst lines — short comic burst lines and sparkles around the title',
  'Confetti — colourful confetti and small stars',
  'Fresh herbs — mint, coriander and curry leaves',
  'Pumpkin and gourds — a cut pumpkin, ash gourd and cucumbers at the sides',
]
const SHUFFLE_MOODS = [
  'Hot pink and sunny yellow', 'Royal purple and gold', 'Ocean blue and white', 'Fresh green and yellow',
  'Sunset orange and red', 'Teal and lime', 'Sale red and yellow', 'Navy and gold', 'Magenta and orange',
]
const TITLE_TEXT_MODES = [
  'The image tool writes it — the words above, exactly, letter by letter',
  'From my attached picture — it is the title typed in the right font: keep every letter shape exactly, only add the 3D depth, colour, shine and outline',
  'Leave it empty — no letters at all: an empty stage with clear space for a title I add later',
]

// ── Offer Flyer ─────────────────────────────────────────────────────────────
// Built from the team's "auto-generate prompts" sheet (theme, light, depth,
// material, text finish, effects, reference attached …), cut down to the
// choices that change the result, each with a picture.
const TRANSPARENT = 'Transparent PNG (no background)'

/**
 * One optional property of a template: a tick box, and behind it the choice,
 * "in your own words" and a reference picture. Unticked, the template's
 * default words for it are used (see `line`).
 */
function option(key: string, label: string, choice: Omit<PromptField, 'key' | 'label' | 'showIf'>, wordsExample: string): PromptField[] {
  const on = `${key}On`
  return [
    { key: on, label, type: 'toggle' },
    { ...choice, key, label: 'Choose', showIf: on },
    { key: `${key}Words`, label: 'Or say it in your words (optional)', type: 'text', placeholder: wordsExample, showIf: on },
    { key: `${key}Ref`, label: 'Reference picture (optional)', type: 'text', attach: true, showIf: on,
      placeholder: 'What to copy from it', help: 'Attach the picture in the AI tool too.' },
  ]
}

/** The body lines for one `option`: the choice (or the default words), then the user's words and reference, when given. */
function line(label: string, key: string, fallback?: string): string {
  const main = fallback === undefined ? `- ${label}: {{${key}}}` : `- ${label}: {{${key}|${fallback}}}`
  // Each extra line names its property, so it still reads right if the choice line is empty.
  return `${main}\n  ${label}, in my words: {{${key}Words}}\n  ${label}, copy from the reference picture I attached: {{${key}Ref}}`
}

const FLYER: PromptTemplate[] = [
  {
    key: 'flyer-text-effect', name: '3D text effect', category: 'flyer',
    purpose: 'The flyer headline (MEGA SALE, Fresh Basket, വ്യാഴം ചന്ത) as 3D lettering that fits its space',
    useIn: 'ChatGPT images, Gemini (Nano Banana), Ideogram, Firefly', usesClientCard: true,
    livePreview: 'text-effect',
    fields: [
      { key: 'text', label: 'Text to make', type: 'text', required: true, placeholder: 'BIG SAVINGS BIG SMILES!',
        help: 'Exactly as it should be spelled. Short headlines work best.' },
      { key: 'lines', label: 'Lines', type: 'choice', preview: 'text-lines',
        options: ['1 line', '2 lines stacked', '3 lines stacked', 'One big word, small words around it'] },
      { key: 'subline', label: 'Small line in a ribbon (optional)', type: 'text', placeholder: 'Offer valid on 29, 30 Oct 2026',
        help: 'Leave empty if the date or tagline goes in separately.' },
      { key: 'space', label: 'Space for the text on the flyer', type: 'choice', preview: 'text-space', attach: true,
        options: ['Wide banner (3:1)', 'Wide (16:9)', 'Square (1:1)', 'Tall (4:5)', 'Small corner badge', 'Fit the coloured box in my layout'],
        help: 'Best fit: paint the text space in your flyer layout white or one solid colour, export it, add it here and attach it in the AI tool, then choose the last card.' },
      { key: 'spaceNote', label: 'About the space (optional)', type: 'text', placeholder: 'The white box at the top centre, about 1400 × 650 px' },
      { key: 'effect', label: 'Effect', type: 'choice', preview: 'text-effect',
        options: [
          'Bubble 3D with thick outline', 'Glossy two-colour on a shape', 'Cartoon sticker (white outline)', 'Red and yellow sale 3D',
          'Gold and red festive 3D', 'Wooden sign board', 'Food texture (cookie, chocolate)', 'Water splash glossy', 'Cloud white 3D',
          '3D gold metallic', 'Chrome silver', 'Glossy candy plastic', 'Neon glow', 'Embossed (raised)', 'Balloon (inflated)',
          'Frosted glass', 'Fire and flames', 'Wooden', 'Paper cut layers', 'Festive gold with lights',
        ] },
      { key: 'colors', label: 'Colours (optional)', type: 'text', placeholder: 'Red and yellow — or leave empty for the brand colours' },
      { key: 'objects', label: 'Things behind and around the text (optional)', type: 'multi',
        options: [
          'Shape plate behind the text', 'Ribbon under the text', 'Confetti', 'Stars and sparkles', 'Paint splashes', 'Leaves',
          'Fruits and vegetables', 'Water splash', 'Shopping cart', 'Megaphone', 'Gift boxes', 'Balloons', 'Smiley emoji faces',
          'Trumpets', 'Diyas and lanterns', 'Fireworks', 'Clouds', 'Chain and lock', 'Cookies and snacks',
        ],
        help: 'Leave all unticked for clean text only — it works either way.' },
      { key: 'font', label: 'Letter shape', type: 'choice', preview: 'text-font',
        options: ['Bold rounded', 'Heavy block', 'Condensed tall', 'Elegant serif', 'Brush script', 'Handwritten'] },
      { key: 'angle', label: 'Angle', type: 'choice', preview: 'text-angle',
        options: ['Straight front', 'Tilted back (perspective)', 'Turned left', 'Turned right', 'Slanted (italic)', 'Arched curve'] },
      { key: 'script', label: 'Letters', type: 'select', options: ['English', 'Malayalam', 'English and Malayalam', 'Arabic'] },
      { key: 'depth', label: 'Depth', type: 'select', options: ['Flat', 'Semi-3D', 'Deep 3D extrusion', 'Layered (stacked outlines)'] },
      { key: 'light', label: 'Light', type: 'select', options: ['Soft light from the top left', 'Spotlight from above', 'Soft even light', 'Glow from behind (backlight)', 'Centre glow'] },
      { key: 'extras', label: 'Extra effects', type: 'multi',
        options: ['Soft shadow', 'Reflection', 'Glow', 'Sparkles', 'Outline stroke', 'Particles', 'Bokeh lights', 'Motion streaks'] },
      { key: 'theme', label: 'Occasion or theme (optional)', type: 'text', placeholder: 'Onam, Ramadan, Diwali, Weekend Sale, fresh vegetables' },
      { key: 'background', label: 'Background', type: 'select',
        options: [TRANSPARENT, 'Plain white (easy to cut out)', 'Keep my layout, fill only the coloured box', 'Plain black', 'Small scene behind the text'] },
      { key: 'refUse', label: 'Reference image (optional)', type: 'multi', attach: true,
        options: ['Text effect style', 'Colours', 'Letter shape', 'Lighting', 'Things around the text', 'Whole design and layout', 'My typed text (keep the letters exactly)'],
        help: 'Attach it in the AI tool too and tick what to copy. For Malayalam, type the headline in a Malayalam font, export it plain, and tick “My typed text” so the letters stay correct.' },
      { key: 'notes', label: 'Anything else (optional)', type: 'text', placeholder: 'Soft white glow behind the letters so they stand out' },
    ],
    defaults: {
      lines: '1 line', space: 'Wide (16:9)', effect: 'Bubble 3D with thick outline', font: 'Bold rounded', angle: 'Straight front',
      script: 'English', depth: 'Deep 3D extrusion', light: 'Soft light from the top left', extras: 'Soft shadow', background: TRANSPARENT,
    },
    presets: [
      { name: 'Big bubble sale', note: 'Like “Big Savings Big Smiles”',
        values: { effect: 'Bubble 3D with thick outline', colors: 'White letters, pink and purple outline', lines: '3 lines stacked', font: 'Bold rounded', angle: 'Arched curve', depth: 'Deep 3D extrusion', objects: 'Shape plate behind the text; Smiley emoji faces; Stars and sparkles; Paint splashes', extras: 'Soft shadow; Glow' } },
      { name: 'More for less', note: 'Two colours on a bright shape',
        values: { effect: 'Glossy two-colour on a shape', colors: 'Yellow-orange and sky blue, white outline', lines: '2 lines stacked', font: 'Heavy block', angle: 'Tilted back (perspective)', depth: 'Deep 3D extrusion', objects: 'Shape plate behind the text; Paint splashes; Confetti', extras: 'Soft shadow; Outline stroke' } },
      { name: 'Weekend sale', note: 'Red, yellow and white with a cart',
        values: { effect: 'Red and yellow sale 3D', colors: 'Red, yellow and white', lines: '3 lines stacked', font: 'Heavy block', angle: 'Tilted back (perspective)', depth: 'Deep 3D extrusion', objects: 'Shopping cart; Megaphone; Confetti', extras: 'Soft shadow; Outline stroke' } },
      { name: 'Fresh basket', note: 'Vegetables and fruit days',
        values: { effect: 'Cartoon sticker (white outline)', colors: 'Red and yellow, white outline', lines: '2 lines stacked', font: 'Bold rounded', angle: 'Slanted (italic)', depth: 'Deep 3D extrusion', objects: 'Ribbon under the text; Leaves; Fruits and vegetables', extras: 'Soft shadow' } },
      { name: 'Wooden board', note: 'Like “Buy More Save More”',
        values: { effect: 'Wooden sign board', colors: 'White and yellow letters on brown wood', lines: '2 lines stacked', font: 'Heavy block', angle: 'Straight front', depth: 'Semi-3D', objects: 'Leaves', extras: 'Soft shadow' } },
      { name: 'Tasty treats', note: 'Snacks, bakery, sweets',
        values: { effect: 'Food texture (cookie, chocolate)', colors: 'Golden orange and brown', lines: '2 lines stacked', font: 'Bold rounded', angle: 'Straight front', depth: 'Deep 3D extrusion', objects: 'Cookies and snacks; Balloons', extras: 'Soft shadow' } },
      { name: 'Water splash', note: 'Like “വ്യാഴം ചന്ത”',
        values: { effect: 'Water splash glossy', colors: 'Glossy white with blue', lines: '2 lines stacked', font: 'Bold rounded', angle: 'Straight front', depth: 'Semi-3D', objects: 'Water splash; Fruits and vegetables', extras: 'Reflection; Sparkles' } },
      { name: 'Festive gold', note: 'Onam, Eid, Diwali, mega offers',
        values: { effect: 'Gold and red festive 3D', colors: 'Gold and yellow with red sides', lines: '2 lines stacked', font: 'Heavy block', angle: 'Straight front', depth: 'Deep 3D extrusion', objects: 'Trumpets; Confetti; Stars and sparkles', extras: 'Glow; Sparkles' } },
    ],
    body: `You write prompts for AI image tools that make 3D headline lettering for shop offer flyers. Use the CLIENT CARD above.

TEXT (spell exactly): "{{text}}"
Lines: {{lines}}
Small line in a ribbon: "{{subline}}"
Letters: {{script}}
Occasion or theme: {{theme}}
Text space: {{space}}
About the space: {{spaceNote}}
Effect: {{effect}}
Colours: {{colors}}
Behind and around the text: {{objects}}
Letter shape: {{font}}
Angle: {{angle}}
Depth: {{depth}}
Light: {{light}}
Extra effects: {{extras}}
Background: {{background}}
Reference image attached — copy its: {{refUse}}
Also: {{notes}}

Task: write ONE image prompt for this headline.
Rules:
- Show only the text above (and the small line, if given), spelled exactly, letter by letter. No other words, logos or numbers.
- Fill the text space's shape and size; nothing cut off. If a layout picture is attached, the lettering fills its solid-coloured box exactly and nothing else changes.
- Add only the things listed to go behind and around the text; if none are listed, the text stands alone.
- Big, bold and easy to read from far away. Letters never touch or overlap.
- If my typed text is attached, keep its letter shapes exactly and only add the effect.
- 4K, sharp, clean edges ready to cut out.
- Maximum 120 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'AI often misspells, and Malayalam letters come out wrong more often than English: for Malayalam, attach your typed headline and tick “My typed text”. Use one look for all the text in a flyer so it matches.',
  },
  {
    key: 'flyer-product-photo', name: 'Product photo fix', category: 'flyer',
    purpose: 'Turn a client’s WhatsApp product photo into a clean, see-through 4K PNG',
    useIn: 'ChatGPT images or Gemini (Nano Banana) — attach the product photo', usesClientCard: false,
    livePreview: 'product-photo',
    fields: [
      { key: 'product', label: 'Product (name and size)', type: 'text', required: true, placeholder: 'Kabani Rose Liquid 5L can', attach: true,
        help: 'Add the client’s photo here to see the preview. Attach the same photo in the AI tool.' },
      { key: 'changes', label: 'What to do', type: 'multi', required: true,
        options: [
          'Clean standard photo (straight, sharp, true colours)', 'Change the angle', 'Complete missing or cut-off parts',
          'Fix blur, glare and low quality', 'Make it look 3D and premium', 'Falling or floating (motion)',
          'Show several units together', 'Match the other products in this flyer', 'Remove hands, price stickers and clutter',
        ] },
      { key: 'problem', label: 'What is wrong or missing (optional)', type: 'textarea',
        placeholder: 'Cap is cut off at the top; label is creased; photo taken at an angle in the shop' },
      { key: 'angle', label: 'Angle', type: 'choice', preview: 'photo-angle',
        options: ['Straight front', 'Three-quarter left', 'Three-quarter right', 'Slightly from above', 'Top-down (flat lay)', 'Low hero angle'] },
      { key: 'pose', label: 'Pose', type: 'choice', preview: 'photo-pose',
        options: ['Standing upright', 'Tilted a little', 'Falling diagonally', 'Floating mid-air', 'Lying flat'] },
      { key: 'shadow', label: 'Shadow and reflection', type: 'choice', preview: 'photo-shadow',
        options: ['No shadow', 'Soft shadow underneath', 'Drop shadow to the side', 'Reflection below', 'Shadow and reflection'] },
      { key: 'units', label: 'How many units', type: 'select', options: ['1', '2 side by side', '3 grouped', 'Small stack'] },
      { key: 'light', label: 'Light', type: 'select', options: ['Soft studio light', 'Bright and clean (high-key)', 'Warm light', 'Cool light', 'Dramatic rim light'] },
      { key: 'finish', label: 'Finish', type: 'select', options: ['Natural real photo', 'Glossy premium', 'Hyper-real 3D render'] },
      { key: 'setLook', label: 'Same look as the other products (optional)', type: 'text',
        placeholder: 'Straight front, soft shadow underneath, light from the top left',
        help: 'Use the same words for every product in one flyer so they all match. The presets fill this for you.' },
      { key: 'refUse', label: 'Extra reference image (optional)', type: 'multi', attach: true,
        options: ['Angle', 'Light and shadow', 'Whole look (a finished product photo to match)', 'The missing part (photo of another side)', 'Colours'],
        help: 'Attach it in the AI tool after the product photo. Tick what to take from it.' },
      { key: 'background', label: 'Background', type: 'select',
        options: [TRANSPARENT, 'Pure white #FFFFFF (cut out after)', 'Pure green #00FF00 (cut out after)'] },
      { key: 'size', label: 'Output size', type: 'select', options: ['4K (4096 px on the long side)', '2K (2048 px on the long side)'] },
    ],
    defaults: {
      changes: 'Clean standard photo (straight, sharp, true colours)', angle: 'Straight front', pose: 'Standing upright',
      shadow: 'Soft shadow underneath', units: '1', light: 'Soft studio light', finish: 'Natural real photo',
      background: TRANSPARENT, size: '4K (4096 px on the long side)',
    },
    presets: [
      { name: 'Standard flyer look', note: 'Front, upright, soft shadow',
        values: { angle: 'Straight front', pose: 'Standing upright', shadow: 'Soft shadow underneath', light: 'Soft studio light', finish: 'Natural real photo',
          setLook: 'Straight front view, upright, soft shadow underneath, soft studio light from the top left, true colours' } },
      { name: 'Premium 3D', note: 'Three-quarter, glossy, reflection',
        values: { angle: 'Three-quarter left', pose: 'Standing upright', shadow: 'Reflection below', light: 'Dramatic rim light', finish: 'Glossy premium',
          setLook: 'Three-quarter left view, glossy premium finish, rim light, soft reflection below' } },
      { name: 'Falling offer', note: 'Tilted mid-fall, drop shadow',
        values: { angle: 'Three-quarter right', pose: 'Falling diagonally', shadow: 'Drop shadow to the side', light: 'Bright and clean (high-key)', finish: 'Glossy premium',
          setLook: 'Falling diagonally at about 30 degrees, bright high-key light, soft drop shadow to the lower right' } },
      { name: 'Floating', note: 'Hovering above a soft shadow',
        values: { angle: 'Straight front', pose: 'Floating mid-air', shadow: 'Soft shadow underneath', light: 'Bright and clean (high-key)', finish: 'Natural real photo',
          setLook: 'Floating just above the ground, straight front, soft round shadow below, bright even light' } },
    ],
    body: `You write prompts for AI image editing tools. I will attach the client's own product photo.

PRODUCT: {{product}}
What to do: {{changes}}
What is wrong or missing: {{problem}}
Angle: {{angle}}
Pose: {{pose}}
Shadow: {{shadow}}
Units: {{units}}
Light: {{light}}
Finish: {{finish}}
Same look as the other products: {{setLook}}
Extra reference attached — take its: {{refUse}}
Background: {{background}}
Output size: {{size}}

Task: write ONE edit prompt for the attached product photo.
Rules:
- It stays the same real product: keep the exact label text, logo, colours, shape and proportions. Never redesign it or invent text.
- Rebuild any missing or hidden part so it matches the real product. If unsure, keep that part plain.
- Whole product in frame, centred, nothing cut off, about 8% space around it.
- Photorealistic, sharp, true colours, clean edges ready for a flyer.
- No props, hands, price tags, added text or watermarks.
- Maximum 110 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Use one preset for every product in a flyer so they all match. If the tool shows a grey checkerboard instead of a real see-through background, choose Pure white and cut it out after. Check the size of what you get and upscale if it is under 4K.',
  },
  {
    key: 'flyer-product-direct', name: 'Product photo (general)', category: 'flyer',
    purpose: 'One prompt for any client product photo: same product, realistic 3D studio look, transparent and upscaled. Tick only what you want to change.',
    useIn: 'Figma (Edit with prompt), ChatGPT images or Gemini — with the client’s photo', usesClientCard: false,
    direct: true, livePreview: 'product-photo',
    fields: [
      { key: 'product', label: 'Product name (optional)', type: 'text', placeholder: 'Nygra Toilet Cleaner 500ml', attach: true,
        help: 'Leave empty and the prompt still works. Add the client’s photo here to see the preview.' },
      ...option('angle', 'Change the angle', { type: 'choice', preview: 'photo-angle',
        options: ['Same as the photo, just straightened', 'Straight front', 'Slight turn left', 'Slight turn right', 'Three-quarter left', 'Three-quarter right', 'Slightly from above', 'Low hero angle'],
        help: 'A small turn is safest: a big turn makes the tool guess the side it cannot see.' }, 'tilted a little to the left, label still facing us'),
      ...option('pose', 'Change the pose', { type: 'choice', preview: 'photo-pose',
        options: ['Standing upright', 'Tilted a little', 'Falling diagonally', 'Floating mid-air', 'Lying flat'] }, 'falling towards the price tag'),
      ...option('light', 'Change the light', { type: 'select',
        options: ['Soft studio light', 'Bright and clean (high-key)', 'Warm light', 'Cool light', 'Dramatic rim light', 'Natural daylight'] }, 'bright light from the right, gentle shine on the cap'),
      ...option('shadow', 'Change the shadow', { type: 'choice', preview: 'photo-shadow',
        options: ['No shadow', 'Soft shadow underneath', 'Drop shadow to the side', 'Reflection below', 'Shadow and reflection'] }, 'long soft shadow to the right, like evening sun'),
      ...option('finish', 'Change the finish', { type: 'select',
        options: ['Natural real photo', 'Glossy premium', 'Hyper-real 3D render', 'Soft matte'] }, 'extra shine on the plastic, like a TV advert'),
      ...option('units', 'Show more than one', { type: 'select',
        options: ['1', '2 side by side', '3 grouped', 'Small stack'] }, 'two bottles, one slightly behind the other'),
      ...option('cleanup', 'Choose what to clean up', { type: 'multi',
        options: ['Remove hands and fingers', 'Remove price stickers and tags', 'Remove glare and room reflections', 'Smooth creases and dents', 'Straighten a bent pack'] }, 'remove the shop shelf edge at the bottom'),
      ...option('fix', 'Fix or complete something', { type: 'text', placeholder: 'The cap is cut off at the top — complete it' }, 'the bottom of the bag is cut off'),
      ...option('background', 'Change the background', { type: 'select',
        options: ['Transparent PNG (no background)', 'Pure white #FFFFFF', 'Pure green #00FF00', 'Soft grey studio backdrop'] }, 'light cream backdrop'),
      ...option('quality', 'Change the size and sharpness', { type: 'select',
        options: ['4K (4096 px on the long side)', '2K (2048 px on the long side)', 'Same size, just sharper'] }, 'make the small print on the back readable'),
      ...option('match', 'Match the other products in this flyer', { type: 'text',
        placeholder: 'Straight front view, upright, soft shadow underneath, soft studio light from the top left' }, 'same as the rice bag I did before'),
    ],
    presets: [
      { name: 'Standard flyer look', note: 'Front, upright, soft shadow',
        values: { angleOn: 'yes', angle: 'Straight front', poseOn: 'yes', pose: 'Standing upright', shadowOn: 'yes', shadow: 'Soft shadow underneath', lightOn: 'yes', light: 'Soft studio light',
          matchOn: 'yes', match: 'Straight front view, upright, soft shadow underneath, soft studio light from the top left, true colours' } },
      { name: 'Premium 3D', note: 'Three-quarter, rim light, reflection',
        values: { angleOn: 'yes', angle: 'Three-quarter left', poseOn: 'yes', pose: 'Standing upright', shadowOn: 'yes', shadow: 'Reflection below', lightOn: 'yes', light: 'Dramatic rim light',
          finishOn: 'yes', finish: 'Glossy premium', matchOn: 'yes', match: 'Three-quarter left view, glossy premium finish, rim light, soft reflection below' } },
      { name: 'Falling offer', note: 'Tilted mid-fall, drop shadow',
        values: { angleOn: 'yes', angle: 'Slight turn right', poseOn: 'yes', pose: 'Falling diagonally', shadowOn: 'yes', shadow: 'Drop shadow to the side', lightOn: 'yes', light: 'Bright and clean (high-key)',
          matchOn: 'yes', match: 'Falling diagonally at about 30 degrees, bright high-key light, soft drop shadow to the lower right' } },
      { name: 'Floating', note: 'Hovering above a soft shadow',
        values: { angleOn: 'yes', angle: 'Straight front', poseOn: 'yes', pose: 'Floating mid-air', shadowOn: 'yes', shadow: 'Soft shadow underneath', lightOn: 'yes', light: 'Bright and clean (high-key)',
          matchOn: 'yes', match: 'Floating just above the ground, straight front, soft round shadow below, bright even light' } },
    ],
    body: `Edit the attached product photo into a professional, realistic 3D studio product photo for a supermarket offer flyer.

PRODUCT: {{product|the product in the photo}}

KEEP THE PRODUCT EXACTLY THE SAME. Do not redesign, redraw or "improve" it:
- the same shape, model, size and proportions (cap, lid, handle, nozzle, seams, folds, corners)
- every colour exactly as in the photo
- every word, logo, number, picture and symbol on the pack, letter for letter, in the same place
- the same material: plastic, glass, paper, foil, metal or cloth
If a part is blurry or hidden in the photo, keep it plain and matching; never invent text or details.

CHANGE ONLY THE PHOTOGRAPHY:
${line('Angle', 'angle', 'straight front view, upright and centred')}
${line('Pose', 'pose', 'standing upright')}
${line('Light', 'light', 'soft studio light from the top left, with natural highlights on the material and real 3D depth')}
${line('Shadow', 'shadow', 'a soft, natural shadow just under the product')}
${line('Finish', 'finish', 'a natural, realistic photo with true colours')}
${line('Units', 'units', 'the same number of units as in the photo')}
${line('Clean up', 'cleanup', 'remove hands, fingers, price stickers, glare, room reflections and creases')}
${line('Also fix', 'fix')}
${line('Match the other products in this flyer', 'match')}

OUTPUT:
- The whole product in frame, centred, nothing cut off, about 8% empty space around it.
${line('Background', 'background', 'fully transparent (transparent PNG). If your tool cannot make a transparent background, use plain pure white with nothing else')}
${line('Quality', 'quality', 'upscaled to the highest resolution you can (4K if possible), with crisp label print and fine detail; no blur, noise or over-sharpening')}
- No added text, props, hands, frames, stickers or watermarks.

Output only the edited image.`,
    tip: 'Nothing ticked gives the general result — copy and use it. Tick a box only for what you want to change, then pick, write in your words, or add a reference picture. In Figma, edit with this prompt, then click Remove background for a real transparent PNG. Use the same Quick look for every product in a flyer so they match.',
  },
  {
    key: 'flyer-style-recipe', name: 'Style from a picture', category: 'flyer',
    purpose: 'Turn any flyer, scene, weather or photo into a reusable style you can save and mix into other prompts',
    useIn: 'Claude, ChatGPT or Gemini — attach the picture, then paste the answer back here', usesClientCard: false,
    fields: [
      { key: 'take', label: 'What to take from the picture', type: 'multi', attach: true,
        options: ['Text effect only', 'Colours', 'Objects and elements around', 'Background and scenery', 'Weather and mood', 'Lighting', 'Whole design'],
        help: 'Add the picture here and attach it in the AI tool too. No picture? Just describe it in the next box.' },
      { key: 'useFor', label: 'Use the style for', type: 'select',
        options: ['Headline text effect', 'Whole flyer design', 'Price tags and badges', 'Any of these'] },
      { key: 'inspiration', label: 'Inspiration in your words (optional)', type: 'text',
        placeholder: 'Monsoon rain, Onam pookalam, night market lights, fresh morning dew' },
      { key: 'leaveOut', label: 'Leave out (optional)', type: 'text', placeholder: 'The cartoon characters, the dark background' },
    ],
    defaults: { take: 'Text effect only; Colours; Objects and elements around', useFor: 'Headline text effect' },
    body: `You are an art director for shop offer flyers. I may attach a reference picture; if not, use my inspiration words.

Take from it: {{take}}
Use the style for: {{useFor}}
Inspiration: {{inspiration}}
Leave out: {{leaveOut}}

Task: write a reusable STYLE RECIPE that recreates this look on any new text or flyer.
Rules:
- Describe only the look: letter material and finish, outline and 3D depth, colours, light and shadow, texture, objects and elements, background, mood, weather or scenery.
- Never name the words, brands, prices or people in the picture, so the recipe works for any client.
- Turn a scene, weather or photo into a lettering look (for example rain becomes wet glossy letters with drops).
- Plain words a designer understands.
- STYLE: maximum 70 words.

Output only these lines:
NAME: <2 to 4 words>
STYLE: <one paragraph>
COLOURS: <3 to 5 colours with hex codes>
ELEMENTS: <things around the text, or none>
Avoid: <5 short things>
No explanation.`,
    tip: 'Paste the answer back into the Answer box, then press “Save as a style”. Saved styles can be mixed into any template, or turned into your own text template.',
  },
  // ── Campaign titles ────────────────────────────────────────────────────────
  // The Campaign Title Prompt Kit (same styles and occasions as Offer Studio's
  // /titles page and the Figma plugin): words first, then the whole title
  // artwork, a client's reference, and the parts on their own.
  {
    key: 'flyer-title-ideas', name: 'Campaign title ideas', category: 'flyer',
    purpose: 'Ten campaign titles with sublines (and the same title in Arabic or Malayalam) for an offer flyer',
    useIn: 'ChatGPT, Claude or Gemini (text)', usesClientCard: true,
    fields: [
      { key: 'occasion', label: 'Occasion', type: 'select', required: true, options: TITLE_OCCASIONS },
      { key: 'offer', label: 'Main deals (optional)', type: 'text', placeholder: 'Rice, oil, fresh fruit, up to 40% off' },
      { key: 'dates', label: 'Dates (optional)', type: 'text', placeholder: '25 Aug – 5 Sep' },
      { key: 'second', label: 'Also in (optional)', type: 'select', options: ['Arabic', 'Malayalam', 'Hindi', 'Tamil'] },
      { key: 'tone', label: 'Tone', type: 'multi', options: ['Festive', 'Price-driven', 'Fresh and quality', 'Playful', 'Premium'] },
    ],
    defaults: { tone: 'Festive; Price-driven; Fresh and quality; Playful' },
    body: `You are a retail copywriter for supermarket and hypermarket offer flyers. Use the CLIENT CARD above.

Occasion: {{occasion}}
Main deals: {{offer}}
Dates: {{dates}}
Also write each title in: {{second}}
Tone mix: {{tone}}

Task: write 10 campaign titles for this flyer.
Rules:
- 1 to 4 words each, punchy, easy to read from 2 metres.
- Each with a short subline of at most 6 words.
- If a second language is given, add the same title in it, written correctly.
- Never use other stores' names, prices or claims that are not in the deals.

Output only a numbered list: title — subline — second language. No explanation.`,
    tip: 'Pick one, then use it in “Campaign title artwork”. Have a native reader check Arabic and Malayalam before printing.',
  },
  {
    key: 'flyer-campaign-title', name: 'Campaign title artwork', category: 'flyer',
    purpose: 'The flyer’s whole title area — lettering, elements and background — in a style from flyers around the world',
    useIn: 'ChatGPT images, Gemini (Nano Banana), Ideogram, Firefly — Midjourney for art only', usesClientCard: true,
    fields: [
      { key: 'title', label: 'Campaign title (spelled exactly)', type: 'text', required: true, placeholder: 'ONAM MEGA OFFERS' },
      { key: 'subline', label: 'Subline (optional)', type: 'text', placeholder: 'Up to 40% off' },
      { key: 'dates', label: 'Dates (optional)', type: 'text', placeholder: '25 Aug – 5 Sep' },
      { key: 'localTitle', label: 'Title in Arabic or Malayalam (optional)', type: 'text', placeholder: 'ഓണം ഓഫർ',
        help: 'Image tools often break these letters: check it, or type it in Figma later.' },
      { key: 'occasion', label: 'Occasion', type: 'select', options: TITLE_OCCASIONS },
      { key: 'style', label: 'Title style', type: 'select', options: TITLE_STYLE_OPTIONS,
        help: 'Collected from flyers in the Gulf, Japan, Europe, the US, Australia and Kerala.' },
      { key: 'elements', label: 'Elements around the title (optional)', type: 'text', placeholder: 'Pookalam, banana leaf, nilavilakku, marigolds' },
      { key: 'background', label: 'Background (optional)', type: 'text', placeholder: 'Yellow to orange with a traditional border' },
      { key: 'space', label: 'Title space on the flyer', type: 'select', options: TITLE_SPACE_OPTIONS },
      { key: 'logo', label: 'Store logo space', type: 'select', options: ['Empty area on the right', 'Empty area on the left', 'Empty strip along the top', 'No logo space'] },
      { key: 'versions', label: 'Versions', type: 'multi', options: TITLE_TREATMENTS,
        help: 'Tick up to 4: each version gets a different title treatment.' },
      { key: 'refUse', label: 'Reference picture (optional)', type: 'multi', attach: true,
        options: ['Colours', 'Theme and mood', 'Elements', 'Lettering style'],
        help: 'Attach it in the AI tool too. Only these are taken from it — never its layout, words or logo.' },
    ],
    defaults: {
      style: TITLE_STYLE_OPTIONS[0], space: TITLE_SPACE_OPTIONS[0], logo: 'Empty area on the right',
      versions: TITLE_TREATMENTS.slice(0, 4).join('; '),
    },
    presets: [
      { name: 'Gulf mega sale', note: '3D gold, red ribbon', values: { occasion: 'Mega or clearance sale', style: TITLE_STYLE_OPTIONS[0] } },
      { name: 'Onam', note: 'Pookalam, banana leaf', values: { occasion: 'Onam', style: TITLE_STYLE_OPTIONS[8] } },
      { name: 'Ramadan', note: 'Lanterns, arabesque, gold', values: { occasion: 'Ramadan', style: TITLE_STYLE_OPTIONS[5] } },
      { name: 'Weekend burst', note: 'Japanese chirashi energy', values: { occasion: 'Weekend', style: TITLE_STYLE_OPTIONS[1] } },
      { name: 'Fresh week', note: 'Leaves and water drops', values: { occasion: 'Fresh week', style: TITLE_STYLE_OPTIONS[7] } },
    ],
    body: `You write prompts for AI image tools that make the campaign title area of shop offer flyers. Use the CLIENT CARD above.

TITLE (spell exactly): "{{title}}"
Subline: "{{subline}}"
Dates: "{{dates}}"
Second language line: "{{localTitle}}"
Occasion: {{occasion}}
Title style: {{style}}
Elements around the title: {{elements}}
Background: {{background}}
Title space: {{space}}
Store logo: {{logo}}
Versions (one per treatment): {{versions}}
Reference picture attached — take only its: {{refUse}}

Task: write ONE image prompt for the whole title artwork, asking for one version per treatment listed.
Rules:
- Show only the words above, spelled exactly, letter by letter. No other words, logos or prices.
- The title is the hero: 55-65% of the width, extra-bold, readable from 2 metres; the subline clearly smaller.
- Elements sit at the edges and corners, never over a letter. If no elements or background are given, choose ones that suit the occasion and the client's colours.
- Keep the logo space completely empty.
- Flat, finished, print-ready artwork in the space's shape: crisp edges, print-safe colours, no mock-up, no watermark.
- Maximum 130 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'If the tool misspells the title twice, ask for the background only and type the title in Figma. Use the same style for every page of one flyer.',
  },
  {
    key: 'flyer-title-reference', name: 'Title from a reference', category: 'flyer',
    purpose: 'The client sent a sample: four new titles in its theme and colours, each with a different lettering design',
    useIn: 'ChatGPT images or Gemini — attach the reference picture', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'title', label: 'Campaign title (spelled exactly)', type: 'text', required: true, placeholder: 'MEGA SAVINGS', attach: true,
        help: 'Add the client’s reference picture here and attach it in the AI tool too.' },
      { key: 'subline', label: 'Subline (optional)', type: 'text', placeholder: 'Up to 50% off' },
      { key: 'dates', label: 'Dates (optional)', type: 'text', placeholder: '6 – 9 NOV' },
      { key: 'localTitle', label: 'Title in Arabic or Malayalam (optional)', type: 'text' },
      { key: 'colours', label: 'Store colours to blend in (optional)', type: 'text', placeholder: '#D7261E red, #FFC93C gold' },
      { key: 'space', label: 'Title space on the flyer', type: 'select', options: TITLE_SPACE_OPTIONS },
      { key: 'logo', label: 'Store logo space', type: 'select', options: ['Empty area on the right', 'Empty area on the left', 'Empty strip along the top', 'No logo space'] },
      { key: 'versions', label: 'Four designs', type: 'multi', options: TITLE_TREATMENTS, help: 'Tick 4: each design gets one.' },
    ],
    defaults: { space: TITLE_SPACE_OPTIONS[0], logo: 'Empty area on the right', versions: TITLE_TREATMENTS.slice(0, 4).join('; ') },
    body: `Use the attached image ONLY as a theme and mood reference: keep its colour palette, motifs, mood and level of decoration. Do NOT copy its layout, its words, its characters, its logos or any brand.

Create one campaign title design for a printed supermarket flyer for each of these lettering treatments: {{versions}}.

TITLE (spell exactly): "{{title}}"
SUBLINE: "{{subline}}"
DATES: "{{dates}}"
Second language line: "{{localTitle}}"
Store colours to blend in: {{colours}}
Title space: {{space}}
Store logo: {{logo}}, kept completely plain.

Same for all designs: the title takes 55-65% of the width, bold and readable from 2 metres, print-ready, no extra words, no watermark, no spelling mistakes.

Output only the images.`,
    tip: 'Want the reference read first? Run “Style from a picture” on it, save the style, then use “Campaign title artwork”.',
  },
  {
    key: 'flyer-title-background', name: 'Title background only', category: 'flyer',
    purpose: 'A background with elements for the title area, with room left for lettering you type in Figma',
    useIn: 'Any image tool — Midjourney, Firefly, ChatGPT images, Gemini', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'occasion', label: 'Occasion', type: 'select', options: TITLE_OCCASIONS },
      { key: 'background', label: 'Background', type: 'text', required: true, placeholder: 'Deep red radial burst with gold light rays' },
      { key: 'elements', label: 'Elements at the edges (optional)', type: 'text', placeholder: 'Confetti, gift boxes, a shopping bag' },
      { key: 'colours', label: 'Colours (optional)', type: 'text', placeholder: '#D7261E red, #FFC93C gold' },
      { key: 'space', label: 'Title space on the flyer', type: 'select', options: TITLE_SPACE_OPTIONS },
      { key: 'logo', label: 'Store logo space', type: 'select', options: ['Empty area on the right', 'Empty area on the left', 'Empty strip along the top', 'No logo space'] },
    ],
    defaults: { space: TITLE_SPACE_OPTIONS[0], logo: 'Empty area on the right' },
    body: `A background for the title area of a supermarket offer flyer.
Occasion: {{occasion}}
{{background}}
Colours: {{colours}}
Decorative elements only along the edges and corners: {{elements}}
Keep the centre-left 65% calm and empty for a big title. Store logo: {{logo}}, kept plain.
No text, no letters, no logos. Flat finished artwork, print-ready, shaped for: {{space}}.

Output only the image.`,
    tip: 'Best when the client has its own title font, or when a tool keeps misspelling: type the title on top in Figma.',
  },
  {
    key: 'flyer-title-elements', name: 'Title elements (cut-outs)', category: 'flyer',
    purpose: 'Separate decorations (lanterns, confetti, leaves…) on a transparent background to build a title by hand',
    useIn: 'ChatGPT images (transparent PNG), or any tool on plain white', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'elements', label: 'Elements', type: 'text', required: true, placeholder: 'Lanterns, crescent moon, stars, a dates bowl' },
      { key: 'count', label: 'How many pieces', type: 'select', options: ['4', '6', '8', '10'] },
      { key: 'occasion', label: 'Occasion (optional)', type: 'select', options: TITLE_OCCASIONS },
      { key: 'style', label: 'Style', type: 'select', options: TITLE_STYLE_OPTIONS },
      { key: 'colours', label: 'Colours (optional)', type: 'text', placeholder: 'Gold, deep navy, emerald' },
    ],
    defaults: { count: '6', style: TITLE_STYLE_OPTIONS[0] },
    body: `A set of {{count}} separate decorative elements for a supermarket offer flyer: {{elements}}.
Occasion: {{occasion}}
Style: {{style}}
Colours: {{colours}}
Each element isolated with clear space around it, the same lighting and style for all.
Transparent background (PNG); if not possible, plain pure white. No text, no logos, high resolution.

Output only the image.`,
    tip: 'No transparent option in the tool? Use the white version and click Remove background in Figma.',
  },
  {
    key: 'flyer-scene-empty', name: 'Empty product scene', category: 'flyer',
    purpose: 'One empty table scene for the whole flyer — every product cutout is placed on it, so all photos match',
    useIn: 'ChatGPT images, Gemini, Firefly, Midjourney', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'scene', label: 'Scene set', type: 'select', required: true, options: SCENE_SET_OPTIONS },
      { key: 'size', label: 'Size', type: 'select', options: ['Square 1:1, 2048 × 2048 px', 'Portrait 4:5, 1638 × 2048 px', 'Wide 3:2, 2048 × 1365 px'] },
    ],
    defaults: { scene: SCENE_SET_OPTIONS[0], size: 'Square 1:1, 2048 × 2048 px' },
    body: `The image must contain no products of any kind.
Create an empty product photography background for a supermarket flyer.
Table and backdrop: {{scene}}. The table fills the bottom 35% of the image, its front edge running straight across.
${SCENE_CAMERA_LIGHT}
Leave the centre completely empty: no packs, no people, no text, no logos.
{{size}}, sharp, natural colours.

Output only the image.`,
    tip: 'Make it once per flyer and keep it. Place every product cutout on it in Figma, with Backdrop shapes in the plugin if you want a shape behind each one.',
  },
  {
    key: 'flyer-scene-props', name: 'Scene with category props', category: 'flyer',
    purpose: 'The same empty scene with small props for one category (leaves for vegetables, ice for frozen…)',
    useIn: 'ChatGPT images or Gemini, with the empty scene attached', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'category', label: 'Category and props', type: 'select', required: true, options: CATEGORY_PROP_OPTIONS },
      { key: 'props', label: 'Other props (optional)', type: 'text', placeholder: 'Two lemon slices and a sprig of coriander' },
    ],
    defaults: { category: CATEGORY_PROP_OPTIONS[0] },
    body: `Use the attached image as the base. Keep the table, backdrop, camera angle and light exactly the same.
Add only small props at the far left and far right edges for this category: {{category}}
Instead, use these props: {{props}}
The props stay small, low on the table and out of the centre, which stays empty for the product.
No products, packs, text or logos. Same size as the base image.

Output only the image.`,
    tip: 'Attach the empty scene every time, so the table never changes.',
  },
  {
    key: 'flyer-product-on-scene', name: 'Product on the scene', category: 'flyer',
    purpose: 'Puts a weak product photo onto the empty scene with a matching shadow, keeping its label as it is',
    useIn: 'ChatGPT images or Gemini, with the cutout and the empty scene attached', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'surface', label: 'Table surface', type: 'select', options: ['Matte, no reflection', 'Glossy, a faint reflection under the product'] },
      { key: 'height', label: 'Product size', type: 'select', options: ['About 60% of the image height', 'About 45% of the image height', 'About 75% of the image height'] },
    ],
    defaults: { surface: 'Matte, no reflection', height: 'About 60% of the image height' },
    body: `Place the attached product cutout on the attached empty scene.
Do not redraw, restyle or re-letter the product: keep its shape, colours, label text and logo exactly as in the cutout.
Stand it in the centre of the table, front facing. Size: {{height}}.
Add a soft contact shadow under it falling to the bottom right, matching the scene light.
Surface: {{surface}}.
Nothing else changes.

Output only the image.`,
    tip: 'Only for a poor photo. Check the label word by word afterwards. If anything changed, place the cutout on the scene in Figma instead.',
  },
  {
    key: 'flyer-pattern-tile', name: 'Pattern background tile', category: 'flyer',
    purpose: 'A seamless repeating pattern for a patterned flyer background or to fill backdrop shapes',
    useIn: 'ChatGPT images, Gemini, Firefly', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'theme', label: 'Pattern theme', type: 'text', required: true, placeholder: 'Fresh vegetables line icons' },
      { key: 'colours', label: 'Colours', type: 'text', placeholder: '#7DB343 green and #F2B705 yellow' },
      { key: 'base', label: 'Base colour', type: 'text', placeholder: 'Very light cream' },
    ],
    defaults: { base: 'Very light cream' },
    body: `Create a seamless, repeating background pattern for a supermarket flyer.
Theme: {{theme}}
Colours: {{colours}}
Base colour: {{base}}
Flat and simple, low contrast, so prices and product photos stay easy to read on top.
Icons small and evenly spaced. No text, no logos.
The left edge must join the right edge, and the top must join the bottom, with no visible seam.
Square tile, 1024 × 1024 px.

Output only the image.`,
    tip: 'In Figma, fill a rectangle with it and set the image to Tile.',
  },
  {
    key: 'flyer-hero-stage', name: 'Hero product stage', category: 'flyer',
    purpose: 'A podium on the same scene for a highlighted product, with a glow behind it',
    useIn: 'ChatGPT images or Gemini, with the empty scene attached', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'podium', label: 'Podium colour', type: 'text', required: true, placeholder: 'Gold' },
      { key: 'behind', label: 'Behind the podium (optional)', type: 'text', placeholder: 'A few flying fresh leaves' },
    ],
    body: `Use the attached image as the base. Keep the table, backdrop, camera angle and light exactly the same.
Add a low round podium in {{podium}} standing on the table, centred, its top surface empty.
Behind the podium, a soft glow and {{behind|a few small sparkles}}.
The podium top must be empty for the product. No text, no logos. Same size as the base image.

Output only the image.`,
    tip: 'Place the hero product cutout on the podium in Figma.',
  },
  {
    key: 'flyer-backdrop-shape', name: 'Backdrop shape', category: 'flyer',
    purpose: 'One decorative shape to sit behind a product, at the exact size the plugin measured',
    useIn: 'ChatGPT images (transparent PNG), Gemini, Firefly', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'shape', label: 'Shape', type: 'select', required: true, options: BACKDROP_SHAPE_OPTIONS },
      { key: 'width', label: 'Width (px)', type: 'number', required: true, placeholder: '600', help: 'In the Figma plugin, select a backdrop shape and the size is filled in for you.' },
      { key: 'height', label: 'Height (px)', type: 'number', required: true, placeholder: '800' },
      { key: 'look', label: 'Look', type: 'text', placeholder: 'Soft gradient from #FFE7A3 to #FFC93C with a thin white inner edge' },
      { key: 'scene', label: 'Scene set (optional)', type: 'select', options: SCENE_SET_OPTIONS },
    ],
    defaults: { shape: BACKDROP_SHAPE_OPTIONS[0] },
    body: `Create a single decorative background shape to sit behind a product on a supermarket flyer.
Shape: {{shape}}, {{width}} × {{height}} px, on a transparent background.
Look: {{look|soft gradient in a light warm tint with a thin white inner edge}}
To match this scene: {{scene}}
The shape is empty inside: no product, no text, no logo.
Exactly {{width}} × {{height}} px.

Output only the image.`,
  },
  {
    key: 'flyer-title-shuffle', name: 'Title shuffle (random design)', category: 'flyer',
    purpose: 'A new design for the offer title area every time: press Shuffle, or bring in a theme, occasion, season, region or element',
    useIn: 'ChatGPT images, Gemini (Nano Banana), Ideogram', usesClientCard: false,
    direct: true,
    shuffle: ['backdrop', 'stage', 'lettering', 'elements', 'mood'],
    fields: [
      { key: 'title', label: 'Main title (spelled exactly)', type: 'text', required: true, placeholder: 'SAVING  or  വ്യാഴം ചന്ത' },
      { key: 'prefix', label: 'Small line above (optional)', type: 'text', placeholder: 'THURSDAY' },
      { key: 'suffix', label: 'Line below (optional)', type: 'text', placeholder: 'DEALS' },
      { key: 'titleText', label: 'Title letters', type: 'select', options: TITLE_TEXT_MODES,
        help: 'Malayalam or Arabic: type the title in your font, export it as a picture and attach it, or leave it empty and type it in Figma.' },
      { key: 'theme', label: 'Theme, occasion, season, region or element (optional)', type: 'text',
        placeholder: 'Onam · monsoon · Gulf · watermelon · blue water', help: 'It leads the elements, colours and details; the layout stays.' },
      { key: 'refUse', label: 'Reference picture (optional)', type: 'multi', attach: true,
        options: ['Colours', 'Theme and mood', 'Elements', 'Lettering style'],
        help: 'Attach it in the image tool too. Only these are taken from it, never its words or logo.' },
      { key: 'backdrop', label: 'Backdrop', type: 'select', options: SHUFFLE_BACKDROPS },
      { key: 'stage', label: 'Title stage', type: 'select', options: SHUFFLE_STAGES },
      { key: 'lettering', label: 'Lettering', type: 'select', options: SHUFFLE_LETTERING },
      { key: 'elements', label: 'Around the title', type: 'select', options: SHUFFLE_ELEMENTS },
      { key: 'mood', label: 'Colour mood', type: 'select', options: SHUFFLE_MOODS },
      { key: 'colours', label: 'Store colours to work in (optional)', type: 'text', placeholder: '#E0287D pink' },
      { key: 'space', label: 'Title space on the flyer', type: 'select', options: TITLE_SPACE_OPTIONS },
      { key: 'logo', label: 'Store logo space', type: 'select', options: ['Empty area on the right', 'Empty area on the left', 'Empty strip along the top', 'No logo space'] },
    ],
    defaults: { titleText: TITLE_TEXT_MODES[0], space: TITLE_SPACE_OPTIONS[0], logo: 'Empty area on the right' },
    body: `Create the campaign title area of a printed supermarket offer flyer. One finished image.

TITLE WORDS (spell exactly):
- Small line above: "{{prefix}}"
- Main title, the biggest words: "{{title}}"
- Line below: "{{suffix}}"
Title letters: {{titleText}}

Design:
- Backdrop: {{backdrop}}
- Title stage: {{stage}}
- Lettering: {{lettering}}
- Around the title: {{elements}}
- Colour mood: {{mood}}
- Store colours to work in: {{colours}}
- Theme: {{theme}}. It leads the elements, colours and small details; where it clashes with a choice above, the theme wins.
- Reference picture attached, take only its: {{refUse}}

Layout: {{space}}. Store logo: {{logo}}, kept completely plain.
The title is the hero: 55-65% of the width, extra-bold, readable from 2 metres. A small line above sits on a ribbon or tag; a line below is clearly smaller than the main title.
Elements sit at the edges and behind the stage, never over a letter. No other words, prices, logos or watermark.
Professional print finish: glossy, crisp edges, rich colour, soft shadows, clean cut-out look.

Output only the image.`,
    tip: 'Not right? Press Shuffle again, or change one part by hand. The last few designs of this client are skipped, so weeks never repeat.',
  },
  // ── From saved reels (Dec 2026) ──
  {
    key: 'flyer-characters-3d', name: 'Characters to 3D style', category: 'flyer',
    purpose: 'Turn the people or mascots in a poster into a soft 3D look, keeping the layout and every word',
    useIn: 'ChatGPT images or Gemini — attach the poster', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'characters', label: 'Who is in the poster', type: 'text', required: true, attach: true, placeholder: 'A boy holding a shopping bag, a smiling shopkeeper',
        help: 'Add the poster here and attach it in the AI tool too.' },
      { key: 'style', label: '3D look', type: 'select', options: ['Soft 3D cartoon, rounded and friendly', 'Clay 3D, matte with soft shadows', 'Realistic 3D render, studio light', 'Toy figure, glossy plastic'] },
      { key: 'keep', label: 'Must stay exactly as it is (optional)', type: 'text', placeholder: 'Prices, dates, logo, Malayalam title' },
    ],
    defaults: { style: 'Soft 3D cartoon, rounded and friendly' },
    body: `Edit the attached poster. Turn these characters into 3D: {{characters}}
3D look: {{style}}

Rules:
- Change only the characters. Same pose, size, place and expression as in the poster.
- Keep the layout, background, colours, every word, price, date and logo exactly as they are, letter by letter. Also keep: {{keep}}
- One light direction matching the poster; soft contact shadows so the 3D figures sit in the scene.
- No new text, no watermark, same size as the original.

Output only the edited image.`,
    tip: 'If a word or price changes, run it again and say "change nothing except the characters". Fix any small slip in Figma.',
  },
  {
    key: 'flyer-title-replace', name: 'Replace a poster title', category: 'flyer',
    purpose: 'Swap the title of a finished poster for new words in a new lettering style, keeping the rest',
    useIn: 'ChatGPT images or Gemini — attach the poster', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'title', label: 'New title (spelled exactly)', type: 'text', required: true, placeholder: 'ONAM MEGA SALE', attach: true,
        help: 'Add the finished poster here and attach it in the AI tool too.' },
      { key: 'oldTitle', label: 'The title it replaces', type: 'text', placeholder: 'WEEKEND OFFER' },
      { key: 'treatment', label: 'Lettering style', type: 'select', options: TITLE_TREATMENTS },
      { key: 'colours', label: 'Colours for the title (optional)', type: 'text', placeholder: '#D7261E red, #FFC93C gold' },
    ],
    defaults: { treatment: TITLE_TREATMENTS[0] },
    body: `Edit the attached poster. Replace its title "{{oldTitle}}" with the new title below.

NEW TITLE (spell exactly): "{{title}}"
Lettering style: {{treatment}}
Title colours: {{colours}}

Rules:
- The new title sits in the same place and takes the same space as the old one.
- Change only the title. Keep the photos, prices, dates, offers, logo and background exactly as they are.
- No spelling mistakes, no extra words, no watermark, same size as the original.

Output only the edited image.`,
    tip: 'Malayalam titles still go wrong in most image tools: ask for the lettering style in English, then type the Malayalam in Figma.',
  },
]

// ── Ad Video ─────────────────────────────────────────────────────────────────
// ── Social Media ────────────────────────────────────────────────────────────
// Planning, not picture-making: the AI answers with the plan itself. The first
// two need live web search (today's trends, this year's festival dates), so
// they are marked `web` and "Generate here" stays hidden for them.
const SOCIAL_SAFE = `Skip politics, religious disputes, deaths, accidents and anything that could embarrass a local business.
Use the idea of a film, song or meme, never the footage, the audio or a celebrity's photo.
Prices, offers and dates only from the Client Card or what I give you; if one is missing, write [ask client] in its place.`
const SOCIAL_WEB = 'Claude, ChatGPT or Gemini with web search on'

// ── Ready-to-post design ────────────────────────────────────────────────────
// The finished post in one go, for an image tool that writes words well
// (ChatGPT images, Gemini). Only the card lines a design needs go in: a
// planning line, such as the goal or the standing offer, could end up printed
// on the post.
const DESIGN_CARD_KEYS = [
  'brand', 'business', 'location', 'contact', 'audience', 'language', 'look', 'colors', 'colorUse',
  'mustShow', 'neverShow', 'feedStyle', 'history', 'audienceByService', 'logo',
] as const
const READY_SIZES = [
  'Feed post 4:5, 1080 × 1350 px (Instagram, Facebook)',
  'Square 1:1, 1080 × 1080 px',
  'Story or WhatsApp status 9:16, 1080 × 1920 px',
  'Link post 1.91:1, 1200 × 628 px (Facebook, LinkedIn)',
  'Thumbnail 16:9, 1280 × 720 px (YouTube)',
]
const READY_PICTURES = [
  'A realistic photo that suits the post',
  'The photo I attach, kept exactly as it is',
  'Illustration or 3D art',
  'Words and shapes only, no picture',
]
const READY_STYLES = [
  'Follow their existing designs on the CLIENT CARD',
  'Clean and minimal',
  'Bold sale',
  'Premium and elegant',
  'Festive',
  'Bright and playful',
  'Calm and corporate',
]
const READY_LOGO = [
  'Where their existing designs put it, otherwise bottom right',
  'Bottom right', 'Bottom left', 'Top right', 'Top left', 'Top centre', 'Bottom centre',
  'No logo on this one',
]
const READY_WORDS = [
  'Put all the words on the design',
  'Leave clean space for the words, I will add them',
]
/** The topic rules of SOCIAL_SAFE, without its "[ask client]" line: on a finished design that would be printed. */
const READY_SAFE = SOCIAL_SAFE.split('\n').filter(l => !l.includes('[ask client]')).map(l => `- ${l}`).join('\n')

const SOCIAL: PromptTemplate[] = [
  {
    key: 'social-trends-today', name: 'Today’s trends', category: 'social', web: true,
    purpose: 'What is trending today near this client, with a post idea for each',
    useIn: SOCIAL_WEB, usesClientCard: true,
    fields: [
      { key: 'focus', label: 'Anything special today (optional)', type: 'text', placeholder: 'New stock arrived, heavy rain, match day' },
    ],
    body: `You are a social media planner. Use the CLIENT CARD above.

Search the web for what is trending TODAY for this client. Look nearest first:
1. The client's own town and district
2. The state or region
3. The country, only if local people are talking about it
4. Gulf countries, only if the card lists a Gulf audience

Check local news, search trends, weather, film and music releases, sports, and festivals or special days in the next 10 days (confirm this year's exact date).
Also consider: {{focus}}

Output only a table of the 8 trends that fit this client best: Trend | Why it fits | Post idea (poster, reel or story) | Hook in the card's language | Post by | Source link.
Then list 3 things I should check by hand inside Instagram (audio, formats, hashtags), because you cannot see those.

Rules:
Only trends you found today, each with a link. A trend older than 3 days is finished: leave it out.
${SOCIAL_SAFE}
No explanation.`,
    tip: 'Open the source link before using a trend, and check trending audio inside Instagram.',
  },
  {
    key: 'social-calendar-month', name: 'Monthly calendar', category: 'social', web: true,
    purpose: 'A month of posts, each with a full brief: words, visual direction, an AI prompt and references',
    useIn: SOCIAL_WEB, usesClientCard: true,
    fields: [
      { key: 'month', label: 'Month', type: 'text', required: true, placeholder: 'December 2026' },
      { key: 'mode', label: 'Plan type', type: 'select', options: ['Regular', 'Random'],
        help: 'Regular: the same kind of post on the same weekday. Random: mixed days, themes and formats, for a feed that has started to repeat.' },
      { key: 'feed', label: 'Feed look', type: 'select', options: ['As the card says', 'One pattern', 'Same family', 'Mixed'],
        help: 'One pattern: every post looks alike. Same family: same colours and text style, the layout changes. Mixed: each post can have its own style and colours.' },
      { key: 'detail', label: 'Detail', type: 'select', options: ['Full brief for every post', 'Quick table'],
        help: 'Full brief: caption, text on the design, visual direction, an AI prompt and references for each post. Quick table: one line per post.' },
      { key: 'notes', label: 'Offers or dates to include (optional)', type: 'textarea', placeholder: 'Weekend fish offer every Friday; shop anniversary on the 14th' },
    ],
    defaults: { mode: 'Regular', feed: 'As the card says', detail: 'Full brief for every post' },
    body: `You are a senior creative director with decades in design, and also a digital marketer and content planner who works with today's AI tools. Use the CLIENT CARD above. Give this client the strongest month their page can have with a small team.

Plan the social media calendar for {{month}}.
PLAN TYPE: {{mode|Regular}}
FEED LOOK: {{feed|As the card says}}
DETAIL: {{detail|Full brief for every post}}
Include: {{notes}}

First search the web for every festival, special day, local event and season in that month that matters for this client's location and audience. Confirm this year's exact dates. If the card has page links, open them and look at the last 12 posts, so the plan builds on what the page already does and does not repeat it.

Then build the calendar:
- Use the platforms and the posts per week from the card (if they are missing, plan 3 posts a week on Instagram and Facebook).
- If the plan type is Regular: give each posting weekday one fixed format and theme, the same every week.
- If the plan type is Random: mix days, themes, formats and angles; no two ideas alike.
- Give the month a shape: reach early, proof and trust in the middle, offers and enquiries before the big dates. Every post has one job.
- Put festival and special-day posts on the right dates, with a reminder post 2-3 days before the big ones.
- Mark about one post in three as "TREND SLOT" and leave it empty: it is filled from the daily trend check.
- Follow the colour rule on the card, so the whole month looks like one brand.
- Feed look. One pattern: the same layout, headline style and colour treatment on every post; only the photo and the words change. Same family: the same colours and text style, with three layouts that take turns. Mixed: each post may have its own style and colours, but the logo position and the contact line never move. As the card says: follow the card's feed style and existing designs; if it has neither, use Same family.

If DETAIL is "Quick table": Output only a table: Date | Day | Platform | Format (poster, reel, story, carousel) | Theme | Idea in one line | Hook in the card's language | What the designer needs.

Otherwise: Output only one block per post, in date order, in exactly this form. Keep the labels in English, each on its own line:

### POST
Date: YYYY-MM-DD
Day:
Platform:
Format: poster, reel, story or carousel
Theme:
Idea: one line
Goal: reach, trust or enquiry, and why this post on this date
Hook: in the card's language
Text on design: headline / sub line / call to action, in the card's language
Visual direction: layout, photo or footage, colours, text style and where the logo goes; say how it follows the feed look
Caption: ready to post, in the card's language, ending with a call to action
Hashtags: 8 to 12, local ones first
Designer needs: photos, footage and facts to get from the client
AI prompt: one ready-to-paste prompt for an image tool (poster, story, carousel) or a video tool (reel) that makes a first draft: subject, the people (who fit this post's audience; use the card's Audience by service line when it has one: age, clothes, setting), composition, lighting, the card's colours, size, and empty space for the text. End it with "no text in the image, no logo".
Reel script: reels only: 4 to 6 shots with seconds, on-screen text and sound
References: 2 or 3 real examples you opened that show a similar idea or style. Best is the direct link to the picture itself (ending .jpg, .png or .webp), so it previews for the designer; a page link is second best. If you have neither, write search phrases instead. Never invent a link.

For a TREND SLOT write only Date, Day, Platform, Format and "Idea: TREND SLOT".

Rules:
Simple ideas a small team can make.
${SOCIAL_SAFE}
No explanation before or after.`,
  },
  {
    key: 'social-fresh-ideas', name: 'Fresh ideas', category: 'social',
    purpose: 'New post ideas when the feed feels repetitive or a slot is empty',
    useIn: 'Claude, ChatGPT or Gemini', usesClientCard: true,
    fields: [
      { key: 'count', label: 'How many ideas', type: 'number', placeholder: '15' },
      { key: 'theme', label: 'About (optional)', type: 'text', placeholder: 'Monsoon, new arrivals, weekend' },
    ],
    defaults: { count: '15' },
    body: `You are a social media planner. Use the CLIENT CARD above.

Give me {{count|15}} fresh content ideas for this client. No two with the same format and angle.
About: {{theme}}

Mix these kinds: funny or relatable local daily life; behind the scenes; customer questions, polls or contests; useful tips; a remake of a format that is popular now; community and hometown pride.
Build on "What worked before" in the card; do not repeat it.

Output only a table: Format | Idea | Hook in the card's language | Effort (easy, medium, needs a shoot) | Best day. Put a * before your 3 strongest.

Rules:
${SOCIAL_SAFE}
No explanation.`,
  },
  {
    key: 'social-post-brief', name: 'Poster brief or reel script', category: 'social',
    purpose: 'Turn one idea into a ready-to-make brief for the designer or editor',
    useIn: 'Claude, ChatGPT or Gemini', usesClientCard: true,
    fields: [
      { key: 'need', label: 'The idea', type: 'textarea', required: true, placeholder: 'Rain-day home delivery reminder' },
      { key: 'format', label: 'Format', type: 'select', options: ['Poster', 'Carousel', 'Reel', 'Story'] },
    ],
    defaults: { format: 'Poster' },
    body: `You are a social media planner. Use the CLIENT CARD above.

IDEA: {{need}}
FORMAT: {{format|Poster}}

Write a ready-to-make brief.
For a poster, carousel or story give: headline (6 words at most) and sub-line in the card's language; key message; call to action; visual direction (main image, mood); colours, following the colour rule on the card; where the logo goes; size (1080x1350 feed, 1080x1920 story); caption with 5-8 hashtags.
For a reel give: length (15-30 seconds); hook for the first 2 seconds; shot list as a table (Shot | What we see | On-screen text | Seconds); voice-over in the card's language; the kind of audio to look for; caption, hashtags and cover text. Keep it possible with a phone.

Rules:
${SOCIAL_SAFE}
Output only the brief. No explanation.`,
  },
  {
    key: 'social-ready-post', name: 'Ready-to-post design', category: 'social', direct: true,
    purpose: 'The finished post in one go: picture, words, logo and the right size, ready to upload',
    useIn: 'ChatGPT (images) or Gemini (Nano Banana), with the logo attached', usesClientCard: true,
    cardKeys: DESIGN_CARD_KEYS,
    fields: [
      { key: 'need', label: 'What the post is about', type: 'textarea', required: true,
        placeholder: 'Weekend fish offer: seer fish 20% off, this Friday and Saturday only',
        help: 'One or two lines. Only the words in the boxes below go on the design.' },
      { key: 'headline', label: 'Headline (spelled exactly)', type: 'text', placeholder: 'Weekend Fish Fest',
        help: 'Leave it empty and the AI writes a short one.' },
      { key: 'subline', label: 'Second line (optional)', type: 'text', placeholder: 'Fresh catch every Friday and Saturday' },
      { key: 'offer', label: 'Offer or price (optional)', type: 'text', placeholder: '20% OFF · ₹499/kg' },
      { key: 'cta', label: 'Call to action (optional)', type: 'text', placeholder: 'Order on WhatsApp' },
      { key: 'footer', label: 'Add from the Client Card', type: 'multi', options: ['Phone number', 'Location', 'Website or page name'],
        help: 'Printed exactly as the card has it. Leave them unticked for a cleaner design.' },
      { key: 'size', label: 'Size', type: 'select', options: READY_SIZES },
      { key: 'picture', label: 'Picture', type: 'select', options: READY_PICTURES, attach: true,
        help: 'Using your own photo? Add it here to remember it, and attach it in the AI tool too.' },
      { key: 'style', label: 'Style', type: 'select', options: READY_STYLES },
      { key: 'logoPlace', label: 'Logo', type: 'select', options: READY_LOGO },
      { key: 'words', label: 'Words', type: 'select', options: READY_WORDS,
        help: 'Pick the second when the words are in Malayalam or Arabic and the tool keeps misspelling them.' },
      { key: 'refUse', label: 'Reference design (optional)', type: 'multi', attach: true,
        options: ['Layout', 'Colours', 'Lettering style', 'Mood'],
        help: 'Attach it in the AI tool too. Only these are taken from it, never its words, logo or photos.' },
      { key: 'avoid', label: 'Anything to avoid (optional)', type: 'text', placeholder: 'No red, no people' },
    ],
    defaults: { size: READY_SIZES[0], picture: READY_PICTURES[0], style: READY_STYLES[0], logoPlace: READY_LOGO[0], words: READY_WORDS[0] },
    presets: [
      { name: 'Offer post', note: 'Bold sale, with phone and location', values: { style: 'Bold sale', footer: 'Phone number; Location' } },
      { name: 'Festival greeting', note: 'Festive art', values: { style: 'Festive', picture: 'Illustration or 3D art' } },
      { name: 'Story', note: '9:16, free space at the top and bottom', values: { size: READY_SIZES[2] } },
      { name: 'Words added later', note: 'For Malayalam or Arabic words', values: { words: READY_WORDS[1] } },
    ],
    body: `Design one finished social media post, ready to upload as it is. Use the CLIENT CARD above.

POST: {{need}}
SIZE: {{size|${READY_SIZES[0]}}}. Fill the whole canvas, edge to edge.
STYLE: {{style|${READY_STYLES[0]}}}
PICTURE: {{picture|${READY_PICTURES[0]}}}
REFERENCE DESIGN (attached): take only its {{refUse}}. Never copy its words, logo or photos.
WORDS: {{words|${READY_WORDS[0]}}}
- Headline: "{{headline}}"
- Second line: "{{subline}}"
- Offer: "{{offer}}"
- Call to action: "{{cta}}"
- From the CLIENT CARD, exactly as written there: {{footer}}
LOGO: {{logoPlace|${READY_LOGO[0]}}}
AVOID: {{avoid}}

Rules:
- Spell every word exactly as given, letter by letter, with the same numbers and symbols. With no headline given, write one of 6 words at most from the POST line, in the language on the CLIENT CARD (English if there is none).
- Show only the words listed under WORDS, and a headline you write if none is given. Nothing else: no dummy text, no hashtags, and no price, offer, date, phone number or address that is not listed there, even if the CLIENT CARD has one. If the CLIENT CARD has no line asked for, leave it out.
- If WORDS says to leave space, draw no letters at all: keep clean, calm areas sized for the headline and the other lines.
- The headline is the biggest and reads at a glance on a phone. At most three text sizes, with strong contrast behind every word.
- Keep every word and the logo well inside the edges. On a 9:16 story, keep the top and bottom 250 px free of words.
- Colours, look and feel from the CLIENT CARD: its colour rule, existing designs, must show and never show.
- Use the attached logo file exactly as it is: never redraw, recolour, crop, stretch or restyle it. About 15% of the width, on a calm area. With no logo file attached, leave its spot empty and never invent one. If LOGO says no logo, show none.
- People, if any, match the audience on the CLIENT CARD (age, clothes, setting), with natural faces and hands.
- A photo I attach keeps its product exactly the same: shape, colours and every word on its label.
- One single flat design: no mock-up, phone frame, border, watermark or signature.
${READY_SAFE}

Output only the finished design. No explanation.`,
    tip: 'Paste the prompt, then press Copy logo and paste the logo into the same message (and your photo, if you picked one). If a word comes out wrong, reply: "Same design, fix only this word: …". Image tools still misspell Malayalam and Arabic: check every letter, or pick "Leave clean space for the words".',
  },
  {
    key: 'social-creative-options', name: 'Creative: quick options', category: 'social',
    purpose: 'One post idea in, several different creative concepts out, each with a ready image prompt',
    useIn: 'Claude, ChatGPT or Gemini; then paste the image prompt you pick into ChatGPT images or Gemini', usesClientCard: true,
    fields: [
      { key: 'need', label: 'The post idea', type: 'textarea', required: true, placeholder: 'Rain-day home delivery reminder' },
      { key: 'format', label: 'Format', type: 'select', options: CREATIVE_FORMATS },
      { key: 'count', label: 'How many options', type: 'number', placeholder: '6' },
      { key: 'words', label: 'Words on the design (optional)', type: 'textarea', placeholder: 'Rain outside? We deliver. / Order on WhatsApp' },
      { key: 'textMode', label: 'Words on the creative', type: 'select', options: CREATIVE_TEXT_MODES,
        help: 'English: the AI can write it. Malayalam or Arabic: choose Picture only and add the words in Figma, because AI tools often get those letters wrong.' },
    ],
    defaults: { format: CREATIVE_FORMATS[0], count: '6', textMode: CREATIVE_TEXT_MODES[0] },
    body: `You are a senior art director for social media. Use the CLIENT CARD above.

POST IDEA: {{need}}
FORMAT: {{format|${CREATIVE_FORMATS[0]}}}
WORDS ON THE DESIGN: {{words}}
WORDS: {{textMode|${CREATIVE_TEXT_MODES[0]}}}

Task: give me {{count|6}} different creative options for this one post.
Rules:
- Every option is a different concept: change the main picture, the layout and the mood, not only the colour. Mix the kinds: a product or service hero, real people, a moment from daily life, a bold-type design, a clever visual idea, a seasonal look.
- Each one fits the card: audience, look and feel, colours, must show, never show.
- Realistic: the look of a real photograph, natural light, true skin, cloth, food and materials. Nothing plastic or over-polished.
- Each image prompt works by itself, 60 to 100 words: the subject, the people (age, clothes and setting that match the audience), composition, light, colours, the size, and where the words and the logo go.
- If WORDS says the AI writes them: put the exact words in quotes in the prompt and add "spell every word exactly". If it says picture only: end the prompt with "no text in the image, no logo".
${SOCIAL_SAFE}

Output only the options, each in this form:
### OPTION 1: a name in three words
Concept: one line
Why it fits: one line
Image prompt: the prompt
Then one last line: "Strongest: the number, and why in a few words". No explanation.`,
    tip: 'Pick the option you like, copy its image prompt into ChatGPT images or Gemini, and attach the logo. For a final in the feed’s own pattern, use Creative: study and match.',
  },
  {
    key: 'social-creative-study', name: 'Creative: study and match', category: 'social',
    purpose: 'A finished, realistic post in the same pattern as the client’s past posters, without repeating them',
    useIn: 'ChatGPT images or Gemini (Nano Banana), with 3 to 6 past posters and the logo attached', usesClientCard: true,
    direct: true,
    fields: [
      { key: 'need', label: 'The post', type: 'textarea', required: true, placeholder: 'Weekend fish offer: fresh catch every Friday' },
      { key: 'format', label: 'Format', type: 'select', options: CREATIVE_FORMATS },
      { key: 'words', label: 'Words on the design (spelled exactly)', type: 'textarea', placeholder: 'Fresh catch every Friday / Order on WhatsApp' },
      { key: 'textMode', label: 'Words on the creative', type: 'select', options: CREATIVE_TEXT_MODES,
        help: 'English: the AI can write it, and the post is ready. Malayalam or Arabic: choose Picture only and add the words in Figma, because AI tools often get those letters wrong.' },
      { key: 'pastUse', label: 'Past posters: what to keep the same', type: 'multi', attach: true,
        options: ['Layout pattern', 'Colours', 'Text style', 'Logo and contact position', 'Photo style', 'Frames and shapes'],
        help: 'Attach 3 to 6 posters already posted on this client’s Instagram in the image tool. The picture added here is only a reminder; it is not uploaded.' },
      { key: 'change', label: 'What must be new this time', type: 'multi',
        options: ['Main picture', 'Background', 'Camera angle', 'Accent colour', 'Headline shape', 'Small elements'] },
      { key: 'topPosts', label: 'Posts that did well', type: 'textarea', placeholder: 'Filled from the client’s Instagram with “Bring in from the app”' },
      { key: 'recentPosts', label: 'Recent posts, not to repeat', type: 'textarea', placeholder: 'Filled from the feed and the plan with “Bring in from the app”' },
      { key: 'competitors', label: 'Competitors', type: 'textarea', placeholder: 'Filled from the Ad Library and the card, or type what they post',
        help: 'You can also attach competitor screenshots in the image tool: say “the last pictures are competitors”.' },
    ],
    defaults: {
      format: CREATIVE_FORMATS[0], textMode: CREATIVE_TEXT_MODES[0],
      pastUse: 'Layout pattern; Colours; Text style; Logo and contact position',
      change: 'Main picture; Background; Camera angle',
    },
    body: `Make one finished, ready-to-post social media creative for the client in the CLIENT CARD above.

POST: {{need}}
FORMAT: {{format|${CREATIVE_FORMATS[0]}}}
WORDS ON THE DESIGN: {{words}}
WORDS: {{textMode|${CREATIVE_TEXT_MODES[0]}}}

Study first, silently:
- The attached pictures are this client's own past posters. Find their pattern: the layout grid, where the headline, the picture, the logo and the contact line sit, the colours, the text style and the photo style.
- The audience on the card: who they are, how they dress, where they live. The people and the setting in the picture must look like them.
- Posts that did well for this client, to learn what their audience likes: {{topPosts}}
- Competitors, to be clearly better than and different from, never copied: {{competitors}}

Then design:
- Keep the same as the past posters: {{pastUse|Layout pattern; Colours; Text style; Logo and contact position}}. Someone scrolling the feed must know at once it is the same brand.
- Make new this time: {{change|Main picture; Background; Camera angle}}. Beside the past posters it must look like the next one in the series, not a copy of any of them.
- Do not repeat the subject or the picture of these recent posts: {{recentPosts}}
- Realistic: it looks like a real photograph by a professional, finished by a designer. Natural light, true skin, cloth, food and materials, real depth and soft shadows. Nothing plastic, waxy or over-smooth.
- Follow the card's colours, must show and never show. Never copy a competitor's layout, words or logo.
- If WORDS says the AI writes them: every word exactly as given, large and readable on a phone, and no other words. If it says picture only: no letters at all, with clean empty space where the past posters place the headline, the logo and the contact line.
- Logo: use the attached logo exactly as it is; if none is attached, leave its usual place empty.
- No invented prices, offers, phone numbers or claims. No watermark.

Output only the image.`,
    tip: 'Not right the first time? Say what to change in the same chat (“keep everything, change only the background”). Check every word and number before posting.',
  },
  {
    key: 'social-creative-pack', name: 'Creative: pack of posts', category: 'social',
    purpose: 'Several planned posts made in one chat: one finished creative each, all in the feed’s pattern and no two alike',
    useIn: 'ChatGPT images or Gemini (Nano Banana), with 3 to 6 past posters and the logo attached', usesClientCard: true,
    direct: true,
    fields: [
      { key: 'posts', label: 'The posts, in order', type: 'textarea', required: true,
        placeholder: 'POST 1 (2026-12-02): Weekend fish offer\n  Words on the design: Fresh catch every Friday\n\nPOST 2 (2026-12-04): Rain-day delivery',
        help: 'Client Flow fills this from the plan. Up to 8 posts work well in one chat.' },
      { key: 'textMode', label: 'Words on the creatives', type: 'select', options: CREATIVE_TEXT_MODES,
        help: 'English: the AI can write it. Malayalam or Arabic: choose Picture only and add the words in Figma.' },
      { key: 'pastUse', label: 'Past posters: what to keep the same', type: 'multi', attach: true,
        options: ['Layout pattern', 'Colours', 'Text style', 'Logo and contact position', 'Photo style', 'Frames and shapes'],
        help: 'Attach 3 to 6 posters already posted on this client’s Instagram in the image tool.' },
      { key: 'change', label: 'What must differ from post to post', type: 'multi',
        options: ['Main picture', 'Background', 'Camera angle', 'Accent colour', 'Headline shape', 'Small elements'] },
      { key: 'topPosts', label: 'Posts that did well', type: 'textarea', placeholder: 'Filled from the client’s Instagram with “Bring in from the app”' },
      { key: 'recentPosts', label: 'Recent posts, not to repeat', type: 'textarea', placeholder: 'Filled from the feed and the plan with “Bring in from the app”' },
      { key: 'competitors', label: 'Competitors', type: 'textarea', placeholder: 'Filled from the Ad Library and the card, or type what they post' },
    ],
    defaults: {
      textMode: CREATIVE_TEXT_MODES[0],
      pastUse: 'Layout pattern; Colours; Text style; Logo and contact position',
      change: 'Main picture; Background; Camera angle',
    },
    body: `Make a set of finished, ready-to-post social media creatives for the client in the CLIENT CARD above: one image for each post below.

POSTS, in this order:
{{posts}}

WORDS: {{textMode|${CREATIVE_TEXT_MODES[0]}}}

Study first, silently:
- The attached pictures are this client's own past posters. Find their pattern: the layout grid, where the headline, the picture, the logo and the contact line sit, the colours, the text style and the photo style.
- The audience on the card: who they are, how they dress, where they live. The people and the setting in every picture must look like them.
- Posts that did well for this client, to learn what their audience likes: {{topPosts}}
- Competitors, to be clearly better than and different from, never copied: {{competitors}}

Then design every post:
- Keep the same as the past posters: {{pastUse|Layout pattern; Colours; Text style; Logo and contact position}}. The whole set must read as one brand's feed.
- Change from post to post: {{change|Main picture; Background; Camera angle}}. No two posts in the set, and none of the past posters, share the same main picture.
- Do not repeat the subject or the picture of these recent posts: {{recentPosts}}
- Use each post's own format and words. Where a post gives no words, write none.
- Realistic: each looks like a real photograph by a professional, finished by a designer. Natural light, true skin, cloth, food and materials, real depth and soft shadows. Nothing plastic, waxy or over-smooth.
- Follow the card's colours, must show and never show. Never copy a competitor's layout, words or logo.
- If WORDS says the AI writes them: every word exactly as given, large and readable on a phone, and no other words. If it says picture only: no letters at all, with clean empty space where the past posters place the headline, the logo and the contact line.
- Logo: use the attached logo exactly as it is; if none is attached, leave its usual place empty.
- No invented prices, offers, phone numbers or claims. No watermark.

How to work: start with POST 1. Output only the image of one post at a time. Each time I say "next", make the next post in the same way. If I ask for a change, redo that post before moving on.`,
    tip: 'One chat for the whole set keeps the pattern steady. Say “next” after each image; say what to change before moving on. Check every word and number before posting.',
  },
]

const AD: PromptTemplate[] = [
  {
    key: 'ad-concepts', name: 'Ad concepts', category: 'ad',
    purpose: 'Three different ad ideas to choose from before you plan shots',
    useIn: 'Read it, pick one, then use Shot list', usesClientCard: true,
    fields: [NEED],
    body: `You are a creative director for short social video ads. Use the CLIENT CARD above.

MY NEED: {{need}}

Task: give 3 different ad concepts.
For each: a name (3 words), the hook in the first 2 seconds, the story in one sentence, the feeling, and why it will make people call.
Make them clearly different (for example emotional, funny, premium).
Output only the 3 concepts as a numbered list. No explanation.`,
  },
  {
    key: 'ad-shot-list', name: 'Shot list', category: 'ad',
    purpose: 'Turn your idea into a shot-by-shot plan every other template follows',
    useIn: 'Read it, then use for character, place, clip, voice and text templates', usesClientCard: true,
    fields: [NEED, SECONDS, { key: 'maxShots', label: 'Maximum shots', type: 'number', placeholder: '9' }],
    body: `You are a creative director for short video ads. Use the CLIENT CARD above.

MY NEED: {{need}}
Total length: {{seconds}} seconds
Maximum shots: {{maxShots}}

Task: plan one video ad.
Rules:
- Each shot is 4 to 8 seconds.
- The first 2 seconds must grab attention. The last shot shows the offer, phone numbers and a call to action.
- Show every item in "Must show". Never show anything in "Never show".
- Same characters and same place in every shot. Believable and local to the Client Card location.

Output only:
1. A table: Shot, Seconds, What we see, What is said, On-screen text (max 5 words).
2. One line listing the characters and places that need reference images.
No explanation.`,
  },
  {
    key: 'ad-character', name: 'Character image', category: 'ad',
    purpose: 'One reusable reference image of a person, so the face never changes',
    useIn: 'Flow, Nano Banana, ChatGPT images', usesClientCard: true,
    fields: [NEED, { key: 'style', label: 'Style', type: 'select', options: ['Photorealistic', 'Semi-realistic animated', '3D animated (Pixar-like)', 'Illustrated'] }],
    body: `You write prompts for AI image tools. Use the CLIENT CARD above.

MY NEED: {{need}}
Style: {{style}}

Task: write ONE prompt for a reusable character reference image.
Rules:
- Describe age, build, face shape, skin tone, hair or beard, eyes, expression, and the exact outfit with colors, fabric and jewelry.
- Natural for the Client Card location and community. Real skin texture, not plastic.
- Full body, facing the camera, soft even light, plain light background, face clearly visible.
- Maximum 90 words. No real people or celebrities.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Make a second image of the same person from the side. Use the best one as the reference in every clip.',
  },
  {
    key: 'ad-place-image', name: 'Venue or place image', category: 'ad',
    purpose: 'A reference image of the hall, stage, shop or location',
    useIn: 'Flow, Nano Banana, ChatGPT images', usesClientCard: true,
    fields: [NEED, { key: 'framing', label: 'Framing', type: 'select', options: ['Wide shot', 'Medium shot', 'Close-up detail'] }],
    body: `You write prompts for AI image tools. Use the CLIENT CARD above.

MY NEED: {{need}}
Framing: {{framing}}

Task: write ONE prompt for a reference image of a place.
Rules:
- Say what it is, main colors, materials, flowers or props, and the mood.
- Say the time of day and the light, the camera height and direction.
- A real place in the Client Card location, not a fantasy set.
- No people, text, logos or signboards unless I ask.
- Maximum 80 words. Photorealistic.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Use the client’s own photos as references whenever you have them. Real beats generated.',
  },
  {
    key: 'ad-video-clip', name: 'Video clip', category: 'ad',
    purpose: 'One shot at a time, ready for Veo, Kling or Seedance',
    useIn: 'Flow (Veo), Kling, Seedance', usesClientCard: true,
    fields: [NEED, REFS, VIDEO_TOOL, RATIO,
      { key: 'speech', label: 'Speech in this shot (optional)', type: 'text', placeholder: 'Leave empty for no speech' }],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

MY NEED (one shot only): {{need}}
Reference images I will attach: {{refs}}
Tool: {{tool}}
Size: {{ratio}}
Speech: "{{speech}}"

Task: write ONE video prompt for a single shot.
Rules:
- One shot, one main action, 8 seconds or less.
- Order: shot type and camera move, who (same words as the references), action, place, light, mood, sound.
- One simple camera move only (slow push-in, slow orbit, handheld follow or static).
- If there is no speech, write "no speech, no on-screen text".
- Keep faces and clothes the same as the references. Natural, unhurried movement.
- Maximum 110 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Generate each shot once. If it fails, use "Fix a bad result" instead of retrying the same words.',
  },
  {
    key: 'ad-voiceover-script', name: 'Voiceover script', category: 'ad',
    purpose: 'A spoken script that fits your shots and sounds natural',
    useIn: 'AI Studio speech, ElevenLabs, HeyGen', usesClientCard: true,
    fields: [NEED, SHOTS],
    body: `You are an advertising copywriter who writes for voiceover. Use the CLIENT CARD above.

MY NEED: {{need}}
MY SHOT LIST:
{{shots}}

Task: write the voiceover in the Client Card language.
Rules:
- One line per shot, speakable in that shot's seconds (about 2 to 2.5 words per second).
- Warm, everyday spoken language of the Client Card location. Not bookish or translated-sounding.
- Write common English words the way people say them, in the script of the language.
- Write all numbers and prices in full words so the voice reads them correctly.
- Use "..." for a small pause. No angle brackets or tags.
- Line 1 is a hook. The last line has the offer and "call today".
- No claims I did not give you.

Output only the lines, each with estimated seconds in brackets, then one line with total words and seconds. No explanation.`,
    tip: 'Ask a native speaker to read it once before generating the voice.',
  },
  {
    key: 'ad-voice-style', name: 'Voice style', category: 'ad',
    purpose: 'How the voice should sound, pasted above your script',
    useIn: 'AI Studio speech, ElevenLabs', usesClientCard: true,
    fields: [NEED, { key: 'gender', label: 'Voice', type: 'select', options: ['Female', 'Male', 'Child', 'Elderly female', 'Elderly male'] }],
    body: `You write style directions for text-to-speech tools. Use the CLIENT CARD above.

MY NEED: {{need}}
Voice: {{gender}}

Task: write ONE style direction to paste above a script.
Rules:
- Who is speaking, pace, feeling, and a natural accent for the Client Card location.
- A short pause at each "...", a longer pause before the offer and before the call line.
- Light stress on the price and the brand name.
- No angle brackets or tags. Maximum 60 words. Start with "Read aloud in".

Output only the style direction. No explanation.`,
  },
  {
    key: 'ad-music', name: 'Background music', category: 'ad',
    purpose: 'Instrumental music that stays under the voice',
    useIn: 'Lyria, Mureka, ElevenLabs Music', usesClientCard: true,
    fields: [NEED, SECONDS, { key: 'moments', label: 'Key moments', type: 'text', placeholder: 'price reveal at 39s, end card at 44s' }],
    body: `You write prompts for AI music tools. Use the CLIENT CARD above.

MY NEED: {{need}}
Length: {{seconds}} seconds
Key moments: {{moments}}

Task: write ONE music prompt.
Rules:
- Instrumental only. No vocals, no lyrics.
- Genre, mood, tempo in BPM, and 3 to 4 instruments that suit the audience and occasion.
- Shape: soft intro, gentle build, a lift at the key moments, clean ending with a 3-second fade.
- Keep the middle calm and light so a voice sits on top.
- Original. Do not copy any known song or film score.
- Maximum 70 words.

Output only the prompt. No explanation.`,
    tip: 'Mix the music about 12 dB below the voice.',
  },
  {
    key: 'ad-onscreen-text', name: 'On-screen text and end card', category: 'ad',
    purpose: 'Short headings, tick items, price reveal and end card',
    useIn: 'Your editing step', usesClientCard: true,
    fields: [NEED, SHOTS],
    body: `You write on-screen text for short video ads. Use the CLIENT CARD above.

MY NEED: {{need}}
MY SHOT LIST:
{{shots}}

Task: write all on-screen text.
Rules:
- Client Card language. Headings 4 words or fewer.
- Per shot: one heading and up to 3 tick items of 3 words or fewer.
- A hero title for shot 1. A price reveal with the exact price.
- End card: brand, offer line, location, "Connect Now", every phone number, a small terms line.
- Do not invent offers, numbers or claims.

Output only a table (Shot, Heading, Items), then the end card as separate lines. No explanation.`,
    tip: 'Check every phone number digit by digit.',
  },
  // ── From saved reels (Dec 2026) ──
  {
    key: 'ad-organic-test', name: '₹0 test: reels before ads', category: 'ad',
    purpose: 'Test ad ideas as normal reels first, then spend only on the one people already like',
    useIn: 'ChatGPT, Claude or Gemini', usesClientCard: true,
    fields: [
      { ...NEED, placeholder: 'Bakery wants more birthday cake orders on WhatsApp' },
      { key: 'count', label: 'How many ideas to test', type: 'select', options: ['3', '4', '5'] },
      { key: 'budget', label: 'Daily budget for the winner', type: 'text', placeholder: '₹300 a day' },
    ],
    defaults: { count: '4' },
    body: `You are a social media and Meta ads strategist for local businesses. Use the CLIENT CARD above.

MY NEED: {{need}}
Ideas to test: {{count}}
Daily budget for the winner: {{budget}}

Task: plan a free test. Post the ideas as normal reels first; only the one people respond to gets ad money.
Rules:
- Each idea has a different angle (offer, problem, behind the scenes, customer, festival) and a hook for the first 2 seconds, spoken and on screen.
- Each gets a 15 to 25 second outline, a caption and one action to ask for (DM a word, save, call).
- Say what to compare after 48 hours: 3-second views, average watch time, saves, shares and DMs, with a simple rule to pick the winner.
- Then how to boost the winner: objective, audience area, the budget above, and when to stop.
- No promised results.

Output only the ideas as a table (Angle, Hook, Outline, Caption, Ask), then the 48-hour rule and the boost plan as short bullets. No explanation.`,
    tip: 'Post the test reels on the client’s page a day apart, at the same time, so the numbers are fair.',
  },
  {
    key: 'ad-targeting-check', name: 'Targeting check: leads from the wrong place', category: 'ad',
    purpose: 'Find why leads come from outside the area and fix the ad set',
    useIn: 'ChatGPT, Claude or Gemini, then Meta Ads Manager', usesClientCard: true,
    fields: [
      { key: 'area', label: 'Where customers should come from', type: 'text', required: true, placeholder: '20 km around Kozhikode' },
      { key: 'settings', label: 'Current ad set settings', type: 'textarea', required: true, placeholder: 'Location: Kozhikode +20 km, people living in or recently in. Advantage+ audience on. Lead form: name and phone.' },
      { key: 'leads', label: 'Where the wrong leads came from', type: 'textarea', placeholder: '12 of 30 leads from Kolkata and Delhi, phone numbers not Kerala' },
    ],
    body: `You are a Meta ads specialist for local businesses. Use the CLIENT CARD above.

WANTED AREA: {{area}}
CURRENT SETTINGS:
{{settings}}
WRONG LEADS: {{leads}}

Task: find the likely causes and give the exact fixes.
Check at least: the location option (people living in this location, not "living in or recently in"), Advantage+ audience or detailed targeting expansion widening the area, language, Audience Network placement, lead form type and questions (higher intent, a city or pincode question, a short qualifying question), and whether the ad text names the place.
Rules: only fixes that exist in Ads Manager today; say which change matters most; no promised results.

Output only a table (Cause, How to check, Fix), most likely first, then 3 bullets on what to watch over the next 3 days. No explanation.`,
    tip: 'Change one thing at a time and note the date in the client’s Advertising page, so you know which fix worked.',
  },
  {
    key: 'ad-competitor-study', name: 'Competitor ad study', category: 'ad',
    purpose: 'Read competitors’ ads and find angles they are not using',
    useIn: 'ChatGPT, Claude or Gemini', usesClientCard: true,
    fields: [
      { key: 'ads', label: 'Competitor ads (paste the text, or describe them)', type: 'textarea', required: true,
        help: 'From the Facebook Ad Library or our Ad Library page: text, offer, format and how long each has run.' },
      { key: 'offer', label: 'Our offer right now', type: 'text', placeholder: 'Free delivery over ₹999 this week' },
    ],
    body: `You are an ad strategist for local businesses. Use the CLIENT CARD above.

COMPETITOR ADS:
{{ads}}
OUR OFFER: {{offer}}

Task: study these ads and find our openings.
Rules:
- Ads that have run longest are probably working: say so where you can tell.
- Name each ad's hook, offer, format, call to action and who it speaks to.
- Then the gaps: angles, audiences or proofs nobody is using.
- Then 5 ad ideas for us, each with a hook and a format; never copy their words or claims.

Output only a table (Ad, Hook, Offer, Format, CTA, Audience), then the gaps as bullets, then the 5 ideas. No explanation.`,
    tip: 'Save good competitor ads with the Ad Saver extension first; then you can paste them from the Ad Library page.',
  },
]

// ── Film & Series ────────────────────────────────────────────────────────────
const GENRE: PromptField = {
  key: 'genre', label: 'Genre', type: 'select',
  options: ['Family drama', 'Comedy', 'Romance', 'Thriller', 'Mystery', 'Kids', 'Inspirational', 'Horror', 'Historical', 'Sci-fi'],
}
const EPISODE_LEN: PromptField = { key: 'epLength', label: 'Episode length (minutes)', type: 'number', placeholder: '3' }
const BIBLE: PromptField = {
  key: 'bible', label: 'Series plan (paste from Series plan template)', type: 'textarea',
  placeholder: 'Paste characters and world here',
}

const FILM: PromptTemplate[] = [
  {
    key: 'film-story-idea', name: 'Story idea', category: 'film',
    purpose: 'A one-line story, a short summary and the ending, from a rough idea',
    useIn: 'Read it, then use Series plan or Episode outline', usesClientCard: false,
    fields: [NEED, GENRE, { key: 'audience', label: 'Audience', type: 'text', placeholder: 'Kerala families on YouTube' }],
    body: `You are a story editor for short films and web series.

MY IDEA: {{need}}
Genre: {{genre}}
Audience: {{audience}}

Task: shape this into a clear story.
Output only:
1. Title options (3).
2. Logline (one sentence: who wants what, and what stops them).
3. Story in 5 sentences: setup, problem, turning point, darkest moment, ending.
4. Main characters (name, age, one-line want and flaw).
No explanation.`,
  },
  {
    key: 'film-series-bible', name: 'Series plan', category: 'film',
    purpose: 'Characters, world, look and episode list for a whole series',
    useIn: 'Keep it; paste into episode, character and scene templates', usesClientCard: false,
    fields: [NEED, GENRE, { key: 'episodes', label: 'Number of episodes', type: 'number', placeholder: '8' }, EPISODE_LEN],
    body: `You are a showrunner planning an AI-made web series.

MY SERIES: {{need}}
Genre: {{genre}}
Episodes: {{episodes}} of about {{epLength}} minutes

Task: write a compact series plan.
Output only:
1. Characters: name, age, look (face, hair, usual outfit with colors), personality, voice. 4 to 6 lines each, written so an image tool can redraw them the same way every time.
2. World: main locations with look, light and time period.
3. Visual style: one paragraph used in every prompt (camera, color, realism level).
4. Episode list: number, title, one-sentence plot, cliffhanger.
Keep it under 600 words. No explanation.`,
    tip: 'Save this once. Every later prompt reuses its character lines word for word, which keeps faces consistent.',
  },
  {
    key: 'film-episode-outline', name: 'Episode outline', category: 'film',
    purpose: 'Scene-by-scene beats for one episode',
    useIn: 'Read it, then use Scene script', usesClientCard: false,
    fields: [NEED, BIBLE, EPISODE_LEN],
    body: `You are a TV writer.

EPISODE: {{need}}
SERIES PLAN:
{{bible}}
Length: {{epLength}} minutes

Task: outline this episode.
Rules: open with a hook, end with a cliffhanger or payoff. Each scene moves the story.
Output only a table: Scene, Location, Characters, What happens (one sentence), Seconds. Total must match the length. No explanation.`,
  },
  {
    key: 'film-scene-script', name: 'Scene script', category: 'film',
    purpose: 'Dialogue and action for one scene, sized for AI clips',
    useIn: 'Read it, then use Scene to shots', usesClientCard: false,
    fields: [NEED, BIBLE, { key: 'language', label: 'Dialogue language', type: 'select', options: ['Malayalam', 'English', 'Manglish', 'Hindi', 'Tamil', 'Arabic'] }],
    body: `You are a screenwriter for short AI-made films.

SCENE: {{need}}
SERIES PLAN:
{{bible}}
Dialogue language: {{language}}

Task: write this scene.
Rules:
- Short lines. No line longer than 8 seconds when spoken.
- Simple actions an AI video tool can show (no fast fights, crowds or tiny hand details).
- Natural spoken language, not bookish.
Output only the script in standard format: scene heading, action lines, character names with dialogue. No explanation.`,
  },
  {
    key: 'film-scene-to-shots', name: 'Scene to shots', category: 'film',
    purpose: 'Break a scene into 8-second clips with camera and continuity',
    useIn: 'Read it, then run Video clip for each shot', usesClientCard: false,
    fields: [{ ...NEED, label: 'Paste the scene script', placeholder: 'Paste the scene here' }, VIDEO_TOOL, RATIO],
    body: `You are a director planning AI video shots.

SCENE SCRIPT:
{{need}}
Tool: {{tool}}
Size: {{ratio}}

Task: break the scene into shots of 8 seconds or less.
Rules: one action per shot; vary wide, medium and close-up; keep screen direction consistent; each line of dialogue fits inside one shot.
Output only a table: Shot, Seconds, Shot type and camera, Characters, Action, Dialogue, Continuity note (clothes, props, time of day). No explanation.`,
  },
  {
    key: 'film-character-sheet', name: 'Character sheet', category: 'film',
    purpose: 'A turnaround image of one character for consistent faces across episodes',
    useIn: 'Flow Characters, Nano Banana, ChatGPT images', usesClientCard: false,
    fields: [NEED, { key: 'style', label: 'Style', type: 'select', options: ['Photorealistic', 'Semi-realistic animated', '3D animated (Pixar-like)', 'Anime', 'Illustrated'] }],
    body: `You write prompts for AI image tools.

CHARACTER: {{need}}
Style: {{style}}

Task: write ONE prompt for a character reference sheet.
Rules:
- Same person shown front, three-quarter and side, full body, plus one close-up of the face, on a plain light background.
- Exact face, hair, skin tone, build, outfit with colors and accessories.
- Even studio light. No text or labels.
- Maximum 100 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'film-location', name: 'Location set', category: 'film',
    purpose: 'A reusable reference image of a story location',
    useIn: 'Flow, Nano Banana, ChatGPT images', usesClientCard: false,
    fields: [NEED, { key: 'time', label: 'Time of day', type: 'select', options: ['Morning', 'Noon', 'Golden hour', 'Night', 'Rainy day'] }],
    body: `You write prompts for AI image tools.

LOCATION: {{need}}
Time of day: {{time}}

Task: write ONE prompt for an empty establishing image of this location, to reuse in many shots.
Rules: architecture, materials, props, colors, light, weather and era; wide eye-level view; no people, no text. Maximum 90 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'film-dialogue-clip', name: 'Talking scene clip', category: 'film',
    purpose: 'A video prompt where a character speaks with lip sync',
    useIn: 'Veo 3.1, Kling, Seedance', usesClientCard: false,
    fields: [NEED, REFS, { key: 'line', label: 'Exact line spoken', type: 'textarea', required: true }, VIDEO_TOOL],
    body: `You write prompts for AI video tools that generate speech.

SHOT: {{need}}
Reference images I will attach: {{refs}}
Line spoken: "{{line}}"
Tool: {{tool}}

Task: write ONE prompt for a talking shot.
Rules:
- Medium close-up, face clearly visible, mouth not covered.
- Say who speaks, to whom, the emotion and how they say it.
- Put the line in quotes exactly as given. Only one speaker talks.
- Quiet background sound only. No music, no subtitles.
- 8 seconds or less. Maximum 100 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'If the language comes out wrong, generate the shot silent and add the voice in editing.',
  },
  {
    key: 'film-continuity-check', name: 'Continuity check', category: 'film',
    purpose: 'Catch changes in faces, clothes and props between shots',
    useIn: 'Any AI that can see images (attach frames)', usesClientCard: false,
    fields: [{ ...NEED, label: 'What to check', placeholder: 'I will attach one frame from each shot of scene 3' }, BIBLE],
    body: `You are a script supervisor checking continuity in AI-made video.

TASK: {{need}}
SERIES PLAN:
{{bible}}

Compare the attached frames with each other and with the plan.
Output only a table: Shot, Problem (face, hair, outfit, prop, light, background), How bad (low, medium, high), Fix (one short line). If nothing is wrong, say "No issues". No explanation.`,
  },
  {
    key: 'film-trailer', name: 'Trailer or teaser', category: 'film',
    purpose: 'A 30 to 60 second trailer plan with lines and text cards',
    useIn: 'Read it, then run Video clip for each shot', usesClientCard: false,
    fields: [NEED, BIBLE, SECONDS],
    body: `You are a trailer editor.

SERIES OR FILM: {{need}}
SERIES PLAN:
{{bible}}
Length: {{seconds}} seconds

Task: plan a trailer that makes people subscribe.
Rules: hook in 3 seconds, rising tension, no ending spoilers, title card near the end, release line last.
Output only a table: Shot, Seconds, Visual, Line or sound, Text card. No explanation.`,
  },
  {
    key: 'film-poster', name: 'Poster or thumbnail', category: 'film',
    purpose: 'A YouTube thumbnail or film poster image',
    useIn: 'Nano Banana, ChatGPT images, Flow', usesClientCard: false,
    fields: [NEED, { key: 'format', label: 'Format', type: 'select', options: ['YouTube thumbnail 16:9', 'Poster 2:3', 'Instagram 4:5', 'Story 9:16'] }],
    body: `You write prompts for AI image tools.

POSTER: {{need}}
Format: {{format}}

Task: write ONE prompt for a striking poster image.
Rules: one clear focal character or moment, strong emotion on the face, high contrast, space left for a title (but no text in the image), readable at small size. Maximum 80 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Add the title yourself in Figma or Canva. AI text inside images is often misspelled.',
  },
  {
    key: 'film-score', name: 'Score or theme music', category: 'film',
    purpose: 'Mood music for a scene or a series theme',
    useIn: 'Lyria, Mureka, ElevenLabs Music', usesClientCard: false,
    fields: [NEED, SECONDS, { key: 'vocals', label: 'Vocals', type: 'select', options: ['Instrumental only', 'Humming only', 'With lyrics'] }],
    body: `You write prompts for AI music tools.

MUSIC FOR: {{need}}
Length: {{seconds}} seconds
Vocals: {{vocals}}

Task: write ONE music prompt.
Rules: genre, mood, tempo in BPM, 3 to 4 instruments, and how it changes over time. Original, not copying any known song or score. Maximum 70 words.

Output only the prompt. No explanation.`,
  },
]

// ── Product Videography ──────────────────────────────────────────────────────
const PRODUCT: PromptField = {
  key: 'product', label: 'Product (name, size, colors, material)', type: 'textarea', required: true,
  placeholder: '500 ml steel water bottle, matte black, gold logo',
}

const PRODUCT_T: PromptTemplate[] = [
  {
    key: 'product-shot-list', name: 'Product shot list', category: 'product',
    purpose: 'Plan a product video: hero, details, use and offer',
    useIn: 'Read it, then use the product image and clip templates', usesClientCard: true,
    fields: [NEED, PRODUCT, SECONDS, RATIO],
    body: `You are a product video director. Use the CLIENT CARD above.

MY NEED: {{need}}
PRODUCT: {{product}}
Length: {{seconds}} seconds
Size: {{ratio}}

Task: plan a product video.
Rules: hook in 2 seconds; show the product big and clear; one benefit per shot; a real-life use moment; end with price or offer and call to action.
Output only a table: Shot, Seconds, Visual, Camera move, Text (max 5 words). No explanation.`,
  },
  {
    key: 'product-packshot', name: 'Packshot image', category: 'product',
    purpose: 'A clean studio image of the product for ads and listings',
    useIn: 'Nano Banana, ChatGPT images, Flow', usesClientCard: true,
    fields: [PRODUCT, NEED, { key: 'bg', label: 'Background', type: 'select', options: ['Pure white', 'Soft gradient in brand color', 'Natural surface (wood, marble, stone)', 'Lifestyle blur'] }],
    body: `You write prompts for AI product photography. Use the CLIENT CARD above.

PRODUCT: {{product}}
MY NEED: {{need}}
Background: {{bg}}

Task: write ONE packshot prompt.
Rules: product centered and sharp; true colors and label shape kept exactly; soft studio light with a gentle reflection or shadow; 3/4 angle unless I say otherwise; no extra objects, hands or text. Maximum 70 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'Attach a real photo of the product as the reference so the label stays correct.',
  },
  {
    key: 'product-hero-clip', name: 'Hero product clip', category: 'product',
    purpose: 'A premium slow-motion or turntable shot of the product',
    useIn: 'Veo, Kling, Seedance', usesClientCard: true,
    fields: [PRODUCT, NEED, { key: 'move', label: 'Camera move', type: 'select', options: ['Slow 360 turntable', 'Slow push-in', 'Macro slide across details', 'Top-down reveal', 'Splash or pour in slow motion'] }, RATIO],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

PRODUCT: {{product}}
MY NEED: {{need}}
Camera move: {{move}}
Size: {{ratio}}

Task: write ONE hero shot prompt.
Rules: the product stays the same shape and label the whole time; premium studio or brand-color light; one camera move; 6 to 8 seconds; no hands, no text, no extra products. Maximum 90 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'product-lifestyle', name: 'Lifestyle scene', category: 'product',
    purpose: 'The product being used by a real-looking person in a real place',
    useIn: 'Veo, Kling, Seedance', usesClientCard: true,
    fields: [PRODUCT, NEED, REFS, RATIO],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

PRODUCT: {{product}}
SCENE: {{need}}
Reference images I will attach: {{refs}}
Size: {{ratio}}

Task: write ONE lifestyle shot prompt.
Rules: a believable local person and place from the Client Card; the product clearly visible and used correctly; natural light; one action; 8 seconds or less; no text or other brands. Maximum 100 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'product-ugc-script', name: 'UGC review script', category: 'product',
    purpose: 'A creator-style talking review script with shot notes',
    useIn: 'HeyGen, Arcads, or film a real person', usesClientCard: true,
    fields: [PRODUCT, NEED, SECONDS],
    body: `You write UGC (creator-style) ad scripts. Use the CLIENT CARD above.

PRODUCT: {{product}}
MY NEED: {{need}}
Length: {{seconds}} seconds

Task: write a natural, phone-filmed style review.
Rules: first line is a hook in the creator's own voice; one problem, the product as the fix, two real benefits, a soft call to action; everyday spoken language from the Client Card; no claims I did not give.
Output only a table: Seconds, Line spoken, What we see. No explanation.`,
  },
  {
    key: 'product-unboxing', name: 'Unboxing video', category: 'product',
    purpose: 'Satisfying unboxing shots, hands only',
    useIn: 'Veo, Kling, Seedance', usesClientCard: true,
    fields: [PRODUCT, NEED, RATIO],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

PRODUCT AND BOX: {{product}}
MY NEED: {{need}}
Size: {{ratio}}

Task: write 3 short shot prompts for an unboxing: opening the box, lifting the product out, a close look at the product.
Rules: top-down or 45-degree view; clean hands with natural nails; soft daylight on a neutral table; slow, satisfying movement; label and shape stay exact; each 6 seconds or less; maximum 70 words each.

Output only the 3 prompts, numbered. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'product-before-after', name: 'Before and after', category: 'product',
    purpose: 'Show the problem, then the result with the product',
    useIn: 'Veo, Kling, Seedance', usesClientCard: true,
    fields: [PRODUCT, NEED, RATIO],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

PRODUCT: {{product}}
BEFORE AND AFTER: {{need}}
Size: {{ratio}}

Task: write 2 matching shot prompts: BEFORE and AFTER.
Rules: same camera angle, place and light in both so the change is obvious; honest, believable result (no magic); 5 seconds each; maximum 70 words each.

Output only the 2 prompts labeled BEFORE and AFTER. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'product-food', name: 'Food video', category: 'product',
    purpose: 'Mouth-watering restaurant or bakery shots',
    useIn: 'Veo, Kling, Seedance', usesClientCard: true,
    fields: [{ ...PRODUCT, label: 'Dish (name, ingredients, plate)', placeholder: 'Malabar chicken biryani on a copper plate' }, NEED,
      { key: 'action', label: 'Action', type: 'select', options: ['Steam rising, slow push-in', 'Pour or drizzle', 'Spoon lifting a portion', 'Top-down table spread', 'Cooking on fire'] }, RATIO],
    body: `You write prompts for AI food videos. Use the CLIENT CARD above.

DISH: {{product}}
MY NEED: {{need}}
Action: {{action}}
Size: {{ratio}}

Task: write ONE food shot prompt.
Rules: real texture, glossy but natural; warm side light; shallow depth of field; authentic local serving style; one action; 6 to 8 seconds; no people's faces, no text. Maximum 80 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
  {
    key: 'product-fashion', name: 'Model wearing product', category: 'product',
    purpose: 'Jewellery, sarees, abayas, watches or clothing on a model',
    useIn: 'Nano Banana, Flow, Kling, Seedance', usesClientCard: true,
    fields: [PRODUCT, NEED, REFS, { key: 'output', label: 'Output', type: 'select', options: ['Image', 'Video clip'] }, RATIO],
    body: `You write prompts for AI fashion and jewellery content. Use the CLIENT CARD above.

PRODUCT: {{product}}
MY NEED: {{need}}
Reference images I will attach: {{refs}}
Output: {{output}}
Size: {{ratio}}

Task: write ONE prompt.
Rules: the product is the hero and keeps its exact design, metal or fabric, and color; a model natural to the Client Card audience; elegant pose; soft beauty light; close enough to see detail; for video one slow move under 8 seconds. Maximum 90 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
  },
]

// ── Agency Services ──────────────────────────────────────────────────────────
const AGENCY: PromptTemplate[] = [
  {
    key: 'agency-offer-reel', name: 'Offer or sale reel', category: 'agency',
    purpose: 'Supermarket, shop or restaurant offer reel from a price list',
    useIn: 'Read it, then use clip and text templates', usesClientCard: true,
    fields: [NEED, { key: 'items', label: 'Offer items and prices', type: 'textarea', required: true, placeholder: 'Paste the price list' }, { key: 'dates', label: 'Offer dates', type: 'text' }, SECONDS],
    body: `You are a retail ad creative director. Use the CLIENT CARD above.

MY NEED: {{need}}
OFFER ITEMS:
{{items}}
Dates: {{dates}}
Length: {{seconds}} seconds

Task: plan a fast, energetic offer reel.
Rules: pick the 5 to 8 strongest deals; one deal per beat of 2 to 3 seconds; big price text; shop name and dates at the end; prices exactly as given.
Output only a table: Beat, Seconds, Product shot, Text on screen, Voice line (short). No explanation.`,
  },
  {
    key: 'agency-festival-greeting', name: 'Festival greeting', category: 'agency',
    purpose: 'Onam, Eid, Vishu, Christmas, Diwali or New Year greeting video',
    useIn: 'Veo, Kling, Seedance', usesClientCard: true,
    fields: [{ key: 'festival', label: 'Festival', type: 'select', required: true, options: ['Onam', 'Vishu', 'Eid al-Fitr', 'Eid al-Adha', 'Ramadan', 'Christmas', 'Diwali', 'New Year', 'Independence Day', 'Republic Day'] }, NEED, RATIO],
    body: `You write prompts for AI video tools. Use the CLIENT CARD above.

FESTIVAL: {{festival}}
MY NEED: {{need}}
Size: {{ratio}}

Task: write ONE 8-second greeting shot prompt.
Rules: authentic, respectful festival details for the Client Card location; warm, joyful mood; brand colors where natural; leave the lower third clean for a greeting text and logo; no text in the video. Maximum 90 words.
Then write the greeting line in the Client Card language (max 8 words).

Output only the prompt, the "Avoid:" line, and the greeting line. No explanation.`,
  },
  {
    key: 'agency-real-estate', name: 'Property walkthrough', category: 'agency',
    purpose: 'Villa, flat or plot tour plan with shot prompts',
    useIn: 'Real footage plan or Veo, Kling', usesClientCard: true,
    fields: [NEED, { key: 'property', label: 'Property details', type: 'textarea', required: true, placeholder: '3BHK villa, 2200 sq ft, pool, Kozhikode' }, SECONDS, RATIO],
    body: `You are a real estate video director. Use the CLIENT CARD above.

MY NEED: {{need}}
PROPERTY: {{property}}
Length: {{seconds}} seconds
Size: {{ratio}}

Task: plan a walkthrough that sells the lifestyle.
Rules: start with the best exterior or view; move room to room in a logical path; smooth gimbal-style moves; golden-hour or bright daylight; end with price, location and call to action. Only features I listed.
Output only a table: Shot, Seconds, Room or area, Camera move, Text (max 5 words). No explanation.`,
  },
  {
    key: 'agency-event-highlight', name: 'Event highlight edit', category: 'agency',
    purpose: 'Edit plan for a wedding or event from real footage',
    useIn: 'Your editor (Premiere, CapCut, DaVinci)', usesClientCard: true,
    fields: [NEED, { key: 'footage', label: 'Footage you have', type: 'textarea', placeholder: 'Bride entry, stage, family, food, dance, 2 hours raw' }, SECONDS, { key: 'song', label: 'Music feel', type: 'text' }],
    body: `You are a wedding and event film editor. Use the CLIENT CARD above.

MY NEED: {{need}}
FOOTAGE I HAVE: {{footage}}
Length: {{seconds}} seconds
Music feel: {{song}}

Task: plan the highlight edit.
Rules: emotional open, build, peak moment, calm close; cut on the beat; mix wide, detail and reaction shots; family and emotion over decoration.
Output only a table: Part, Seconds, Clips to use, Transition, Music cue. No explanation.`,
  },
  {
    key: 'agency-explainer', name: 'Explainer video', category: 'agency',
    purpose: 'Explain a service, app or process simply in 60 to 90 seconds',
    useIn: 'Read it, then voice, text and motion templates', usesClientCard: true,
    fields: [NEED, SECONDS, { key: 'style', label: 'Style', type: 'select', options: ['Motion graphics', 'Real footage', 'AI video', 'Presenter on camera'] }],
    body: `You are an explainer video writer. Use the CLIENT CARD above.

WHAT TO EXPLAIN: {{need}}
Length: {{seconds}} seconds
Style: {{style}}

Task: write the explainer.
Rules: problem, solution, how it works in 3 steps, one proof point, call to action; simple words a local customer understands; Client Card language.
Output only a table: Seconds, Voice line, Visual. No explanation.`,
  },
  {
    key: 'agency-brand-film', name: 'Brand story film', category: 'agency',
    purpose: 'Founder story or about-us film that builds trust',
    useIn: 'Read it, then shot and voice templates', usesClientCard: true,
    fields: [NEED, { key: 'facts', label: 'Real facts (year started, people, milestones)', type: 'textarea' }, SECONDS],
    body: `You are a brand film writer. Use the CLIENT CARD above.

MY NEED: {{need}}
REAL FACTS: {{facts}}
Length: {{seconds}} seconds

Task: write a brand story film.
Rules: open on a human moment; show where they started, what they care about, who they serve; use only the facts given; end on a promise and the brand name.
Output only a table: Seconds, Voice line, Visual (real footage or AI). No explanation.`,
  },
  {
    key: 'agency-reel-calendar', name: '30-day reel plan', category: 'agency',
    purpose: 'A month of reel ideas for a client',
    useIn: 'Social calendar', usesClientCard: true,
    fields: [NEED, { key: 'count', label: 'Number of reels', type: 'number', placeholder: '12' }, { key: 'month', label: 'Month', type: 'text', placeholder: 'November 2026' }],
    body: `You are a social media strategist. Use the CLIENT CARD above.

MY NEED: {{need}}
Reels: {{count}}
Month: {{month}}

Task: plan the month's reels.
Rules: mix offers, behind the scenes, customer stories, tips and trends; include local festivals and dates in that month; each reel 15 to 30 seconds and doable with AI or a phone.
Output only a table: Date, Reel idea, Hook (first line), Format (AI, phone, motion), Call to action. No explanation.`,
  },
  {
    key: 'agency-logo-reveal', name: 'Logo reveal', category: 'agency',
    purpose: 'A short animated logo intro or outro',
    useIn: 'Veo, Kling (image to video), After Effects brief', usesClientCard: true,
    fields: [NEED, { key: 'logo', label: 'Logo description', type: 'text', required: true, placeholder: 'Red star with wave, word SEASTAR in gold' }, { key: 'effect', label: 'Effect', type: 'select', options: ['Light sweep', 'Particles forming', 'Gold foil shine', 'Ink or smoke', '3D rotate', 'Minimal fade'] }],
    body: `You write prompts for logo animations. Use the CLIENT CARD above.

LOGO: {{logo}}
MY NEED: {{need}}
Effect: {{effect}}

Task: write ONE prompt for a 4-second logo reveal, starting from the attached logo image.
Rules: the logo's shape, letters and colors must not change; brand-color background; the logo ends sharp and still in the center for the last second. Maximum 70 words.

Output only the prompt. ${AVOID_LINE} No explanation.`,
    tip: 'AI tools often bend letters. If it does, animate only the background and lay the real logo file on top.',
  },
  {
    key: 'agency-avatar-presenter', name: 'Presenter or avatar script', category: 'agency',
    purpose: 'A talking-head script for a presenter, owner or AI avatar',
    useIn: 'HeyGen, Arcads, or a real person', usesClientCard: true,
    fields: [NEED, SECONDS, { key: 'who', label: 'Who speaks', type: 'text', placeholder: 'Owner, friendly, mid-40s' }],
    body: `You write presenter scripts. Use the CLIENT CARD above.

MY NEED: {{need}}
Length: {{seconds}} seconds
Speaker: {{who}}

Task: write a direct-to-camera script.
Rules: speak to one person ("you"); hook first; short sentences; Client Card language; mark [pause] where needed; end with one clear action.
Output only the script, then one line with total words. No explanation.`,
  },
  {
    key: 'agency-testimonial-questions', name: 'Testimonial interview', category: 'agency',
    purpose: 'Questions that get real, usable customer testimonials',
    useIn: 'Shoot day with a customer', usesClientCard: true,
    fields: [NEED],
    body: `You are a documentary interviewer. Use the CLIENT CARD above.

MY NEED: {{need}}

Task: write interview questions for a customer testimonial.
Rules: 8 open questions (no yes/no); start easy, then the problem before, the experience, the result, and who they would recommend it to; one follow-up for each; tell them to answer in full sentences.
Output only the numbered questions with follow-ups. No explanation.`,
  },
  {
    key: 'agency-caption-hashtags', name: 'Caption and hashtags', category: 'agency',
    purpose: 'Post caption, hashtags and first comment for a finished video',
    useIn: 'Instagram, Facebook, YouTube Shorts', usesClientCard: true,
    fields: [NEED, { key: 'platform', label: 'Platform', type: 'select', options: ['Instagram Reel', 'Facebook', 'YouTube Shorts', 'WhatsApp Status'] }],
    body: `You write social media captions. Use the CLIENT CARD above.

THE VIDEO: {{need}}
Platform: {{platform}}

Task: write the post.
Rules: first line is a hook under 10 words; 2 to 4 short lines; offer and phone number; Client Card language with an English line if useful; 8 to 12 hashtags mixing local and niche.
Output only the caption, then the hashtags. No explanation.`,
  },
  {
    key: 'agency-subtitles', name: 'Subtitles and translation', category: 'agency',
    purpose: 'Timed subtitles or a translation of a script',
    useIn: 'CapCut, Premiere, YouTube (SRT)', usesClientCard: false,
    fields: [{ ...NEED, label: 'Paste the script or transcript' }, { key: 'to', label: 'Translate to', type: 'select', options: ['Same language', 'English', 'Malayalam', 'Arabic', 'Hindi', 'Tamil'] }],
    body: `You are a subtitle editor.

SCRIPT:
{{need}}
Language: {{to}}

Task: make subtitles.
Rules: max 2 lines of 32 characters each; break at natural pauses; keep names, prices and phone numbers exact; natural, not word-for-word.
Output only SRT format with estimated times. No explanation.`,
  },
  // ── From saved reels (Dec 2026) ──
  {
    key: 'agency-reel-hooks', name: 'Reel hooks: score and rewrite', category: 'agency',
    purpose: 'Score the first 2 seconds of a reel and get stronger hooks',
    useIn: 'ChatGPT, Claude or Gemini', usesClientCard: true,
    fields: [
      { key: 'topic', label: 'What the reel is about', type: 'text', required: true, placeholder: 'Our new chicken mandi family pack' },
      { key: 'hooks', label: 'Hooks you have now (one per line)', type: 'textarea', placeholder: 'Hungry?\nTry our new mandi' },
      { key: 'language', label: 'Language', type: 'select', options: ['English', 'Malayalam', 'Manglish', 'Malayalam + English', 'Arabic', 'Hindi'] },
    ],
    body: `You are a short-video editor who writes scroll-stopping openings. Use the CLIENT CARD above.

REEL TOPIC: {{topic}}
CURRENT HOOKS:
{{hooks}}
Language: {{language}}

Task: score the current hooks and write better ones.
Rules:
- Score each current hook from 1 to 10 for clarity, curiosity and how specific it is, with one line on why.
- Then 6 new hooks, each a different type: question, bold claim, number, mistake, before and after, local or festival.
- Each hook has the spoken line (8 words or fewer) and the on-screen text (5 words or fewer).
- No clickbait the reel cannot deliver; prices and facts only as given.

Output only the scores table, then the new hooks table (Type, Spoken, On screen). No explanation.`,
    tip: 'Film two openings for the same reel and post the stronger one; the rest of the reel stays the same.',
  },
  {
    key: 'agency-instagram-audit', name: 'Instagram account audit', category: 'agency',
    purpose: 'Check a client’s Instagram profile and recent posts, and list the fixes that matter most',
    useIn: 'ChatGPT, Claude or Gemini', usesClientCard: true,
    fields: [
      { key: 'profile', label: 'Bio, highlights and link', type: 'textarea', required: true, placeholder: 'Paste the bio, the highlight names and the link in bio' },
      { key: 'posts', label: 'Last 12 posts', type: 'textarea', required: true,
        placeholder: 'One per line: date, reel or post, topic, views, likes, saves, shares',
        help: 'Copy the numbers from Professional dashboard or the client’s Social page.' },
      { key: 'goal', label: 'What the account is for', type: 'select', options: ['Walk-in customers', 'WhatsApp orders', 'Calls and bookings', 'Brand awareness', 'Online sales'] },
    ],
    body: `You are an Instagram growth consultant for local businesses. Use the CLIENT CARD above.

PROFILE:
{{profile}}
LAST 12 POSTS:
{{posts}}
Goal: {{goal}}

Task: audit the account.
Rules:
- Score from 1 to 10, with one line each: bio and name, highlights, look of the grid, content mix, hooks and first frames, captions and calls to action, posting rhythm, what the numbers say.
- Name the 2 best and 2 weakest posts and why, from the numbers given.
- Then the top 5 fixes, most impact first, each doable this week.
- Then a 2-week test: what to post, how often, and which number should go up.
- Use only the numbers given; never invent figures.

Output only the scores table, then the best and weakest posts, the 5 fixes and the 2-week test. No explanation.`,
    tip: 'Run it again after the 2-week test with the new numbers, and keep both answers in the Library.',
  },
  {
    key: 'agency-2d-to-3d', name: '2D plan or sketch to 3D', category: 'agency',
    purpose: 'A 3D render from a floor plan, room sketch, product drawing or flat logo',
    useIn: 'ChatGPT images or Gemini — attach the drawing', usesClientCard: false,
    direct: true,
    fields: [
      { key: 'what', label: 'What the drawing is', type: 'select', required: true, attach: true,
        options: ['Floor plan to a 3D top view', 'Room sketch to an interior render', 'Shop front sketch to a render', 'Product drawing to a 3D product', 'Flat logo to a 3D logo'],
        help: 'Add the drawing here and attach it in the AI tool too.' },
      { key: 'style', label: 'Style and materials', type: 'text', placeholder: 'Modern Kerala home, teak wood, white walls, warm light' },
      RATIO,
    ],
    defaults: { ratio: '16:9 wide' },
    body: `Turn the attached drawing into a 3D image: {{what}}.
Style and materials: {{style}}
Size: {{ratio}}

Rules:
- Follow the drawing exactly: the same walls, rooms, openings, proportions and positions. Do not add rooms, floors or parts that are not drawn.
- Realistic materials, one natural light direction and soft shadows.
- No people, no text, no labels, no watermark.

Output only the image.`,
    tip: 'For a client presentation, make the top view first, then one render per room from the same plan.',
  },
]

// ── Fix & Reuse ──────────────────────────────────────────────────────────────
// ── Business & Marketing ────────────────────────────────────────────────────
// Branding, websites, Meta ad copy and the messages around client work. These
// are answered in a chat AI, except the logo mockup, which goes straight into
// an image tool with the logo attached.
const LANGUAGE: PromptField = {
  key: 'language', label: 'Language', type: 'select', options: ['English', 'Malayalam', 'Manglish', 'Malayalam + English', 'Arabic', 'Hindi'],
}

const BUSINESS: PromptTemplate[] = [
  {
    key: 'business-brand-names', name: 'Brand name ideas', category: 'business',
    purpose: 'Name and tagline ideas for a new shop, product or brand',
    useIn: 'ChatGPT, Claude or Gemini', usesClientCard: true,
    fields: [
      { ...NEED, placeholder: 'A new bakery in Kondotty for young families, modern but local' },
      { key: 'style', label: 'Name style', type: 'select', options: ['Modern English', 'Malayalam word', 'Arabic touch', 'Short and catchy', 'Premium', 'Any'] },
      { key: 'avoid', label: 'Names or words not to use', type: 'text' },
    ],
    body: `You are a brand naming expert. Use the CLIENT CARD above.

MY NEED: {{need}}
Name style: {{style}}
Do not use: {{avoid}}

Task: suggest 10 brand names, each with a tagline.
Rules:
- Easy to say and spell for local customers; 1 to 3 words.
- Fits the business, the place and the audience.
- No famous brand names, and no word with a bad meaning in Malayalam, English, Arabic or Hindi.
- Tagline of 3 to 6 words, in the Client Card language when one is given.
- Mark your top 3 with ★.

Output only a numbered list: Name — Tagline — one-line reason. No explanation.`,
    tip: 'Before the client decides, check the Instagram handle, the .com or .in domain and the trademark search.',
  },
  {
    key: 'business-logo-concepts', name: 'Logo concepts', category: 'business',
    purpose: 'Three logo directions, each with a ready image prompt',
    useIn: 'ChatGPT images, Ideogram or Recraft', usesClientCard: true,
    fields: [
      { ...NEED, placeholder: 'Elegant perfume brand for gifting, gold and deep brown' },
      { key: 'name', label: 'Exact name on the logo', type: 'text', required: true, placeholder: 'Elara Luxe' },
      { key: 'tagline', label: 'Tagline on the logo', type: 'text' },
      { key: 'type', label: 'Logo type', type: 'select', options: ['Wordmark (name only)', 'Icon and name', 'Emblem or badge', 'Monogram (letters)', 'Any'] },
    ],
    body: `You are a senior logo designer. Use the CLIENT CARD above.

MY NEED: {{need}}
Exact name: {{name}}
Tagline: {{tagline}}
Logo type: {{type}}

Task: give 3 different logo directions, each with an image prompt.
Rules:
- Each direction: a 2-word title, the idea in one line, 2 colours with hex codes, the font style.
- Image prompt: flat vector logo on a plain white background, centred, no mockup, no shadow, no other text; the name spelled exactly as given, in double quotes.
- Simple enough to work small and in one colour.
- No copy of a known brand's logo.
- Maximum 70 words per image prompt.

Output only the 3 directions, each as: Title, Idea, Colours, Font, Image prompt. No explanation.`,
    tip: 'AI tools still misspell names now and then: check every letter, and redraw the chosen one in Illustrator or Figma.',
  },
  {
    key: 'business-logo-mockup', name: 'Logo mockup', category: 'business',
    purpose: 'A photo-real mockup of the client’s logo on a signboard, card, bag or cup',
    useIn: 'ChatGPT images or Gemini — with the logo attached', usesClientCard: true,
    cardKeys: ['brand', 'look', 'colors'], direct: true,
    fields: [
      { key: 'place', label: 'Where the logo goes', type: 'select', required: true, attach: true,
        options: ['Shop signboard', 'Business card', 'Paper bag', 'Coffee cup', 'T-shirt', 'Delivery box', 'Glass door sticker', 'Instagram profile picture'],
        help: 'Attach the logo file in the image tool too.' },
      { key: 'mood', label: 'Mood and setting', type: 'text', placeholder: 'Warm evening light, premium street' },
      RATIO,
    ],
    body: `Use the CLIENT CARD above. I am attaching the logo.

Make a photo-real mockup of the attached logo on a {{place}}.
Mood and setting: {{mood}}
Size: {{ratio}}

Rules: place the attached logo exactly as it is, never redraw, recolour, stretch or restyle it; the logo is the hero and sharp; real material, light and shadow; a clean setting with no other brands or text; brand colours in the surroundings only where natural.
Output only the image.`,
  },
  {
    key: 'business-website-copy', name: 'Website page text', category: 'business',
    purpose: 'Headline, sections, button and SEO lines for one page of a website',
    useIn: 'Website builder, Figma or the developer', usesClientCard: true,
    fields: [
      { key: 'page', label: 'Page', type: 'select', required: true, options: ['Home', 'About us', 'Services', 'One service', 'Contact', 'Offer landing page'] },
      { ...NEED, placeholder: 'Real facts: services, years in business, areas served, what makes them different' },
      { key: 'cta', label: 'Main button goal', type: 'select', options: ['WhatsApp chat', 'Call now', 'Book a visit', 'Get a quote', 'Order online'] },
    ],
    body: `You are a website copywriter for local businesses. Use the CLIENT CARD above.

PAGE: {{page}}
MY NEED: {{need}}
Main button: {{cta}}

Task: write the text for this one page.
Rules:
- A headline of 8 words or fewer and a one-line subheading.
- 3 to 5 short sections, each a heading and 2 or 3 sentences.
- Simple words a local customer understands; the Client Card language for the visible text.
- Only facts I gave or the Client Card has; write [ADD] where a fact is missing.
- End with the main button text (2 to 4 words).
- An SEO title (max 60 characters) and a meta description (max 155 characters) naming the business and the place.

Output only the page text with clear labels. No explanation.`,
  },
  {
    key: 'business-landing-page', name: 'Landing page build prompt', category: 'business',
    purpose: 'A prompt that builds a one-page, mobile-first website in an AI site builder',
    useIn: 'Lovable, v0, Bolt, Framer AI or Claude', usesClientCard: true,
    fields: [
      { ...NEED, placeholder: 'One page for the Onam offer, with the menu and a booking button' },
      { key: 'sections', label: 'Sections you want', type: 'textarea', placeholder: 'Hero, offer, menu, gallery, reviews, location, WhatsApp' },
      { key: 'copy', label: 'Page text (paste from Website page text)', type: 'textarea' },
    ],
    body: `You write prompts for AI website builders. Use the CLIENT CARD above.

MY NEED: {{need}}
Sections: {{sections}}
PAGE TEXT:
{{copy}}

Task: write ONE build prompt for a single-page, mobile-first website.
Rules:
- Name each section in order with its content and layout.
- Brand colours as hex codes; one heading font and one body font from Google Fonts (a Malayalam font when Malayalam text is used).
- A sticky WhatsApp or call button with the real number from the Client Card.
- Fast to load, large tap targets, easy to read on a small phone.
- Use the page text exactly; write [ADD] where content is missing; no invented prices, reviews or claims.
- Maximum 250 words.

Output only the build prompt. No explanation.`,
  },
  {
    key: 'business-google-post', name: 'Google Business post', category: 'business',
    purpose: 'An update, offer or event post for the Google Business Profile',
    useIn: 'Google Business Profile', usesClientCard: true,
    fields: [
      { key: 'kind', label: 'Post type', type: 'select', required: true, options: ['Update', 'Offer', 'Event'] },
      NEED,
      { key: 'dates', label: 'Offer or event dates', type: 'text' },
    ],
    body: `You write Google Business Profile posts for local shops. Use the CLIENT CARD above.

POST TYPE: {{kind}}
MY NEED: {{need}}
Dates: {{dates}}

Task: write one post.
Rules:
- 80 to 150 words, plain and friendly.
- Name the business, the area and the service people search for in the first sentence.
- Prices, dates and phone exactly as given; nothing invented.
- No hashtags, and 2 emoji at most.
- A short title (max 58 characters) for Offer and Event posts.
- End with one button: Call now, Book, Order online or Learn more.

Output only the title (when needed), the post and the button. No explanation.`,
    tip: 'Post once a week with a real photo: regular posts help the shop show up in Google Maps.',
  },
  {
    key: 'business-meta-ad-copy', name: 'Meta ad copy', category: 'business',
    purpose: 'Primary texts, headlines, descriptions and the button for a Facebook or Instagram ad',
    useIn: 'Meta Ads Manager', usesClientCard: true,
    fields: [
      { ...NEED, placeholder: 'Weekend fish offer, get people to message on WhatsApp' },
      { key: 'objective', label: 'Ad goal', type: 'select', options: ['Messages (WhatsApp)', 'Calls', 'Lead form', 'Website visits', 'Store visits', 'Reach and awareness'] },
      { key: 'angle', label: 'Angle', type: 'select', options: ['Offer and price', 'Problem and solution', 'Trust and reviews', 'Festival', 'New launch', 'Any'] },
    ],
    body: `You are a Meta ads copywriter for local businesses. Use the CLIENT CARD above.

MY NEED: {{need}}
Ad goal: {{objective}}
Angle: {{angle}}

Task: write the texts for one ad.
Rules:
- 3 primary texts of 40 to 90 words, each with a different hook in its first 125 characters.
- 5 headlines of 40 characters or fewer.
- 2 descriptions of 25 characters or fewer.
- One call-to-action button from Meta's list that fits the goal.
- The Client Card language; prices, dates and phone exactly as given.
- Nothing Meta rejects: no "guaranteed", and nothing about the reader's health, money or personal traits.

Output only the labelled lists. No explanation.`,
  },
  {
    key: 'business-meta-ad-plan', name: 'Meta ad setup plan', category: 'business',
    purpose: 'Goal, audience, budget and placements for one ad campaign',
    useIn: 'Meta Ads Manager', usesClientCard: true,
    fields: [
      NEED,
      { key: 'budget', label: 'Total budget and days', type: 'text', required: true, placeholder: '₹3,000 for 7 days' },
      { key: 'area', label: 'Area to target', type: 'text', placeholder: '15 km around Kondotty' },
    ],
    body: `You are a Meta ads specialist for small local businesses. Use the CLIENT CARD above.

MY NEED: {{need}}
Budget: {{budget}}
Area: {{area}}

Task: plan one campaign I can set up today.
Rules:
- The campaign objective and where people land (WhatsApp, calls, form or website).
- 1 or 2 ad sets: location and radius, age range, gender only if the business needs it, 3 to 6 interests or Advantage+ audience, language.
- The daily budget of each ad set from my total, and how many ads in each.
- Placements: Advantage+ unless there is a clear reason not to.
- Use only my budget; no promised results.

Output only a short table per ad set, then 3 bullets on what to check on day 3 and when to stop or scale. No explanation.`,
  },
  {
    key: 'business-whatsapp-broadcast', name: 'WhatsApp broadcast', category: 'business',
    purpose: 'A short offer or update message for the customer broadcast list',
    useIn: 'WhatsApp Business', usesClientCard: true,
    fields: [
      NEED,
      { key: 'items', label: 'Offer items and prices', type: 'textarea', placeholder: 'Paste the price list' },
      { key: 'dates', label: 'Valid dates', type: 'text' },
    ],
    body: `You write WhatsApp broadcast messages for local shops. Use the CLIENT CARD above.

MY NEED: {{need}}
ITEMS:
{{items}}
Valid: {{dates}}

Task: write one broadcast message.
Rules:
- 40 to 90 words; the first line is the hook and reads well in the notification.
- The Client Card language; friendly, like the shop owner talking.
- Prices and dates exactly as given; 5 emoji at most; *bold* only for the offer.
- End with how to order (reply, call or visit) and the phone or location.
- Last line: "Reply STOP to stop these messages", in the same language.

Output only the message. No explanation.`,
  },
  {
    key: 'business-review-reply', name: 'Reply to a review', category: 'business',
    purpose: 'A polite reply to a Google or Facebook review, good or bad',
    useIn: 'Google Business Profile or Facebook', usesClientCard: true,
    fields: [
      { key: 'review', label: 'Paste the review', type: 'textarea', required: true },
      { key: 'facts', label: 'What really happened (for a bad review)', type: 'textarea' },
    ],
    body: `You reply to customer reviews for a local business. Use the CLIENT CARD above.

REVIEW:
{{review}}
WHAT REALLY HAPPENED: {{facts}}

Task: write one reply.
Rules:
- The same language as the review; 30 to 70 words.
- Thank them by first name if given, and mention one detail from their review.
- For a bad review: sorry for the experience, no arguing or blaming, one line on what will change, and an invitation to call or message so it can be put right.
- Never share private details or offer money in public.

Output only the reply. No explanation.`,
  },
  {
    key: 'business-lead-followup', name: 'Lead follow-up', category: 'business',
    purpose: 'A follow-up to someone who asked about Cirqle’s services but went quiet',
    useIn: 'WhatsApp or email', usesClientCard: false,
    fields: [
      { key: 'lead', label: 'Who and what they asked about', type: 'textarea', required: true, placeholder: 'Rashid, Hyper Mart Kondotty, asked for the flyer price 5 days ago' },
      { key: 'sent', label: 'What we sent before', type: 'textarea' },
      { key: 'step', label: 'Which follow-up', type: 'select', options: ['First (after 2 days)', 'Second (after 5 days)', 'Last one'] },
      LANGUAGE,
    ],
    body: `You write sales follow-ups for Cirqle Works, a creative and marketing agency.

LEAD: {{lead}}
SENT BEFORE: {{sent}}
Follow-up: {{step}}
Language: {{language}}

Task: write one follow-up message.
Rules:
- 25 to 60 words, warm and short, with no pressure or guilt.
- Refer to what they asked, and add one new useful thing: a sample idea, a quick tip or a small benefit.
- End with one easy question (yes or no, or pick a time).
- The last one closes politely and leaves the door open.
- No invented discounts or deadlines.

Output only the message. No explanation.`,
  },
  {
    key: 'business-proposal', name: 'Service proposal', category: 'business',
    purpose: 'A simple one-page proposal and quotation for a new client',
    useIn: 'Docs, PDF or WhatsApp', usesClientCard: true,
    fields: [
      { ...NEED, placeholder: 'Monthly social media for a supermarket: 12 posters and 4 reels' },
      { key: 'services', label: 'Services and prices', type: 'textarea', required: true, placeholder: 'Social media management ₹15,000 a month; 4 reels ₹8,000' },
      { key: 'terms', label: 'Payment terms', type: 'text', placeholder: '50% advance, the rest on delivery' },
    ],
    body: `You write simple proposals for Cirqle Works, a creative and marketing agency. Use the CLIENT CARD above for the client.

MY NEED: {{need}}
SERVICES AND PRICES:
{{services}}
Terms: {{terms}}

Task: write a one-page proposal.
Rules:
- Sections: What you need, What we will do, Deliverables (a table: item, quantity, timeline), Price, Next step.
- Plain words for a local business owner; no jargon.
- Only the services, prices and terms I gave, written exactly; nothing invented.
- Under 300 words.

Output only the proposal. No explanation.`,
  },
  {
    key: 'business-monthly-report', name: 'Monthly client report', category: 'business',
    purpose: 'A one-minute monthly report from the numbers, with next month’s plan',
    useIn: 'WhatsApp, email or PDF', usesClientCard: true,
    fields: [
      { key: 'numbers', label: 'This month’s numbers', type: 'textarea', required: true, placeholder: 'Reach 45k, followers +320, 18 WhatsApp leads, ad spend ₹4,200' },
      { key: 'last', label: 'Last month’s numbers', type: 'textarea' },
      { key: 'done', label: 'Work done', type: 'textarea', placeholder: '12 posters, 4 reels, Onam campaign' },
      { key: 'notes', label: 'Anything else to say', type: 'textarea' },
    ],
    body: `You write monthly reports for a marketing agency's clients. Use the CLIENT CARD above.

THIS MONTH: {{numbers}}
LAST MONTH: {{last}}
WORK DONE: {{done}}
Notes: {{notes}}

Task: write a short report the business owner reads in one minute.
Rules:
- Open with the single best result in one line.
- A table: Number, This month, Last month, Change (only numbers I gave; leave out the last two columns if last month is empty).
- 3 bullets on what worked and 2 on what to improve, in plain words.
- 3 bullets for next month's plan, tied to the Client Card goal.
- No invented numbers.

Output only the report. No explanation.`,
  },
  {
    key: 'business-doc-checklist', name: 'Documents checklist', category: 'business',
    purpose: 'A WhatsApp list of the documents a client must send for a tax or company filing',
    useIn: 'WhatsApp or email', usesClientCard: false,
    fields: [
      { key: 'work', label: 'Filing', type: 'select', required: true, options: ['Income tax return (salaried)', 'Income tax return (business)', 'TDS return', 'Advance tax', 'MCA annual filing', 'New company or LLP', 'Other'] },
      { key: 'client', label: 'Client and situation', type: 'textarea', placeholder: 'Shop owner, proprietorship, has a home loan' },
      { key: 'due', label: 'Due date (from the official site)', type: 'text' },
      LANGUAGE,
    ],
    body: `You help an accounts and compliance team collect documents from clients.

FILING: {{work}}
CLIENT: {{client}}
Due date: {{due}}
Language: {{language}}

Task: write one WhatsApp message listing the documents to send.
Rules:
- A friendly opening line, then a numbered list of documents in plain words, with no section numbers or jargon.
- Only documents this filing and this client usually need; mark the optional ones "(if any)".
- Ask for clear photos or PDFs, one file per document.
- Give the due date only if I gave it; never invent a date.
- Under 120 words.

Output only the message. No explanation.`,
    tip: 'Due dates change: check the Income Tax or MCA site before you fill the date.',
  },
  // ── From saved reels (Dec 2026) ──
  {
    key: 'business-search-visibility', name: 'Google and AI search check (SEO + GEO)', category: 'business',
    purpose: 'Check whether Google and AI assistants like ChatGPT find the business, and what to fix first',
    useIn: 'ChatGPT, Claude, Gemini or Perplexity with web search on', usesClientCard: true,
    web: true,
    fields: [
      { key: 'website', label: 'Website and Google Business Profile link', type: 'text', placeholder: 'https://example.in, maps.app.goo.gl/…' },
      { key: 'searches', label: 'What customers search for', type: 'textarea', required: true, placeholder: 'best supermarket in Kondotty\nhome delivery groceries Malappuram' },
      { key: 'competitors', label: 'Main competitors (optional)', type: 'text' },
    ],
    body: `You are a local SEO and AI-search (GEO) consultant. Use the CLIENT CARD above. Use live web search for everything below; say "could not check" where you cannot.

WEBSITE AND PROFILE: {{website}}
CUSTOMER SEARCHES:
{{searches}}
COMPETITORS: {{competitors}}

Task: check how visible this business is on Google and in AI answers, and what to fix.
Check:
- Google Business Profile: category, hours, photos, posts, reviews and rating compared with the competitors.
- The same name, address and phone everywhere (website, Facebook, Instagram, directories).
- Website: page titles, a clear page per service and place, mobile speed, LocalBusiness schema, and whether Google has indexed it.
- AI answers: for each search above, would ChatGPT, Gemini or Perplexity name this business? Which businesses and sources do they name instead?
Rules: only what you found today; no promised rankings.

Output only a table (Area, What we found, Fix, Impact high/medium/low), then the top 5 fixes in order, then 4 things to repeat every month. No explanation.`,
    tip: 'Do this before and 60 days after the fixes: the difference is a strong case study for the client.',
  },
  {
    key: 'business-new-business-outreach', name: 'Outreach to a new business', category: 'business',
    purpose: 'A first WhatsApp message, two follow-ups and a call opener for a shop that could use Cirqle',
    useIn: 'WhatsApp or a phone call', usesClientCard: false,
    fields: [
      { key: 'business', label: 'The business and how we found it', type: 'textarea', required: true, placeholder: 'Classic Vision Opticals, Wandoor, new shop opened this week (seen in local news)' },
      { key: 'service', label: 'What to offer first', type: 'select', options: ['Weekly offer flyers', 'Monthly social media', 'Opening or festival poster', 'Meta ads for walk-ins', 'Website and Google profile', 'Branding and logo'] },
      { key: 'proof', label: 'Similar work to mention (optional)', type: 'text', placeholder: 'Flyers for 20+ supermarkets in Malappuram' },
      { key: 'language', label: 'Language', type: 'select', options: ['English', 'Malayalam', 'Manglish', 'Malayalam + English', 'Arabic', 'Hindi'] },
    ],
    body: `You write friendly sales messages for Cirqle Works, a creative and marketing agency.

THE BUSINESS: {{business}}
OFFER FIRST: {{service}}
SIMILAR WORK: {{proof}}
Language: {{language}}

Task: write a short outreach set.
Rules:
- First message: 35 to 60 words; congratulate or notice something real about them, one clear idea that helps them, and one easy question. No price list, no attachments.
- Follow-up 1 (after 2 days) and follow-up 2 (after 5 days): 20 to 40 words each, each adding one new useful thing.
- A 30-second phone opener for the same offer.
- Warm and respectful; no pressure, no invented discounts or deadlines, no claims about other clients' results.

Output only the four parts, labelled. No explanation.`,
    tip: 'Add the business to Leads or Field Marketing first, so the follow-ups show up on the right day.',
  },
]

const FIX: PromptTemplate[] = [
  {
    key: 'fix-bad-result', name: 'Fix a bad result', category: 'fix',
    purpose: 'Change only what went wrong, so you do not waste credits',
    useIn: 'The same tool that gave the bad result', usesClientCard: false,
    fields: [
      { key: 'tool', label: 'Tool', type: 'text', placeholder: 'Veo 3.1 in Flow' },
      { key: 'old', label: 'Old prompt', type: 'textarea', required: true },
      { key: 'wrong', label: 'What went wrong (your words)', type: 'textarea', required: true },
      { key: 'want', label: 'What you want instead', type: 'textarea' },
    ],
    body: `You fix prompts for AI image, video, voice and music tools.

TOOL: {{tool}}
OLD PROMPT:
{{old}}
WHAT WENT WRONG: {{wrong}}
WHAT I WANT INSTEAD: {{want}}

Task: write ONE improved prompt.
Rules:
- Keep everything that was good. Change only what fixes the problem.
- Remove or reword the words that likely caused it.
- Say what I want in positive words first, then one short "Avoid:" line.
- If words cannot fix it, say so in one sentence and give the simplest workaround.
- Same length or shorter than the old prompt.

Output only the new prompt, then one line starting "Why:" with the single change. No explanation.`,
    tip: 'Common causes: too many actions in one shot, two camera moves, text inside the video, an unclear reference face.',
  },
  {
    key: 'fix-cutdowns', name: 'Short cuts and other sizes', category: 'fix',
    purpose: '15-second cut, square or story version from a finished ad',
    useIn: 'Your editor', usesClientCard: true,
    fields: [SHOTS, { key: 'script', label: 'Voiceover lines', type: 'textarea' }, NEED],
    body: `You are a video editor planning cut-downs. Use the CLIENT CARD above.

MY SHOT LIST:
{{shots}}
VOICEOVER:
{{script}}
MY NEED: {{need}}

Task: plan the shorter or resized versions using only what I already have.
Rules: hook first; offer, price, phone and call to action last; voice within 2 to 2.5 words per second; for a new size say how to crop each shot and where text sits in the safe area; no new clips.
Output only one table per version: Order, Shot, Trim from-to, Voice line, Text. Then the final length. No explanation.`,
  },
  {
    key: 'fix-shorten-prompt', name: 'Shorten a prompt', category: 'fix',
    purpose: 'Cut a long prompt down without losing what matters',
    useIn: 'Any AI tool', usesClientCard: false,
    fields: [{ key: 'old', label: 'Long prompt', type: 'textarea', required: true }, { key: 'words', label: 'Target words', type: 'number', placeholder: '60' }],
    body: `You compress prompts for AI tools.

PROMPT:
{{old}}
Target: {{words}} words or fewer

Task: rewrite it shorter.
Rules: keep subject, action, place, light, camera, style and must-avoid items; drop repeats, filler and adjectives that change nothing.
Output only the shorter prompt. No explanation.`,
  },
  {
    key: 'fix-convert-tool', name: 'Convert for another tool', category: 'fix',
    purpose: 'Rewrite a prompt in the style another AI tool understands best',
    useIn: 'The new tool', usesClientCard: false,
    fields: [{ key: 'old', label: 'Prompt', type: 'textarea', required: true },
      { key: 'from', label: 'From tool', type: 'text', placeholder: 'Veo 3.1' },
      { key: 'to', label: 'To tool', type: 'select', required: true, options: ['Veo 3.1', 'Kling', 'Seedance', 'Sora', 'Runway', 'Nano Banana', 'ChatGPT images', 'Midjourney', 'ElevenLabs', 'Lyria', 'Mureka'] }],
    body: `You are an expert in AI generation tools.

PROMPT (written for {{from}}):
{{old}}
NEW TOOL: {{to}}

Task: rewrite the prompt for the new tool.
Rules: keep the same content; use the structure, length and wording that tool follows best; remove features it does not support and say which in one line.
Output only the new prompt, then the one line about removed features. No explanation.`,
  },
  {
    key: 'fix-review-video', name: 'Review before sending', category: 'fix',
    purpose: 'A quick quality check of a finished video before the client sees it',
    useIn: 'Any AI that can watch video or see frames', usesClientCard: true,
    fields: [{ ...NEED, label: 'What to review', placeholder: 'I will attach the final video' }],
    body: `You are a strict ad reviewer. Use the CLIENT CARD above.

TO REVIEW: {{need}}

Check the attached video against the Client Card.
Check: hook in 2 seconds; every "Must show" item; nothing from "Never show"; spelling of every word; price and phone numbers exact; faces and clothes consistent; text readable on a phone; voice and text in sync; ending with a clear call to action.
Output only a table: Check, OK or Problem, Time in video, Fix. No explanation.`,
  },
  {
    key: 'fix-brief-to-card', name: 'Client message to Client Card', category: 'fix',
    purpose: 'Turn a messy WhatsApp brief into a clean Client Card',
    useIn: 'Paste the answer into the Client Card', usesClientCard: false,
    fields: [{ ...NEED, label: 'Paste the client’s message', placeholder: 'Paste the WhatsApp or voice-note text' }],
    body: `You organise client briefs.

CLIENT MESSAGE:
{{need}}

Task: fill a Client Card from this message.
Fields: Brand, Business, Location, Offer, Phone / address, Audience, Language, Look and feel, Brand colors, Must show, Never show, Length and size.
Rules: use only what the message says; write "ASK CLIENT" for anything missing.
Output only the fields, one per line as "Field: value". No explanation.`,
  },
  {
    key: 'fix-story-layout', name: 'Poster to story layout', category: 'fix',
    purpose: 'Where every element of a feed poster goes in its 1080×1920 story version',
    useIn: 'ChatGPT or Claude with the poster attached, then Photoshop, Canva or Figma', usesClientCard: false,
    fields: [
      { key: 'poster', label: 'Poster name', type: 'text', required: true, placeholder: 'Seastar Onam offer', attach: true,
        help: 'Attach the poster in the AI tool too.' },
      { key: 'elements', label: 'Elements on the poster', type: 'textarea', placeholder: 'Headline, sub line, product photo, price badge, logo, phone, QR' },
      { key: 'keep', label: 'Anything to keep in mind', type: 'text', placeholder: 'Keep the price badge big' },
    ],
    body: `You are a senior designer adapting a feed poster to an Instagram story.

POSTER: {{poster}} (attached)
ELEMENTS: {{elements}}
Keep in mind: {{keep}}

Task: plan the 1080×1920 story layout using only the poster's own elements.
Rules:
- Read the poster's size and every element from the attached file.
- Keep every word, typo, price, number and logo exactly as on the poster; add nothing new.
- Re-arrange, do not just stretch: text and badges move into the safe area (y 250 to 1670, 48 px from the sides); the main photo may grow by up to 25%.
- Keep the same reading order, fonts, colours and style; no major design change.
- Extend the background up and down from the poster's own edges, with no new objects.
- Place every element of the poster, even ones I did not list.

Output only a table: Element, x, y, width, height (px on 1080×1920), Change. Then one line starting "Background:" on how to extend it. No explanation.`,
    tip: 'For the finished story image, attach the poster in ChatGPT and type "poster to story".',
  },
  // ── From saved reels (Dec 2026) ──
  {
    key: 'fix-humanize', name: 'Make AI text sound human', category: 'fix',
    purpose: 'Rewrite a caption, ad or message so it does not read like AI wrote it',
    useIn: 'Any AI tool', usesClientCard: false,
    fields: [
      { key: 'text', label: 'Paste the text', type: 'textarea', required: true },
      { key: 'place', label: 'Where it goes', type: 'select', options: ['Instagram caption', 'Ad text', 'WhatsApp message', 'Website', 'Email', 'Proposal'] },
      LANGUAGE,
    ],
    body: `You are an editor who makes text sound like a real local business owner wrote it.

TEXT:
{{text}}
Where it goes: {{place}}
Language: {{language}}

Task: rewrite it.
Rules:
- Keep every fact, price, date, name and phone exactly.
- Remove AI habits: "elevate", "unlock", "dive into", "game-changer", "in today's fast-paced world", "look no further", lists of three adjectives, dashes used as pauses, too many emoji, and questions the reader did not ask.
- Short, plain sentences; one idea each; the way people talk in Kerala shops, in the language above.
- Same length or shorter.

Output only the rewritten text. No explanation.`,
    tip: 'Paste the result back in once more if it still sounds stiff: the second pass is usually the natural one.',
  },
]

export const TEMPLATES: PromptTemplate[] = [...FLYER, ...SOCIAL, ...AD, ...FILM, ...PRODUCT_T, ...AGENCY, ...BUSINESS, ...FIX]

export function templateByKey(key: string): PromptTemplate | undefined {
  return TEMPLATES.find(t => t.key === key)
}
