// One-off: write a short AI summary into `notes` for recipes whose notes are empty.
// Never touches a recipe that already has notes.
//
// Usage (dry run, prints what it would write):
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... GROQ_API_KEY=... node scripts/backfill-summaries.mjs
// Actually write:
//   ... node scripts/backfill-summaries.mjs --apply
import { createClient } from '@supabase/supabase-js'

const APPLY = process.argv.includes('--apply')
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GROQ_API_KEY } = process.env
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !GROQ_API_KEY) {
  console.error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and GROQ_API_KEY')
  process.exit(1)
}
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

async function summarize(meal) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      temperature: 0.4,
      max_tokens: 160,
      messages: [
        { role: 'system', content: 'Write a 1-2 sentence, appetizing description of a recipe for a recipe card. Plain text, no quotes, no lists, under 220 characters. Describe the dish, do not give instructions.' },
        { role: 'user', content: `Name: ${meal.name}\nIngredients: ${(meal.ingredients || []).join(', ')}\nInstructions: ${(meal.instructions || '').slice(0, 1500)}` },
      ],
    }),
  })
  if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`)
  const data = await res.json()
  return data.choices?.[0]?.message?.content?.trim().replace(/^"|"$/g, '')
}

const { data: meals, error } = await supabase
  .from('meals')
  .select('id, name, ingredients, instructions, notes')
  .or('notes.is.null,notes.eq.')
if (error) throw error

const todo = meals.filter(m => !(m.notes || '').trim())
console.log(`${todo.length} recipes with empty notes${APPLY ? '' : ' (dry run)'}`)

let done = 0
for (const meal of todo) {
  try {
    const summary = await summarize(meal)
    if (!summary) continue
    console.log(`- ${meal.name}: ${summary}`)
    if (APPLY) {
      // Re-check emptiness at write time so we never clobber notes added meanwhile.
      const { error: upErr } = await supabase
        .from('meals')
        .update({ notes: summary })
        .eq('id', meal.id)
        .or('notes.is.null,notes.eq.')
      if (upErr) throw upErr
      done++
    }
    await new Promise(r => setTimeout(r, 2500)) // stay under Groq free-tier rate limits
  } catch (e) {
    console.error(`! ${meal.name}: ${e.message}`)
  }
}
if (APPLY) console.log(`Updated ${done} recipes.`)
