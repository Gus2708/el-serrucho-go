# Invoice line exclusion, new-product name edit, invoice deletion
Objective: let the user get past badly scanned data. Branch: master (uncommitted, earlier Antigravity changes present; do not revert). Runner: Jest unit/UI/SQL, tsc.

## Specs
- S1: "También permite que elimine las que no están bien escaneadas para continuar". Assumption: product lines in the review. Extraction lines are marked `excluido`, not removed (server requires every extraction line).
- S2: "si un producto nuevo es escaneado déjame editarle el nombre que leyó para arreglar o agregar cosas a la descripción".
- S3: "también poder eliminar facturas ya escaneadas". Invoices linked to a purchase draft stay protected (existing ON DELETE RESTRICT).

## Tasks
- T1 (S1) inline: model, calculation, SQL migration, UI, tests.
- T2 (S2) inline: inline name field for new products, test.
- T3 (S3) inline: delete RPC migration, repository, hook, list UI, tests.
- Pending user authorization: apply migrations to Supabase, redeploy `recalcular-revision-factura` and `materializar-compra-factura`.

## Log
- L1 (2026-12-03): "También permite que elimine las que no están bien escaneadas para continuar, y si un producto nuevo es escaneado déjame editarle el nombre que leyó para arreglar o agregar cosas a la descripción y también poder eliminar facturas ya escaneadas"
- 2026-12-03: T1-T3 implemented, uncommitted. Observed: unit+SQL 1586 tests (one export-list expectation updated, rerun green), UI 639, tsc clean. Also fixed the linked-invoice notice overflowing the Compra footer (user screenshot); not checked on a device. Next: user authorization for migrations and Edge Function deploy.
- 2026-12-03 (authorized by user): applied 20261203000000 and 20261203000100 to rgniqjfooifchyctnbzu with db query in one transaction and marked them applied; deployed recalcular-revision-factura v4 and materializar-compra-factura v5 (verify_jwt true, 401 without session). Next: release the app; commit pending. Note: remote history lists 20261126033350..20261128010005 as not applied (not verified).
