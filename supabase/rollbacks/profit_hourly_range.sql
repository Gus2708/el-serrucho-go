BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';
-- Refuse to remove an unrelated or subsequently changed routine. No CASCADE.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = pg_catalog.to_regprocedure('public.get_profit_hourly(date)')
      AND pg_catalog.obj_description(oid, 'pg_proc') = 'el-serrucho-go:profit_hourly_range:v1'
      AND pg_catalog.md5(prosrc) = '3b16bb0dcc3839251d2a129b03e2d4b7'
      AND NOT prosecdef AND provolatile = 's'
  ) THEN
    RAISE EXCEPTION 'Unexpected get_profit_hourly definition; refusing rollback';
  END IF;
END $$;
DROP FUNCTION public.get_profit_hourly(date);
COMMIT;
