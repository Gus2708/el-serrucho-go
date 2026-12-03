# Supplier invoice persistence: draft review

This feature is being prepared as a draft feature-branch chain.
Do not merge or deploy it as production-validated work.

## Included behavior

### Guided invoice entry and review

The simplified entry has three steps: Factura, Productos and Compra. The internal
legacy `leer` stage remains an alias of Productos, not another visible step.
The Factura stage supports an optional photo/PDF and preserves manual entry.
On native devices, Tomar foto opens a guarded camera capture; on web or when
camera access is unavailable, it falls back to the existing document picker.
Captured bytes use the same private attachment controller as picked files.
Capture does not save the invoice, invoke extraction, or emit a purchase.
Reading remains an explicit `Buscar productos` action in Productos, with an
external-service and possible-cost notice. `Guardar y continuar` only saves
and navigates; it never starts that external request. Review stays mounted when
returning to Factura so that unsaved review edits are not discarded.

Productos presents the document questions, review progress and expandable rows
with explicit `Sí, es este`, `Es otro producto` and `No está en el inventario`
choices. Required VAT and units-per-invoice-item decisions stay manual;
quantity, cost and selling-price corrections reuse the existing review edits.
The compact follow-up places IVA and percentage discounts once at invoice level.
Filling missing IVA preserves existing exempt/mixed decisions; replacing all
rates is an explicit separate action. After selection, only the chosen product
is shown with `Cambiar producto`; detected invoice cost sits beside selling
price, with a separate net stock-unit cost when needed. Per-line exceptions
remain secondary. Global percentages cascade before IVA using exact decimal
arithmetic; included discounts are not applied twice and fixed-USD allocation
remains blocked. Both calculation-consuming Edge Functions require an accepted,
separately authorized deployment before hosted use of the new discount behavior.
The invoice settings also hold the existing explicit "1 unidad" batch for products
whose units are still unconfirmed; with document type, price inclusion, IVA and
units answered, the group collapses into one summary with a single `Cambiar`.
A decided per-product factor shows as one line with its own `Cambiar`.
`Es otro producto` uses the shared purchase inventory picker
(`ProductoPickerModal`, also used by Compras): name, code or barcode search over
the paged inventory view, distinct loading, error/retry, empty and next-page
states, POS placeholders disabled, any stock level selectable. A failed or empty
search never proves a product is new. The picked row applies only with a motive,
through a batch fenced by the capture context and the line's expected association.
Compra presents the remaining confirmations and the single current footer
action: `Guardar cambios`, `Confirmar revisión`, or `Crear borrador de compra`.
The main product action opens the next unfinished product before moving to Compra.
Technical details remain
available through disclosures rather than dominating the task.

Independent isolated checks passed for the original redesign candidate: 1,317
unit tests, 320 UI tests, 418 SQL tests and TypeScript. The two reported UX
blockers were corrected and independently rechecked with 40 helper tests,
298 focused UI tests (including nine external recheck probes), and TypeScript.
Colliding or unverified captured codes no longer count as ready. Real size-hook
probes confirmed one-column layout at 360/390 and side-by-side product panels
at 768/820/1280, with at most one mounted detail/scanner.

These checks prove code and layout-tree behavior, not rendered pixels. Camera
tests mock hardware; real camera, keyboard, safe-area and visual acceptance
remain pending. Clearing and recapturing the same barcode in the same review
currently reuses its prior lookup result; materialization still performs its
existing authoritative checks. The imported purchase emission block remains
in force. No release or production deployment is implied by this source work.

### Corrections following the live Chrome inspection

- The source image opens in a full-screen viewer with fit, zoom and pan.
  Every open or retry requests a fresh signed URL; stale document/session
  responses are discarded. PDFs use the existing safe external opener.
- The editor distinguishes manually entered and extracted header values.
  Completing empty fields is an explicit confirmed local edit, never an
  automatic overwrite or save. Saving changes the invoice version and can
  require saving and approving the review again.
- Purchase blockers are grouped with their own line navigation. Expanded
  product list and detail panes scroll independently, and stage changes reset
  the stage scroll position.
- Manual VAT and unit-factor decisions can be applied explicitly to currently
  unresolved lines. The edit batch is atomic, preserves prior explicit values
  including zero, and never confirms product identities or reads VAT from OCR.
- Candidates show descriptions before codes, with evidence-based labels.
  A partial search is not proof of absence. The observed battery/charger case
  did not establish a matcher defect, so production ranking was not changed.
- Realtime events no longer request notification permission. The explicit
  permission button remains available; previously granted notifications keep
  their existing payload and interaction behavior.

The isolated pre-correction candidate passed 1,344 unit tests, 421 UI tests,
418 SQL tests and TypeScript. Independent real Editor/View/viewer probes then
found stale header attribution after photo replacement or removal. The source
header emitter now requires the review extraction SHA to match the current
non-null document SHA. A targeted independent recheck passed nine provenance
probes, 224 focused UI tests and TypeScript, including pending adoption dialogs.
Matching-source adoption and typed manual fields remain unchanged.

Actual visual and native acceptance of these corrections is still pending.
No new provider call, inventory change or production release is implied.

- Manual supplier invoices with USD amounts and an optional document.
- Versioned saves, idempotent retries and account-isolated local recovery.
- Protection against overwriting a newer invoice revision.
- Preservation of the existing negative-stock compensation rule.

## Observed local evidence

The working tree passed 521 unit tests, 33 UI tests and 56 SQL tests.
TypeScript passed. ESLint reported zero errors and 2530 unclassified warnings.
These are working-tree totals; isolated child-branch checks must be recorded separately.

Ego Browser exercised an isolated local Supabase fixture: manual entry without
an attachment, save and reload, optional PDF upload, duplicate clicks,
response loss after a committed save, edits after response loss, and rejection
of a stale save from a second editor without losing its draft.

The local fixture used a stub session validator. Its owner-isolation checks do
not establish production session enforcement. The service worker was bypassed.
Ego's request interception did not provide the required production boundary.
No production invoice examples or inventory changes were made by those tests.

## Deferred acceptance

- Real session enforcement and hosted grants.
- Production browser checks with an adequate request boundary.
- Native restart, native document picker and real cross-device checks.
- Hybrid financial representation of compensated quantities (see "Impacto en Hybrid" for the read-only quantification; the representation itself is still unverified).

Attaching and removing a document before saving can leave an unreferenced
Storage object. Object deletion and garbage collection remain outside this slice.
Purchase/POS transfer is also outside this slice. Manual purchase entry remains available.

## Assisted review (draft, not production-validated)

A saved invoice (version 1 or later) shows "Abrir revisión asistida" in the editor.
The panel never replaces manual entry: if the review relations or the extraction
function are not deployed it shows an "unavailable" notice and everything else keeps working.

- **Extraer datos** is an explicit click by the invoice owner. It needs a saved
  document, a saved invoice version and no unsaved manual edits. It sends the
  existing `procesar-factura-multimodal` request once. A busy (409), uncertain or
  failed answer only rereads the attempts; nothing is repeated automatically and
  the client never calls the model provider.
- **Review content** is a separate, append-only revision of the immutable extraction.
  Original, corrected and normalized values stay distinct; every correction (scalar
  fields, ordered discount rows, header tax rows, conversion factor, association,
  barcode intent) carries a motive. A new extraction replaces reviewed work only
  with an explicit motive. Source line IDs are reused from the extraction's history.
- **Saving** calls `guardar_revision_factura` with the expected latest revision and
  invoice version. An uncertain save is retried with the same key and payload;
  an edit gets a new key. A no-op creates no revision. Unsaved panel edits are
  protected by the editor's close guard and reopening resumes the latest saved revision.
- **Calculation** uses the exact decimal domain (`facturaDecimal`, `facturaRevision`).
  Amounts are shown in USD only; non-USD documents, unknown VAT inclusion or rate,
  inexact divisions, global discounts and printed-vs-calculated differences appear as
  explicit blockers. No FX rate, rounding rule, tolerance or global-discount policy is
  approved, so none is applied. The POS representation is always "no verificado".
- **Catalog** reads are bounded and exact: filter values are restricted to a safe
  alphabet, caps mark the result as partial, and barcode uniqueness needs independent
  `codigo_barras` and `codigo_interno` reads that are both complete. Nothing is
  created, no alias is learned and no barcode is replaced.
- **Aprobar revisión** records a human review of the latest saved revision through
  `aprobar_revision_factura`, only with zero freshly recomputed blockers and a saved
  base that still matches the current invoice version and document SHA. It is not
  purchase authority and changes no stock, catalog or POS data.

- **Omitted lines**: "Agregar renglón omitido" adds a documentary line to the same
  revision with a required motive. Extracted source lines, their IDs and order are never
  overwritten or removable; only the added manual rows can be removed.
- **Currency**: while the effective currency is not confirmed USD (VES, any other code or
  unknown), no monetary amount is rendered as digits anywhere in the review: printed
  originals, corrections, typed values, calculated totals and printed-vs-calculated
  differences are replaced by one "Importe oculto" notice, and monetary inputs (unit cost,
  printed totals, tax base/amount, discount amounts, manual-line price) are not offered.
  Codes, descriptions, quantities, units, percentages and the currency field stay
  reviewable, and "Agregar renglón omitido" works without a price. Stored amounts are kept
  byte-for-byte in the extraction and the revision and come back when the currency is
  corrected to USD with a motive. Approval stays blocked until then.
- **Stale results**: loads, saves, catalog matches and barcode checks are admitted only
  for the current lifecycle/session generation (A/B/A and same-account re-login included).
  Barcode proof is bound to the current printed code, associated SKU and extraction, and
  editing either invalidates it immediately. Approval and extraction are disabled as soon
  as the session is gone. These are local fake-boundary guarantees, not production session proof.

- **Impacto en Hybrid (T5, read-only)**: for an unblocked USD review, a section quantifies what
  the confirmed products would mean for Hybrid stock. It has no buttons and changes nothing.
  - Quantities per confirmed SKU, grouped once across its repeated lines (line IDs kept):
    invoiced inventory units, stock read, compensation of a negative balance (applied once per
    SKU, never per line), quantity that would be sent and the expected stock afterwards
    (negative `-3` + receipt `10` -> compensation `3`, send `13`, final `10`; positive `5` -> send
    `10`, final `15`). The arithmetic is `calcularCantidadesCompraDecimal`; the number helper used
    by the manual purchase flow is unchanged.
  - Two ex-VAT *bases* (quantity x net cost), always labelled as such. "Base documental sin IVA" is
    the review's own base; "Base hipotética POS sin IVA" is a hypothetical quantity-times-cost
    calculation with the sent quantity. Neither is an observed or full supplier debt. The review's
    documentary total including taxes is shown separately and never compared with them. Repeated
    lines of one SKU with different net costs are never averaged: the hypothetical figures stay unknown.
  - Stock comes from one read per account, invoice, session generation and SKU set (query key), only
    while the review has no blockers. A sign-out signal or session transition starts a new generation:
    a read still pending from the previous one is never shown, and a completed snapshot from it is
    not reused (same-account re-login included). A remounted review starts its own generation
    counter, so only the app's session-wide cache clear fences across a remount. Pending or failed reads, missing/`null`/`NaN`/non-finite values and new
    products stay *unknown*, never zero; there is no automatic retry and no refresh button. The
    snapshot time is the observed query time, or empty when nothing was read. The default reader
    is the dedicated `fetchExistenciasEstrictas` (`src/lib/facturaExistencias.ts`): only a finite
    number or an explicit decimal string is stock, and demo mode reads nothing. The manual purchase
    reader (`useExistencias`) is unchanged and still maps unreadable stock to zero.
  - Imported emission is always blocked (`emisionImportada.permitida` is the literal `false`, no
    input can change it). The POS precision/rounding and execution-time stock stay "no verificado"
    even for positive stock and zero compensation, and a printed control number or issue date
    blocks too because the current purchase schema cannot transmit them. A revision with blockers
    (including any non-USD or unknown currency) shows no quantity or amount at all.
  - A test-only `salidaPos` (for example 2 decimals, half-up: `0.1234 x 1000` -> bases `123.40` vs
    `120.00`, difference `3.40`) exists only in the domain function's tests. The screen never
    passes it, so no precision is offered or approved.

Outstanding before full T5 can be claimed (not done here; no live access was used):
the deployed purchase listener/robot source and revision, how Hybrid books a compensated
purchase (monetary representation), real monetary precision, rounding and tolerance, how or
whether the control number and date can be transmitted, and a one-time execution-time stock
recheck with an idempotent result lookup (including partial new-product creation). Until then
imported emission stays blocked and a later transfer must recompute independently and refuse.

Not covered by this slice: supplier alias scope, purchase transfer, native/device and
browser proof (the RNTL suite is not native proof), and any deployed-function or
real-extraction check.

## Existing-product selling price

Choosing an existing product (a suggestion or an inventory row) adopts its current
catalog `precio_venta`, which already includes IVA, into `lineas[].precioVenta` in the
same atomic edit as the association. It is never multiplied by the markup or by 1.16,
and the invoice's documentary quantity, cost and factor are untouched. Choosing the
same product again keeps a typed price; any other choice replaces the previous
product's price (or clears it when the new product has no valid catalog price) and
drops an invalid draft only after the change succeeds. Catalog values are accepted
only as exact positive review decimals; zero, missing or unrepresentable prices are
not adopted and nothing is rounded. Rows come from the fenced suggestion read or one
bounded `leerProductos` lookup for saved/manual choices; a failed, capped or partial
read leaves the price unavailable. A saved existing product without `precioVenta` is
shown as "sin aplicar" with `Usar precio actual`; opening a saved or approved review
never edits it, and `Confirmar revisión` and `Crear borrador de compra` stay disabled
until each such product has a saved price, because materialization would otherwise
fall back to the markup. Displayed, saved and materialized prices are the same value.

## Sale price (PVP) suggestion in the review (local, no purchase effect)

The suggestion below now applies to new products only; existing products follow the
section above.

The review shows an editable sale price per line. It is a review aid: nothing here
changes the invoice taxes or costs, creates a purchase, changes stock or enables emission.

- **Document type** is a human choice in the header (`Factura`, `Nota de entrega`, or
  `Sin definir`). It is never inferred from tax arrays, file names or extraction data.
- **Suggestion**: a markup of 30 % on the calculated net unit cost per stock unit
  (`costoNetoUnitarioStock`), not a margin. A delivery note (no VAT) suggests
  `cost x 1.30`; an invoice suggests `cost x 1.30 x 1.16`, applied in sequence. Cost `10.00`
  gives `13.00` and `15.08`; cost `0.1234` gives `0.16042` and `0.1860872`. The
  multiplication is exact (decimal strings, no binary floating point) and no rounding rule is
  approved, so none is applied; an unknown type, unknown or inexact cost, or a zero result
  gives no suggestion. An invoice always carries the 1.16 factor, including for an exempt line.
- **Placeholder**: the suggestion is the placeholder of an empty price field, drawn with the
  muted theme token (not an opacity on the input), so typed text keeps the normal color.
  A short Spanish hint says that an empty field uses the suggestion.
- **Typed price wins**. Valid text is stored at once (no blur needed), so pressing
  Guardar right after typing keeps it. Clearing the field removes the stored price and the
  suggestion applies again. Invalid text (comma, zero, negative, letters, too many digits)
  stays visible, blocks Guardar and Aprobar with a message, and is never replaced by the
  suggestion. It counts as unsaved work for the close guard. It is dropped on reload, another
  invoice, a lost session or a currency whose amounts are hidden.
- **Hidden amounts**: with a non-USD or unknown currency the field, the placeholder, the
  suggestion and any stored price are hidden, like every other amount.
- **Persisted shape** (`review_schema` 1, unchanged version): two optional keys, omitted
  when unset. `cabecera.tipoDocumento` is `factura` or `nota_entrega`; `lineas[].precioVenta`
  is a positive decimal string (up to 12 integer and 8 fraction digits). Only a typed price is
  stored, never a computed suggestion. Content without the keys is byte-identical to before, so
  existing revisions, fingerprints and attestations are unchanged; any other key, a `null`,
  a blank, zero or negative value is refused. A price alone does not satisfy the manual-line
  motive rule.
- **Server**: migration `20261026000305_facturas_revisiones_pvp.sql` replaces
  `facturas_privado.validar_contenido_revision` in place (same identity and no execute grant for
  client roles) so save and approval calls that are already warmed in an open session see the new rules.
  It validates only those two optional fields; no rows are rewritten and no amount is trusted.
- **Rollout limit**: a client that sends the new keys needs that migration applied first
  (an older server refuses them with `22023`). Old clients cannot open revisions containing
  the new keys: their strict validator fails closed. Coordinate the client update and migration.
  This migration has not been applied to any hosted project from this repository.
- **Later purchase step**: the stored price is a person's input. A future materialization must
  recompute the suggestion on the server from the approved content (`cost x 1.30 [x 1.16]`)
  and treat a client value as a proposal, never as authority.
  With an unresolved global discount, the displayed per-line cost and suggestion can still be
  pre-discount. Approval remains blocked; a future purchase must not use that suggestion until
  the financial calculation is complete.

## Offline calculator portability proof (no server consumer yet)

`src/lib/facturaRevision.ts` is the single calculation implementation used by the offline
verifier. From the repository root, run:

```sh
deno check --no-config --cached-only --no-remote --no-npm src/lib/facturaRevision.ts scripts/verify-factura-calculator.ts
deno run --no-config --cached-only --no-remote --no-npm scripts/verify-factura-calculator.ts
node --experimental-strip-types scripts/verify-factura-calculator.ts
```

The script pins the existing PVP suggestions, exact decimal values, typed-price precedence, and
unknown-currency block without policy injection. Passing these offline checks verifies the shared
source module's Deno import/type graph and runtime only. No hosted approval, purchase authority,
deployment, or production validation follows from this proof.

## Read-only approved-revision recalculation

`POST recalcular-revision-factura` accepts only `facturaId`, `revision`, `fingerprint`, and
`versionEsperada` (JSON body at most 4 KiB). The function validates the Bearer identity through
`/auth/v1/user`, then makes one PostgREST `GET` with that caller JWT and `SUPABASE_ANON_KEY`; the
existing owner, privileged-role, and valid-session RLS policies govern the invoice, latest
revision, and referenced extraction. It checks the requested identity, approval, invoice/revision
version and document SHA, extraction identity/status/hash/parse, and the stored revision shape
before calling `validarContenidoRevision` and `calcularRevision` with production defaults.

The response contains only source identity, calculation version, currency/totals, blockers, and a
read-time snapshot marker. It omits document lines and supplier details, sets `Cache-Control:
no-store`, and always returns `permisoImportacion: false`. A 404 uses the same fixed body for absent
and RLS-hidden sources; visible stale identity is 409 and malformed stored source is 422. The
embedded PostgREST read is one API request/statement snapshot, not a transaction spanning future
requests; any later consumer must revalidate source identity. This endpoint never creates a
purchase or grants emission authority.

## Approved revision materialization and linked draft

The existing invoice binding remains immutable source identity. A server-side materializer reads and
revalidates the latest approved revision, recalculates its purchase rows, and writes them into the
already-linked draft atomically. The result remains an editable draft, not purchase or emission
authority; the user must take a separate action to submit, and that path is currently blocked for
invoice-linked drafts until the unresolved T5 inventory rule is settled.

- `public.facturas_proveedores_compras` (migration `*_facturas_proveedores_compras.sql`) is
  the authoritative binding, keyed by the canonical invoice UUID (one purchase per invoice, not per
  revision; physical-document duplicates are deliberately not deduplicated here). `compra_id` is
  unique; invoice, revision and purchase are `ON DELETE RESTRICT`. It stores the revision,
  server fingerprint, invoice version, document SHA-256, actor and timestamps. Authenticated users
  can only read their own row (privileged owner with a valid session); nobody, `service_role`
  included, has DML or TRUNCATE grants on it.
- `preparar_compra_factura(p_factura_id, p_revision, p_fingerprint, p_factura_version)` (private
  `SECURITY DEFINER` function behind an invoker wrapper, `authenticated` only) rechecks under the
  shared per-invoice lock: caller is the privileged, session-valid invoice owner, revision exists,
  fingerprint matches, it is the latest, invoice version and document still match, it is approved
  and complete. Approval alone does not freeze the invoice, so a later edit or revision refuses.
  The first valid call inserts one empty `borrador` (`creado_por` = caller, header fields NULL, no
  items) and the binding in one transaction. The same request replays the same `compra_id`
  (`replay: true`) without touching any row. A newer approved revision retargets only that same
  still-pristine draft (`rebind: true`); a non-pristine draft refuses with `PC409`, an older
  revision with `PR409`, an unapproved one with `22023 revision_no_aprobada`. Other errors reuse the
  review codes (`42501`, `PI409`, `PV409`, `P0002`).
- Only the privileged, session-valid invoice owner may edit the linked header and item rows while
  the linked purchase remains `borrador`; attempts to change owner/backend state, move rows across
  purchases, or emit/delete the linked purchase remain blocked. The purchase listener cannot see a
  linked draft because `emitido` is unreachable. Unlinked manual and legacy purchases are unchanged.
- `materializar-compra-factura` accepts invoice/revision identity only from the client. It reads the
  latest approved source with the caller JWT, verifies owner, revision, fingerprint, invoice version,
  document hash and stored extraction, then runs the existing revision calculator to derive the
  header and literal purchase rows. A service-only private stage carries those server-derived rows
  into `materializar_compra_factura`, whose authenticated RPC repeats the authorization and source
  checks under the existing invoice lock. One transaction inserts header/items and records a digest;
  replay does not overwrite later user edits. No submit/emission call is made.
- First-link guard: a draft and its binding commit together and the binding never changes
  identity, so a draft cannot be seen unlinked and later become linked. That alone does not stop a
  `BYPASSRLS` writer (`service_role`) whose item row reaches the BEFORE trigger while the target
  draft is still uncommitted: the foreign key only runs at end of statement. An item that enters a
  purchase (INSERT, or UPDATE that changes `compra_id`) therefore first requires the target to be
  visible and takes `FOR KEY SHARE` on it (old and new target in id order), and only then reads the
  binding. A target that is not visible is refused with the error the writer already got: `23503`
  for a writer that bypasses RLS (`service_role`, the table owner) and `42501` (same message as the
  RLS `WITH CHECK`) for an authenticated owner, so manual error behavior is unchanged. The writer is
  read from the `SET ROLE`/login role: a table owner without `BYPASSRLS` would get `42501` instead of
  `23503`, a different code for the same refusal. A NULL target still gets the NOT NULL error, and
  item DELETE only checks its old binding, so an unlinked purchase's `ON DELETE CASCADE` is
  unchanged.
- Limits, stated plainly: the staged interleaving (an early row's BEFORE trigger, then the draft
  and binding appearing, then the foreign key check) is reproduced on a single-connection PGlite
  engine in one statement. That is a deterministic emulation, not a two-connection proof: real
  lock queues, MVCC visibility between sessions and the early `FOR KEY SHARE` lock (the foreign
  key takes the same lock at statement end) are **not** observed there, nor are the production
  `validate_session()` body and hosted apply. A superuser or DDL access can still disable any
  trigger or constraint. `TRUNCATE` of `compras_app` itself fails for client roles even with no
  link (the binding's RESTRICT foreign key: `0A000` unless the statement also lists the binding,
  `42501` with `CASCADE`); `TRUNCATE` of the items table alone is unchanged without links. No UI
  or hosted behavior are observed there. The manual purchase UI reopens linked drafts through the
  existing Borradores flow; linked submit stays blocked until the T5 stock-compensation policy is
  resolved.

## Delivery boundaries

Changes will be grouped by behavior with their tests. Existing notification,
request-resolution and machine configuration edits are excluded. Private test
artifacts, local orchestration state and the historical Playwright executor
are excluded from the publication candidate.

The database migration was applied earlier during the authorized schema rollout.
A draft review or merge does not authorize applying it again, changing inventory,
creating purchases, publishing an app build or deploying this feature.

## Compact amounts and shared supplier selection

The invoice editor and Compras use ProveedorPickerModal over the existing cached active-supplier query. Invoice selection is an atomic code/name local edit with source, session, version and picker-generation checks; it never creates a supplier or refreshes aliases from an unsaved choice. Loading, retryable error and empty search results are distinct.

FacturaImporteControl is presentational: the caller owns exact values and all price edits. The line keeps printed and net costs distinct, retains existing invalid/unapplied-price and non-USD guards, and moves descriptive pricing copy into the existing secondary disclosure. Payloads and financial calculations are unchanged.

## Emission of invoice-linked purchases (2026-12-04)

The owner lifted the imported-emission block. Migration `20261204000000_factura_compra_emision.sql`
lets a linked draft be emitted like a manual purchase; it supersedes the statements above that call
emission blocked. An app user still cannot change an emitted linked purchase unless the backend marked
it as `error`. The Hybrid financial representation (amounts, precision, document number and date,
partial-failure recovery) remains unverified. To re-lock, restore both trigger functions from
`20261027010619_materializar_compra_factura.sql` and the client check in `useCompra.submit`.
