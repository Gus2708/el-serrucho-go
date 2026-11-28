# Close public/anon reads on Supabase without breaking the WhatsApp bot, widget or app
Objective: only active employees (authenticated) and server processes (service_role) read business tables; every current consumer keeps working.
Repos: el-serrucho-go (app + migrations), Hybrid-on-cloud (widget, PC PRINCIPAL), whatsapp-agent (n8n bot, RAG, Vercel dashboard). Delivery: local work-unit commits per repo; SQL is prepared, never applied by agents; the user applies each phase in the Supabase SQL editor only after its preconditions are deployed and checked. Runners: Jest/typecheck (app), pytest (widget), the bot repo's own tests.

## Specs
- S1: User request verbatim: "apliquemos lo de seguridad pero no quiero que acabe con lo que funciona en el bot de whatsapp y la app".
- S2: Live state (user query 2026-11-28): writes already service_role only. Reads open: "Lectura publica <t>" TO public USING (true) on productos, ventas, ventas_detalle, clientes, tazas, comandos_remotos; anon SELECT policies "Sync Engine - select <t>", "clientes_anon_select" (anon, authenticated), "Allow anon - select tazas", "Listener - read pending"; comandos_remotos "Insercion anon comandos_remotos" (public INSERT), "App marca error_local comandos_remotos" (anon, authenticated UPDATE). "Active employees - read <t>" TO authenticated USING is_active_employee() must remain. `get_products_for_anomaly_check()` is SECURITY DEFINER with no REVOKE (005_edge_fn_rpc.sql); its only caller detect-anomalies uses SUPABASE_SERVICE_ROLE_KEY.
- S3: Consumers first, policies last. Each phase migration states its preconditions, a post-apply verification query and an exact rollback script. Phases: P1 anomaly RPC revoke + clientes; P2 ventas + ventas_detalle (+ anon grants on sales views/RPCs); P3 productos + tazas (+ anon grants on productos views, *_equivalentes); P4 comandos_remotos.
- S4: Consumers to migrate (S-MAP report, L1): widget readers using the anon key (app.py status, network_util.py, widget.pyw, widget_recargo.pyw, test_conexion.py, tunnel_heartbeat.py); app pre-login realtime and demo-mode reads without JWT; whatsapp-agent n8n workflows (incl. 3 hardcoded anon JWTs), rag.js/scripts/nightly embeddings, Vercel dashboard /api/rag. The service key never ships to a browser, mobile app or cashier PC.
- S5: Constraints: no remote operations, no SQL apply, no reading secret values, no deploy/restart, no dependency changes. Workers commit on their own branch only.

## Tasks
- W1 [S2,S3,S4-app,S5] delegated Orca claude sonnet, el-serrucho-go child of master 2e4cfe6 — app gating (realtime on session, demo mode on local demo data) + phase migrations P1-P4 with preconditions/verify/rollback + rollout doc. Writer trigger: parallel independent unit (3 repos). Risk: item 2 (RLS/grants), item 5.
- W2 [S4-widget,S5] delegated Orca antigravity, Hybrid-on-cloud — readers to service key, keep a warned fallback, cashier-PC safety. Risk: item 2, 5.
- W3 [S4-bot,S5] delegated Orca antigravity, whatsapp-agent — n8n/RAG/scripts to service key server-side, /api/rag auth before service key, live n8n update instructions. Risk: item 2, 5.
- W4 [S1-S5] independent verifier after W1-W3; then parent writes the user rollout checklist.

## Log
- L1 (2026-11-28): S1 verbatim. S-MAP worker report (C:/Users/gusta/.gemini/antigravity-cli/brain/f128a168-78ff-4671-83fc-6ee052b0484c/scratch/worker_done_body.md) and parent check of detect-anomalies (service role) and 005 SECURITY DEFINER. Earlier feature invoice-code-in-description-referencia still awaits the user applying its productos_view migration.
- L2: Orca workers started in run_b3c20eba7ff4: W1 claude sonnet/medium sec-anon-app task_a1727327291d ctx_2954694f0c6d; W2 antigravity sec-widget-keys task_0ce1de5315e4 ctx_afc9fefd652d; W3 antigravity sec-bot-keys (whatsapp-agent registered in Orca as 4a62372e) task_87a0581f88a6 ctx_c3e9b6cf25a9. Event-driven.
- L3: W3 surface extension approved by parent: dashboard/components/rag/RagStudio.tsx (send bearer token; route verifies via auth.getUser before service-key reads; demo mode never gets service-key data), dashboard/.env.example, scratch_live/live_buscar.js, scratch_live/live_presupuesto.js.
- L4: W2 succeeded Gus2708/sec-widget-keys 7c23645 (readers via supabase_rest.build_write_headers service||anon with warn-once; widget_recargo reads PRINCIPAL /api/v1/rates instead of Supabase; pytest 234 passed/1 skipped per worker). Open: is widget_recargo on cashier PCs and is PRINCIPAL:5000 reachable on LAN.
- L5: W1 succeeded Gus2708/sec-anon-app: 9c2ed52 realtime/demo gating, 4bc535e P0 anon_hardening snapshot schema + P1-P4 (raise unless SET anon_hardening.confirm='P<n>'), da2bf59 docs/SECURITY-ANON-READS.md; unit 1521, UI 569, SQL 455, typecheck ok. Gaps: live-only policies not in any repo (snapshot below is the rollback reference besides anon_hardening.restore); widget harden_rls.sql would reopen public reads (follow-up sent to W2); demo realtime channels remain in other screens (ordenes, Aprobaciones, ComprasHistorial, Directorio, PedidosHistorial, useFallas, useOrdenCambioDetalle) — logged-in unaffected; no *_equivalentes in this repo.
- L6: Live pg_policies snapshot pasted by the user 2026-11-28 (verbatim, rollback reference):
```
tablename,policyname,roles,cmd,qual,with_check
clientes,Active employees - read clientes,{authenticated},SELECT,is_active_employee(),null
clientes,Escritura service_role clientes,{service_role},ALL,true,true
clientes,Lectura publica clientes,{public},SELECT,true,null
clientes,Sync Engine - select clientes,{anon},SELECT,true,null
clientes,clientes_anon_select,"{anon,authenticated}",SELECT,true,null
comandos_remotos,Actualizacion service_role comandos_remotos,{service_role},UPDATE,true,true
comandos_remotos,App marca error_local comandos_remotos,"{anon,authenticated}",UPDATE,true,(status = 'error_local'::text)
comandos_remotos,Borrado service_role comandos_remotos,{service_role},DELETE,true,null
comandos_remotos,Insercion anon comandos_remotos,{public},INSERT,null,true
comandos_remotos,Lectura publica comandos_remotos,{public},SELECT,true,null
comandos_remotos,Listener - read pending,{anon},SELECT,true,null
productos,Active employees - read productos,{authenticated},SELECT,is_active_employee(),null
productos,Escritura service_role productos,{service_role},ALL,true,true
productos,Lectura publica productos,{public},SELECT,true,null
productos,Sync Engine - select productos,{anon},SELECT,true,null
tazas,Active employees - read tazas,{authenticated},SELECT,is_active_employee(),null
tazas,Allow anon - select tazas,{anon},SELECT,true,null
tazas,Escritura service_role tazas,{service_role},ALL,true,true
tazas,Lectura publica tazas,{public},SELECT,true,null
ventas,Active employees - read ventas,{authenticated},SELECT,is_active_employee(),null
ventas,Escritura service_role ventas,{service_role},ALL,true,true
ventas,Lectura publica ventas,{public},SELECT,true,null
ventas,Sync Engine - select ventas,{anon},SELECT,true,null
ventas_detalle,Active employees - read ventas_detalle,{authenticated},SELECT,is_active_employee(),null
ventas_detalle,Escritura service_role ventas_detalle,{service_role},ALL,true,true
ventas_detalle,Lectura publica ventas_detalle,{public},SELECT,true,null
ventas_detalle,Sync Engine - select ventas_detalle,{anon},SELECT,true,null
```
- L7: W3 succeeded Gus2708/sec-bot-keys b2df646 3f93082: server consumers to service key with warned fallback, 8 hardcoded anon JWTs removed, /api/rag gated by Supabase JWT (+optional x-rag-api-key), RagStudio sends token, docs/live-n8n-service-key-migration.md; tests 364/364 + 14/14; dashboard tsc/vitest NOT run (no node_modules). W4 independent sonnet verifier launched over W1/W2/W3.
- L8: W2 follow-up d38499b: setup SQL scripts no longer create public/anon read policies nor touch comandos_remotos; static guard tests; pytest 238 passed/1 skipped per worker.
- L9: W4 verifier: no candidate-caused blockers, S1-S5 PASS (S1 conditional on deploy preconditions); suites green incl. dashboard tsc+vitest 23/23; pre-existing check_workflow_sync drift on whatsapp base. Residual: /api/rag accepts any Supabase user (follow-up to W3: require is_active_employee with user token); Vercel/PC PRINCIPAL missing service key silently falls back to anon. Parent found migration version collision (W1 P0 20261128000000 vs master referencia migration) -> follow-up to W1 renumber to 2026112801000x after rebase on a41ddf8. No CI auto-applies migrations.
- L10: W3 follow-up confirmed dashboard users are project employees (profiles/is_active_employee); parent approved adding tests/supabase_key_resolution.test.js to surface, fail-closed.
- L11: W1 renumber done: rebased on a41ddf8, migrations 20261128010000-010004, HEAD 19bef01; test:sql 458, unit 1570, typecheck ok per worker.
- L12: W3 follow-up 96c684f: /api/rag requires rpc is_active_employee with caller JWT (403 on false/error); dashboard vitest 33/33, node tests 364/364 per worker; parent reran rag-auth 10/10. All code units done; next: user rollout (deploy consumers, verify service key, smoke test, then P1..P4 one at a time).
- L13: App pushed: master a41ddf8..1049b9d v1.2.15 (realtime/demo gating + P0-P4 files, NOT applied). Integration workers: I1 Hybrid-on-cloud ctx_4e20d465222d (origin/main had ~9 new commits), I2 whatsapp-agent ctx_0bc042877281 (origin/master had 8 new commits), both antigravity, cherry-pick + verify + ff push.
- L14: I1 pushed Hybrid-on-cloud origin/main 9c9f892..72bc7d0 (93ee0b9 referencia tests, cb38072 readers/service key, a73d336 SQL scripts, 72bc7d0 sync_ventas reconcile HEAD count via helper — upstream-new anon reader); pytest 355 passed/1 skipped, ruff ok per worker.
- L15: I2 pushed whatsapp-agent origin/master c3658de..269cdc2 (9c47dec, ad5c978, 269cdc2); 3 workflow conflicts resolved (overlay regenerated, upstream JWT fallbacks removed); npm test 419/419 + workflow/sources sync OK + dashboard tsc + vitest 33/33 per worker; gitlab master untouched at d6b5f64. Parent: remote_listener anon only in import-failure fallback; JWT scan on origin/master workflows/scripts clean.
- L16 (2026-11-28): User completed deploy on PC PRINCIPAL: Hybrid 72bc7d0 pulled, get_active_key_type=service_role, backend restarted, test_conexion 4/4 OK; whatsapp-agent 269cdc2 pulled, SUPABASE_SERVICE_ROLE_KEY in .env + n8n recreated, 4 live workflows migrated (22/22 nodes, backups in n8n-backups), rag.js and embeddings dry run without fallback warning, 21/21 tests. Pending: Vercel server env SUPABASE_SERVICE_ROLE_KEY + redeploy dashboard; live WhatsApp/RAG Studio smoke tests. Dependency analysis: P0/P1/P2/P4 do not depend on Vercel dashboard (it reads productos/tazas/buscar_* only); P3 waits for Vercel.
- L17: P0 applied by user (pasted SQL). P1 applied: rollback snapshot 7 rows; anon_rpc already false before P1.
- L18: User verified P1 live: clientes list appears in Pedidos. P2 pre-check: views_without_invoker() empty (all views already security_invoker). P2 SQL handed to user with anon_hardening.views = empty.
- L19: P2 applied by user: rollback snapshot 413 rows (view grants + policies).
- L20: User verified P2 live (app screens OK). P4 applied out of listed order (no technical dependency on P3): anon_insert false, anon_update false, rollback 35 rows. Remaining: P3 after Vercel SUPABASE_SERVICE_ROLE_KEY + dashboard redeploy + WhatsApp/RAG Studio smoke tests.
- L21: Vercel project perucho-crm (prj_xW8yeXUzBUTfaDGldXAMAATlNR5o) auto-deployed whatsapp 269cdc2 READY; env has no SUPABASE_SERVICE_ROLE_KEY yet; production POST /api/rag without token -> 401 (verified by parent). Parent cannot set the secret: .env reads blocked by a deny rule and value would transit chat; user sets it in Vercel UI. SECURITY DEFINER functions executable by anon (user list): popularidad_productos, refrescar_popularidad(_reciente), maxcam_/corpnorte_equivalentes, marcar_manual_desde, reactivar_sesiones_manuales_vencidas, plus trigger/helper fns; callers verified service-key (bot, listeners) -> candidate P5 revoke after P3.
- L22: User set SUPABASE_SERVICE_ROLE_KEY (Production, secret) on perucho-crm; redeploy dpl_4ectAMUTaGbWRaCHSn6v5dZQ7DAz Ready (env created before build). Unauth POST /api/rag still 401.
- L23: P3 applied by user: anon_view false, public/anon SELECT policies on productos/tazas 0, rollback 56 rows. Pre-P3 bot/RAG/cashier-calculator confirmations not reported; post-P3 smoke tests requested.
- L24: User verified post-P3: bot, RAG Studio, app inventory, widget rate, calculator all working. Starting P5 (anon-executable SECURITY DEFINER functions).
- L25: P5 written inline (small, same pattern): migration 20261128010005 revokes EXECUTE from PUBLIC/anon/authenticated on 7 SECURITY DEFINER helpers (callers verified service-key), keeps service_role; SQL tests RED 4 -> GREEN 461/461 incl. 5-phase reverse rollback; docs updated. Commit 6391979 pushed to master (not applied).
- L26 (close): User applied P5: verification returned no rows, bot works. All phases P1-P5 applied and verified live. Follow-ups (not done): demo-mode realtime channels in other screens (receive nothing now), gitlab mirrors of Hybrid-on-cloud/whatsapp-agent behind origin, Vercel Preview env lacks SUPABASE_SERVICE_ROLE_KEY, anon_hardening schema kept for rollback.
- L27: Follow-ups in progress: D1 worker (demo realtime, ctx_c2ec3b3b97a1); whatsapp-agent gitlab master synced d6b5f64..269cdc2 (ff); Hybrid gitlab/main had superseded c046dc8 (pre-PR version of e3598df) -> content-neutral merge 745edf8 pushed to origin and gitlab (both ff, empty diff); Vercel SUPABASE_SERVICE_ROLE_KEY target extended to preview via MCP (value untouched); feature docs committed.
- L28 (close): D1 04d9516 (7 screens/hooks + PedidoStatusModal/RegistroStatusModal gated via src/demo/subscribeWithSession.ts; signed-in channels identical, subscribe on INITIAL_SESSION, setAuth on refresh, close on sign-out). Parent reviewed helper, cherry-picked onto b9e1fee, unit 1570, UI 612, typecheck only known local @types/node drift; bumped v1.2.16, master 23ac87f, CI success, Vercel success. Worker scratch removed. All follow-ups closed.
