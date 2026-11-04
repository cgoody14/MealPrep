import { createClient } from '@supabase/supabase-js'
import crypto from 'node:crypto'
import { scaleIngredients } from '../src/utils/scaleIngredients.js'

// ── Rouxlo MCP server ─────────────────────────────────────────────────────
// Remote MCP over Streamable HTTP (JSON-RPC 2.0), stateless, hosted on Vercel.
// Auth: a per-user bearer token (generated in Rouxlo Settings). Claude does the
// creativity; these tools bridge to the user's Supabase household data. The
// service role is confined to this function; every tool is scoped to the
// token's household, and the DB's enforce_recipe_limit trigger caps per tier.

const SUPABASE_URL = process.env.SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const PROTOCOL_VERSION = '2024-11-05'

const admin = () => createClient(SUPABASE_URL, SERVICE_KEY)

function weekStart() {
  const d = new Date()
  const diff = d.getUTCDate() - d.getUTCDay() // back to Sunday
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff)).toISOString().slice(0, 10)
}

const str = (v, max = 4000) => (v == null ? '' : String(v)).slice(0, max)
const intOrNull = (v) => (v === '' || v == null || isNaN(parseInt(v)) ? null : parseInt(v))

// ── Auth: bearer token → { userId, householdId, memberIds } ──
async function resolveContext(req) {
  const auth = req.headers.authorization || ''
  if (!auth.startsWith('Bearer ')) return null
  const token = auth.slice(7).trim()
  if (!token) return null
  const hash = crypto.createHash('sha256').update(token).digest('hex')
  const db = admin()

  const { data: row } = await db
    .from('api_tokens')
    .select('id, user_id, revoked_at')
    .eq('token_hash', hash)
    .maybeSingle()
  if (!row || row.revoked_at) return null

  db.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', row.id).then(() => {}, () => {})

  const { data: me } = await db
    .from('user_households')
    .select('household_id')
    .eq('user_id', row.user_id)
    .maybeSingle()
  const householdId = me?.household_id || null

  let memberIds = [row.user_id]
  if (householdId) {
    const { data: members } = await db
      .from('user_households')
      .select('user_id')
      .eq('household_id', householdId)
    memberIds = (members || []).map(m => m.user_id)
  }
  return { userId: row.user_id, householdId, memberIds, db }
}

// ── Tool catalog ──
const TOOLS = [
  {
    name: 'list_recipes',
    description: "List the user's Rouxlo recipes. Optional `query` filters by name, tag, or ingredient.",
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Optional search text' } } },
  },
  {
    name: 'get_recipe',
    description: 'Get one recipe in full by its id (from list_recipes).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'save_recipe',
    description: 'Save a NEW recipe to Rouxlo. Provide a full recipe. Instructions should be numbered steps separated by newlines. Respects the household recipe limit.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        ingredients: { type: 'array', items: { type: 'string' }, description: 'Each item includes quantity, e.g. "2 cups flour"' },
        instructions: { type: 'string', description: 'Numbered steps, one per line' },
        servings: { type: 'integer' },
        cook_time: { type: 'string', description: 'e.g. "45 mins"' },
        tags: { type: 'array', items: { type: 'string' } },
        notes: { type: 'string' },
        calories: { type: 'integer' }, protein_g: { type: 'integer' }, carbs_g: { type: 'integer' }, fat_g: { type: 'integer' },
        source: { type: 'string', description: 'Optional source URL' },
      },
      required: ['name', 'ingredients'],
    },
  },
  {
    name: 'update_recipe',
    description: 'Adjust an existing recipe. Pass the id and only the fields to change (e.g. ingredients, instructions, notes, servings, tags).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        ingredients: { type: 'array', items: { type: 'string' } },
        instructions: { type: 'string' },
        servings: { type: 'integer' },
        cook_time: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        notes: { type: 'string' },
        calories: { type: 'integer' }, protein_g: { type: 'integer' }, carbs_g: { type: 'integer' }, fat_g: { type: 'integer' },
      },
      required: ['id'],
    },
  },
  {
    name: 'scale_recipe',
    description: 'Scale a recipe to a target number of servings (quantities are recomputed). By default updates the recipe in place; set save_as_new to keep the original and create a scaled copy.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        target_servings: { type: 'integer' },
        save_as_new: { type: 'boolean' },
      },
      required: ['id', 'target_servings'],
    },
  },
  {
    name: 'add_to_week',
    description: "Add a recipe to the user's This Week plan.",
    inputSchema: { type: 'object', properties: { recipe_id: { type: 'string' } }, required: ['recipe_id'] },
  },
]

function recipeSummary(m) {
  return { id: m.id, name: m.name, servings: m.servings, rating: m.rating, cook_time: m.cook_time, tags: m.tags }
}

async function getOwnedMeal(ctx, id) {
  const { data: m } = await ctx.db.from('meals').select('*').eq('id', id).maybeSingle()
  if (!m || !ctx.memberIds.includes(m.user_id)) return null
  return m
}

// ── Tool dispatch. Returns plain text (wrapped as MCP content by caller). ──
async function runTool(ctx, name, args) {
  args = args || {}
  switch (name) {
    case 'list_recipes': {
      const { data } = await ctx.db.from('meals').select('*').in('user_id', ctx.memberIds).order('created_at', { ascending: false })
      let list = data || []
      const q = str(args.query, 100).toLowerCase().trim()
      if (q) {
        list = list.filter(m =>
          (m.name || '').toLowerCase().includes(q) ||
          (m.tags || []).some(t => t.toLowerCase().includes(q)) ||
          (m.ingredients || []).some(i => i.toLowerCase().includes(q)))
      }
      return JSON.stringify({ count: list.length, recipes: list.map(recipeSummary) }, null, 2)
    }
    case 'get_recipe': {
      const m = await getOwnedMeal(ctx, str(args.id, 60))
      if (!m) return 'Recipe not found.'
      return JSON.stringify({
        id: m.id, name: m.name, servings: m.servings, cook_time: m.cook_time, rating: m.rating,
        ingredients: m.ingredients, instructions: m.instructions, tags: m.tags, notes: m.notes,
        calories: m.calories, protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g, source: m.source,
      }, null, 2)
    }
    case 'save_recipe': {
      const name = str(args.name, 200).trim()
      if (!name) return 'A recipe name is required.'
      const ingredients = Array.isArray(args.ingredients) ? args.ingredients.slice(0, 100).map(i => str(i, 300)) : []
      const payload = {
        user_id: ctx.userId,
        name,
        ingredients,
        original_ingredients: ingredients,
        instructions: str(args.instructions, 10000),
        notes: str(args.notes, 2000),
        tags: Array.isArray(args.tags) ? args.tags.slice(0, 30).map(t => str(t, 40)) : [],
        cook_time: str(args.cook_time, 40),
        servings: intOrNull(args.servings),
        calories: intOrNull(args.calories), protein_g: intOrNull(args.protein_g),
        carbs_g: intOrNull(args.carbs_g), fat_g: intOrNull(args.fat_g),
        source: str(args.source, 500),
        rating: 3, times_made: 0,
      }
      const { data, error } = await ctx.db.from('meals').insert(payload).select('id, name').single()
      if (error) {
        if (/RECIPE_LIMIT_REACHED/.test(error.message)) {
          return "You've reached your plan's recipe limit. Upgrade in Rouxlo to add more."
        }
        return `Could not save recipe: ${error.message}`
      }
      return `Saved "${data.name}" to Rouxlo (id ${data.id}).`
    }
    case 'update_recipe': {
      const m = await getOwnedMeal(ctx, str(args.id, 60))
      if (!m) return 'Recipe not found.'
      const upd = {}
      if (args.name != null) upd.name = str(args.name, 200).trim()
      if (Array.isArray(args.ingredients)) upd.ingredients = args.ingredients.slice(0, 100).map(i => str(i, 300))
      if (args.instructions != null) upd.instructions = str(args.instructions, 10000)
      if (args.notes != null) upd.notes = str(args.notes, 2000)
      if (Array.isArray(args.tags)) upd.tags = args.tags.slice(0, 30).map(t => str(t, 40))
      if (args.cook_time != null) upd.cook_time = str(args.cook_time, 40)
      if (args.servings != null) upd.servings = intOrNull(args.servings)
      for (const k of ['calories', 'protein_g', 'carbs_g', 'fat_g']) if (args[k] != null) upd[k] = intOrNull(args[k])
      if (Object.keys(upd).length === 0) return 'Nothing to update.'
      const { error } = await ctx.db.from('meals').update(upd).eq('id', m.id)
      if (error) return `Could not update recipe: ${error.message}`
      return `Updated "${upd.name || m.name}".`
    }
    case 'scale_recipe': {
      const m = await getOwnedMeal(ctx, str(args.id, 60))
      if (!m) return 'Recipe not found.'
      const target = intOrNull(args.target_servings)
      if (!target || target < 1) return 'Provide a valid target_servings (1 or more).'
      if (!m.servings) return `"${m.name}" has no servings set, so it can't be scaled proportionally. Set its servings first (update_recipe).`
      const scaled = scaleIngredients(m.ingredients || [], m.servings, target)
      if (args.save_as_new) {
        const { data, error } = await ctx.db.from('meals').insert({
          user_id: ctx.userId, name: `${m.name} (${target} servings)`,
          ingredients: scaled, original_ingredients: scaled,
          instructions: m.instructions, notes: m.notes, tags: m.tags, cook_time: m.cook_time,
          servings: target, calories: m.calories, protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g,
          source: m.source, rating: 3, times_made: 0,
        }).select('id, name').single()
        if (error) {
          if (/RECIPE_LIMIT_REACHED/.test(error.message)) return "You've reached your plan's recipe limit. Upgrade to add more."
          return `Could not save scaled copy: ${error.message}`
        }
        return `Saved scaled copy "${data.name}" (id ${data.id}).`
      }
      const { error } = await ctx.db.from('meals').update({ ingredients: scaled, servings: target }).eq('id', m.id)
      if (error) return `Could not scale recipe: ${error.message}`
      return `Scaled "${m.name}" to ${target} servings.\n\n${scaled.join('\n')}`
    }
    case 'add_to_week': {
      const m = await getOwnedMeal(ctx, str(args.recipe_id, 60))
      if (!m) return 'Recipe not found.'
      const ws = weekStart()
      const { data: existing } = await ctx.db.from('week_meals').select('id')
        .eq('meal_id', m.id).eq('week_start', ws).maybeSingle()
      if (existing) return `"${m.name}" is already on This Week.`
      const { error } = await ctx.db.from('week_meals').insert({ meal_id: m.id, week_start: ws, user_id: ctx.userId })
      if (error) return `Could not add to This Week: ${error.message}`
      return `Added "${m.name}" to This Week.`
    }
    default:
      return `Unknown tool: ${name}`
  }
}

// ── JSON-RPC handling ──
async function handleRpc(ctx, msg) {
  const { id, method, params } = msg || {}
  // Notifications (no id) get no response.
  if (id === undefined || id === null) return null

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'Rouxlo', version: '1.0.0' },
      },
    }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
  if (method === 'tools/call') {
    const name = params?.name
    if (!TOOLS.some(t => t.name === name)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } }
    }
    try {
      const text = await runTool(ctx, name, params?.arguments)
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } }
    } catch (err) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${err?.message || 'failed'}` }], isError: true } }
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    // No server-initiated streaming in this stateless server.
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const ctx = await resolveContext(req)
  if (!ctx) {
    res.setHeader('WWW-Authenticate', 'Bearer')
    return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Invalid or missing token' } })
  }

  const body = req.body
  try {
    if (Array.isArray(body)) {
      const out = []
      for (const m of body) {
        const r = await handleRpc(ctx, m)
        if (r) out.push(r)
      }
      return res.status(200).json(out)
    }
    const r = await handleRpc(ctx, body)
    if (!r) return res.status(202).end() // notification
    return res.status(200).json(r)
  } catch (err) {
    console.error('[mcp] error:', err?.message)
    return res.status(200).json({ jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32603, message: 'Internal error' } })
  }
}
