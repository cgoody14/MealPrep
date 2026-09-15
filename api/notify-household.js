import webpush from 'web-push'
import { createClient } from '@supabase/supabase-js'

// Sends web-push notifications to the OTHER members of the caller's household.
// Runs on Vercel (no Supabase CLI needed). Called fire-and-forget by the client
// after a household action. Identifies the actor from their JWT, never notifies
// the actor, and no-ops for solo households.
//
// Required Vercel env vars:
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:you@example.com)
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY  (already set)

const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY || ''
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY || ''
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:noreply@rouxlo.com'

function buildMessage(type, actor, mealName, mealId) {
  switch (type) {
    case 'new_recipe':
      return { title: `🍳 ${actor} added a recipe`, body: mealName || 'A new recipe was added', url: mealId ? `/?recipe=${mealId}` : '/' }
    case 'week_meal':
      return { title: `📅 ${actor} planned a meal`, body: mealName ? `${mealName} · This Week` : 'Added to This Week', url: '/week' }
    case 'member_join':
      return { title: `👋 ${actor} joined your household`, body: 'Say hi and start sharing recipes.', url: '/' }
    default:
      return null
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
    return res.status(200).json({ sent: 0, error: 'push_not_configured' })
  }
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE)

  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' })

  const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY)
  const { data: { user }, error: authErr } = await anon.auth.getUser(auth.slice(7))
  if (authErr || !user) return res.status(401).json({ error: 'Invalid session' })

  const { type, mealName, mealId } = req.body || {}

  const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

  // Actor's household + display name.
  const { data: me } = await admin
    .from('user_households')
    .select('household_id, display_name')
    .eq('user_id', user.id)
    .single()
  if (!me?.household_id) return res.status(200).json({ sent: 0 })

  const actorName = me.display_name || (user.email ? user.email.split('@')[0] : 'Someone')
  const msg = buildMessage(type, actorName, mealName, mealId)
  if (!msg) return res.status(400).json({ error: 'Unknown type' })

  // Other members of the household.
  const { data: members } = await admin
    .from('user_households')
    .select('user_id')
    .eq('household_id', me.household_id)
    .neq('user_id', user.id)

  const otherIds = (members || []).map(m => m.user_id)
  if (otherIds.length === 0) return res.status(200).json({ sent: 0 })

  // Their push subscriptions.
  const { data: subs } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .in('user_id', otherIds)

  if (!subs || subs.length === 0) return res.status(200).json({ sent: 0 })

  const payload = JSON.stringify({ title: msg.title, body: msg.body, url: msg.url || '/' })

  let sent = 0
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload
      )
      sent += 1
    } catch (err) {
      const status = err?.statusCode
      if (status === 404 || status === 410) {
        // Stale/expired subscription — remove it so we stop trying.
        await admin.from('push_subscriptions').delete().eq('id', s.id)
      } else {
        console.error('[notify-household] push failed:', err?.message)
      }
    }
  }))

  return res.status(200).json({ sent })
}
