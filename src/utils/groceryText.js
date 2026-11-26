// Cross-platform SMS deep link (the "?&" form works on both iOS and Android).
// The grocery list itself isn't embedded — the user's agent (e.g. Instinct)
// reads their items from Rouxlo directly; this just sends the trigger text.
export function smsHref(phone, body) {
  const num = String(phone || '').replace(/[^\d+]/g, '')
  return `sms:${num}?&body=${encodeURIComponent(body)}`
}
