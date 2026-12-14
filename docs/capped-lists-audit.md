# Capped lists: a picked record looked up in a list's first page

12 Dec 2026. Found by reading the code (the sticker-tracking session's docs/16 §16.5, and a search across the whole app for the Job Work Out session). Most were not run; each fixed one has a test with a record past the cap (`e2e/browser/capped-lists.mjs`).

**The pattern.** A screen reads a list capped at its first page — a `limit`, a `take` with no paging, or the masters list address, which returns at most 200 rows whatever is asked (`apps/api/src/lib/crud.ts`, `MAX_PAGE_SIZE = 200`) — then looks a picked or saved record up in it. A record that sorts past the cap is then taken as missing, closed, blank or not allowed, and a save can quietly change it.

**The fix, every time.** Read the record by its id when it is not on the list (a list address that takes `?id=`), or read every page when the list is small (`fetchEveryPage`, stores), or have the server bring the picked record along (`?orderId=`, `?code=`). Never raise the cap.

**Risk.** High: wrong data saved (ownership, stock location, money, tax). Medium: a wrong default a user may save, or money and stock screens that say the wrong thing. Low: display only — the saved value stays right — or a record that simply cannot be picked.

## Fixed

| # | Risk | Screen | File | Past the cap | Fix | Where |
|---|---|---|---|---|---|---|
| B1 | High | Job Work Out → order, Change (draft) | `inventory/jobWorkOrders/JobWorkOrderDialog.tsx` (MOs 200, sales orders 300) | The draft's MO/SO not found: "whose" lost, save forced every line to OWNED — the customer's material saved as ours | Read the draft's own MO/SO by id (`/production/orders?id=`, `/sales/orders/options?id=`) | 2nd Phase 3 PR, `f92e83e7` |
| B2 | Medium | Job Work Out → order → Send out | `routes/jobWorkOrders.routes.ts` `/sending` (100 newest open orders), `JobWorkDialogs.tsx` | The order opened from silently unpicked | `/sending?orderId=` brings it along | 2nd PR, `2fc88fa9` |
| B3 | Medium | Send out → roll scan | `routes/inventory.routes.ts` `/job-work/rolls` (500 oldest), `JobWorkDialogs.tsx` | A real roll refused: "not one of these rolls" | `/job-work/rolls?code=` reads the scanned roll | 2nd PR, `b0db6abd` |
| B4 | Medium | Send out, Receive back, Inspect | `JobWorkDialogs.tsx`, `jobWorkOrders/InspectDialog.tsx` (stores 100) | Goods set to come back into another store | Every page of stores | 2nd PR, `2b31281f` |
| B5 | Low | Masters → Suppliers → a job worker | `masters/JobWorkerStore.tsx` (stores 200) | "They have no store yet"; making one refused (HAS_STORE) | Every page of stores | 2nd PR, `dcf2f6c5` |
| G1 | **High** | Purchase → Goods Receipt → Receive | `purchase/ReceiveGoodsDialog.tsx` (stores 100, retired ones too) | Each line quietly starts in "Store" instead of the PO's delivery store: goods booked into the wrong store | Every page of stores | `fix/grn-store-past-cap` |
| G2 | Medium | Goods Receipt → correct a receipt | `ReceiveGoodsDialog.tsx` (same 100 stores) | The receipt's saved address not matched; saving rewrites `shippingAddress` | The same fix as G1 | `fix/grn-store-past-cap` |
| — | — | Production floor, FG In, Settings (sticker session) | `jobCard.service.ts`, `SendOnDialog.tsx`, `FinishedGoodsDialog.tsx`, `ContractorLoginDialog.tsx` | — | Fixed by the sticker session (`f690245f` and §16.5) | sticker Phase 3 branch |

## Fixed next (money or stock) — branch `fix/capped-lists-money-stock`

M1 (`20ce50f1`, check `53d1c51a`), M2, M3 (`c31f67f2`) and M4 (`a074d1f2`) below are fixed on that branch, each with a check past the cap in `e2e/browser/capped-lists.mjs` that fails on the old screen. M5 and M6 are left for later with the display-only ones.

## Money or stock

| # | Risk | Screen | File | Past the cap | Fix |
|---|---|---|---|---|---|
| M1 | Medium | Purchase → Bills → Book (expense) | `purchase/PurchaseBillDialog.tsx:871` (item categories: 500 asked, 200 given) | Expense heads filed under a group past 200 are hidden; their Brand and Department boxes disappear and "department required" is skipped — a line saved with no department. Same in `masters/expense-heads/page.tsx:93` and `ExpenseHeadDialog.tsx:185` (may try to make "Expenses" again) | Every page of categories, or ask the server which categories are Expenses |
| M2 | Medium | Sales → Returns → Credit note | `sales/CreditNoteDialog.tsx:116` (`/sales/invoices?limit=200`, newest) | An older invoice cannot be chosen; opened for one, the box reads "Choose the invoice" | Read the invoice by id; search the list on the server |
| M3 | Medium | Purchase → Goods Receipt queue and order picker | `ReceiveGoodsDialog.tsx:1336`, `purchase/grn/page.tsx:893` (newest 100 SENT + 100 PARTIALLY_RECEIVED) | Older open POs drop off: they look closed and cannot be received | Page the queue; read the picked PO by id; search on the server |
| M4 | Medium | Purchase → Debit / credit note | `purchase/PurchaseNoteDialog.tsx:467` (stores 200) | A saved godown shows "Not taken out of stock" when stock does move; the Godown fact shows "—" | Every page of stores |
| M5 | Medium | Reports → any report with a customer, supplier or store filter | `reports/[id]/page.tsx:159`, `FilterBar.tsx:115` (200) | Those parties cannot be picked; opened with one in the address, the box says "All Customers" while the figures are for one | Read the filtered party by id; search on the server |
| M6 | Medium | Sales → charges on a quotation, order, invoice | `sales/ChargeTaxDetails.tsx:67`, `SaleCharges.tsx:191` (HSN/SAC 200 by code: SACs 99… sort last) | The saved SAC shows as the first code and cannot be picked again | Read the saved code by id; SACs searched on the server |
| — | Medium (owner's list, 12 Dec) | Purchase → Goods Receipt → correct a receipt | as G2 | address rewritten | Fixed with G1 |

## Later (display only, or cannot be picked)

| Screen | File | Past the cap |
|---|---|---|
| Purchase order: Location, deliver-to customer | `PurchaseOrderDialog.tsx:1336` (stores 100, customers 200) | Location shows "Head office"; the customer's address and state hidden |
| Purchase bill: expense Location | `PurchaseBillDialog.tsx:888` (stores 100) | Shows "Head office" |
| Purchase bill: supplier | `PurchaseBillDialog.tsx` (suppliers 200) | No payment terms, CGST+SGST shown for any supplier, TDS default and PAN check skipped (sticker §16.5 #2 — medium-high there; to recheck) |
| PO/bill HSN/SAC, Masters suggestions | PO and bill dialogs (HSN 500→200), `MasterFormDialog` (200) | A charge's SAC taken as switched off (sticker §16.5 #3) |
| Purchase order: styles, suppliers | `PurchaseOrderDialog.tsx` (styles 500→200, suppliers 200) | Lines lose their style link; supplier's tax mode and bill-to lost (sticker §16.5 #5) |
| Routing stages | `StagesDialog.tsx:175` (operations, workstations 300→200) | A step's saved line blank |
| BOM labour process | `BomFormDialog.tsx:548` (operations 300→200) | "(not in Routing Masters)" |
| Floor return: issued store | `FloorReturnDialog.tsx:74` (stores 100) | Blank |
| Job Work In: store on the print preview; customer and order on reopening | `CustomerMaterialDialog.tsx:430/760` (stores 100; customers 300→200; sales orders 300) | Blank (sticker §16.5 #9) |
| Debit note print preview | `PurchaseNoteDialog.tsx` (suppliers) | Supplier's state code lost (sticker §16.5 #10) |
| Statements, delete "move references to", enquiries, new transfer, cartons, planning, requisitions, payments, requisition, stock move, reallocation, lines master, list-page filters | `print/customer-material-statement:216`, `print/job-work-statement:220`, `DeleteDialog.tsx:68`, `PurchaseEnquiryDialog.tsx:424`, `EnquiryCompareDialog.tsx:112`, `NewTransferDialog.tsx:27`, `fgCartons.routes.ts:213`, `production.routes.ts:518`, `inventory.routes.ts:2123`, Record/Book Payment, `StockMoveDialog.tsx:266`, `LinesByProcess.tsx:83`, sales/purchase list filters (500→200), `expenses/page.tsx:114` | Records past the cap cannot be picked; Stock Move picks the only visible transit store even when others exist |
| Sales challan and invoice "waiting" tabs | `challan.routes.ts:390`, `invoice.routes.ts:541` (200) | Counts, pieces and "late" understated |
| Master table filter dropdowns | `MasterTable.tsx:291` (200) | Options past 200 missing |

Checked and right: RoutingFormDialog, the GRN picker in PurchaseBillDialog, ManufacturingOrderDialog, CustomerMaterialDialog's transporter, ledgers and outstanding routes, and every caller of `fetchEveryPage` and `everyItem`.
