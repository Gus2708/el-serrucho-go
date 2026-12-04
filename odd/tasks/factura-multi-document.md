# Multi-document invoice upload

Objective: upload all supplier sheets at once, read each sheet on its own, keep lines grouped, end with one purchase per fiscal invoice plus one purchase for all delivery notes.
Branch `feat/factura-multi-document` | delivery `ask-on-risk` | tests `npx jest`, `npx jest -c jest.ui.config.js`, `npx tsc --noEmit -p .`

## Specs

- S1: "quiero que se suban todas y despues juntarlas, porque no mejor mejoras el algoritmo de carga para distintas imagenes y que separe los renglones por factura pero todo este en una misma lista"
- S2: user chose option 1: "4 compras (recomendado): una por cada factura (D19344, D19507, D19713) y una sola con las 9 notas juntas. Cada factura conserva su número y su IVA."
- S3: a multi-photo document is read sheet by sheet; lines are numbered continuously and keep their sheet number; totals of different document numbers are added; a single multi-page invoice keeps its final totals.
- Assumption: the user marks which photos are fiscal invoices (no automatic classification before saving).
- Assumption: PDFs not built by the app keep the single-call reading.

## Tasks

- T1 (S3): per-sheet reading and merge in `procesar-factura-multimodal` | inline | done (see log)
- T2 (S1, S2): batch upload that creates the records (one per invoice, one for all notes) | inline | done
- T3 (S1): review list shows which sheet/document each line belongs to | inline | done

## Log

- L1 (2026-12-04): "pero no quiero esta haciendo una por una, quiero que se suban todas y despues juntarlas, porque no mejor mejoras el algoritmo de carga para distintas imagenes y que separe los renglones por factura pero todo este en una misma lista"; then answered "1".
- Evidence: source sample is 12 documents, 81 lines (3 invoices, 9 notes). A 30-line read took 43 s and 9141 output tokens; limit is 32768 tokens / 140 s, so one call is too tight.
- Constraint: one invoice record materializes into exactly one purchase, so 4 purchases = 4 records.
- Engram mirror: pending (server unavailable this session).
- T1 evidence: RED then GREEN, 86 extraction tests pass, `tsc` and `deno check` clean. Not deployed, not tried against the real model.
- T2/T3 evidence: 1625 unit and 651 UI tests pass, `tsc` clean; the 9 real note photos survive the PDF round trip byte for byte. Not seen in a browser, not deployed, not tried against the real model.
