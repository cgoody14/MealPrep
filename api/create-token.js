import { createClient } from '@supabase/supabase-js'
import crypto from 'node:crypto'

// Generates a personal API token for connecting Claude (the Rouxlo MCP
// server) to this user's account. The plaintext is returned ONCE; only its
// SHA-256 hash is stored. Auth: the user's Supabase JWT.

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' })

  const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY)
  const { data: { user }, error: authErr } = await anon.auth.getUser(auth.slice(7))
  if (authErr || !user) return res.status(401).json({ error: 'Invalid session' })

  const name = (req.body?.name || 'Claude').toString().slice(0, 60)

  // rxlo_<43 url-safe chars> (32 random bytes, base64url)
  const token = 'rxlo_' + crypto.randomBytes(32).toString('base64url')
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex')

  const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  const { data, error } = await admin
    .from('api_tokens')
    .insert({ user_id: user.id, token_hash: tokenHash, name })
    .select('id, name, created_at')
    .single()

  if (error) {
    console.error('[create-token] error:', error.message)
    return res.status(500).json({ error: 'Could not create token' })
  }

  // Plaintext shown once — never stored or returned again.
  return res.status(200).json({ token, id: data.id, name: data.name, created_at: data.created_at })
}
