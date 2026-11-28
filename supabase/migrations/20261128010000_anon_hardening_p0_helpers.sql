-- Anon read hardening, P0: rollback snapshot helpers. Changes no access by itself.
--
-- PRECONDITIONS: none.
-- APPLY: paste this whole file in the Supabase SQL editor, once, before P1.
--   P1-P4 are NOT for `supabase db push`: each one raises unless confirmed by hand.
-- VERIFY (read-only):
--   SELECT proname FROM pg_proc WHERE pronamespace = 'anon_hardening'::regnamespace ORDER BY 1;
-- ROLLBACK (only after every applied phase was rolled back):
--   DROP SCHEMA anon_hardening CASCADE;
--
-- Why snapshots: some live policies were created outside the repositories, so their
-- exact definitions are read from the catalog right before each phase drops them.

CREATE SCHEMA IF NOT EXISTS anon_hardening;
REVOKE ALL ON SCHEMA anon_hardening FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS anon_hardening.rollback_sql (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  phase     text NOT NULL,
  statement text NOT NULL,
  UNIQUE (phase, statement)
);
REVOKE ALL ON anon_hardening.rollback_sql FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION anon_hardening.record(p_phase text, p_statement text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO anon_hardening.rollback_sql (phase, statement)
  VALUES (p_phase, p_statement)
  ON CONFLICT (phase, statement) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION anon_hardening.require_confirmation(p_phase text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('anon_hardening.confirm', true) IS DISTINCT FROM p_phase THEN
    RAISE EXCEPTION '% not confirmed. Check its PRECONDITIONS, then run SET anon_hardening.confirm = ''%''; together with the file.', p_phase, p_phase;
  END IF;
END;
$$;

-- Dropping the public policy without this one would lock the app out of the table.
CREATE OR REPLACE FUNCTION anon_hardening.require_employee_read(p_tables text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY p_tables LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                   WHERE schemaname = 'public' AND tablename = t
                     AND policyname = 'Active employees - read ' || t) THEN
      RAISE EXCEPTION 'Missing policy "Active employees - read %": nothing was changed.', t;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION anon_hardening.snapshot_policies(p_phase text, p_table text, p_names text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  FOR p IN SELECT * FROM pg_policies
           WHERE schemaname = 'public' AND tablename = p_table AND policyname = ANY (p_names)
           ORDER BY policyname
  LOOP
    PERFORM anon_hardening.record(p_phase,
      format('DROP POLICY IF EXISTS %I ON public.%I', p.policyname, p.tablename));
    PERFORM anon_hardening.record(p_phase, format(
      'CREATE POLICY %I ON public.%I AS %s FOR %s TO %s%s%s',
      p.policyname, p.tablename, p.permissive, p.cmd,
      (SELECT string_agg(CASE WHEN r = 'public' THEN 'PUBLIC' ELSE quote_ident(r) END, ', ')
         FROM unnest(p.roles) AS r),
      coalesce(' USING (' || p.qual || ')', ''),
      coalesce(' WITH CHECK (' || p.with_check || ')', '')));
  END LOOP;
END;
$$;

-- Table, view and column grants held by PUBLIC, anon, authenticated and service_role.
CREATE OR REPLACE FUNCTION anon_hardening.snapshot_relation_grants(p_phase text, p_rel regclass)
RETURNS void LANGUAGE sql AS $$
  SELECT anon_hardening.record(p_phase, format(
    'GRANT %s%s ON %I.%I TO %s', g.privilege_type, g.col, n.nspname, c.relname,
    CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END))
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL (
    SELECT a.privilege_type, a.grantee, '' AS col FROM aclexplode(c.relacl) AS a
    UNION ALL
    SELECT a.privilege_type, a.grantee, format(' (%I)', att.attname)
    FROM pg_attribute att CROSS JOIN LATERAL aclexplode(att.attacl) AS a
    WHERE att.attrelid = c.oid AND att.attacl IS NOT NULL
  ) AS g
  WHERE c.oid = p_rel
    AND (g.grantee = 0 OR pg_get_userbyid(g.grantee) IN ('anon', 'authenticated', 'service_role'));
$$;

CREATE OR REPLACE FUNCTION anon_hardening.snapshot_function_grants(p_phase text, p_fn regprocedure)
RETURNS void LANGUAGE sql AS $$
  SELECT anon_hardening.record(p_phase, format(
    'GRANT EXECUTE ON FUNCTION %I.%I(%s) TO %s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
    CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END))
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
  WHERE p.oid = p_fn
    AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'));
$$;

-- Revokes PUBLIC and anon; authenticated and service_role keep whatever they could already read.
CREATE OR REPLACE FUNCTION anon_hardening.revoke_anon_relation(p_phase text, p_rel regclass)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_name text;
  v_role text;
  v_keep text[] := '{}';
BEGIN
  SELECT format('%I.%I', n.nspname, c.relname) INTO v_name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = p_rel;
  FOREACH v_role IN ARRAY ARRAY['authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_role, p_rel, 'SELECT') THEN
      v_keep := v_keep || v_role;
    END IF;
  END LOOP;
  PERFORM anon_hardening.snapshot_relation_grants(p_phase, p_rel);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, anon', v_name);
  FOREACH v_role IN ARRAY v_keep LOOP
    IF NOT has_table_privilege(v_role, p_rel, 'SELECT') THEN
      EXECUTE format('GRANT SELECT ON %s TO %I', v_name, v_role);
    END IF;
  END LOOP;
END;
$$;

-- Value that P2 expects in anon_hardening.views.
CREATE OR REPLACE FUNCTION anon_hardening.views_without_invoker()
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(c.relname, ',' ORDER BY c.relname), '')
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
    AND NOT coalesce(c.reloptions, '{}') && ARRAY['security_invoker=true', 'security_invoker=on', 'security_invoker=1'];
$$;

CREATE OR REPLACE FUNCTION anon_hardening.restore(p_phase text)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  s record;
  n integer := 0;
BEGIN
  FOR s IN SELECT statement FROM anon_hardening.rollback_sql WHERE phase = p_phase ORDER BY id LOOP
    EXECUTE s.statement;
    n := n + 1;
  END LOOP;
  IF n = 0 THEN
    RAISE EXCEPTION 'No rollback snapshot for %.', p_phase;
  END IF;
  DELETE FROM anon_hardening.rollback_sql WHERE phase = p_phase;
  RETURN n;
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA anon_hardening FROM PUBLIC, anon, authenticated;
