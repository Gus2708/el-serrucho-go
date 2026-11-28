# Closing anonymous reads: rollout checklist

Goal: only active employees (`authenticated`) and server processes (`service_role`) read business
tables. Nothing here has been applied. You run each phase by hand in the Supabase SQL editor.

## Before anything

- **Do not run `supabase db push` while P1-P4 are unapplied.** Each phase raises unless confirmed, so
  a push stops at P1. After applying by hand, record it with
  `supabase migration repair --status applied <version>` if you track migrations with the CLI.
- **Do not re-run `Hybrid-on-cloud/sql/harden_rls.sql` or `crear_tabla_productos.sql` after a phase.**
  They recreate public read policies, and `harden_rls.sql` also deletes the P4 write policies.
- Save the current state outside the database (read-only):

  ```sql
  SELECT * FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;
  SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
  WHERE table_schema = 'public' AND grantee IN ('anon', 'PUBLIC') ORDER BY 1, 2, 3;
  ```

- Apply `..._anon_hardening_p0_helpers.sql` once. It changes no access; it adds the private
  `anon_hardening` schema that stores each phase's exact rollback.

## How to apply a phase

1. Check its preconditions.
2. In one SQL editor run: `SET anon_hardening.confirm = 'P<n>';` followed by the whole file.
3. Run the VERIFY queries in the file header.
4. Do the checks below.
5. Anything broken: `SELECT anon_hardening.restore('P<n>');`, confirm it works again, then investigate.

Roll back later phases first (P4, then P3, P2, P1). If the snapshot is lost, each file header lists the
statements known from the repositories.

## Checks after every phase

| Check | How | Expected |
|---|---|---|
| WhatsApp bot | Ask it the price and stock of a known product | Same answer as before |
| Widget sync | Widget status and `/api/v1/sync/status` on PC PRINCIPAL | Counts shown, no errors; a sync completes |
| App login | Log in on web and APK | Dashboard loads |
| Ventas | Open the tab, search a client, open a sale | Rows and detail lines |
| Clientes | Órdenes > client selector, search a name | Results |
| Órdenes | Open history, a budget in edit mode, the sync badge | Data and prices present |
| Demo mode | Open the demo | Screens show sample data |

A screen that turns **empty without an error** usually means a missing policy for `authenticated`.

## Phases

| Phase | Closes | Preconditions | Watch especially |
|---|---|---|---|
| P1 | `get_products_for_anomaly_check()`, `clientes` | P0; widget `app.py` status on service key; app build deployed | Clientes; "detect anomalies" button in Alertas |
| P2 | `ventas`, `ventas_detalle`, all `vw_*`, `get_top_productos` | P1; `app.py` status and bot `ventas_detalle` readers on service key; app build (web and APK) deployed; pre-check reviewed | Ventas, Home KPIs, Reportes |
| P3 | `productos`, `tazas`, product views | P2; bot (including the **live** n8n workflows and Vercel `/api/rag` with auth) and every widget reader switched and verified | Bot answers, widget rates, Inventario |
| P4 | `comandos_remotos` for anon (read, insert, update) | P3; nothing uses the anon key on this table; `SUPABASE_SERVICE_KEY` set on PC PRINCIPAL | Sync button from the app, listener picks up the command, "reset" of a stuck sync |
| P5 | `SECURITY DEFINER` helpers for anon and authenticated: `popularidad_productos`, `refrescar_popularidad*`, `maxcam_equivalentes`, `corpnorte_equivalentes`, `marcar_manual_desde`, `reactivar_sesiones_manuales_vencidas` | P1-P4; bot and Maxcam/Corpnorte listeners on the service key | Bot product answers (popularity ranking), Maxcam/Corpnorte equivalent suggestions |

Older APKs still installed keep working while the user is logged in. They lose only anonymous reads.

### P2 pre-check

Run it before P2 (also in the file header):

```sql
SELECT c.relname AS view_name, c.relkind, c.reloptions,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_select,
       anon_hardening.views_without_invoker() AS value_for_anon_hardening_views
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
ORDER BY c.relname;
```

Paste `value_for_anon_hardening_views` into `SET anon_hardening.views = '...';` together with the
confirmation. Those views start applying the caller's RLS, so first confirm that every table they read
has a SELECT policy for employees. A view that joins `ventas` (even one that is not a sales view)
stops returning those columns to `anon` at P2, not at P3.

### Not covered by these phases

- `SECURITY DEFINER` functions outside the P5 list. The P3 header has a query that lists every one
  `anon` can still execute; the session helpers (`is_active_employee`, `validate_session`, `sync_session`,
  `is_admin`, `can_user_make_pedidos`) stay executable on purpose because the signed-in app calls them.
- Other public tables not named above.
