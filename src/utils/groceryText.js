// Cross-platform SMS deep link (the "?&" form works on both iOS and Android).
// The grocery list itself isn't embedded — the user's agent (e.g. Instinct)
// reads their items from Rouxlo directly; this just sends the trigger text.
export function smsHref(phone, body) {
  const num = String(phone || '').replace(/[^\d+]/g, '')
  return `sms:${num}?&body=${encodeURIComponent(body)}`
}

// Shared "Shop Groceries" action (This Week + Shopping List). Opens Messages
// with the trigger text, or returns a hint if no agent phone is set yet.
export function startGroceryShop() {
  const phone = (localStorage.getItem('grocery_agent_phone') || '').trim()
  if (!phone) return 'Add your grocery agent’s phone number in Settings → Grocery sync first.'
  const trigger = localStorage.getItem('grocery_agent_trigger') || 'sync groceries'
  window.location.href = smsHref(phone, trigger)
  return ''
}
