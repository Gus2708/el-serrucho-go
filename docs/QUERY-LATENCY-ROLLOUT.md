# Production query-latency corrections applied

Both verified database units were applied successfully on 2026-12-04 through the authorized Ego Lite administration session. RLS takes effect immediately. The new hourly RPC is ready, but the frontend changes are **not published** and the existing website still queries the legacy hourly view.

Task: `task_52c181d54796`; dispatch: `ctx_3155cf5a4cb9`.
Final observation recorded at `2026-12-04T02:31:33Z`.

## Authorization and frozen candidate

- User authorized production application with “si dale aplicalo”, accepting the independently reproduced baseline full-UI runner non-exit.
- Independent T4 verification found no candidate-caused functional or security blocker. The baseline and candidate full-UI assertions passed, but both processes failed to exit naturally. That limitation remains recorded; it was not represented as a clean pass.
- All ten source files matched manifest digest `70f23e9ca22fb392db47ff6bd49af08bdb5d2f020715bf4462061215bd0705f8` before rollout. No source file, version, Git state, dependency, deployment or billing configuration was changed by this rollout.
- Fresh UI identity: **backend inventario**, organization **Serruhco**, **main PRODUCTION**, project `rgniqjfooifchyctnbzu`. This matches the backend host previously observed from `el-serrucho-go.vercel.app`.

## Application order and outcome

### 1. Single-evaluation RLS policies — confirmed applied

Applied [20261204013529_profit_read_rls_initplan.sql](../supabase/migrations/20261204013529_profit_read_rls_initplan.sql) once, using its tested atomic transaction and drift preflight.

Source SHA-256: `f0daa18a5f5b7a02e14dc9fa9e93d5d9f305943094874e307aca6d423a2ff8c2`.

The SQL editor reported `Success. No rows returned`. Catalog readback confirmed exactly three changed predicates:

- `Active employees - read ventas` on `public.ventas`.
- `Active employees - read ventas_detalle` on `public.ventas_detalle`.
- `Active employees - read productos` on `public.productos`.

Each remains PERMISSIVE SELECT for `authenticated`, with no WITH CHECK expression. USING now deparses as `( SELECT is_active_employee() AS is_active_employee)`.

All other captured policies, relation ACLs/owners/options, the legacy hourly view definition and the employee-helper definition matched the pre-application snapshot. Existing service-role policies and the existing additional read-only product grant were preserved, not reused as an access route.

Planner-only EXPLAIN under local `authenticated` role confirmed employee-guard InitPlans. The legacy hourly query still has its functional date filter; estimated total cost was `2372.85`, versus the earlier pre-change estimate `11186.79`. These are optimizer estimates, not measured execution times.

### 2. Indexed hourly RPC — confirmed applied

Applied [20261204013531_profit_hourly_range.sql](../supabase/migrations/20261204013531_profit_hourly_range.sql) once, after successful RLS readback, using its tested atomic transaction and collision preflight.

Source SHA-256: `b5375b9c669b6899e5ec0527354b95ba3a818bf18fabe34f49dd957ea0cc6796`.

An initial clipboard entry converted LF to CRLF. A byte comparison rejected that editor buffer **before execution**. The same frozen source was then entered into the active Monaco editor buffer, compared byte-for-byte successfully, and executed. No alternate SQL or modified source was used. Initial native entry of the RLS script had introduced editor indentation, but its guards and exact resulting predicates/unchanged metadata were verified.

The editor reported `Success. No rows returned`. Catalog readback confirmed:

- Signature `public.get_profit_hourly(date)`, owner `postgres`.
- `SECURITY INVOKER`, `STABLE`.
- ACL exactly `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`; anon cannot execute.
- Marker `el-serrucho-go:profit_hourly_range:v1`.
- Function-body MD5 `3b16bb0dcc3839251d2a129b03e2d4b7`, matching the guarded rollback.
- Planner-only EXPLAIN uses `idx_ventas_created_at` with an index condition on the raw date range. Estimated total cost was `8.46`; no execution or speedup is inferred from this estimate.
- Legacy hourly view definition, owner, ACL and `security_invoker=true` remained unchanged.

## Preserved semantics and bounded checks

Fresh preflight matched the previously reviewed definitions: SQL timezone UTC, no captured database/authenticator/authenticated timezone override, `ventas.created_at` and hourly `hora` are timestamptz. The RPC uses the request SQL timezone, not a newly imposed UTC/Caracas/device conversion.

No existing `get_profit_hourly` overload was present. The real STABLE SECURITY DEFINER employee helper and the three original policies matched the reviewed definitions. No dependent view of the legacy hourly view was found by the earlier bounded dependency inspection; the view was not replaced or dropped.

Validation SELECT/EXPLAIN batches used explicit READ ONLY transactions with 4-second statement and 1-second lock timeouts, followed by ROLLBACK. Plans used `SET LOCAL ROLE authenticated` without extracting or impersonating personal JWT claims. No EXPLAIN ANALYZE, private business rows, credentials or auth headers were read into evidence.

## Before/after HTTP observation

One natural authenticated app startup was observed before changes; one normal foreground-triggered refresh was observed afterward in the same Ego Lite page. Five endpoint/query-filter/date combinations matched exactly; all responses were HTTP 200:

- Daily since `2026-11-27`: **1538.8 ms before; 570.7 ms after**.
- Daily since `2026-11-04`: **2738.8 ms before; 573.3 ms after**.
- Dashboard summary: **3436.9 ms before; 548.3 ms after**.
- Legacy hourly for `2026-12-04`: **5080.8 ms before; 477.8 ms after**.
- Legacy hourly for `2026-12-03`: **4892.2 ms before; 568.6 ms after**.

These are browser resource durations, including service-worker/network/server work, **not SQL execution times or Supabase TTFB**. Initial load and foreground refresh differ, and server/browser caches may contribute. This is one bounded comparison, not a controlled benchmark or a guaranteed user-device speedup. The deployed page still called the old view, so the observed improvement cannot be attributed to use of the new RPC.

Normal app boot may automatically emit its existing audit/push/session writes. No forms, sync controls or manual business mutations were triggered.

## Rollback and migration history

No rollback was needed: transaction outcomes, metadata, ACLs and applicable plans passed readback.

Prepared, independently tested rollback files remain available:

1. [profit_hourly_range.sql](../supabase/rollbacks/profit_hourly_range.sql), SHA-256 `e5f106c38108920441e8b500339a9963085921fde2f51b79ea3beaba0be888e7`.
2. [profit_read_rls_initplan.sql](../supabase/rollbacks/profit_read_rls_initplan.sql), SHA-256 `863248bb389a2b8809b14c788cf0b0ab1e770238fd4bd8c0569d4604dfae6ff0`.

The RPC rollback checks its marker/body hash and never uses CASCADE. If a future frontend uses the RPC, revert that consumer before dropping it. The current website has not been updated, so it does not yet depend on this RPC. The RLS rollback refuses policy drift rather than overwriting unrelated changes.

The SQL editor did **not** register migration versions. Both `20261204013529` and `20261204013531` were absent from `supabase_migrations.schema_migrations` before and after application. Latest captured registered versions remained `20261204000000` (`factura_compra_emision`), `20261203000100` and `20261203000000`.

Normal migration-history reconciliation is still required through a separately authorized, documented process. No migration-history records were inserted or repaired. Do not blindly run these migrations again: their preflights intentionally reject already changed policies or an existing RPC.

## Remaining delivery work and evidence

- Frontend Home gating and the hourly RPC caller remain local. No frontend deployment, version bump, commit, push, APK build or release was performed or authorized here.
- Global UI-runner non-exit remains an accepted baseline verification limitation, not a fixed defect.
- No claim is made about sustained throughput, production SQL runtime or all user devices. Existing quota/grace-period warnings were not changed and remain a separate availability concern.
- RDD remained OFF. The user dashboard tab was retained; the temporary app measurement tab was closed. Own SQL snippets were discarded without saving.

Retained external evidence beside `candidate-manifest.json`: `production-before.json`, `production-after-rls.json`, `production-after.json`, `production-rls-plan.json`, `production-rpc-plan.json`, `history-before.txt`, `http-before.json`, and `http-comparison.json`. The coordinator has their existing temporary-directory locator; no scratch cleanup was retried.

Risk: item 2 (production RLS/invoker access); item 3 (shared hook/public consumer compatibility).

## Web release preparation (not publication)

Task `task_5a0c5c4caf5b`, dispatch `ctx_588c4b0e0ccc`, checks on published base `c640e45eebd5522a4ae6e193b20213ce0a8e727f` plus the unchanged ten-file latency candidate and parent-owned version `1.2.24`.

All ten frozen file hashes matched before checks. Current-base results, with durable exit receipts in external `integrated-results.json`:

- `npm run build:web`: exit 0, 84.384 seconds; exported `dist` and copied public assets. Expo still printed its existing forced-exit warning; this is not a clean-exit diagnosis.
- `node node_modules/typescript/bin/tsc --noEmit`: exit 0, 17.437 seconds.
- Focused two UI suites: exit 0, 5 tests passed, 7.737 seconds wall time.
- `npm test -- --runInBand`: exit 0, 57 suites / 1608 tests passed, 20.103 seconds wall time.
- No full UI rerun. Its accepted baseline/candidate process-exit limitation remains open.

Built JavaScript was checked only for the RPC caller/version markers and hashes; no private environment values or source maps were displayed. See external `build-bundle-evidence.json`. Build output is local only; no publication or Git action occurred.

### History-only repair preparation — local candidate, not applied

Read-only catalog inspection confirmed `schema_migrations` has `version text PRIMARY KEY`, `name text`, `statements text[]`, and nullable `created_by`, unique `idempotency_key`, and `rollback text[]`. Both intended versions remain absent. No history records were changed.

The [official repair documentation](https://supabase.com/docs/reference/cli/supabase-migration-repair) describes history reconciliation, not schema execution. Pinned [repair handler](https://github.com/supabase/cli/blob/be741fb82674055cf10862c5dc8d2e4dc335354e/apps/cli/src/commands/migration/repair/repair.handler.ts), [history SQL](https://github.com/supabase/cli/blob/be741fb82674055cf10862c5dc8d2e4dc335354e/apps/cli/src/command-internal/migration-history.ts), and [statement splitter](https://github.com/supabase/cli/blob/be741fb82674055cf10862c5dc8d2e4dc335354e/apps/cli/src/command-internal/sql-split.ts) show an atomic version/name/split-statements upsert without executing those statements. The proposed maintenance script is deliberately stricter: conflicting payloads refuse rather than overwrite; matching records remain unchanged.

The fixture observed RED (7 failures without the script). Initial success cases refused because the old UI-rendered helper body lost indentation. A separately authorized bounded read-only capture returned server-side `encode(convert_to(prosrc,'UTF8'),'base64')`, signature, owner, language, volatility, security mode and MD5. Decoded bytes hash to `58d0dc002642c66a61f64d4c249804ac`; removing whitespace from both old and exact bodies produces identical text. The exact body has two-space RETURN/closing-parenthesis indentation and four-space SELECT/WHERE/AND indentation; the rendered copy reduced these to one space. This proves a formatting-only evidence difference, not logic drift. The synthetic fixture now uses the exact verified body; the production guard was not weakened. Metadata remains `is_active_employee()`, owner postgres, PL/pgSQL, STABLE, SECURITY DEFINER. Evidence: external `helper-byte-evidence.json`. Its SQL snippet was discarded without saving; the user's dashboard tab was retained.

The maintenance candidate is [register_profit_migrations.sql](../supabase/maintenance/register_profit_migrations.sql). It starts an atomic transaction with statement timeout 4 seconds and lock timeout 1 second, locks only the history table for serialized registration, and checks exact helper/RPC body hashes, RPC signature/result/owner/STABLE/invoker/ACL/marker and all three optimized policies. It records the frozen version/name/statements only after both existing rows pass conflict checks; unrelated and existing matching rows, including optional metadata, remain unchanged. SQL stored in the statements arrays is data and is never executed. No history-table DDL, grants, RLS changes or RPC reapplication are included. A timeout or state/history conflict aborts the transaction; reconcile read-only before retrying. Execution remains pending independent acceptance and fresh target/state/hash verification via Ego Lite, not ambient CLI credentials.

Regression coverage exercises actual PGlite transactions: both missing rows registered with exact upstream-split payload digests (8 and 9 statements), repeat registration preserving matching metadata, conflicting name/statements refusing atomically, and policy/helper/RPC-marker/ACL drift refusing without data, policy, function or history changes. First exact-body GREEN: 7/7, exit 0. Code-simplifier consolidated duplicated immutable payloads into one JSONB value. Its first generator edit introduced a dollar-quote syntax error caught by the same seven tests; the targeted correction and final outcome are recorded in `history-refactor-recheck.log`. No broader suites or production operations followed this narrow correction.

Final targeted command `npm run test:sql -- --runTestsByPath supabase/tests/profitMigrationHistory.sql.test.ts`: **7/7 passed, exit 0**, 11.524 seconds Jest time. Installed ESLint on the new test: **exit 0, no warnings**. The Node experimental VM-modules warning is preexisting runner output. Final three-file hashes are in external `history-prep-manifest.json`; all original ten candidate hashes were rechecked unchanged.

Remaining order: independently verify and freeze the three preparation files; freshly verify production identity/state and source hashes; execute only the accepted history script through Ego Lite; read back both history rows and unchanged application objects. Parent owns subsequent separate behavior/version commits, origin/master push and web verification. No maintenance SQL, frontend deployment, commit or push was performed by this preparation task.

## Confirmed production history registration

Task `task_6e41c917a60c`; dispatch `ctx_e58217c2265b`; S2–S4 history reconciliation. This section supersedes the earlier pending-history status, not the pending frontend publication.

Independent scoped verification passed 13 probes and the focused seven tests; the coordinator accepted it and performed a focused spot check. Before this application, all thirteen frozen file hashes matched, including maintenance SQL SHA-256 `31571fe850bffba36388cf11d41d7b3d255d3634c3e683fe06b6c417c8234546`. Fresh Ego Lite UI showed **backend inventario**, **Serruhco**, **main PRODUCTION**, project `rgniqjfooifchyctnbzu`. A bounded READ ONLY preflight found both versions absent, timezone UTC and the exact expected helper/RPC body hashes.

The exact accepted maintenance file was placed in Monaco and compared byte-for-byte before execution. It was executed **once**, starting `2026-12-04T04:59:40.594Z`; the result was observed at `04:59:42.144Z`. Its tested atomic transaction used statement timeout 4 seconds and lock timeout 1 second. The guarded transaction returned the two expected version/name/count rows. A separate READ ONLY readback at `05:00:02.962Z` confirmed committed registration:

| Version | Name | Statements | SHA-256 of JSON-serialized statement array |
| --- | --- | ---: | --- |
| `20261204013529` | `profit_read_rls_initplan` | 8 | `6ef840d9f4c911c4ea13f3bfd0f51ab1c43b1fc1722bf3be9bb94e3f738a1cfb` |
| `20261204013531` | `profit_hourly_range` | 9 | `ee454d61f1d92e46d79b7244bc5308b5aec53531e7c778b46eb0dc4f7f02f779` |

Both server arrays were transferred as base64-encoded JSON and compared element-for-element with the frozen official-split source payloads. Both new rows have NULL `created_by`, `idempotency_key` and `rollback`, matching standard repair recording semantics. The other **174** history rows, including all optional metadata and stored statements, have identical aggregate catalog MD5 before/after: `168da19a295861295caa0bf8cb540776`. Only their hash/count were returned; unrelated stored query contents were not extracted.

Protected state remained identical before/after:

- Employee helper body MD5: `58d0dc002642c66a61f64d4c249804ac`.
- Hourly RPC body MD5: `3b16bb0dcc3839251d2a129b03e2d4b7`.
- Combined function definition/owner/ACL/config MD5: `6366c46400656191edf3daf17d536bf3`.
- All policies on the three affected tables MD5: `970fb81417c1f454af6e76ea8e0d44b3`.
- Table/legacy-view owner/ACL/options/RLS flags/view-definition MD5: `9a2ae89e07ec507f90b61dba23004a27`.

These are same-server catalog equality checks, not portable source digests or performance measurements. The source performs only history inserts; stored migration statements were not executed. No RLS/RPC migration was reapplied, and no helper, policy, grant or business row was written. No rollback or retry was needed. The temporary SQL buffer was discarded without saving; the user's dashboard tab was retained. No Git, version, build, install or publication action occurred in this registration task.

External evidence beside the original manifest: `history-registration-before.json`, `history-registration-execution.json`, `history-registration-after.json`, `history-registration-comparison.json` and `history-registration-readback.sql`. The original thirteen-file freeze remains the pre-application identity; only this authorized document append changes its documentation hash afterward. Frontend publication and deployed-web verification remain coordinator-owned. Accepted full-UI process-exit and Expo build warnings remain disclosed, unchanged.

Risk: item 1 (migration-history metadata), item 2 (preserved deployed access state), item 5 (production operational environment). `skill_resolution: paths-injected`.

## Web publication verified

Version **1.2.24** was published through the explicitly authorized GitHub `origin/master` push, with separate database, dashboard, release and history-reconciliation commits. Source push ended at `832f6a2`; final documentation-only closure does not alter that verified application source. No APK or release-publisher command ran.

Bounded deployed acceptance task `task_23782289115e` / `ctx_9071c69340d5` observed the new public entry `entry-b54024aa2ce131a22110bb57abf5fa44.js`, SHA-256 `c0fd20dc58b9f719ab8740881c1488b8eea0f310af7a210d2991da7c4f95d734`, containing the version and new hourly RPC caller. Two 120-second waits preceded propagation; the old asset was publicly served too, so this was not evidence of a user-only stale PWA cache. A normal authenticated page reload loaded the new asset without clearing browser state.

Natural startup issued daily7, summary and hourly RPC requests with HTTP 200 and resource durations 330.7, 358.3 and 311.6 ms; no daily30 or legacy-hourly request was observed at startup. Mes requested daily30 successfully in 203.0 ms; Hoy requested hourly RPC successfully in 139.6 ms. Semana and returning Ayer reused cached data in bounded one-second windows. Three hourly RPC responses were 200, with zero legacy-hourly requests under the new asset.

These are a single browser observation and selection-correlated metadata, not sustained performance guarantees, SQL execution times or independently captured POST date bodies. Public metadata did not expose the exact Git SHA. The accepted preexisting full-UI process non-exit and Expo build warning remain disclosed; all bounded production checks for this release completed. No manual business mutation, credential extraction or browser-state reset occurred. The user administration tab was preserved.
