import { createClient } from '@supabase/supabase-js'
import { AI_TEXT_MODEL } from '../src/lib/aiModels.js'
import { detectSocialPlatform, getSocialCaption, captionLooksLikeRecipe } from './_lib/social.js'

// Same schema as recipeAgent.js — defines the JSON shape Groq must return
const RECIPE_JSON_SCHEMA = `Exactly this shape:
{
  "name": "recipe name",
  "ingredients": ["ingredient with quantity e.g. 2 cups chicken broth"],
  "summary": "1-2 sentence appetizing description of the dish itself (what it is, key flavors), not instructions or tips, max 200 chars",
  "notes": "short cooking tips, max 300 chars, or empty string",
  "tags": [],
  "cookTime": "e.g. 30 mins",
  "servings": 4,
  "calories": 450,
  "protein_g": 32,
  "carbs_g": 28,
  "fat_g": 18,
  "instructions": "1. First step | 2. Second step | 3. Third step"
}

Servings rules: return an integer (e.g. "serves 4" → 4). Return 0 if unknown.
Nutrition rules: estimate realistic per-serving values as integers. Return 0 if unknown.

Ingredient rules: transcribe ONLY ingredients explicitly listed in the recipe. Copy quantities and preparation notes exactly as written. Never infer or add ingredients not stated.

Tag rules — only use from this exact list that genuinely apply:
protein, chicken, beef, pork, steak, shrimp, salmon, lamb, turkey,
seafood, pasta, vegetarian, vegan, healthy, gluten-free, low-carb,
sides, soup, salad, easy, quick, weeknight, weekend, brunch,
crowd-pleaser, meal-prep, grill,
italian, japanese, greek, mexican, thai, indian, korean, mediterranean

Instructions rules:
- Write ALL steps as a single string separated by ' | ' (space pipe space) — NOT newlines or \\n
- Transcribe every step from the source in FULL — do NOT summarize, skip, or merge steps
- A typical recipe should produce 8–20 steps; never compress multiple actions into one step
- Each step must include: specific temperatures (e.g. 375°F, medium-high heat), specific times (e.g. 15–20 minutes), exact techniques, and quantities where relevant
- Keep prep steps separate from cook steps (e.g. mixing sauce is its own step, not merged into the main cook step)
- Mark optional steps clearly: "If desired, broil for 3 minutes for a light char"
- Include plating and serving instructions as the final step
- Aim for 15–30 words per step
- Bad: "1. Make tartar sauce" — Good: "1. Combine 1/2 cup mayonnaise, 1/4 cup finely chopped bread-and-butter pickles, 1 tbsp pickle brine, 1 small shallot, 2 tbsp fresh dill, 2 tbsp capers, and 1 tsp soy sauce in a bowl; season with salt and refrigerate until ready to use"
- Bad: "2. Fry the fish" — Good: "2. Heat 1 cup vegetable oil in a large skillet over medium-high heat until shimmering; fry breaded fillets 3–4 minutes per side until deep golden brown and cooked through"

Never return null. Return empty arrays for ingredients and tags if unknown. Return empty string for other fields if unknown.`

// Pre-format JSON-LD structured data to highlight instruction steps clearly for Groq.
// When a site provides recipeInstructions as a HowToStep array, we pull them out
// and label them explicitly so the AI can't miss or compress them.
function formatStructuredRecipe(structured) {
  const rawInstructions = structured.recipeInstructions
  const steps = []
  if (Array.isArray(rawInstructions)) {
    rawInstructions.forEach((step, i) => {
      const text = typeof step === 'string' ? step : (step.text || step.name || '')
      if (text.trim()) steps.push(`${i + 1}. ${text.trim()}`)
    })
  } else if (typeof rawInstructions === 'string' && rawInstructions.trim()) {
    steps.push(rawInstructions.trim())
  }

  if (steps.length > 0) {
    const { recipeInstructions: _omit, ...rest } = structured
    return (
      JSON.stringify(rest) +
      '\n\nRECIPE INSTRUCTIONS — transcribe EVERY step below in full detail, do not summarize:\n' +
      steps.join('\n')
    )
  }
  return JSON.stringify(structured)
}

// Recursively find a Recipe node in a JSON-LD value.
// @type can be a string OR an array (e.g. ["Recipe","Article"]) on many sites.
function findRecipe(node) {
  if (!node || typeof node !== 'object') return null
  const t = node['@type']
  if (t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'))) return node
  if (Array.isArray(node)) {
    for (const item of node) {
      const r = findRecipe(item)
      if (r) return r
    }
  }
  if (node['@graph']) return findRecipe(node['@graph'])
  return null
}

// Strip gift-link / tracking query params before fetching so the server sees
// a plain page URL. NYT unlocked_article_code triggers a cookie-based redirect
// that our stateless fetch can't follow correctly; the clean URL still serves
// full JSON-LD for SEO purposes.
function cleanFetchUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    const drop = ['unlocked_article_code', 'smid', 'utm_source', 'utm_medium',
      'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', '_ga',
      'share', 'referringSource', 'action']
    drop.forEach(p => u.searchParams.delete(p))
    return u.toString()
  } catch {
    return rawUrl
  }
}

// Extract the first Recipe JSON-LD block from an HTML page.
function extractJsonLd(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match
  while ((match = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim())
      const recipe = findRecipe(parsed)
      if (recipe) return recipe
    } catch { /* malformed JSON-LD — skip */ }
  }
  return null
}

// Extract recipe data from the Next.js __NEXT_DATA__ JSON block.
// Sites like NYT Cooking embed full page props (including recipe objects)
// in this script tag for client-side hydration — it's always server-rendered.
function extractNextData(html) {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/)
  if (!match) return null
  try {
    const data = JSON.parse(match[1])
    // First check if the pageProps contain a JSON-LD-style Recipe node
    const pageProps = data?.props?.pageProps
    if (!pageProps) return null
    const ldRecipe = findRecipe(pageProps)
    if (ldRecipe) return { type: 'jsonld', data: ldRecipe }
    // Otherwise return the raw pageProps JSON for Groq to interpret
    const text = JSON.stringify(pageProps)
    if (text.length < 50) return null
    return { type: 'json', data: text.slice(0, 14000) }
  } catch { return null }
}

// Strip HTML to clean readable text for Groq
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
    .replace(/<aside[\s\S]*?<\/aside>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 14000) // keep well within Groq's context window
}

function parseAIResponse(text) {
  const clean = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim()
  const match = clean.match(/\{[\s\S]*\}/)
  if (!match) throw new Error('No JSON in response')
  return JSON.parse(match[0])
}

function buildFallback(url, blocked = false) {
  try {
    const slug = new URL(url).pathname.split('/').filter(Boolean).pop() ?? ''
    const name = slug
      .replace(/[-_]/g, ' ').replace(/\.(html|htm|php|aspx)$/i, '')
      .replace(/\b\w/g, c => c.toUpperCase()).trim() || 'Imported Recipe'
    return { name, ingredients: [], notes: '', tags: [], cookTime: '', servings: 0, calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, instructions: '', _fallback: true, _blocked: blocked }
  } catch {
    return { name: 'Imported Recipe', ingredients: [], notes: '', tags: [], cookTime: '', servings: 0, calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, instructions: '', _fallback: true, _blocked: blocked }
  }
}

function socialFallback(platform, reason, author = '') {
  const label = platform === 'tiktok' ? 'TikTok' : 'Instagram'
  return {
    name: author ? `${label} recipe from @${author.replace(/^@/, '')}` : `${label} recipe`,
    ingredients: [], summary: '', notes: '', tags: [], cookTime: '', servings: 0,
    calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, instructions: '',
    _fallback: true, _social: platform, _socialReason: reason,
  }
}

async function callGroqForRecipe(systemContent, userContent) {
  const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: AI_TEXT_MODEL,
      temperature: 0.1,
      max_tokens: 4000,
      reasoning_effort: 'low',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: userContent },
      ],
    }),
  })
  const groqData = await groqRes.json()
  if (groqData.error) throw new Error(groqData.error.message)
  return parseAIResponse(groqData.choices?.[0]?.message?.content ?? '')
}

// Reasons: 'unreachable' (couldn't read the post), 'no_recipe' (caption has
// no ingredients, e.g. "recipe in bio"), 'parse_failed' (Groq error).
async function importFromSocialCaption(platform, url) {
  let caption = '', author = ''
  try {
    ({ caption, author } = await getSocialCaption(platform, url))
  } catch { /* handled below */ }

  if (!caption) return socialFallback(platform, 'unreachable', author)
  if (!captionLooksLikeRecipe(caption)) return socialFallback(platform, 'no_recipe', author)

  const label = platform === 'tiktok' ? 'TikTok' : 'Instagram'
  try {
    const result = await callGroqForRecipe(
      `You are a recipe extractor. The text below is the caption of a ${label} cooking video. Extract the recipe written in the caption and return ONLY a valid JSON object with no preamble, no markdown, no backticks — raw JSON only.

Caption rules:
- Ignore hashtags, emojis used as decoration, @mentions, and calls to action ("follow for more", "link in bio")
- Captions are often terse: transcribe the steps that are written, expanding shorthand into clear sentences, but never invent steps or ingredients that are not in the caption
- If the caption has an ingredient list but no steps, return an empty string for instructions
- If the caption does not contain an actual recipe, return an empty ingredients array
- The name should be the dish name, not the creator's name or a hook like "You NEED to try this"

${RECIPE_JSON_SCHEMA}`,
      `Source URL: ${url}${author ? `\nCreator: @${author.replace(/^@/, '')}` : ''}\n\nCaption:\n${caption.slice(0, 8000)}`,
    )
    if (!Array.isArray(result.ingredients) || result.ingredients.length === 0) {
      return socialFallback(platform, 'no_recipe', author)
    }
    return { ...result, _social: platform }
  } catch {
    return socialFallback(platform, 'parse_failed', author)
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // Auth check
  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY)
  const { data: { user }, error: authErr } = await supabase.auth.getUser(auth.slice(7))
  if (authErr || !user) {
    return res.status(401).json({ error: 'Invalid session' })
  }

  const { url } = req.body ?? {}
  if (!url) return res.status(400).json({ error: 'url is required' })

  // Validate URL — must be http(s) only
  let parsedUrl
  try {
    parsedUrl = new URL(url)
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error()
  } catch {
    return res.status(400).json({ error: 'Invalid URL' })
  }

  // ── Social posts (TikTok / Instagram): parse the caption, not the page ────
  const platform = detectSocialPlatform(parsedUrl.hostname)
  if (platform) {
    return res.status(200).json(await importFromSocialCaption(platform, url))
  }

  // ── Step 1: Fetch the actual page ───────────────────────────────────────────
  // Strip gift/tracking params first — NYT unlocked_article_code and similar
  // tokens trigger cookie-based redirects a stateless fetch can't follow.
  const fetchUrl = cleanFetchUrl(url)
  const isKnownBlock = /allrecipes\.com/i.test(parsedUrl.hostname)
  let pageHtml
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 9000)
    const pageRes = await fetch(fetchUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      },
    })
    clearTimeout(timeout)
    if (!pageRes.ok) throw new Error(`HTTP ${pageRes.status}`)
    pageHtml = await pageRes.text()
  } catch {
    return res.status(200).json(buildFallback(url, isKnownBlock))
  }

  // ── Step 2: Extract content using up to 3 strategies ──────────────────────
  // 1. JSON-LD (schema.org/Recipe) — cleanest signal, present on most sites
  // 2. __NEXT_DATA__ — Next.js page props (e.g. NYT Cooking); always server-rendered
  // 3. Stripped HTML text — last resort
  let recipeContext, contextLabel
  const structured = extractJsonLd(pageHtml)
  if (structured) {
    recipeContext = formatStructuredRecipe(structured)
    contextLabel = 'JSON-LD structured recipe data'
  } else {
    const nextData = extractNextData(pageHtml)
    if (nextData?.type === 'jsonld') {
      recipeContext = formatStructuredRecipe(nextData.data)
      contextLabel = 'JSON-LD structured recipe data'
    } else if (nextData?.type === 'json') {
      recipeContext = nextData.data
      contextLabel = 'Next.js page props JSON (extract the recipe)'
    } else {
      recipeContext = htmlToText(pageHtml)
      contextLabel = 'recipe page text'
    }
  }

  // ── Step 3: Normalize into our schema via Groq ─────────────────────────────
  try {
    const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: AI_TEXT_MODEL,
        temperature: 0.1,
        max_tokens: 4000,
        reasoning_effort: 'low',
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: `You are a recipe extractor. Extract the recipe from the provided ${contextLabel} and return ONLY a valid JSON object with no preamble, no markdown, no backticks — raw JSON only.\n\n${RECIPE_JSON_SCHEMA}`,
          },
          {
            role: 'user',
            content: `Source URL: ${url}\n\n${contextLabel[0].toUpperCase() + contextLabel.slice(1)}:\n${recipeContext}`,
          },
        ],
      }),
    })
    const groqData = await groqRes.json()
    if (groqData.error) throw new Error(groqData.error.message)
    const result = parseAIResponse(groqData.choices?.[0]?.message?.content ?? '')
    return res.status(200).json(result)
  } catch {
    return res.status(200).json(buildFallback(url))
  }
}
