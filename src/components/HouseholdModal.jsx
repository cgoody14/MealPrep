import { useState, useEffect } from 'react'
import { supabase } from '../supabase'
import { pushSupported, getPushEnabled, subscribeToPush, unsubscribeFromPush } from '../lib/push'

const APP_URL = import.meta.env.VITE_APP_URL || 'https://rouxlo.com'
// Canonical host for the MCP endpoint: rouxlo.com 308-redirects to www, and
// MCP clients don't follow that redirect, so always use the www host here.
const MCP_URL = 'https://www.rouxlo.com/api/mcp'
const SHARE_TEXT = `Check out Rouxlo — a personal recipe collection and meal planner. ${APP_URL}`

export default function HouseholdModal({
  household, members, currentUserId,
  onJoin, onLeave, onRemoveMember, onUpdateDisplayName, onClose, onSignOut, onUpgrade,
  isDark, onToggleDark
}) {
  const [joinCode, setJoinCode] = useState('')
  const [joining, setJoining] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [joinError, setJoinError] = useState('')
  const [codeCopied, setCodeCopied] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false)
  const [removeConfirmId, setRemoveConfirmId] = useState(null)
  const [removingId, setRemovingId] = useState(null)
  const [removeError, setRemoveError] = useState('')

  const isCreator = household?.created_by === currentUserId

  // Display name editing
  const myMember = members.find(m => m.user_id === currentUserId)
  const [editingName, setEditingName] = useState(false)
  const [nameValue, setNameValue] = useState(myMember?.display_name || '')
  const [savingName, setSavingName] = useState(false)
  const [nameError, setNameError] = useState('')

  const isSolo = members.length <= 1

  // Current user's login email, shown under their name in Settings.
  const [email, setEmail] = useState('')
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data?.user?.email || ''))
  }, [])

  // Household push notifications
  const [notifEnabled, setNotifEnabled] = useState(false)
  const [notifBusy, setNotifBusy] = useState(false)
  const [notifError, setNotifError] = useState('')
  const canNotify = pushSupported()
  useEffect(() => {
    if (canNotify) getPushEnabled().then(setNotifEnabled)
  }, [canNotify])

  const handleToggleNotif = async () => {
    setNotifBusy(true)
    setNotifError('')
    try {
      if (notifEnabled) {
        await unsubscribeFromPush()
        setNotifEnabled(false)
      } else {
        await subscribeToPush()
        setNotifEnabled(true)
      }
    } catch (err) {
      setNotifError(err.message || 'Could not update notifications.')
    } finally {
      setNotifBusy(false)
    }
  }

  // ── MCP / Claude connection tokens ──
  const [tokens, setTokens] = useState([])
  const [newToken, setNewToken] = useState('')
  const [tokenBusy, setTokenBusy] = useState(false)
  const [tokenError, setTokenError] = useState('')
  const [tokenCopied, setTokenCopied] = useState(false)

  const loadTokens = async () => {
    const { data } = await supabase
      .from('api_tokens')
      .select('id, name, created_at, last_used_at')
      .is('revoked_at', null)
      .order('created_at', { ascending: false })
    setTokens(data || [])
  }
  useEffect(() => { loadTokens() }, [])

  const handleGenerateToken = async () => {
    setTokenBusy(true)
    setTokenError('')
    setNewToken('')
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Not signed in')
      const res = await fetch('/api/create-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ name: 'Claude' }),
      })
      const data = await res.json()
      if (!res.ok || !data.token) throw new Error(data.error || 'Could not create token')
      setNewToken(data.token)
      loadTokens()
    } catch (err) {
      setTokenError(err.message || 'Could not create token')
    } finally {
      setTokenBusy(false)
    }
  }

  const handleRevokeToken = async (id) => {
    await supabase.from('api_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', id)
    loadTokens()
  }

  const handleCopyToken = async () => {
    try {
      await navigator.clipboard.writeText(newToken)
      setTokenCopied(true)
      setTimeout(() => setTokenCopied(false), 2000)
    } catch { /* ignore */ }
  }

  const handleCopyCode = async () => {
    if (!household?.invite_code) return
    try {
      await navigator.clipboard.writeText(household.invite_code)
      setCodeCopied(true)
      setTimeout(() => setCodeCopied(false), 2000)
    } catch { /* ignore */ }
  }

  const handleShareApp = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'Rouxlo', text: SHARE_TEXT, url: APP_URL }) }
      catch { /* user cancelled */ }
    } else {
      try {
        await navigator.clipboard.writeText(SHARE_TEXT)
        setLinkCopied(true)
        setTimeout(() => setLinkCopied(false), 2000)
      } catch { /* ignore */ }
    }
  }

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(APP_URL)
      setLinkCopied(true)
      setTimeout(() => setLinkCopied(false), 2000)
    } catch { /* ignore */ }
  }

  const handleShare = async () => {
    if (!household?.invite_code) return
    const text = `Join me on Rouxlo — our shared meal planner!\n\n${APP_URL}\n\nCreate an account, then go to Settings → Join a Household and enter code: ${household.invite_code}`
    if (navigator.share) {
      try { await navigator.share({ title: 'Rouxlo Invite', text }) }
      catch { /* user cancelled */ }
    } else {
      try {
        await navigator.clipboard.writeText(text)
        setCodeCopied(true)
        setTimeout(() => setCodeCopied(false), 2000)
      } catch { /* ignore */ }
    }
  }

  const handleJoin = async () => {
    if (!joinCode.trim()) return
    setJoining(true)
    setJoinError('')
    try {
      await onJoin(joinCode)
      setJoinCode('')
    } catch (err) {
      if (err?.code !== 'HOUSEHOLD_JOIN_BLOCKED') {
        setJoinError(err.message)
      }
    } finally {
      setJoining(false)
    }
  }

  const handleRemove = async (userId) => {
    setRemovingId(userId)
    setRemoveError('')
    try {
      await onRemoveMember(userId)
      setRemoveConfirmId(null)
    } catch (err) {
      setRemoveError(err.message || 'Failed to remove member. Please try again.')
    } finally {
      setRemovingId(null)
    }
  }

  const handleLeave = async () => {
    setLeaving(true)
    try {
      await onLeave()
      setShowLeaveConfirm(false)
    } catch {
      /* ignore */
    } finally {
      setLeaving(false)
    }
  }

  const handleSaveName = async () => {
    setSavingName(true)
    setNameError('')
    try {
      await onUpdateDisplayName(nameValue)
      setEditingName(false)
    } catch (err) {
      setNameError(err.message || 'Failed to save name')
    } finally {
      setSavingName(false)
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-settings slide-up" onClick={e => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose}>✕</button>
        <h2 className="modal-title">Settings</h2>

        {/* ── Display name ── */}
        {household && (
          <div className="settings-section">
            <h3 className="settings-section-title">Your Name</h3>
            {editingName ? (
              <div className="hh-name-edit-row">
                <input
                  className="form-input"
                  value={nameValue}
                  onChange={e => setNameValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleSaveName(); if (e.key === 'Escape') setEditingName(false) }}
                  placeholder="Enter your name"
                  maxLength={40}
                  autoFocus
                />
                <button className="btn btn-primary btn-sm" onClick={handleSaveName} disabled={savingName}>
                  {savingName ? 'Saving…' : 'Save'}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => { setEditingName(false); setNameValue(myMember?.display_name || '') }}>
                  Cancel
                </button>
              </div>
            ) : (
              <div className="hh-name-row">
                <span className="hh-name-display">{myMember?.display_name || <em className="hh-name-empty">Not set</em>}</span>
                <button className="btn btn-secondary btn-sm" onClick={() => setEditingName(true)}>
                  Edit
                </button>
              </div>
            )}
            {nameError && <div className="form-error" style={{ marginTop: 6 }}>{nameError}</div>}
            {email && (
              <div className="hh-email-row">
                <span className="hh-email-label">Email</span>
                <span className="hh-email-value">{email}</span>
              </div>
            )}
            <span className="hh-code-hint">This name is visible to other members of your household.</span>
          </div>
        )}

        {/* ── Your Plan ── */}
        {household && (
          <div className="settings-section">
            <h3 className="settings-section-title">Your Plan</h3>
            <div className="settings-plan-row">
              <span className={`plan-badge plan-badge-${household.tier || 'free'}`}>
                {household.tier === 'unlimited' ? 'Unlimited'
                  : household.tier === 'pro' ? 'Pro'
                  : 'Free'}
              </span>
              {household.tier !== 'unlimited' && (
                <button className="btn btn-primary btn-sm" onClick={onUpgrade}>
                  Upgrade
                </button>
              )}
            </div>
            <span className="hh-code-hint">
              {household.tier === 'unlimited'
                ? 'You have unlimited recipes and household sharing.'
                : household.tier === 'pro'
                  ? 'Pro tier — up to 20 recipes.'
                  : 'Free tier — up to 10 recipes, single-user only.'}
            </span>
          </div>
        )}

        {/* ── Notifications section ── */}
        {household && canNotify && (
          <div className="settings-section">
            <h3 className="settings-section-title">Notifications</h3>
            <div className="hh-notif-row">
              <span className="hh-notif-label">Household activity</span>
              <button
                className={`btn btn-sm ${notifEnabled ? 'btn-secondary' : 'btn-primary'}`}
                onClick={handleToggleNotif}
                disabled={notifBusy}
              >
                {notifBusy ? '…' : notifEnabled ? 'Turn off' : 'Turn on'}
              </button>
            </div>
            {notifError && <div className="form-error" style={{ marginTop: 6 }}>{notifError}</div>}
            <span className="hh-code-hint">
              Get a notification when someone in your household adds a recipe, plans a meal, or joins.
              On iPhone, add Rouxlo to your Home Screen first for notifications to work.
            </span>
          </div>
        )}

        {/* ── Household section ── */}
        {household ? (
          <>
            <div className="settings-section">
              <h3 className="settings-section-title">Connect to Claude</h3>
              <p className="settings-desc">
                Use Claude to create, adjust, scale, and plan recipes in conversation — and save them
                straight to Rouxlo. Generate a token, then add Rouxlo as a connector in Claude.
              </p>

              {newToken && (
                <div className="mcp-token-new">
                  <span className="hh-code-label">Your new token — copy it now, it won't be shown again</span>
                  <div className="hh-code-row">
                    <code className="mcp-token-value">{newToken}</code>
                    <button className="btn btn-secondary btn-sm" onClick={handleCopyToken}>
                      {tokenCopied ? '✓ Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="mcp-connect-steps">
                    <div className="hh-code-label">In Claude Code, run:</div>
                    <code className="mcp-cmd">claude mcp add --transport http rouxlo {MCP_URL} --header "Authorization: Bearer {newToken}"</code>
                    <div className="hh-code-hint" style={{ marginTop: 6 }}>
                      Server URL: <code>{MCP_URL}</code> · Auth header: <code>Authorization: Bearer &lt;token&gt;</code>
                    </div>
                  </div>
                </div>
              )}

              <button className="btn btn-primary btn-sm" onClick={handleGenerateToken} disabled={tokenBusy} style={{ marginTop: 10 }}>
                {tokenBusy ? 'Generating…' : '✨ Generate connection token'}
              </button>
              {tokenError && <div className="form-error" style={{ marginTop: 6 }}>{tokenError}</div>}

              {tokens.length > 0 && (
                <div className="mcp-token-list">
                  {tokens.map(t => (
                    <div key={t.id} className="mcp-token-row">
                      <div>
                        <div className="mcp-token-name">{t.name || 'Token'}</div>
                        <div className="hh-code-hint">
                          Added {new Date(t.created_at).toLocaleDateString()}
                          {t.last_used_at ? ` · last used ${new Date(t.last_used_at).toLocaleDateString()}` : ' · never used'}
                        </div>
                      </div>
                      <button className="btn btn-ghost btn-sm" onClick={() => handleRevokeToken(t.id)}>Revoke</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="settings-section">
              <h3 className="settings-section-title">Household</h3>
              <p className="settings-desc">
                {isSolo
                  ? 'Share your invite code with a partner or family member so you can plan meals together.'
                  : `You're sharing this account with ${members.length - 1} other ${members.length - 1 === 1 ? 'person' : 'people'}.`}
              </p>

              <div className="hh-code-block">
                <span className="hh-code-label">Your invite code</span>
                <div className="hh-code-row">
                  <span className="hh-code">{household.invite_code}</span>
                  <button className="btn btn-secondary btn-sm" onClick={handleCopyCode}>
                    {codeCopied ? '✓ Copied' : 'Copy'}
                  </button>
                  <button className="btn btn-primary btn-sm" onClick={handleShare}>
                    Share
                  </button>
                </div>
                <span className="hh-code-hint">Share this 6-character code with anyone you want to share your meal library with.</span>
              </div>
            </div>

            {/* ── Members list ── */}
            {!isSolo && (
              <div className="settings-section">
                <h3 className="settings-section-title">Members</h3>
                <ul className="hh-members">
                  {members.map(m => (
                    <li key={m.user_id} className="hh-member">
                      <span className="hh-member-avatar">👤</span>
                      <span className="hh-member-info">
                        <span className="hh-member-name">
                          {m.display_name || (m.user_id === currentUserId ? 'You' : 'Member')}
                          {m.user_id === currentUserId && ' (you)'}
                        </span>
                        <span className="hh-member-since">
                          Joined {new Date(m.joined_at).toLocaleDateString()}
                        </span>
                      </span>
                      {m.user_id === currentUserId ? (
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => setShowLeaveConfirm(true)}
                        >
                          Leave
                        </button>
                      ) : isCreator ? (
                        <button
                          className="btn btn-ghost btn-sm hh-remove-btn"
                          onClick={() => { setRemoveConfirmId(m.user_id); setRemoveError('') }}
                        >
                          Remove
                        </button>
                      ) : null}

                      {removeConfirmId === m.user_id && (
                        <div className="hh-leave-confirm hh-remove-confirm">
                          <p>Remove <strong>{m.display_name || 'this member'}</strong> from your household? They'll be moved to their own household and lose access to shared meals.</p>
                          {removeError && <div className="form-error" style={{ marginTop: 4 }}>{removeError}</div>}
                          <div className="hh-leave-btns">
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() => handleRemove(m.user_id)}
                              disabled={removingId === m.user_id}
                            >
                              {removingId === m.user_id ? 'Removing…' : 'Yes, Remove'}
                            </button>
                            <button
                              className="btn btn-ghost btn-sm"
                              onClick={() => { setRemoveConfirmId(null); setRemoveError('') }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>

                {showLeaveConfirm && (
                  <div className="hh-leave-confirm">
                    <p>Leave this household? Your meals will stay, but you'll no longer share with other members.</p>
                    <div className="hh-leave-btns">
                      <button className="btn btn-primary btn-sm" onClick={handleLeave} disabled={leaving}>
                        {leaving ? 'Leaving…' : 'Yes, Leave'}
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setShowLeaveConfirm(false)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── Join a household ── */}
            <div className="settings-section">
              <h3 className="settings-section-title">Join a Household</h3>
              <p className="settings-desc">
                Enter someone else's invite code to merge your accounts and share their meal library.
              </p>
              <div className="hh-join-row">
                <input
                  className="form-input hh-join-input"
                  value={joinCode}
                  onChange={e => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                  onKeyDown={e => e.key === 'Enter' && handleJoin()}
                  placeholder="ABC123"
                  maxLength={6}
                  spellCheck={false}
                />
                <button
                  className="btn btn-primary"
                  onClick={handleJoin}
                  disabled={joining || joinCode.length < 6}
                >
                  {joining ? 'Joining…' : 'Join'}
                </button>
              </div>
              {joinError && <div className="form-error" style={{ marginTop: 8 }}>{joinError}</div>}
            </div>
          </>
        ) : (
          <div className="settings-section">
            <p className="settings-desc">
              Household sharing requires a one-time database migration. Run the SQL in
              <code> supabase/migrations/20260412_household_sharing.sql</code> in your Supabase SQL Editor to enable this feature.
            </p>
          </div>
        )}

        {/* ── Share the app ── */}
        <div className="settings-section">
          <h3 className="settings-section-title">Share Rouxlo</h3>
          <p className="settings-desc">Invite a friend to start their own meal journal.</p>
          <div className="share-app-row">
            {navigator.share ? (
              <button className="btn btn-primary btn-sm" onClick={handleShareApp}>
                Share…
              </button>
            ) : (
              <>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => window.open(`sms:?body=${encodeURIComponent(SHARE_TEXT)}`)}
                >
                  📱 Message
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => window.open(`mailto:?subject=Check out Rouxlo&body=${encodeURIComponent(SHARE_TEXT)}`)}
                >
                  ✉️ Email
                </button>
              </>
            )}
            <button className="btn btn-ghost btn-sm" onClick={handleCopyLink}>
              {linkCopied ? '✓ Copied!' : 'Copy Link'}
            </button>
          </div>
        </div>

        {/* ── Appearance ── */}
        <div className="settings-section">
          <h3 className="settings-section-title">Appearance</h3>
          <div className="settings-appearance-row">
            <span className="settings-desc" style={{ margin: 0 }}>Dark mode</span>
            <button className={`theme-toggle ${isDark ? 'active' : ''}`} onClick={onToggleDark}>
              <span className="theme-toggle-thumb" />
            </button>
          </div>
        </div>

        {/* ── Sign out ── */}
        <div className="settings-section settings-signout">
          <button className="btn btn-ghost" onClick={onSignOut}>
            Sign Out
          </button>
        </div>

        {/* ── Build timestamp ── */}
        <div className="settings-build-time">
          Last updated {new Date(__BUILD_TIME__).toLocaleString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric',
            hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
          })}
        </div>
      </div>
    </div>
  )
}
