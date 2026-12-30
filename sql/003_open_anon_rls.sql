-- ==============================================================================
-- RCLA Project Map: Restore Frictionless Maintainer Access (Open Anon RLS)
-- ==============================================================================
-- Run in Supabase Dashboard > SQL Editor to allow Maintainer Mode (Ctrl+Shift+M)
-- to edit projects, clubs, links, and media without a separate Supabase login.
-- Preserves the 'public.clubs' table and 'projects.club_id' column.
-- ==============================================================================

DO $$
DECLARE
  tbl text;
  pol record;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['projects', 'project_links', 'project_assets', 'clubs']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);

    FOR pol IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, tbl);
    END LOOP;

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true)',
      'Allow app access on ' || tbl, tbl
    );
  END LOOP;
END $$;

-- Restore open Storage policies for 'project-media' bucket
DROP POLICY IF EXISTS "Public read project-media" ON storage.objects;
DROP POLICY IF EXISTS "Maintainer insert project-media" ON storage.objects;
DROP POLICY IF EXISTS "Maintainer update project-media" ON storage.objects;
DROP POLICY IF EXISTS "Maintainer delete project-media" ON storage.objects;
DROP POLICY IF EXISTS "Allow project-media access" ON storage.objects;

CREATE POLICY "Allow project-media access"
  ON storage.objects FOR ALL
  TO anon, authenticated
  USING (bucket_id = 'project-media')
  WITH CHECK (bucket_id = 'project-media');
