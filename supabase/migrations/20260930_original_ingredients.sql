-- ============================================================
-- Track each recipe's original (as-imported) ingredients so the app
-- can highlight ingredients added/changed afterward. Run once in the
-- Supabase SQL Editor.
-- ============================================================

ALTER TABLE public.meals
  ADD COLUMN IF NOT EXISTS original_ingredients text[];

-- Backfill existing recipes so nothing is falsely flagged as "new"
-- (their current ingredients become the baseline).
UPDATE public.meals
SET original_ingredients = ingredients
WHERE original_ingredients IS NULL;
