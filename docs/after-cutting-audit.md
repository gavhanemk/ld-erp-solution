# Audit: production after Cutting, up to Finished Goods

Written 24 Dec 2026 against branch `feat/after-cutting-flow` (the same code as pull request #229). This is Part A of the owner's prompt: nothing in the code, schema or data was changed to write it.

Paths are relative to the repository root. Short names used in the Proof column:

| Short | File |
|---|---|
| S | `packages/database/prisma/schema.prisma` |
| F | `apps/api/src/services/floor.service.ts` |
| W | `apps/api/src/services/wip.service.ts` |
| R | `apps/api/src/services/route.service.ts` |
| FO | `apps/api/src/services/jobWork/floorOrder.service.ts` |
| WL | `apps/api/src/services/sticker/washLot.service.ts` |
| LK | `apps/api/src/services/sticker/lookup.ts` |
| PFR | `apps/api/src/routes/productionFloor.routes.ts` |
| SOD | `apps/web/src/components/production/floor/SendOnDialog.tsx` |
| BQ | `apps/web/src/components/production/floor/BundleQtyTable.tsx` |
| BS | `apps/web/src/components/production/floor/BundleScanBox.tsx` |
| SC | `apps/web/src/components/packages/Scanner.tsx` |
| PTD | `apps/web/src/components/print/docs/ProcessTransferDocument.tsx` |
| BP | `apps/web/src/app/(print)/print/bundles/page.tsx` |

---

## 1. Current flow

### 1.1 The stages as they really exist

A style's stages come from its **Routing** (Masters → Routings). They are copied onto the order as its stages when production starts (R:247-281). The order then follows them strictly. Processes in the Process master (seed list, `packages/database/prisma/seed-core.ts:176-187`):

Cutting · Cutting QC · Fusing · Embroidery · Embroidery QC · Stitching · Line QC · Kaj Button · Washing · Finishing · Final QC · Packing · Job Work

The test order LDCM-2627-MO0001 (read from the local test copy) has:

| # | Stage | Kind | Done by | Can be skipped |
|---|---|---|---|---|
| 1 | Cutting | Cutting | Our factory | Never |
| 2 | Fusing | Other | Our factory | Only by changing the route |
| 3 | Stitching | Stitching | Our factory | Only by changing the route |
| 4 | Kaj Button | Other | Our factory | Only by changing the route |
| 5 | Washing | Other | Our factory | Only by changing the route |
| 6 | Finishing | Finishing | Our factory | Only by changing the route |
| 7 | Final QC | Quality check | Our factory | Only by changing the route |
| 8 | Packing | Packing | Our factory | Only by changing the route |

How this compares with the prompt's expected list:

| Prompt | In the ERP | Note |
|---|---|---|
| Bundle stickers and confirmation | Stickers print after Receive cut | No confirmation step (see gap G7) |
| — | **Fusing** | Not in the prompt's list. It sits between Cutting and Stitching |
| — | **Embroidery** | Exists as a process, optional per routing |
| Stitching | Stitching | |
| Buttonhole and button attaching | **Kaj Button** | The ERP's name for it |
| Washing | Washing | Can work in wash lots (bundles washed together) |
| Finishing and pressing | Finishing | |
| Checking | **Final QC** | Line QC, Cutting QC and Embroidery QC also exist as check processes |
| Packing and finished goods | Packing, then a **Finished Goods In** receipt | |

**Skipping a stage:** a style that needs no washing simply has no Washing in its routing (demo routing RT-TR-BASIC has no Washing, `packages/database/prisma/seed-demo.ts:849-893`). On an order, the stage list can only be changed by a manager through the route (R:485-495, PFR:157, 189). The old "skip this stage" switch still exists in code but nothing calls it (R:502-522; `docs/09-production-handover.md:175`).

**Our factory or outside:** each stage is "Our factory" or "Outside" (`StepExecution`, S:5732), set per order in the Stages window (`apps/web/src/components/production/floor/StagesDialog.tsx:391-398`).

### 1.2 Moving pieces between our own departments

| Step | Window | What it records | Proof |
|---|---|---|---|
| Send | "Process transfer from X" | A transfer with a department challan number (e.g. STI/2627-0001/01), one line per bundle, pieces "on their way" | SOD:394; F:408, 427, 443-449 |
| Count in | "Count in at X" | Pieces counted in by the receiving department, all at once or in parts; the rest stays on its way | `CountInDialog.tsx:586`; F:618-718 |
| Short / excess | Settle | A count-in that differs is held as short or excess on the line; the sender's count is never changed | S:6263-6271; F:740-784 |
| Work | "Record work at X" | Done, damaged, rejected, rework, B-grade, short, each with a loss reason | F:865-881; `WorkDialog.tsx:31-46` |
| Print | Transfer challan | Printed from the transfer | `apps/web/src/app/(print)/print/transfer/[id]/page.tsx`; PFR:531 |

Between two steps of the same department the pieces are counted in automatically (F:451-455).

### 1.3 Sending to an outside unit

The same "Process transfer" window sends to an outside unit: either the stage is set to Outside, or the user ticks "Give this lot to an outside unit instead of our own floor" (SOD:160, 475-479). The challan takes the next **JW** GST number under a job work order the system makes for the MO (F:408; FO:88-140). It prints our GST No and the unit's, HSN, sizes, value, e-way bill, the bundle annexure and the section 143 / rule 55 declaration with the return-by date (PTD:165-307).

Coming back: "Back from vendor" records, per bundle, Accepted, Failed or Damaged/lost, each loss with a reason that decides who pays (F:1116-1170; `VendorReturnDialog.tsx:68-70`). What the unit still holds stays pending with them (F:1429-1465).

A second, separate path, **Inventory → Job Work Out**, sends store items and rolls (by item and quantity, not by bundle) with its own receipts, inspection and settlement (S:4894-4945; `docs/15-job-work-out.md`).

### 1.4 Checks, rework and packing

- **Checks** (Final QC and other QC stages) record per bundle: Passed, Rework, Failed, Damaged, B-grade, Short, each loss with a reason (`WorkDialog.tsx:31-46, 99-101, 227-266`).
- **Rework** sends pieces back to an earlier stage's people and returns them to the check to be checked again (F:933-965, 1090). An outside unit gets rework back on a challan marked as rework (S:6202).
- **Decide** offers rework, B-grade, write off or pass (manager), check again (F:983-1021).
- **Recut** recuts a damaged panel from an end-bit (`apps/api/src/services/sticker/paperCards.service.ts:1028-1077`).
- **Packing** is the last stage. Its "Into finished goods" button opens Finished Goods In (`StageSheet.tsx:370-377`). Finished goods stock goes up only on that receipt, which takes the pieces off the floor (`apps/api/src/routes/finishedGoods.routes.ts:434-465`; F:1572-1662).
- **Cartons (CT-)** today are packed from the store's stock, not from the floor (`apps/api/src/services/fgCarton.service.ts:7-21`). Another session is building "Pack cartons" at the Packing step and the packing list on its own branches (`feat/barcode-cartons`, `feat/barcode-packing-list`); they are not on this branch.

### 1.5 Where the numbers come from

All stock on the floor (by stage, by bucket, by outside unit) is added up from the ledger of entries, never typed (W:85-94; `apps/api/src/reports/definitions/live-wip-map.ts:56`). Each saved event's entries must add up to nought, and no place may go below nought (W:241-245, 287-305). A few totals are kept for speed and rewritten after each save: MO progress, stitched and finished counts (F:2141-2183).

---

## 2. Gap table

High = a quantity or location can be wrong. Medium = information is missing. Low = wording or layout.

| # | Stage | What happens now | Problem | Recommended change | Priority | Proof |
|---|---|---|---|---|---|---|
| G1 | Every stage | Pieces settled as "never sent" go back to the sender, but still count against what that bundle may send | Those pieces probably can never be sent again | The send limit counts what was sent less what was settled back | High | F:242-244, 759 |
| G2 | Every stage (our factory) | "Held by" a contractor is taken from the stage's planned contractor | Contractor stock is wrong when pieces were given to someone else | Work out who holds pieces from the contractor actually named on the send and count-in | High | `live-wip-map.ts:84`; F:416, 433 |
| G3 | Fusing and every send | The scan box is the slim scanner. After a scan the cursor jumps to that row's quantity box, so the next handheld scan types into the quantity box. The box does not take the cursor by itself | Confusing, and a scan can type into a quantity | Use the full scanner the store uses on Material Requisition (big box that keeps the cursor, camera on phones, typing, pick list, "scanned so far" list) | High | BS:112; BQ:138-148; SC:136-166, 264-278, 316-425; `apps/web/src/components/packages/ScanIssue.tsx:231-350` |
| G4 | Outside units | No acknowledgement. Only a paper signature box. Their count is never recorded | A short count at the unit is never seen until goods come back | Acknowledge step: who accepted, when, their count; a difference is flagged for the production manager, the sent quantity never changes | High | F:446-447, 624, 1134; PTD:307; `apps/api/src/services/sticker/myWork.service.ts:61` |
| G5 | Outside units | A return records Accepted / Failed / Damaged only | No Short and no Excess; more than they hold is refused outright, even for a manager | Shared Receive with Good, Rejected, Damaged, Short; Excess only by the production manager with a reason | High | F:1116-1133, 1301 |
| G6 | Washing (wash lots) | A lot may hold bundles of different colours and sizes; re-bundling makes new bundles size by size | Mixed bundles are possible | Allow merging only bundles of the same MO, style, colour, size and fabric lot, at the same stage | High | WL:70-105, 331-421 |
| G7 | Stickers | No confirmation step; any bundle can be sent before its sticker is printed or stuck | A bundle can move without a sticker on it | Confirm each sticker by scanning it after sticking; only confirmed bundles can be sent | Medium | S:5947-5999 (no field); `floor.service.ts` never checks printCount |
| G8 | Stickers | The big number "B001" restarts on every MO; only the small full code is unique | Two bundles in the factory can show the same big number (owner: "all stickers should be unique") | Print the unique code large, e.g. "MO0001-B001" (see question 4) | Medium | BP:67, 86, 94; `apps/api/src/services/cutting.service.ts:1097-1100` |
| G9 | Stickers | The sticker prints "15 pcs" as at print time | Out of date after a split or loss | Keep it, labelled "Cut 15", or drop it | Low | BP:101 |
| G10 | Bundle page | `/s/<code>` shows where the pieces are and the history, but the "since" date is always empty, it does not show who holds them or any delay, and the fabric lot is only on the printed sticker | The page cannot answer "who has it, since when, is it late" | Add holder, since, due date and days late, and the lot and rolls | Medium | LK:250-297 (290); `apps/api/src/services/sticker/stories.ts:107-122` |
| G11 | Our factory sends | No due date on a send between our departments; lateness is only judged against the process's normal turnaround days | No due date to show or chase | Due date on every send (default from the process's turnaround days) | Medium | S:6219; F:380; `apps/api/src/reports/definitions/floor-shared.ts:58-145` |
| G12 | Outside units | An earlier lot is judged against the latest lot's due date | Lateness can be understated | Judge each lot against its own due date | Medium | FO:98-103; `floor-shared.ts:102-140` |
| G13 | Every send | The sent date and the due date are checked only on the screen; no limit on past or future dates | A future or very old date can be saved | Check on the server: not in the future, due date not before sent date | Medium | SOD:520; F:191 |
| G14 | Every send | "Issued by" is free text | Names typed again and again, spelt differently | Dropdown from a master list (see question 5) | Medium | SOD:566; F:48; S:6911 (Employee table exists, no screen) |
| G15 | Checks | The reason for a rejection is recorded, but not the stage that caused it (only free text) | Losses cannot be charged to the stage that made them | "Caused at" stage on each rejection | Medium | `WorkDialog.tsx:293`; S:9204-9212 |
| G16 | Whole MO | No check of "good from cutting + excess = packed + between stages + with contractors + rejected + damaged + short" | An imbalance would not be seen | An MO balance panel on Production Progress, refusing nothing but showing any difference | Medium | `apps/api/src/reports/definitions/wip-reconciliation.ts:154-158` |
| G17 | Trims | Requisitions are raised by process but kept by department; trims cannot be issued to an outside unit; nothing checks buttons or thread used against pieces made | Buttons or thread with a contractor are not accounted for | Decide how trims go with each stage (question 9). Not part of Steps 1–9 unless the owner wants it | Medium | `apps/api/src/routes/production.routes.ts:2017-2055`; `apps/api/src/services/sticker/custody.service.ts:100-123`; `apps/api/src/services/jobWork/order.service.ts:406-414` |
| G18 | Wash lots | An old sticker after its bundles were mixed reads "Finished on the floor" | Misleading | Say "Re-bundled into B0xx, B0yy" with links | Medium | LK:287 |
| G19 | Every window after cutting | Errors appear in the footer and Save is greyed out | Against the owner's rule (Save stays on, the problem is said beside the box), unlike Receive cut | Errors beside the box, Save goes to the first, as Receive cut | Medium | `WorkDialog.tsx:161, 170`; BQ:303-307 |
| G20 | Every window | Words differ from the owner's list: "Process transfer", "Count in", "Passed / Failed", "Balance", "Due back", "Sending", "Ready", "Issued by"; Excess is never shown | Confusing words | Send, Receive, Pending, Good, Rejected, Damaged, Short, Excess, Due date everywhere | Low | SOD:394, 519, 656; `CountInDialog.tsx:586, 905-919`; `WorkDialog.tsx:33-38`; `ColourSizeView.tsx:62` |
| G21 | Every window | Main buttons differ: "Next", "Send", "Move N pcs", "Count in N pcs", "Record N pcs" | Inconsistent | One main button with the quantity: "Send · 80 pcs", "Receive · 80 pcs" | Low | `NewTransferDialog.tsx:66`; SOD:410; `CountInDialog.tsx:591`; `WorkDialog.tsx:162` |
| G22 | Split | A split's new bundle takes the next number on the MO (e.g. B013), linked back to its parent | The owner wants B012-A / B012-B | Number children from the parent; the parent's sticker lists them | Low | WL:482-533 |
| G23 | Every send | The "scanned" flag is what the screen says; the sending contractor is not checked for being active | Small trust gaps | Check on the server | Low | BQ:75; F:273-360 |
| G24 | Reports | Process Stock has no Excel export | | Add export | Low | `apps/api/src/services/processStock.service.ts:6-36` |
| G25 | Stickers | A sticker counts as printed when the print box opens | Print count can be wrong | Count when confirmed (G7) | Low | BP:186-197; PFR:1344-1351 |

---

## 3. What already works (keep as is)

- **Every send and every count-in is per bundle.** A transfer line carries its bundle (S:6255-6273) and every ledger entry carries the bundle (S:6099).
- **The bundle code is permanent and unique.** It stays the same on a reprint, and a reprint is audited (S:5951, 5994; PFR:1344-1351).
- **The sticker's QR holds only the link to the bundle** (`<sticker link address>/s/<code>`), never quantity or status (BP:90; `apps/web/src/lib/stickerLink.ts:12-16`).
- **Stock comes from the entries.** It is never typed, and each save must balance with no place below nought (W:85-94, 241-245, 287-305).
- **Next stage only, on the server.** The last stage takes only bundles that went through every stage, and no bundle is sent twice (F:289-357; R:33, 114-120).
- **Part returns.** A bundle can send or come back in parts; the rest stays pending (R:72-73, 112-113; F:1429-1465).
- **Nothing is edited or deleted.** An undo writes a reversal, refused once later work used the pieces (W:442-474; F:221-226).
- **Concurrency.** The order is locked during a save, and a double click cannot save twice (W:79-82; S:6047, 6239; F:114-118).
- **Who, when and how many are on every entry:** created by, date and time, the person named, the contractor and how they were named (S:6018-6072).
- **Count-in differences.** They are held as short or excess without changing the sender's count (S:6263-6271).
- **Outside-unit challans.** GST numbering and print, e-way bill check, value approval and the bundle annexure (F:165-169, 371, 408, 467-470; PTD).
- **Checks.** Each loss has its reason and who pays. Rework, decide, recut and B-grade all exist.
- **Split.** A split bundle is linked to its parent and gets its own sticker. A size change stays inside the same bundle.
- **History.** The bundle story on `/s/<code>` and in Track & Trace shows each event, who, when, and the card or challan number (`stories.ts:107-122`).
- **Reports, all with Excel:** Live WIP Map, Turnaround (with a LATE mark), Open Work Cards, Floor Differences, Contractor Scorecard, Stage Yield, Job Work Material, and Job Work Pending and Overdue (`apps/api/src/routes/reports.routes.ts:176-196`).
- **The full scanner** (camera on phones, handheld scanner, typing, pick list) on Material Requisition (SC; `ScanIssue.tsx`).
- **Contractor PIN login and My Work** for our own contractors: they count in and record work on their own stage. Nothing more is to be built here (prompt: do not build contractor login).
- **Receive cut**, as finished in pull request #229.

---

## 4. Schema changes needed, and carrying over what exists

Every change is an added column or table. Nothing is renamed or deleted, and no bundle, transfer or challan is renumbered.

| Change | For | Carry-over |
|---|---|---|
| `production_bundles.confirmedAt`, `confirmedById` | Sticker confirmation (G7) | Every existing bundle that has already left cutting is marked confirmed (at its creation time) so live work is not blocked. Bundles still at cutting wait for a scan. |
| `process_transfers.acknowledgedAt`, `acknowledgedBy` (name), `acknowledgedNote`; `process_transfer_lines.acknowledgedQty` | Acknowledge (G4) | Old transfers show "Not recorded". Nothing is back-filled. |
| Due date on our own sends: **no change**. `process_transfers.expectedBackOn` already exists and is used today only for outside units | G11 | Old in-house sends have no due date. They keep being judged by turnaround days. |
| Outside returns: short and excess. Extra quantities on the return event (or a short/excess entry kind), decided in Step 2's design | G5 | Old returns stay as they are. |
| `wip_entries.causedAtStepId` (nullable) | "Caused at" on rejections (G15) | Old rejections show "Not recorded". |
| "Issued by" list: the existing `employees` table gets a screen, and `process_transfers.issuedById` (nullable) | G14 | The old free-text `issuedBy` stays and is shown when there is no link. |
| Split numbering B012-A: **no change**. The code is a text field and stays unique | G22 | Children made before keep their numbers. |
| Merge rules, MO balance, words, buttons, scanner, sticker print: **no schema change** | G6, G16, G19–G21, G3, G8 | — |

All migrations would be additive, applied on live before their pull request is merged (docs/05 §5), after a backup and `migrate status`.

---

## 5. Questions for the owner

1. **Rejected pieces:** are they repaired and sent back to the contractor who made them, repaired in-house, or written off? Today a check can send them back to an earlier stage as rework, and an outside unit gets rework on its own challan.
2. **In-house or contractor:** which stages are done in our factory and which by outside contractors? The test order has every stage in our factory. Is Fusing always in-house, and are Stitching, Kaj Button and Washing usually outside?
3. **Acknowledgement today:** how does a contractor accept material? A signed challan copy, a phone message, or counted at our gate? Who would enter it in the ERP?
4. **Unique sticker number:** what should the sticker show in large print? Options:
   - (a) "MO0001-B001": the order's short number plus the bundle number, unique and readable. **Recommended.**
   - (b) A factory-wide running bundle number, e.g. B000123, unique but unrelated to the order.
   - (c) The full code LDCM-2627-MO0001-B001 large.
5. **"Issued by" list:** who hands bundles over? Floor supervisors who do not log in to the ERP, or users who do? Recommended: a simple **Masters → Employees** list (name, department, phone), using the employees table that already exists for HR. One list, reused later by HR, with no second list of people.
6. **Sticker confirmation for bundles already on the floor:** may we treat them as confirmed, so today's work is not stopped?
7. **Acknowledgement inside our factory:** our departments already "count in". Is that enough for them, with the new Acknowledge step only for outside contractors?
8. **Due dates for our own departments:** typed on each send, or filled from the process's normal turnaround days and changeable?
9. **Trims to contractors:** must buttons, thread and labels go to the contractor with the bundles and be accounted for (issued, used, returned), or stay issued to our own department as today?
10. **Packing (Step 7):** the barcode session is building "Pack cartons" at the Packing step and the packing list (owner approved 23 Dec). Step 7 here should use their design and not build a second one. May Step 7 wait for their branch, or be done together with it?
11. **Fusing and Embroidery** are not in the prompt's list. Should they follow the same rules (yes is assumed)?

---

## 6. Suggested build order

The ERP already has one shared set of windows for every stage (send, count in, record work, back from unit). Steps 2–5 are therefore one rebuild of those shared windows plus a test per stage, not four separate builds.

| Step | What | Gaps |
|---|---|---|
| **0. Quick fixes first** (the owner's notes) | The full scanner in every send and receive window; the "Issued by" dropdown with its master list; the unique big number on stickers; the re-send bug | G3, G14, G8, G1 |
| **1. Sticker confirmation and the bundle page** | Confirm by scan; only confirmed bundles can be sent; bundle page on a phone with holder, since, due, late, lot and rolls, history | G7, G10, G18, G25 |
| **2. Shared Send / Acknowledge / Receive** | Rebuilt once on the Receive cut standard (sections, tables by bundle and size, errors beside the box, one main button with the quantity, the owner's words); due date on every send; Acknowledge with a difference flag; Receive with Good, Rejected, Damaged, Short, and Excess only with the manager; challan layout the same everywhere (keeping the GST details); server-side date checks; holder from the actual contractor. Tested on Stitching | G2, G4, G5, G11–G13, G19–G21, G23 |
| **3–5. Kaj Button, Washing, Finishing** | The same windows, tested on each stage; washing skipped where the routing has none; merge rules for wash lots | G6 |
| **6. Checking** | Good, Rejected, Damaged per bundle, each rejection with its reason and "caused at" stage | G15 |
| **7. Packing and finished goods** | With the barcode session's Pack cartons (question 10): bundles into cartons, finished goods only from packing | — |
| **8. Split and merge** | B012-A / B012-B numbering; merge only like bundles; old and new stickers linked | G22 |
| **9. Reports** | Contractor stock by actual holder, stage stock (with Excel), late work by bundle, losses by contractor and "caused at" stage, MO progress with the balance check | G16, G24 |

Contractor login, contractor payments, part-wise stickers, a sticker for each shirt, and repair of rejected pieces are left out, as the prompt says. Repair waits for the answer to question 1.
