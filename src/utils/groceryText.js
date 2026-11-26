import { buildShoppingList } from './shopping'

// Pantry staples the household usually already has — these get split into a
// "check first" section so the shopping agent asks before adding them.
const PANTRY_STAPLES = [
  'salt', 'pepper', 'black pepper', 'butter', 'olive oil', 'oil',
  'garlic powder', 'onion powder', 'flour', 'sugar', 'baking soda',
  'baking powder', 'cooking spray', 'water',
]

function isStaple(ingredient) {
  const k = ingredient.toLowerCase()
  return PANTRY_STAPLES.some(s => k.includes(s))
}

// Builds the SMS body for the "Shop Groceries" handoff: a trigger line, the
// categorized grocery list for the week, and a separate staples section so the
// agent asks before adding things we probably already have.
export function buildGroceryMessage(weekMeals, { trigger = 'Sync groceries:' } = {}) {
  const meals = (weekMeals || []).map(wm => wm.meals).filter(Boolean)
  const grouped = buildShoppingList(meals) // { category: [ingredient, ...] }

  const lines = [trigger.trim(), '']
  const staples = []

  for (const [category, items] of Object.entries(grouped)) {
    const buy = []
    for (const ing of items) {
      if (isStaple(ing)) staples.push(ing)
      else buy.push(ing)
    }
    if (buy.length === 0) continue
    lines.push(`${category}:`)
    for (const ing of buy) lines.push(`- ${ing}`)
    lines.push('')
  }

  if (staples.length > 0) {
    lines.push('Check with me first (we may have these):')
    lines.push(`- ${staples.join(', ')}`)
  }

  return lines.join('\n').trim()
}

// Cross-platform SMS deep link (the "?&" form works on both iOS and Android).
export function smsHref(phone, body) {
  const num = String(phone || '').replace(/[^\d+]/g, '')
  return `sms:${num}?&body=${encodeURIComponent(body)}`
}
