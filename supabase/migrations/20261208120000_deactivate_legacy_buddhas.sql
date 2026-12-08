-- Retire legacy storefront products. Only the Buda de la Bendición (curated
-- catalog with the precise zone selector) is sold now. Rows are deactivated
-- rather than deleted so existing orders that reference them stay intact.
UPDATE public.products
SET active = false
WHERE slug IN ('buda-meditacion', 'buda-sonriente', 'cabeza-zen');
