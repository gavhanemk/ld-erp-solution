# Barcodes Phase 5 — Reports and Track & Trace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Find a packing list again — a register of them, its number answering in Scan and Track & Trace, the carton naming its list, and the Cartons search reaching customer, brand, store and packing list.

**Architecture:** The register is one report definition in the existing Reports engine (`apps/api/src/reports/definitions/sales.ts`). Scan gets a new document kind in the sticker lookup's `documentOf`; Track & Trace's `search()` gets packing list and carton hits that open the order; the carton card's status names its list; the Cartons list's `where` moves into a service function that also matches customer, brand, store and a packing list's cartons. No schema change.

**Tech Stack:** Express + Prisma 5 (PostgreSQL, schema `ld_erp`), Next.js web, `tsx` check scripts in `tools/`, Playwright scratchpad checks.

**Spec:** `docs/superpowers/specs/2026-12-24-barcode-reports-phase-5-design.md` (short design) and `docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md` §8.6, §12.

## Global Constraints

- **Git:** worktree `C:\Users\Admin\Desktop\LD ERP Barcodes P5`, branch `feat/barcode-reports` (from `feat/barcode-packing-list` cdf379290); commit locally; push only on the owner's own words; never `prisma format`.
- **Databases:** tool checks on `lderp_restore_thread_test` only, in one transaction rolled back; browser checks on the throwaway `lderp_restore_cartons_test` (made from the test copy, dropped after) with servers 5157/3357 from P5. Never 5152/3352 or `lderp_restore_live` (the owner's localhost runs Phase 4 there); never the live `.env`.
- **No migrations** in this phase.
- **Owner's rules:** plain English, words not codes on screen; no new boxes or steps on existing screens; report totals named beside the figure, never mixed units; every field in its own column (no `sub`/`under`) — `tools/check-report-columns.ts` rule; no `dark:` variants.
- **No VHAGAR** in tests.

## Review Focus

1. **A cancelled packing list:** stays in the register marked Cancelled (not dropped with its challan), its print still opens, and its Scan card says Cancelled. Test: Task 1 `register: cancelled stays`, Task 2 `scan: cancelled list`.
2. **A packing list number typed in lower case or with spaces** ("pl-2627-0002 "): Scan and the Cartons search still find it. Test: Task 2 `scan: any case`, Task 3 `search: by packing list`.
3. **The register's date filter at the day's edges in India time:** a list issued at 00:30 IST on 25 Dec is in "25 Dec", not "24 Dec". Test: Task 1 `register: IST day`.
4. **A carton that went out, came back on a cancel and went out again:** its card names the list it is on now, not the cancelled one. Test: Task 2 `carton card: current list`.
5. **A search word that is both a store name and part of an item code:** the Cartons search returns the union, no duplicates, still within the status filter. Test: Task 3 `search: store and item together`.

---

### Task 1: Packing Lists Register

**Files:**
- Modify: `apps/api/src/reports/definitions/sales.ts` (`packingListRegister`, added to `SALES_REPORTS` after `dispatchRegister`)
- Test: `tools/check-packing-list.ts` (new checks at the end of its transaction, after the lists the earlier checks issued and cancelled)

**Interfaces:**
- Consumes: `packing_lists` rows (Phase 4): `plNumber`, `status`, `issuedAt`, `cancelReason`, `snapshot.totals.{cartons,pieces}`, `dc.{dcNumber, customer, so, invoices}`.
- Produces: report id `sales-packing-list-register`; row keys `issuedAt, plNumber, dcNumber, customer, soNumber, cartons, pieces, invoice, status` plus link field `printLink` = `/print/packing-list?id=<id>`.

Definition: `module: 'sales'`, `title: 'Packing Lists Register'`, description "Every packing list issued at dispatch — challan, customer, order, cartons and pieces — and whether it stands or was cancelled with its challan."; filters `[...dateRangeFilters, customerFilter, { ...searchFilter, help: 'Packing list, challan or order' }]`; columns as the keys above (`cartons`, `pieces` `type: 'qty', total: 'sum'`; `plNumber` with `link: 'printLink'`); `status` text "Issued" or "Cancelled — <reason>"; date filter on `issuedAt` via `dayRange`; customer filter on `dc.customerId` or the order's customer; ordered by `issuedAt` then number. Analysis headline names each figure: "12 packing lists · 48 cartons · 1,920 pieces" (cancelled ones counted apart: "… · 2 cancelled"); kpis Packing lists, Cartons, Pieces; empty: "No packing list was issued in this period."

- [ ] **Step 1: Write the failing tests** (`const reg = SALES_REPORTS.find((r) => r.id === 'sales-packing-list-register')`, run with `{ tx, params, rowCap: 500 }`):
  - `register: one row per list` — `params: { q: so.soNumber }` returns exactly the lists issued for the order so far, each with its number, challan, cartons and pieces from its snapshot, `printLink` `/print/packing-list?id=<id>`.
  - `register: cancelled stays` — dc2's list is there with status starting "Cancelled — wrong truck".
  - `register: search by list or challan` — `q: list.plNumber` → 1 row; `q: <its dcNumber>` → the same row.
  - `register: IST day` — a list whose `issuedAt` is set (inside the transaction) to `2026-12-24T19:00:00Z` (00:30 IST on 25 Dec) is in `from: '2026-12-25', to: '2026-12-25'` and not in `to: '2026-12-24'`.
  - `register: headline` — names packing lists, cartons and pieces, and the cancelled count.
- [ ] **Step 2: Run to see them fail.** Run: `cd apps/api && DATABASE_URL=…lderp_restore_thread_test… DIRECT_URL=… npx tsx ../../tools/check-packing-list.ts`. Expected: the five new checks FAIL (report not found), the 40 before them PASS.
- [ ] **Step 3: Implement** `packingListRegister` as above.
- [ ] **Step 4: Run to see them pass**; `apps/api` typecheck clean.
- [ ] **Step 5: Commit** — `Packing Lists Register: every packing list, its challan, cartons and pieces, issued or cancelled`

### Task 2: A packing list in Scan and Track & Trace; the carton names its list

**Files:**
- Modify: `apps/api/src/services/sticker/lookup.ts` (`documentOf`: a packing list; `cartonOf`: the list it is on)
- Modify: `apps/api/src/services/trace.service.ts` (`search`: packing list and carton hits)
- Test: `tools/check-packing-list.ts`; the browser check in Task 4 for `search()` (it reads outside the test's transaction)

**Interfaces:**
- Consumes: `packing_lists` (Phase 4); `findSticker(db, code)` and `Sticker` (existing).
- Produces: `findSticker(db, 'PL-2627-0002')` → `{ kind: 'DOCUMENT', title: 'Packing list', code, status: 'Issued' | 'Cancelled', details: ['<dd Mon yyyy>', '<dcNumber>', '<n> cartons, <m> pcs'], screen: '/print/packing-list?id=<id>', order: { kind: 'so', id, number }, trace: 'so=<id>' }`. `search(q)` adds `{ kind: 'SO', id: soId, title: plNumber, sub: 'Packing list on <dcNumber> · <soNumber> · <customer>[ · cancelled]' }` and, for a carton with an order, `{ kind: 'SO', id: soId, title: cartonCode, sub: 'Carton on <soNumber> · <customer>' }`.

- [ ] **Step 1: Write the failing tests:**
  - `scan: issued list` — the card for an issued list's number: title "Packing list", status "Issued", details include its challan number and "<n> cartons, <m> pcs", screen `/print/packing-list?id=<id>`, order = the order.
  - `scan: cancelled list` — dc2's list: status "Cancelled", tone neutral.
  - `scan: any case` — `findSticker(tx, ' ' + plNumber.toLowerCase() + ' ')` gives the same card.
  - `carton card: names its list` — carton A on a dispatched challan: status "Sent out on <dcNumber> · packing list <plNumber>".
  - `carton card: current list` — carton A, dispatched on dc2 (cancelled) and again on dc5: names dc5's list, not dc2's.
- [ ] **Step 2: Run to see them fail.** Expected: those five FAIL, the rest PASS.
- [ ] **Step 3: Implement** — `documentOf` queries `packingList` by `plNumber` (equals, insensitive; the code is already trimmed by `resolveCode`); `cartonOf` reads the list of the challan it is on (`packingList` by `dcId`, issued); `search()` adds `prisma.packingList.findMany({ where: { plNumber: like }, take: 3 })` and `prisma.fgCarton.findMany({ where: { code: { in: cartonCodeCandidates(q) }, soId: { not: null } }, take: 3 })` as SO hits (only when `q` has 3+ characters).
- [ ] **Step 4: Run to see them pass**; typecheck clean.
- [ ] **Step 5: Commit** — `Packing list numbers in Scan and Track & Trace; a carton names the packing list it went on`

### Task 3: The Cartons search reaches customer, brand, store and packing list

**Files:**
- Modify: `apps/api/src/services/fgCarton.service.ts` (`cartonListWhere`)
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`GET /` uses it)
- Modify: `apps/web/src/app/(dashboard)/inventory/cartons/page.tsx` (the search box's placeholder only)
- Test: `tools/check-packing-list.ts`

**Interfaces:**
- Produces: `cartonListWhere(db: Prisma.TransactionClient, f: { status: string; q: string; warehouseId?: string; soId?: string }): Promise<Prisma.FgCartonWhereInput>` — today's status, store and order filters unchanged; `q` also matches the order's customer name, the carton's owner customer (job work), its brand's name, its store's name, and — when `q` equals a packing list's number (any case) — the cartons named in that list's snapshot.

- [ ] **Step 1: Write the failing tests** (`tx.fgCarton.findMany({ where: await cartons.cartonListWhere(tx, { status: 'ALL', q }) })`):
  - `search: by packing list` — `q` = dc5's list number in lower case → exactly the cartons on it.
  - `search: by customer` — the order's customer name → the order's cartons.
  - `search: by brand` — the brand's name → cartons on that brand's share.
  - `search: by store` — the test store's name → its cartons.
  - `search: store and item together` — a word in both the test store's name and the test item's code → each carton once.
  - `search: status still applies` — `status: 'PACKED'` with the packing list's number → only those of its cartons back in store.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** `cartonListWhere`; the route calls it; the placeholder reads "Search carton, style, item, order, customer, store or packing list…".
- [ ] **Step 4: Run to see them pass**; `apps/api` and `apps/web` typecheck clean.
- [ ] **Step 5: Commit** — `Cartons search: customer, brand, store and packing list too`

### Task 4: The browser check

**Files:**
- Create: scratchpad `barcode-reports-check.mjs`, `start-p5-api.ps1` (5157), `start-p5-web.ps1` (3357), `remake-p5-stack.sh` (throwaway `lderp_restore_cartons_test` + `tools/pack-cartons-fixture.ts make … --cartons`)
- Test: the browser check

- [ ] **Step 1: Write the browser check** (on a fresh throwaway stack): through the Dispatch tab, dispatch A with the loose tag and cancel it in Sales → Delivery Challans (a Cancelled list), then dispatch A again (an Issued list); then:
  - Reports → Packing Lists Register shows both lists, one "Cancelled — …"; the issued number opens the packing list print;
  - Track & Trace: typing the issued number offers it ("Packing list on DC-…"), Enter opens the order's story with "Packing list PL-… issued";
  - Scan (`/inventory/scan?code=<number>`): the card reads "Packing list", "Issued", with an Open button to the print;
  - Cartons tab: searching the issued number lists A only;
  - no page errors.
- [ ] **Step 2: Run it to see it fail** (before Tasks 1–3, or with them stashed: expected the register missing, the number not found).
- [ ] **Step 3: Fix** anything it finds (code changes go back through their task's tests).
- [ ] **Step 4: Run it to see it pass.** Expected: ALL PASS.
- [ ] **Step 5: Commit** any fix it needed — `Packing list register and searches: browser-checked`

## Final checks (before the review package)

- On `lderp_restore_thread_test`: `check-packing-list`, `check-pack-cartons`, `check-sticker-resolve`, `check-buyer-barcodes`, `check-readable-garment-codes`, `check-floor-reasons`. Expected: all PASS.
- Browser: `barcode-reports-check.mjs`, `packing-list-check.mjs` (P5 copy, 3357). Expected: ALL PASS.
- `apps/api` and `apps/web`: `npx tsc --noEmit -p .`. Expected: exit 0. Restore `apps/web/next-env.d.ts`; stop 5157/3357; drop the throwaway copy.
