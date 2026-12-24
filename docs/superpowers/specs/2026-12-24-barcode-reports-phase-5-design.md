# Barcodes Phase 5 — reports and Track & Trace (short design)

Part of `docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md` (§8.6, §12). Owner's "ok", 24 Dec 2026, to the lean scope below.

## Intent

Phases 3 and 4 already show cartons and packing lists on the order's Track & Trace and on the Cartons list (packed, taken out, inside). What is left is finding a packing list again: a list of them, its number answering in Scan and Track & Trace, the carton naming the list it went on, and the Cartons search reaching the people and places a carton belongs to.

## Goals

1. **Packing Lists Register** (Reports → Sales, beside the Dispatch Register): one row per packing list — number, date, challan, customer, order, cartons, pieces, invoice, Issued/Cancelled. Filters: dates, customer, search (packing list, challan or order). The number opens its print. Totals named: "12 packing lists · 48 cartons · 1,920 pieces". Excel and PDF as every report.
2. **A packing list number in Scan and Track & Trace:** Scan shows its card (Issued or Cancelled, challan, order, cartons, pieces; Open prints it; its order's story one tap away). Track & Trace's search offers it as a hit that opens the order's story, where the list's steps already are.
3. **The carton card names its packing list:** "Sent out on DC-2627-0003 · packing list PL-2627-0002".
4. **Cartons list search** also finds customer, brand, store and packing list number. No new box.

## Non-goals

- No new screens beyond the register; no new buttons, boxes or steps on existing screens (owner: "dont make existing process complex").
- No database change.
- Sales returns of carton challans, a preview before Cartons → Dispatch, packing lists for loose-only challans: left as the Phase 4 rulings stand.

## Approaches

- **A. The register as a report definition in the Reports module (chosen):** it gets filters, totals, Excel/PDF, permissions and the "number opens the document" link from the report engine, like the Dispatch Register. Cost: none beyond the definition.
- B. A "Packing lists" tab on Inventory → Cartons: a new screen to build and keep, without Excel/PDF; and it puts a report among working tabs.
- C. A column on the Dispatch Register: one row per challan line, so cartons and pieces would repeat; cancelled lists would vanish with their challans' filter.

Scan and Track & Trace reuse what they have: the scan lookup's document card (a new document kind) and the search's order hits (a challan number already opens its order this way). The Cartons search widens the one `where` it already builds.

## Calls made (the builder's, stated)

- A cancelled list stays in the register, marked Cancelled, with its reason in the Status column's text; the date filter reads the issue date (IST days, `dayRange`).
- A carton number typed in Track & Trace opens its order's story too (spec §12 asks for it; same change as the packing list hit). A store carton with no order gets no hit there; Scan still shows its card.
- The packing list search on the Cartons list matches the list's number exactly (any case) and finds the cartons named in it, whatever has happened to them since.
