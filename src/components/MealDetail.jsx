import { useState, useRef } from 'react'
import Stars from './Stars'
import { daysSince, formatDate } from '../utils/format'
import { isImageUrl } from '../utils/storage'
import { scaleIngredients } from '../utils/scaleIngredients'
import CookMode from './CookMode'

function renderStepText(text) {
  const parts = text.split(/(If desired[,.]?|[Oo]ptional[,:]?)/g)
  return parts.map((part, i) =>
    /^(If desired[,.]?|[Oo]ptional[,:]?)$/.test(part)
      ? <em key={i} className="step-optional">{part}</em>
      : part
  )
}

function parseSteps(instructions) {
  return (instructions || '')
    .split(/ \| |\n/)
    .map(s => s.replace(/^\d+\.\s*/, '').trim())
    .filter(Boolean)
}

export default function MealDetail({ meal, onClose, inWeek, onAddToWeek, onDelete, onEdit, onReimport, onRemoveFromWeek, contextServings }) {
  const [adding, setAdding] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [scaledServings, setScaledServings] = useState(contextServings ?? meal.servings ?? null)
  const [cookMode, setCookMode] = useState(false)
  const [photoIndex, setPhotoIndex] = useState(0)
  const touchStartX = useRef(0)

  const originalServings = meal.servings || null

  // Ingredients added/changed since import (baseline = original_ingredients).
  // Reorder new-first on the RAW list, then scale so order is preserved and
  // the leading `newCount` items can be marked "New".
  const baseline = meal.original_ingredients || null
  const isNewIng = (ing) => !!baseline && !baseline.includes(ing)
  const rawIngredients = meal.ingredients || []
  const orderedRaw = baseline
    ? [...rawIngredients].sort((a, b) => (isNewIng(b) ? 1 : 0) - (isNewIng(a) ? 1 : 0))
    : rawIngredients
  const newCount = orderedRaw.filter(isNewIng).length
  const displayIngredients = scaledServings && originalServings
    ? scaleIngredients(orderedRaw, originalServings, scaledServings)
    : orderedRaw

  const days = daysSince(meal.last_made)
  const steps = parseSteps(meal.instructions)
  const instructionsShort = meal.instructions && meal.instructions.length < 100

  const handleAddToWeek = async () => {
    setAdding(true)
    try {
      await onAddToWeek(meal.id)
    } finally {
      setAdding(false)
    }
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await onDelete(meal.id)
      onClose()
    } finally {
      setDeleting(false)
    }
  }

  return (
    <>
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-detail slide-up" onClick={e => e.stopPropagation()}>

        {/* Sticky top bar */}
        <div className="detail-sticky-bar">
          <button className="btn btn-ghost detail-exit-btn" onClick={onClose}>Exit</button>
          <div className="detail-sticky-actions">
            <button className="btn btn-cook" onClick={() => setCookMode(true)}>👨‍🍳 Cook</button>
            <button className="btn btn-edit" onClick={() => onEdit(meal)}>✏️ Edit</button>
            {onRemoveFromWeek ? (
              <button className="btn btn-ghost" onClick={onRemoveFromWeek}>Remove from Week</button>
            ) : (
              <button
                className={`btn ${inWeek ? 'btn-in-week' : 'btn-primary'}`}
                onClick={inWeek ? undefined : handleAddToWeek}
                disabled={inWeek || adding}
              >
                {adding ? 'Adding…' : inWeek ? '✓ In This Week' : 'Add to This Week'}
              </button>
            )}
          </div>
        </div>

        {/* Scrollable content body */}
        <div className="detail-body">
          <div className="detail-header">
            <h2 className="detail-title">{meal.name}</h2>
            <Stars rating={meal.rating} size="lg" />
          </div>

          {meal.summary && (
            <div className="detail-section detail-summary">
              <div className="detail-section-label">Summary</div>
              <p className="detail-summary-text">{meal.summary}</p>
            </div>
          )}

          <div className="detail-stats">
            <div className="stat-box">
              <div className="stat-value">{meal.times_made}×</div>
              <div className="stat-label">Times Made</div>
            </div>
            <div className="stat-box">
              <div className="stat-value">{meal.last_made ? `${days}d` : '—'}</div>
              <div className="stat-label">Days Since</div>
            </div>
            <div className="stat-box">
              <div className="stat-value" style={{ fontSize: 14 }}>{formatDate(meal.last_made)}</div>
              <div className="stat-label">Last Made</div>
            </div>
            {meal.cook_time && (
              <div className="stat-box">
                <div className="stat-value" style={{ fontSize: 14 }}>{meal.cook_time}</div>
                <div className="stat-label">Cook Time</div>
              </div>
            )}
          </div>

          {meal.source && (
            <a href={meal.source} target="_blank" rel="noopener noreferrer" className="source-link">
              ↗ View original recipe
            </a>
          )}

          {(() => {
            const allPhotos = meal.photo_urls?.length > 0
              ? meal.photo_urls
              : (meal.photo_url ? [meal.photo_url] : [])
            if (allPhotos.length === 0) return null
            const idx = Math.min(photoIndex, allPhotos.length - 1)
            const currentUrl = allPhotos[idx]

            if (allPhotos.length === 1) {
              return (
                <div className="recipe-attachment">
                  {isImageUrl(currentUrl) ? (
                    <a href={currentUrl} target="_blank" rel="noopener noreferrer" className="recipe-photo-link">
                      <img src={currentUrl} alt="Recipe photo" className="recipe-photo-thumb" />
                      <span className="recipe-photo-label">View recipe photo</span>
                    </a>
                  ) : (
                    <a href={currentUrl} target="_blank" rel="noopener noreferrer" className="recipe-attachment-link">
                      📎 View recipe attachment
                    </a>
                  )}
                </div>
              )
            }

            return (
              <div className="recipe-attachment">
                <div
                  className="photo-carousel"
                  onTouchStart={e => { touchStartX.current = e.touches[0].clientX }}
                  onTouchEnd={e => {
                    const dx = e.changedTouches[0].clientX - touchStartX.current
                    if (dx > 50) setPhotoIndex(i => (i - 1 + allPhotos.length) % allPhotos.length)
                    else if (dx < -50) setPhotoIndex(i => (i + 1) % allPhotos.length)
                  }}
                >
                  <button
                    className="carousel-btn"
                    onClick={() => setPhotoIndex(i => (i - 1 + allPhotos.length) % allPhotos.length)}
                    aria-label="Previous photo"
                  >◀</button>
                  <a href={currentUrl} target="_blank" rel="noopener noreferrer" className="carousel-img-wrap">
                    {isImageUrl(currentUrl) ? (
                      <img src={currentUrl} alt={`Photo ${idx + 1} of ${allPhotos.length}`} className="carousel-photo-img" />
                    ) : (
                      <span className="recipe-attachment-link">📎 Attachment {idx + 1}</span>
                    )}
                  </a>
                  <button
                    className="carousel-btn"
                    onClick={() => setPhotoIndex(i => (i + 1) % allPhotos.length)}
                    aria-label="Next photo"
                  >▶</button>
                </div>
                <div className="carousel-counter">Photo {idx + 1} of {allPhotos.length}</div>
              </div>
            )
          })()}

          {(meal.calories || meal.protein_g || meal.carbs_g || meal.fat_g) && (
            <div className="detail-section">
              <div className="detail-section-label">
                Nutrition{meal.servings ? ` · per serving (serves ${meal.servings})` : ' · per serving'}
              </div>
              <div className="nutrition-grid">
                {meal.calories != null && (
                  <div className="nutrition-box">
                    <div className="nutrition-value">{meal.calories}</div>
                    <div className="nutrition-label">Calories</div>
                  </div>
                )}
                {meal.protein_g != null && (
                  <div className="nutrition-box">
                    <div className="nutrition-value">{meal.protein_g}g</div>
                    <div className="nutrition-label">Protein</div>
                  </div>
                )}
                {meal.carbs_g != null && (
                  <div className="nutrition-box">
                    <div className="nutrition-value">{meal.carbs_g}g</div>
                    <div className="nutrition-label">Carbs</div>
                  </div>
                )}
                {meal.fat_g != null && (
                  <div className="nutrition-box">
                    <div className="nutrition-value">{meal.fat_g}g</div>
                    <div className="nutrition-label">Fat</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {meal.ingredients?.length > 0 && (
            <div className="detail-section">
              <div className="detail-section-label-row">
                <span className="detail-section-label">Ingredients</span>
                {originalServings && (
                  <div className="serving-scaler">
                    <button
                      className="scaler-btn"
                      onClick={() => setScaledServings(s => Math.max(1, (s || originalServings) - 1))}
                      disabled={(scaledServings || originalServings) <= 1}
                    >−</button>
                    <span className="scaler-value">
                      {scaledServings || originalServings} srv
                      {scaledServings && scaledServings !== originalServings
                        ? <span className="scaler-original"> (orig: {originalServings})</span>
                        : null}
                    </span>
                    <button
                      className="scaler-btn"
                      onClick={() => setScaledServings(s => (s || originalServings) + 1)}
                    >+</button>
                  </div>
                )}
              </div>
              {newCount > 0 && (
                <div className="ing-new-label">✦ added or adjusted</div>
              )}
              <ul className="ingredient-list">
                {displayIngredients.map((ing, i) => (
                  <li key={i} className={`ingredient-item${i < newCount ? ' ingredient-item-new' : ''}`}>
                    {ing}
                    {i < newCount && <span className="chip-new-dot" aria-label="added or adjusted"> ✦</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="detail-section">
            <div className="detail-section-label">Instructions</div>
            {steps.length > 0 ? (
              <>
                <ol className="instruction-list">
                  {steps.map((step, i) => (
                    <li key={i} className="instruction-step">
                      <span className="instruction-num">{i + 1}</span>
                      <span className="instruction-step-text">{renderStepText(step)}</span>
                    </li>
                  ))}
                </ol>
                {instructionsShort && (
                  <div className="reimport-hint">
                    These instructions look brief — try re-importing the recipe for more detail.
                    {meal.source && onReimport && (
                      <button
                        className="reimport-btn"
                        onClick={() => { onClose(); onReimport(meal.source) }}
                      >
                        Re-import
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="instruction-empty">No instructions saved yet.</p>
            )}
          </div>

          {meal.notes && (
            <div className="detail-section">
              <div className="detail-section-label">Notes</div>
              <blockquote className="notes-quote">{meal.notes}</blockquote>
            </div>
          )}

          {meal.tags?.length > 0 && (
            <div className="detail-section">
              <div className="detail-section-label">Tags</div>
              <div className="tag-row">
                {meal.tags.map(tag => (
                  <span key={tag} className="tag">{tag}</span>
                ))}
              </div>
            </div>
          )}

          {/* Delete zone */}
          <div className="delete-zone">
            {!confirmDelete ? (
              <button className="btn-delete-recipe" onClick={() => setConfirmDelete(true)}>
                Delete Recipe
              </button>
            ) : (
              <div className="delete-confirm-row">
                <span className="delete-confirm-text">Are you sure?</span>
                <button className="btn btn-primary" onClick={handleDelete} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Yes, Delete'}
                </button>
                <button className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>Cancel</button>
              </div>
            )}
          </div>
        </div>

      </div>
    </div>

    {cookMode && (
      <CookMode
        meal={meal}
        scaledIngredients={displayIngredients}
        scaledServings={scaledServings}
        originalServings={originalServings}
        onClose={() => setCookMode(false)}
      />
    )}
  </>
  )
}
