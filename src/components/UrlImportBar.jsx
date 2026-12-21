import { useState, useRef, useEffect } from 'react'
import Stars from './Stars'
import { scrapeRecipeWithAI, scrapeRecipeFromImage, generateRecipeFromPrompt, adjustRecipeWithAI, extractRecipeFromText } from '../utils/recipeAgent'
import { uploadRecipeAttachment } from '../utils/storage'
import { ALLOWED_TAGS } from '../lib/tags'

const STATUS_MESSAGES = [
  'Looking up recipe…',
  'Asking Groq…',
  'Extracting ingredients…',
  'Building preview…',
]


const PHOTO_STATUS_MESSAGES = [
  'Reading photo…',
  'Scanning ingredients…',
  'Extracting steps…',
  'Building preview…',
]

const SOCIAL_STATUS_MESSAGES = [
  'Reading the caption…',
  'Asking Groq…',
  'Extracting ingredients…',
  'Building preview…',
]

const TEXT_STATUS_MESSAGES = [
  'Reading your text…',
  'Extracting ingredients…',
  'Writing the steps…',
  'Building preview…',
]

const SOCIAL_LABELS = { tiktok: 'TikTok', instagram: 'Instagram' }

function socialPlatform(s) {
  const t = (s || '').trim().toLowerCase()
  if (/(^|\.|\/\/)tiktok\.com\//.test(t) || /^(https?:\/\/)?(vm|vt)\.tiktok\.com/.test(t)) return 'tiktok'
  if (/(^|\.|\/\/)instagram\.com\//.test(t) || /^(https?:\/\/)?instagr\.am\//.test(t)) return 'instagram'
  return null
}

// What to tell the user when a TikTok/Instagram caption didn't give us a recipe.
function socialFallbackMessage(platform, reason) {
  const label = SOCIAL_LABELS[platform] || 'That'
  const howTo = 'Copy the caption and paste it in the box above, or screenshot the recipe and use photo import below.'
  if (reason === 'no_recipe') {
    return `This ${label} caption doesn't include the full recipe. It may say "recipe in bio" or only be spoken in the video. ${howTo}`
  }
  if (reason === 'parse_failed') {
    return `We found the ${label} caption but couldn't pull a recipe from it. ${howTo}`
  }
  if (platform === 'instagram') {
    return "Instagram doesn't let apps read post captions yet. Screenshot the caption and use photo import below, or copy the caption text and paste it in the box above."
  }
  return `We couldn't read that ${label} post. It may be private or removed. ${howTo}`
}

// Long pasted text with quantities or recipe headers is a recipe to extract,
// not an idea to generate from (e.g. a copied TikTok caption).
function looksLikeRecipeText(s) {
  const t = (s || '').trim()
  if (t.length < 80) return false
  const units = t.match(/\b\d+(?:[./]\d+)?\s*(?:cups?|c\b|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?|g\b|grams?|kg|ml|cloves?|cans?|pinch|sticks?)\b|[½¼¾⅓⅔]/gi) || []
  const hasHeader = /\bingredients?\b|\bdirections\b|\binstructions\b|\bmethod\b/i.test(t)
  return units.length >= 2 || (hasHeader && units.length >= 1)
}

const GENERATE_STATUS_MESSAGES = [
  'Thinking up a recipe…',
  'Choosing ingredients…',
  'Writing the steps…',
  'Building preview…',
]

// A URL has no spaces and contains a scheme or a domain; anything else
// (e.g. "spicy thai peanut noodles") is treated as a description for AI.
function looksLikeUrl(s) {
  const t = (s || '').trim()
  if (!t || /\s/.test(t)) return false
  return /^https?:\/\//i.test(t) || /^www\./i.test(t) || /\.[a-z]{2,}(\/|$|\?)/i.test(t)
}

export default function UrlImportBar({ onImport, reimportUrl, onReimportConsumed }) {
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState('idle') // 'idle' | 'loading' | 'preview'
  const [statusMsg, setStatusMsg] = useState('')
  const [preview, setPreview] = useState(null)
  const [fallbackMsg, setFallbackMsg] = useState('')
  const [successMsg, setSuccessMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [photoFiles, setPhotoFiles] = useState([])
  const [photoObjectUrls, setPhotoObjectUrls] = useState([])
  const [photoError, setPhotoError] = useState('')
  const [describeError, setDescribeError] = useState('')
  const [adjustInput, setAdjustInput] = useState('')
  const [adjusting, setAdjusting] = useState(false)
  const [adjustError, setAdjustError] = useState('')
  // Link of a TikTok/IG post whose caption we couldn't read, so a recipe
  // pasted or photographed afterwards still links back to the video.
  const [pendingSocialUrl, setPendingSocialUrl] = useState('')

  const intervalRef = useRef(null)
  const successTimerRef = useRef(null)
  const fileInputRef = useRef(null)

  useEffect(() => {
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
      if (successTimerRef.current) clearTimeout(successTimerRef.current)
      photoObjectUrls.forEach(u => URL.revokeObjectURL(u))
    }
  }, [])

  // Pre-fill URL when triggered by Re-import button in MealDetail
  useEffect(() => {
    if (reimportUrl) {
      setUrl(reimportUrl)
      setPreview(null)
      setStatus('idle')
      setFallbackMsg('')
      setSuccessMsg('')
      onReimportConsumed?.()
      // Scroll to the import bar
      document.querySelector('.url-import-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [reimportUrl])

  const setField = (key, val) => setPreview(p => ({ ...p, [key]: val }))

  const removeIngredient = (ing) =>
    setField('ingredients', preview.ingredients.filter(i => i !== ing))

  const toggleTag = (tag) =>
    setField('tags', preview.tags.includes(tag)
      ? preview.tags.filter(t => t !== tag)
      : [...preview.tags, tag]
    )

  const startStatusCycle = (messages = STATUS_MESSAGES) => {
    setStatusMsg(messages[0])
    let idx = 0
    intervalRef.current = setInterval(() => {
      idx = (idx + 1) % messages.length
      setStatusMsg(messages[idx])
    }, 1500)
  }

  const stopStatusCycle = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
    setStatusMsg('')
  }

  const handlePhotoSelect = (e) => {
    const files = Array.from(e.target.files || [])
    if (!files.length) return
    setPhotoError('')
    const newUrls = files.map(f => URL.createObjectURL(f))
    setPhotoFiles(prev => [...prev, ...files])
    setPhotoObjectUrls(prev => [...prev, ...newUrls])
    setPreview(null)
    setStatus('idle')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const removePhoto = (idx) => {
    URL.revokeObjectURL(photoObjectUrls[idx])
    setPhotoFiles(prev => prev.filter((_, i) => i !== idx))
    setPhotoObjectUrls(prev => prev.filter((_, i) => i !== idx))
  }

  const handlePhotoImport = async () => {
    if (!photoFiles.length) return
    setStatus('loading')
    setPhotoError('')
    setFallbackMsg('')
    setSuccessMsg('')

    setStatusMsg(PHOTO_STATUS_MESSAGES[0])
    let idx = 0
    intervalRef.current = setInterval(() => {
      idx = (idx + 1) % PHOTO_STATUS_MESSAGES.length
      setStatusMsg(PHOTO_STATUS_MESSAGES[idx])
    }, 1800)

    try {
      const result = await scrapeRecipeFromImage(photoFiles)
      stopStatusCycle()
      setPreview({
        name: result.name || '',
        ingredients: Array.isArray(result.ingredients) ? result.ingredients : [],
        summary: result.summary || '',
        notes: result.notes || '',
        tags: Array.isArray(result.tags) ? result.tags.filter(t => ALLOWED_TAGS.includes(t)) : [],
        cookTime: result.cookTime || '',
        servings: parseInt(result.servings) || null,
        calories: parseInt(result.calories) || null,
        protein_g: parseInt(result.protein_g) || null,
        carbs_g: parseInt(result.carbs_g) || null,
        fat_g: parseInt(result.fat_g) || null,
        instructions: (result.instructions || '').split(' | ').map(s => s.trim()).filter(Boolean).join('\n'),
        source: pendingSocialUrl,
        rating: 3,
      })
      setStatus('preview')
    } catch (err) {
      stopStatusCycle()
      setPhotoError(err.message || 'Could not read this photo. Try a clearer image.')
      setStatus('idle')
    }
  }

  const handleGenerate = async () => {
    if (!url.trim()) return
    setStatus('loading')
    setDescribeError('')
    setFallbackMsg('')
    setSuccessMsg('')

    setStatusMsg(GENERATE_STATUS_MESSAGES[0])
    let idx = 0
    intervalRef.current = setInterval(() => {
      idx = (idx + 1) % GENERATE_STATUS_MESSAGES.length
      setStatusMsg(GENERATE_STATUS_MESSAGES[idx])
    }, 1800)

    try {
      const result = await generateRecipeFromPrompt(url)
      stopStatusCycle()
      setPreview({
        name: result.name || '',
        ingredients: Array.isArray(result.ingredients) ? result.ingredients : [],
        summary: result.summary || '',
        notes: result.notes || '',
        tags: Array.isArray(result.tags) ? result.tags.filter(t => ALLOWED_TAGS.includes(t)) : [],
        cookTime: result.cookTime || '',
        servings: parseInt(result.servings) || null,
        calories: parseInt(result.calories) || null,
        protein_g: parseInt(result.protein_g) || null,
        carbs_g: parseInt(result.carbs_g) || null,
        fat_g: parseInt(result.fat_g) || null,
        instructions: (result.instructions || '').split(' | ').map(s => s.trim()).filter(Boolean).join('\n'),
        source: '',
        rating: 3,
      })
      setStatus('preview')
    } catch (err) {
      stopStatusCycle()
      setDescribeError(err.message || 'Could not generate a recipe. Try rephrasing.')
      setStatus('idle')
    }
  }

  const handleExtractText = async () => {
    if (!url.trim()) return
    setStatus('loading')
    setDescribeError('')
    setFallbackMsg('')
    setSuccessMsg('')
    startStatusCycle(TEXT_STATUS_MESSAGES)

    try {
      const result = await extractRecipeFromText(url)
      stopStatusCycle()
      setPreview({
        name: result.name || '',
        ingredients: Array.isArray(result.ingredients) ? result.ingredients : [],
        summary: result.summary || '',
        notes: result.notes || '',
        tags: Array.isArray(result.tags) ? result.tags.filter(t => ALLOWED_TAGS.includes(t)) : [],
        cookTime: result.cookTime || '',
        servings: parseInt(result.servings) || null,
        calories: parseInt(result.calories) || null,
        protein_g: parseInt(result.protein_g) || null,
        carbs_g: parseInt(result.carbs_g) || null,
        fat_g: parseInt(result.fat_g) || null,
        instructions: (result.instructions || '').split(' | ').map(s => s.trim()).filter(Boolean).join('\n'),
        source: pendingSocialUrl,
        rating: 3,
      })
      setStatus('preview')
    } catch (err) {
      stopStatusCycle()
      setDescribeError(err.message || "Couldn't find a recipe in that text.")
      setStatus('idle')
    }
  }

  const handleAdjust = async (instructionArg) => {
    const instruction = (instructionArg ?? adjustInput).trim()
    if (!instruction || !preview || adjusting) return
    setAdjusting(true)
    setAdjustError('')
    try {
      const result = await adjustRecipeWithAI(preview, instruction)
      setPreview(prev => ({
        ...prev,
        name: result.name || prev.name,
        ingredients: Array.isArray(result.ingredients) ? result.ingredients : prev.ingredients,
        summary: result.summary ?? prev.summary,
        notes: result.notes ?? prev.notes,
        tags: Array.isArray(result.tags) ? result.tags.filter(t => ALLOWED_TAGS.includes(t)) : prev.tags,
        cookTime: result.cookTime || prev.cookTime,
        servings: parseInt(result.servings) || prev.servings,
        calories: parseInt(result.calories) || prev.calories,
        protein_g: parseInt(result.protein_g) || prev.protein_g,
        carbs_g: parseInt(result.carbs_g) || prev.carbs_g,
        fat_g: parseInt(result.fat_g) || prev.fat_g,
        instructions: (result.instructions || '').split(' | ').map(s => s.trim()).filter(Boolean).join('\n') || prev.instructions,
        // Preserve user context that AI shouldn't touch.
        source: prev.source,
        rating: prev.rating,
      }))
      setAdjustInput('')
    } catch (err) {
      setAdjustError(err.message || 'Could not adjust the recipe. Try rephrasing.')
    } finally {
      setAdjusting(false)
    }
  }

  const ADJUST_CHIPS = ['Halve servings', 'Double it', 'Make it vegetarian', 'Make it healthier']

  const handleImport = async () => {
    if (!url.trim()) return
    setStatus('loading')
    setSaveError('')
    setFallbackMsg('')
    setSuccessMsg('')
    const platform = socialPlatform(url)
    startStatusCycle(platform ? SOCIAL_STATUS_MESSAGES : STATUS_MESSAGES)

    // scrapeRecipeWithAI never throws — returns buildFallback on any error.
    // Auto-retry once on a non-blocked fallback (cold starts, transient timeouts).
    // A social caption with no recipe in it won't change on retry, so skip it.
    let result = await scrapeRecipeWithAI(url.trim())
    if (result._fallback && !result._blocked && result._socialReason !== 'no_recipe') {
      await new Promise(r => setTimeout(r, 1500))
      const retry = await scrapeRecipeWithAI(url.trim())
      if (!retry._fallback) result = retry
    }
    stopStatusCycle()

    // TikTok/Instagram post without a usable recipe in the caption: don't open
    // an empty form. Clear the box so the user can paste the caption instead.
    if (result._social && result._fallback) {
      setPendingSocialUrl(url.trim())
      setUrl('')
      setPreview(null)
      setFallbackMsg(socialFallbackMessage(result._social, result._socialReason))
      setStatus('idle')
      return
    }
    setPendingSocialUrl('')

    if (result._approximated) {
      setFallbackMsg(
        "We couldn't read that page, so this is an AI approximation of a similar recipe — please review the ingredients and steps and edit before saving."
      )
    } else if (result._fallback) {
      setFallbackMsg(
        result._blocked
          ? "That site blocks automated access (AllRecipes does this). Take a screenshot of the recipe and use photo import instead, or fill in the details below."
          : "Couldn't reach that recipe site — fill in the details below."
      )
    }

    setPreview({
      name: result.name || '',
      ingredients: Array.isArray(result.ingredients) ? result.ingredients : [],
      summary: result.summary || '',
      notes: result.notes || '',
      tags: Array.isArray(result.tags)
        ? result.tags.filter(t => ALLOWED_TAGS.includes(t))
        : [],
      cookTime: result.cookTime || '',
      servings: parseInt(result.servings) || null,
      calories: parseInt(result.calories) || null,
      protein_g: parseInt(result.protein_g) || null,
      carbs_g: parseInt(result.carbs_g) || null,
      fat_g: parseInt(result.fat_g) || null,
      instructions: (result.instructions || '').split(' | ').map(s => s.trim()).filter(Boolean).join('\n'),
      source: url.trim(),
      rating: 3,
    })
    setStatus('preview')
  }

  const handleSave = async () => {
    if (!preview) return
    setSaving(true)
    setSaveError('')
    try {
      // Upload all photos (non-fatal if any fail)
      let photo_urls = []
      if (photoFiles.length > 0) {
        const results = await Promise.allSettled(photoFiles.map(f => uploadRecipeAttachment(f)))
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') photo_urls.push(r.value)
          else console.warn(`Photo ${i + 1} upload failed:`, r.reason?.message)
        })
      }

      await onImport({
        name: preview.name.trim() || 'Imported Recipe',
        rating: preview.rating ?? 3,
        last_made: null,
        times_made: 0,
        ingredients: preview.ingredients,
        summary: preview.summary || '',
        notes: preview.notes,
        instructions: preview.instructions || '',
        cook_time: preview.cookTime || '',
        servings: preview.servings || null,
        calories: preview.calories || null,
        protein_g: preview.protein_g || null,
        carbs_g: preview.carbs_g || null,
        fat_g: preview.fat_g || null,
        tags: preview.tags,
        source: preview.source,
        photo_url: photo_urls[0] ?? null,
        photo_urls: photo_urls.length > 0 ? photo_urls : null,
      })
      setUrl('')
      setPreview(null)
      setStatus('idle')
      setFallbackMsg('')
      setSuccessMsg('Saved to Recipes!')
      successTimerRef.current = setTimeout(() => setSuccessMsg(''), 2000)
    } catch (err) {
      if (err?.code !== 'RECIPE_LIMIT_REACHED') {
        setSaveError(err.message || 'Failed to save. Please try again.')
      }
    } finally {
      setSaving(false)
    }
  }

  const handleDiscard = () => {
    setUrl('')
    setPreview(null)
    setStatus('idle')
    setSaveError('')
    setFallbackMsg('')
    photoObjectUrls.forEach(u => URL.revokeObjectURL(u))
    setPhotoFiles([])
    setPhotoObjectUrls([])
    setPhotoError('')
    setDescribeError('')
    setAdjustInput('')
    setAdjustError('')
    setPendingSocialUrl('')
    if (fileInputRef.current) fileInputRef.current.value = ''
    stopStatusCycle()
  }

  // Route the unified field: a URL imports, pasted recipe text is extracted,
  // anything else (a short idea) generates with AI.
  const inputMode = looksLikeUrl(url) ? 'url' : looksLikeRecipeText(url) ? 'text' : 'idea'
  const runSmart = () =>
    inputMode === 'url' ? handleImport() : inputMode === 'text' ? handleExtractText() : handleGenerate()

  const handleSmartSubmit = () => {
    if (!url.trim() || status === 'loading') return
    return runSmart()
  }

  // "Try again" in the preview re-runs whichever source produced it.
  const handleRetry = () => runSmart()

  const buttonLabel = status === 'loading'
    ? { url: 'Importing…', text: 'Reading…', idea: 'Generating…' }[inputMode]
    : { url: 'Import', text: 'Import from text', idea: '✨ Generate with AI' }[inputMode]

  return (
    <div className="url-import-section">
      <div className="url-import-bar">
        <span className="url-import-label">Add a Recipe</span>

        {/* Unified smart field: paste a URL OR describe a dish for AI */}
        <div className="smart-import">
          <textarea
            className="form-input smart-import-input"
            value={url}
            onChange={e => setUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSmartSubmit() } }}
            placeholder="Paste a recipe or TikTok link, paste recipe text, or describe a dish for AI to create (e.g. spicy Thai peanut noodles)"
            rows={3}
            disabled={status === 'loading'}
          />
          <div className="smart-import-actions">
            <button
              className="btn btn-primary smart-import-btn"
              onClick={handleSmartSubmit}
              disabled={status === 'loading' || !url.trim()}
            >
              {buttonLabel}
            </button>
            {status === 'preview' && preview && (
              <button
                className="btn btn-secondary"
                onClick={handleRetry}
                disabled={status === 'loading'}
                title="Run it again in case something was missed"
              >
                Try again
              </button>
            )}
          </div>
          <span className="smart-import-hint">
            Paste a recipe site or TikTok link and we'll pull the recipe from the page or caption. You can also paste recipe text, or type an idea and AI will write the full recipe for you.
          </span>
        </div>

        {/* Divider */}
        <div className="import-divider"><span>or</span></div>

        {/* Photo upload row */}
        <div className="photo-upload-row">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            id="recipe-photo-input"
            className="photo-file-input"
            onChange={handlePhotoSelect}
            disabled={status === 'loading'}
          />
          {photoFiles.length === 0 ? (
            <label htmlFor="recipe-photo-input" className="photo-upload-btn">
              📷 Upload Recipe Photo(s)
            </label>
          ) : (
            <div className="multi-photo-selected">
              <div className="multi-photo-grid">
                {photoObjectUrls.map((url, i) => (
                  <div key={i} className="multi-photo-item">
                    <img src={url} alt={`page ${i + 1}`} className="multi-photo-thumb" />
                    <button
                      className="multi-photo-remove"
                      onClick={() => removePhoto(i)}
                      disabled={status === 'loading'}
                      title="Remove"
                    >✕</button>
                    {photoFiles.length > 1 && (
                      <span className="multi-photo-badge">{i + 1}</span>
                    )}
                  </div>
                ))}
                <label
                  htmlFor="recipe-photo-input"
                  className={`multi-photo-add${status === 'loading' ? ' disabled' : ''}`}
                  title="Add more photos"
                >
                  +
                </label>
              </div>
              <div className="multi-photo-actions">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={handlePhotoImport}
                  disabled={status === 'loading'}
                >
                  {status === 'loading' ? 'Scanning…' : `Extract Recipe${photoFiles.length > 1 ? ` (${photoFiles.length} photos)` : ''}`}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    photoObjectUrls.forEach(u => URL.revokeObjectURL(u))
                    setPhotoFiles([])
                    setPhotoObjectUrls([])
                    if (fileInputRef.current) fileInputRef.current.value = ''
                    setPhotoError('')
                  }}
                  disabled={status === 'loading'}
                >Clear</button>
              </div>
            </div>
          )}
        </div>

        {describeError && <div className="import-fallback-msg">{describeError}</div>}

        {status === 'loading' && statusMsg && (
          <div className="import-status-line">{statusMsg}</div>
        )}
        {photoError && <div className="import-fallback-msg">{photoError}</div>}
        {status !== 'loading' && fallbackMsg && (
          <div className="import-fallback-msg">{fallbackMsg}</div>
        )}
        {successMsg && (
          <div className="import-success-msg">{successMsg}</div>
        )}
      </div>

      {status === 'preview' && preview && (
        <div className="import-preview fade-in">
          {/* Adjust with AI */}
          <div className="ai-adjust">
            <div className="ai-adjust-row">
              <input
                className="form-input"
                value={adjustInput}
                onChange={e => setAdjustInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAdjust() } }}
                placeholder="Tell AI how to change it… e.g. make it vegetarian, convert to metric"
                disabled={adjusting}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => handleAdjust()}
                disabled={adjusting || !adjustInput.trim()}
              >
                {adjusting ? 'Adjusting…' : '✨ Adjust'}
              </button>
            </div>
            <div className="ai-adjust-chips">
              {ADJUST_CHIPS.map(chip => (
                <button
                  key={chip}
                  type="button"
                  className="chip chip-suggest"
                  onClick={() => handleAdjust(chip)}
                  disabled={adjusting}
                >
                  {chip}
                </button>
              ))}
            </div>
            {adjustError && <div className="form-error" style={{ marginTop: 6 }}>{adjustError}</div>}
          </div>

          {/* Editable name */}
          <input
            className="import-name-input"
            value={preview.name}
            onChange={e => setField('name', e.target.value)}
            placeholder="Recipe name"
          />

          {/* Editable rating */}
          <div className="import-rating-row">
            <Stars rating={preview.rating} onRate={r => setField('rating', r)} size="md" />
          </div>

          {/* Meta row */}
          {(preview.cookTime || preview.servings || preview.calories || preview.source) && (
            <div className="import-preview-meta">
              {preview.cookTime && <span>⏱ {preview.cookTime}</span>}
              {preview.servings && <span>👥 Serves {preview.servings}</span>}
              {preview.calories && <span>🔥 {preview.calories} cal/serving</span>}
              {preview.source && (
                <a href={preview.source} target="_blank" rel="noopener noreferrer" className="source-link">
                  ↗ Original recipe
                </a>
              )}
            </div>
          )}

          {/* Editable ingredients */}
          <div className="import-section">
            <div className="import-section-label">Ingredients</div>
            {preview.ingredients.length > 0 ? (
              <div className="chip-row">
                {preview.ingredients.map(ing => (
                  <span key={ing} className="chip chip-removable">
                    {ing}
                    <button
                      type="button"
                      className="chip-remove"
                      onClick={() => removeIngredient(ing)}
                    >✕</button>
                  </span>
                ))}
              </div>
            ) : (
              <div className="form-hint">No ingredients yet.</div>
            )}
            <div className="form-hint">Tap ✕ to remove one. To add or change ingredients, use <strong>✨ Adjust with AI</strong> at the top.</div>
          </div>

          {/* Editable summary */}
          <div className="import-section">
            <div className="import-section-label">Summary</div>
            <textarea
              className="form-textarea"
              value={preview.summary || ''}
              onChange={e => setField('summary', e.target.value)}
              placeholder="A sentence or two about the dish…"
              rows={2}
            />
          </div>

          {/* Editable notes */}
          <div className="import-section">
            <div className="import-section-label">Notes</div>
            <textarea
              className="form-textarea"
              value={preview.notes}
              onChange={e => setField('notes', e.target.value)}
              placeholder="Tips or notes…"
              rows={3}
            />
          </div>

          {/* Editable instructions */}
          <div className="import-section">
            <div className="import-section-label">Instructions</div>
            <textarea
              className="form-textarea"
              value={preview.instructions}
              onChange={e => setField('instructions', e.target.value)}
              placeholder={"1. First step.\n2. Second step.\n3. Third step…"}
              rows={5}
            />
          </div>

          {/* Editable tags */}
          <div className="import-section">
            <div className="import-section-label">Tags</div>
            <div className="tag-toggle-row">
              {ALLOWED_TAGS.map(tag => (
                <button
                  key={tag}
                  type="button"
                  className={`tag-toggle ${preview.tags.includes(tag) ? 'active' : ''}`}
                  onClick={() => toggleTag(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>

          {saveError && <div className="form-error" style={{ marginBottom: 8 }}>{saveError}</div>}
          <div className="import-preview-actions">
            <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving…' : 'Save to Rolodex'}
            </button>
            <button className="btn btn-ghost" onClick={handleDiscard} disabled={saving}>Discard</button>
          </div>
        </div>
      )}
    </div>
  )
}
