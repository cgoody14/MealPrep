export function daysSince(dateStr) {
  if (!dateStr) return 999;
  return Math.floor((new Date() - new Date(dateStr)) / 86400000);
}

export function formatDate(dateStr) {
  if (!dateStr) return 'Never';
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric'
  });
}

export function getWeekStart() {
  const d = new Date();
  const day = d.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diff = d.getDate() - day; // subtract day index to land on Sunday
  return new Date(new Date().setDate(diff)).toISOString().split('T')[0];
}

export function getWeekRange() {
  const sunday = new Date(getWeekStart() + 'T12:00:00');
  const saturday = new Date(sunday);
  saturday.setDate(sunday.getDate() + 6);
  const fmt = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${fmt(sunday)} – ${fmt(saturday)}`;
}

// Short blurb for recipe cards/previews. Recipes have no dedicated summary
// column, so use `notes` (the AI import fills it with a 2-3 sentence
// description), then fall back to the first instruction step.
export function getRecipeSummary(meal, max = 140) {
  const firstStep = (meal?.instructions || '')
    .split(/ \| |\n/)
    .map(s => s.replace(/^\d+\.\s*/, '').trim())
    .find(Boolean)
  const text = (meal?.notes || '').trim() || firstStep || ''
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:]+$/, '') + '…'
}
