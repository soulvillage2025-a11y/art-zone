-- Modelos 3D de Budas subidos por el taller desde /admin/modelos.
-- Cada modelo guarda su foto, mapa de profundidad y mapa de capas en el bucket
-- público "buddha-models" (carpeta = id del modelo). Solo admin/operador escribe;
-- los clientes solo ven los modelos publicados.

CREATE TABLE IF NOT EXISTS public.buddha_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'Figuras',
  description text NOT NULL DEFAULT '',
  base_price integer NOT NULL DEFAULT 0 CHECK (base_price >= 0),
  production_days integer NOT NULL DEFAULT 7 CHECK (production_days > 0),
  published boolean NOT NULL DEFAULT false,
  map_width integer NOT NULL,
  map_height integer NOT NULL,
  depth_scale real NOT NULL DEFAULT 0.35,
  zones jsonb NOT NULL DEFAULT '[]'::jsonb,
  files jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.buddha_models ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Modelos publicados visibles para todos" ON public.buddha_models;
CREATE POLICY "Modelos publicados visibles para todos"
  ON public.buddha_models FOR SELECT
  USING (published = true);

DROP POLICY IF EXISTS "Taller gestiona modelos" ON public.buddha_models;
CREATE POLICY "Taller gestiona modelos"
  ON public.buddha_models FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'operador'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'operador'));

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'buddha-models',
  'buddha-models',
  true,
  12582912,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Archivos de modelos visibles para todos" ON storage.objects;
CREATE POLICY "Archivos de modelos visibles para todos"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'buddha-models');

DROP POLICY IF EXISTS "Taller sube archivos de modelos" ON storage.objects;
CREATE POLICY "Taller sube archivos de modelos"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'buddha-models'
    AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'operador'))
  );

DROP POLICY IF EXISTS "Taller actualiza archivos de modelos" ON storage.objects;
CREATE POLICY "Taller actualiza archivos de modelos"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'buddha-models'
    AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'operador'))
  );

DROP POLICY IF EXISTS "Taller borra archivos de modelos" ON storage.objects;
CREATE POLICY "Taller borra archivos de modelos"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'buddha-models'
    AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'operador'))
  );
