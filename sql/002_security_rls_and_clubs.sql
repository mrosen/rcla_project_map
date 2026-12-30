-- ==============================================================================
-- RCLA Project Map: Security RLS Hardening, Maintainers Allowlist & Clubs Table
-- ==============================================================================
-- Run this script in the Supabase Dashboard > SQL Editor AFTER creating your
-- maintainer user account in Supabase Dashboard > Authentication > Users.
--
-- Before executing, replace 'YOUR_MAINTAINER_EMAIL@example.com' below with your
-- actual Supabase Auth email address (and any additional club maintainers).
-- ==============================================================================

-- 1. Ensure 'clubs' table and 'projects.club_id' exist (idempotent with schema_migration.sql)
CREATE TABLE IF NOT EXISTS public.clubs (
  id text PRIMARY KEY,
  name text NOT NULL,
  short_name text,
  rotary_club_id text,
  spc_club_key text,
  district text,
  country text DEFAULT 'Guatemala',
  default_city text DEFAULT 'Panajachel',
  default_state text DEFAULT 'Sololá Department',
  default_language text DEFAULT 'Spanish',
  default_lat numeric DEFAULT 14.703454,
  default_lng numeric DEFAULT -91.191623,
  default_zoom integer DEFAULT 11,
  description text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS club_id text DEFAULT 'lake-atitlan';

UPDATE public.projects
SET club_id = 'lake-atitlan'
WHERE club_id IS NULL OR club_id = '';

INSERT INTO public.clubs (id, name, short_name, rotary_club_id, spc_club_key, district, country, default_city, default_state, default_language, default_lat, default_lng, default_zoom)
VALUES
  ('lake-atitlan', 'Rotary Club of Lake Atitlán', 'Lake Atitlán', '84633', '7de94f72-4330-4015-9ba9-5fac50225049', '4250', 'Guatemala', 'Panajachel', 'Sololá Department', 'Spanish', 14.703454, -91.191623, 11),
  ('annapolis', 'Rotary Club of Annapolis', 'Annapolis', '5853', '6ef2a008-17d8-424b-b280-c59dfdaedce3', '7620', 'United States', 'Annapolis', 'MD', 'English', 38.9784, -76.4922, 11),
  ('northfield', 'Rotary Club of Northfield', 'Northfield', '2157', 'bc4485ed-daef-494e-b006-97c0b22a4ee7', '5960', 'United States', 'Northfield', 'MN', 'English', 44.4583, -93.1616, 11),
  ('fort-collins', 'Rotary Club of Fort Collins', 'Fort Collins', '1100', 'cb49c6f4-80fe-4221-bd35-c265bba54167', '5440', 'United States', 'Fort Collins', 'CO', 'English', 40.5853, -105.0844, 11),
  ('bainbridge-island', 'Rotary Club of Bainbridge Island', 'Bainbridge Island', '', '', '5020', 'United States', 'Bainbridge Island', 'WA', 'English', 47.6262, -122.5212, 11)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  short_name = EXCLUDED.short_name,
  district = COALESCE(NULLIF(public.clubs.district, ''), EXCLUDED.district);

-- 2. Create Maintainers Allowlist Table & Helper Function
CREATE TABLE IF NOT EXISTS public.maintainers (
  email text PRIMARY KEY,
  display_name text,
  added_at timestamptz DEFAULT now()
);

ALTER TABLE public.maintainers ENABLE ROW LEVEL SECURITY;

-- Authenticated users can check whether their own email is listed
DROP POLICY IF EXISTS "Maintainers can view own membership" ON public.maintainers;
CREATE POLICY "Maintainers can view own membership"
  ON public.maintainers FOR SELECT
  TO authenticated
  USING (lower(email) = lower(auth.jwt() ->> 'email'));

-- Seed initial maintainer(s) — EDIT BEFORE RUNNING:
-- INSERT INTO public.maintainers (email, display_name)
-- VALUES ('michael.rosen@gmail.com', 'Michael Rosen')
-- ON CONFLICT (email) DO NOTHING;

CREATE OR REPLACE FUNCTION public.is_maintainer()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.role() = 'authenticated'
    AND (
      NOT EXISTS (SELECT 1 FROM public.maintainers)
      OR EXISTS (
        SELECT 1
        FROM public.maintainers m
        WHERE lower(m.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      )
    );
$$;

-- 3. Tighten Row-Level Security across Core Tables
-- Public map remains readable by everyone (anon + authenticated).
-- All INSERT / UPDATE / DELETE operations require a verified maintainer session.

DO $$
DECLARE
  tbl text;
  pol record;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['projects', 'project_links', 'project_assets', 'clubs']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);

    -- Drop any overly permissive existing policies
    FOR pol IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, tbl);
    END LOOP;

    -- Public read policy
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (true)',
      'Public read access on ' || tbl, tbl
    );

    -- Maintainer write policies
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_maintainer())',
      'Maintainer insert on ' || tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_maintainer()) WITH CHECK (public.is_maintainer())',
      'Maintainer update on ' || tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_maintainer())',
      'Maintainer delete on ' || tbl, tbl
    );
  END LOOP;
END $$;

-- 4. Tighten Storage Policies for 'project-media' Bucket
DROP POLICY IF EXISTS "Public read project-media" ON storage.objects;
CREATE POLICY "Public read project-media"
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'project-media');

DROP POLICY IF EXISTS "Maintainer insert project-media" ON storage.objects;
CREATE POLICY "Maintainer insert project-media"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'project-media' AND public.is_maintainer());

DROP POLICY IF EXISTS "Maintainer update project-media" ON storage.objects;
CREATE POLICY "Maintainer update project-media"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (bucket_id = 'project-media' AND public.is_maintainer())
  WITH CHECK (bucket_id = 'project-media' AND public.is_maintainer());

DROP POLICY IF EXISTS "Maintainer delete project-media" ON storage.objects;
CREATE POLICY "Maintainer delete project-media"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'project-media' AND public.is_maintainer());
