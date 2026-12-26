# Audit: production after Cutting, up to Finished Goods

Written 24 Dec 2026 against branch `feat/after-cutting-flow` (the same code as pull request #229). This is Part A of the owner's prompt: nothing in the code, schema or data was changed to write it. Updated the same day with the owner's answers (sections 4 to 7).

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
| G26 | Count in (our factory) | Counting in more than was sent is taken as excess, off the sender's count, with no manager | A miscount moves pieces without anyone accepting it | Refused unless the production manager accepts it with a reason (owner, 24 Dec) | High | F:646-656 |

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

## 4. The owner's decisions (24 Dec 2026), and what they change

The owner answered the eleven questions. Where an answer differs from the master prompt, the answer wins.

| # | Decision | What it changes |
|---|---|---|
| 1 | **Rejected pieces stay Rejected** unless someone picks **Repair** or **Replace** on the bundle page, under Rejected. Neither choice appears in the normal receive flow. **Repair** sends the rejected pieces again, marked "Repair", with the same Send and Receive forms, in-house or to a contractor. Pieces under repair count as Pending; pieces back good become available to the next stage and stop counting as Rejected. **Replace** issues new fabric and cuts again through the normal cutting issue and Receive cut. The new bundle gets its own number and a link to the original, and the original pieces stay Rejected | Adds Step 6 (Rejected: Repair and Replace). The prompt's "do not build repair" no longer applies |
| 2 | **In-house or contractor is never hard-coded.** On each send the user picks In-house or Contractor. The default comes from the Process master: Contractor for Embroidery, Fusing and Washing; In-house for all others | Step 2: a clear two-way choice on every send, filled in from the stage. The field already exists in the Process master ("Usually done", `Operation.defaultExecution`, S:2215) |
| 3 | **Acknowledgement by scanning the challan.** Every challan prints a QR that opens it in the ERP. At handover the contractor counts and signs; operations staff scan the challan on a phone, confirm the quantity and save, optionally with a photo of the signed challan. At return, staff scan each bundle and enter Good, Rejected, Damaged and Short on the spot. The printed challan stays as the signed proof, and nobody types it in later. Later, not now: a link the contractor uses to confirm it himself, so the design must allow for it | Step 2: challan QR, an Acknowledge screen on the phone, and receiving by scanning bundles. The acknowledgement records who confirmed and how ("scanned by staff"), so "confirmed by the contractor's link" can be added later without changes |
| 4 | **Large sticker number: MO0001-B001.** B001 runs within the MO, continues across all its cut receipts and is never reused. The full MO number prints small (LDCM-2627-MO0001). The QR keeps an identity unique across companies and years. Typing MO0001-B001 when several bundles match shows the matches to choose from. No existing bundle is renumbered | Step 0. **How numbers are made today, and whether they fit:** see 4.1 |
| 5 | **Issued by comes from Masters → Employees**, and the logged-in user is saved separately | Step 0. The logged-in user is already saved on every entry (`createdById`, S:6018-6072). The same list is used for "Received by" at count-in, which is free text today |
| 6 | **Bundles already on the floor count as confirmed**, marked "Existing bundle, not scanned". This is a one-time update, and the count and list are shown to the owner before it runs. Every new bundle must be scanned | Step 1. The update runs on the local copy first. On live it runs only on the owner's word, after he has seen the count and list |
| 7 | **In-house count-in is enough.** Acknowledge is only for outside contractors. The count-in must save the bundle, the counted quantity, the user, the date and the time. If the count differs from what was sent, it is flagged to the production manager | **It already saves all of these**: one entry per bundle with the counted pieces, the user, and the date and time (F:672-713). **What is missing:** a difference only marks the transfer "Short — to settle" for a manager, with no flag sent to the production manager, and an over-count is taken as excess without the manager (F:646-656). Both are fixed in Step 2 |
| 8 | **The due date is optional.** It fills from the process's normal days when set, and can be changed or cleared. With no due date the work is never late; the screen shows "Out for 6 days" | Step 2. Today our own sends have no due date, and lateness is judged against turnaround days or a days-held setting (`floor-shared.ts:58-145`). That changes to: late only past a due date |
| 9 | **Buttons, thread and labels go to the contractor and are accounted for.** The quantity is suggested from the BOM for the pieces sent and can be changed. They print on the same challan as the bundles and are tracked by challan and contractor, not by bundle. Issued = Used + Returned + Damaged + Short + With contractor. The existing trims stock is used, with no second stock record. Built as its own step, straight after Stitching works | New Step 3 (Trims with the contractor). This closes gap G17 |
| 10 | **Packing waits for the barcode session**, with no second version. Their packing must use the same bundle number and the same "available to pack" quantity from our entries | Step 7 is theirs. The note for them is in 4.3 |
| 11 | **Fusing and Embroidery follow the same rules**, defaulting to Contractor. When only some parts go (for example collar and cuff to fusing), there is still one sticker and one bundle number, counted in pieces; an optional "Parts sent" on the send prints on the challan; the bundle cannot move to the next stage until those parts are back. Their place in the order comes from the style's routing | Step 4. "Cannot move on until back" is already how pending pieces work: a bundle out at Fusing is not in hand anywhere else (R:72-73, 112-113). **Where they sit today:** see 4.2 |

### 4.1 How bundle numbers are made today

- **The code:** the order's full MO number plus "-B" and a three-digit number, e.g. LDCM-2627-MO0001-B001 (`cutting.service.ts:1097-1100`). The number is the order's highest so far plus one (`cutting.service.ts:339, 356`). It therefore already runs within the MO, continues across every cut receipt (B001–B009 on the first receipt, B010 on the next), and starts at B001 on each new MO.
- **Never reused.** No code deletes a bundle (no `productionBundle.delete` anywhere in `apps/api/src`). A bundle disappears only if its whole MO is permanently deleted (S:5954, cascade). A receipt that is undone leaves its bundles, so a later receipt still takes the next number.
- **The same rule everywhere.** Splits, wash-lot re-bundling and opening bundles take the next number on the MO by the same rule (`washLot.service.ts:373, 500`; `openingFloor.service.ts:530`).
- **Unique across companies and years.** The code holds the brand prefix and the financial year (LDCM-2627-…), and the database refuses a duplicate (S:5951, `code @unique`). The QR is the link `<sticker link>/s/<code>` (BP:90), so it already meets decision 4.
- **What changes, all in Step 0:**
  - The large print becomes MO0001-B001, with the full MO number small.
  - Typing MO0001-B001 finds the bundle. Today the lookup needs the exact full code (`apps/api/src/services/sticker/bundleScan.ts:59-66`), so a short number matches nothing. When several bundles match, a list is shown to pick from.
- **Existing bundles fit as they are.** Their codes already follow this pattern. Only the printing and the lookup change, and nothing is renumbered.

### 4.2 Where Fusing and Embroidery sit today

- **Process master default order** (`seed-core.ts:176-187`): Cutting (10), Cutting QC (20), **Fusing (30), Embroidery (40)**, Embroidery QC (50), Stitching (60), Line QC (70), Kaj Button (80), Washing (90), Finishing (100), Final QC (110), Packing (120).
- **A real order follows its style's routing.** The test style LDCM-SHT-2601 has Cutting → **Fusing** → Stitching → Kaj Button → Washing → Finishing → Final QC → Packing, with no Embroidery. The work card follows the order's stages.
- **Both sit after Cutting and before Stitching.** No change is needed for their place.
- **Their default:** for both to start on Contractor, the Process master's "Usually done" must say Outside for Fusing, Embroidery and Washing. On live that is a master change for the owner to make in Masters → Processes. It is never done by this work without his word.

### 4.3 Note for the barcode session (packing)

Packing after Final QC, from the production after-cutting work:

1. **Bundle identity.** `production_bundles.code` (e.g. LDCM-2627-MO0001-B001) is the permanent identity, unique across brands and years. The sticker QR is `<sticker link>/s/<code>`. The large print is becoming MO0001-B001 (print only). Refer to bundles by id or code, never a new number.
2. **Available to pack** comes from the floor ledger, not a separate count: the pieces of each bundle in hand at the order's Packing stage (`balancesOf` in `apps/api/src/services/wip.service.ts`; stage figures in `floor.service.ts`). Do not keep a second count.
3. **Finished goods** go up only through the existing pack step, `packForReceipt` in `floor.service.ts` (about lines 1572-1662). It posts the PACKED / PACKED_B entries behind Finished Goods In. Pack cartons should call it, not move stock another way.
4. **Only bundles that reached Packing through every stage** can be packed. That is the existing route rule; do not bypass it.
5. **Keep each carton's bundles** (bundle id and pieces), so the bundle page and Track & Trace can show "Packed in CT-000045, 15 pcs".
6. **Words:** Good, Rejected, Damaged, Short, Pending. The main button shows the quantity, e.g. "Pack · 80 pcs".
7. **Coming from our side:** sticker confirmation (only confirmed bundles move) and the large number MO0001-B001. Neither changes packing beyond what is displayed.
8. **A stage skipped by the production manager, with a reason, counts as done** for the packing route rule. The route rule already leaves out any stage the order marks as skipped (`skippedAt`; `route.service.ts` `destinationsFrom` keeps only stages not skipped), so pack through it and do not check stages yourselves.

---

## 5. Schema changes needed (updated for the decisions), and carrying over what exists

Every change is an added column or table. Nothing is renamed or deleted. No bundle, transfer or challan is renumbered.

| Change | For | Carry-over |
|---|---|---|
| A **Masters → Employees** screen on the existing `employees` table (S:6911); `process_transfers.issuedById` and `receivedById` (nullable) | Decision 5 | Old free-text names stay and are shown where there is no link. The logged-in user is already kept |
| `production_bundles.confirmedAt`, `confirmedById`, `confirmedHow` (scanned / existing, not scanned) | Decision 6 | One-time update: bundles already made are marked "Existing bundle, not scanned". The count and list are shown first, on the local copy and then on live, on the owner's word |
| `process_transfers.acknowledgedAt`, `acknowledgedById` (staff), `acknowledgedName` (who signed), `acknowledgedHow` (scanned by staff; later the contractor's link), `acknowledgedPhoto` (optional); `process_transfer_lines.acknowledgedQty` | Decision 3 | Old challans show "Not recorded" |
| Due date: **no change.** `process_transfers.expectedBackOn` exists and starts being used for our own sends | Decision 8 | Old sends without a date are never late |
| `process_transfers.partsSent` (optional text) | Decision 11 | — |
| Repair: the existing rework mark on a transfer (`isRework`, S:6202) is shown as "Repair", if it fits in Step 6's design; else one added flag | Decision 1 | — |
| Replace: a link from the new bundle to the original (`production_bundles.replacesId`, or the existing trace links if they fit) | Decision 1 | — |
| Outside returns with Short and Excess: decided in Step 2's design, as entries in the existing ledger if possible | G5 | Old returns stay as they are |
| `wip_entries.causedAtStepId` (nullable) | "Caused at" on rejections (G15) | Old rejections show "Not recorded" |
| Trims on a challan: lines for each trim (item, issued) and their settlement (used, returned, damaged, short), posted to the existing stock ledger | Decision 9 | — |
| Sticker print, typed lookup, scanner, words, buttons, merge rules, MO balance: **no schema change** | | — |

Each migration is added on the local copies first. It runs on live only before its pull request is merged, after a backup and `migrate status` (docs/05 §5).

---

## 6. Answered on 24 Dec (second round)

1. **Sends ask "In-house" or "Outside contractor".** In-house work can name the contractor who did it. Acknowledge is only for outside contractors. (Step 2)
2. **The owner sets Fusing, Embroidery and Washing to Outside himself** (Masters → Processes → "Usually done"), before Step 2 goes live. **What that setting changes today:** only what new routings start with. A process added to a routing in Masters → Routings starts as Outside with its job-work rate filled in (`RoutingFormDialog.tsx:512-538`); a routing imported from a sheet does the same (`routingImport.service.ts:349`); a new sample's route likewise (`sampling.service.ts:773`). The Processes list shows it as "Outside". **It does not change** existing routings, stages already on orders, or any send window today: those keep their own setting.
3. **Counting in more than was sent is blocked unless the production manager accepts it with a reason** — moved into Step 0 (gap G26). Done.
4. **Bundles from an undone receipt.** Already true: undoing a receipt takes every piece of its bundles off the floor (`cancelCutting` reverses its cut, `cutting.service.ts:1180-1192`), so the server has nothing of them to send; scanning one in a send window says so (`bundleScan.ts` `whereWords`). Step 0 makes the words "Cancelled" on the bundle page and "B00x is cancelled: its cut receipt was undone, so it cannot be sent." in the windows. They are left out of Step 1's "Existing bundle, not scanned" update.
5. **Two receipts for one MO saved together.** Safe: a receipt locks its order first (`lockMo`, `cutting.service.ts` createCutting) and reads the next number only after the lock, so the second waits for the first and takes the numbers after it. Checked on the test copy: two saves at once, the second waited for the first; two receipts in turn got B010–B011 and B012–B013.
6. **A stage skipped by the production manager with a reason counts as done for the packing route rule.** Added to the note in 4.3 (point 8).
7. **Is the barcode session changing the same files?** Three files are shared, in different places: `floor.service.ts` (theirs: the pack step and cartons near lines 1559-1700; ours: send, count-in, Issued by near 240-700), `sticker/lookup.ts` (theirs: cartons and garments; ours: one word), and `schema.prisma` (both add new fields). None of the windows changed in Step 0 are on their branches. Whichever merges second rebases; no conflict is expected beyond the schema, which merges by adding.
8. **The full step list with the High gaps each fixes** is in section 7.

---

## 7. Build order (updated for the decisions)

One step at a time, each stopped for the owner to test. The windows after cutting are already shared by every stage, so they are rebuilt once in Step 2 and then tested stage by stage.

| Step | What | Covers |
|---|---|---|
| **0. Quick fixes — built 24 Dec, on the test system** | **Scanner:** the full Material Requisition scanner (phone camera, handheld scanner, typing) in every send and receive window, finding MO0001-B001 typed short with a list when several match. **Employees:** Masters → Employees, with Issued by and Received by picked from it. **Sticker:** large MO0001-B001, full MO number small, QR unchanged. **Bug:** pieces settled as "never sent" can be sent again | **High: G1, G3, G26.** Also G8, G14; decisions 4 and 5. Count-in over the sent quantity added (owner, 24 Dec) |
| **1. Sticker confirmation and the bundle page** | **Confirm:** confirm each sticker by scanning; only confirmed bundles can be sent. **Existing bundles:** the one-time update, after showing the count and list. **Bundle page, on a phone:** where the pieces are and who holds them; since when; the due date or "Out for N days"; days late; the lot and rolls; the full history; the Rejected section (Repair and Replace come in Step 6) | No High gap. G7, G10, G18, G25; decision 6 |
| **2. Shared Send / Acknowledge / Receive, on Stitching** | **Send:** In-house or Outside contractor (from the stage, changeable); optional due date filled from the process; optional Parts sent; QR on every challan. **Acknowledge:** outside contractors, scanned on a phone (count, who signed, optional photo), built so the contractor's own link can be added later; a difference flagged to the production manager. **In-house count-in:** a difference flagged the same way; more than was sent needs the manager. **Receive:** scan each bundle, then Good, Rejected, Damaged, Short; Excess only by the production manager with a reason. **Rules for the windows:** the Receive cut standard (errors beside the box, one main button with the quantity, the owner's words); the challan layout the same everywhere, keeping the GST details; dates checked on the server; the holder taken from the contractor actually named | **High: G2, G4, G5.** Also G11–G13, G19–G21, G23; decisions 2, 3, 7, 8 |
| **3. Trims with the contractor** | **Send:** buttons, thread and labels suggested from the BOM for the pieces being sent, printed on the same challan. **Track:** by challan and contractor; Issued = Used + Returned + Damaged + Short + With contractor; the existing trims stock | No High gap. G17 (trims with the contractor); decision 9 |
| **4. Fusing, Embroidery, Kaj Button, Washing, Finishing** | **Windows:** the same ones, tested on each stage. **Fusing and Embroidery:** Contractor by default, with Parts sent. **Washing:** skipped where the routing has none; merge only like bundles in wash lots | **High: G6** (wash lots merge only like bundles). Decision 11 |
| **5. Checking** | Good, Rejected and Damaged per bundle; each rejection with its reason and the stage that caused it | No High gap. G15 |
| **6. Rejected: Repair and Replace** | **Where:** on the bundle page under Rejected, never in the normal receive flow. **Repair:** the same forms, marked Repair. **Replace:** a new cut, linked to the original | No High gap. Decision 1 |
| **7. Packing** | **Owner:** the barcode session. **Our part:** the note in 4.3, and showing the carton on the bundle page once theirs is in | Decision 10 |
| **8. Split and merge** | B012-A / B012-B numbering; merge only like bundles (everywhere, not only wash lots); old and new stickers linked both ways | **High: G6** (any merge). Also G22 |
| **9. Reports** | Contractor stock by actual holder; stage stock (with Excel); late work by bundle ("Out for N days" where there is no due date); losses by contractor and by the stage that caused them; MO progress with the balance check | No High gap. G16, G24; contractor stock uses G2's fix |

Not built, as the prompt says: contractor login or payments (the in-house My Work login stays as it is), part-wise stickers, a sticker for each shirt.

---

## 8. Step 0 as built (24 Dec 2026, test system only)

Branch `feat/after-cutting-flow`, commit ecf1b0966, local only. Migration `20261224120000_transfer_issued_received_by` (two nullable links on process_transfers) applied on the local test copy `lderp_restore_production` only; not on live.

| What | Where |
|---|---|
| The store's full scanner in every send and count-in window: camera on a phone, handheld scanner, typing; the cursor stays in the box after each scan | `BundleScanBox.tsx`, `BundleQtyTable.tsx` |
| Typed short (MO0001-B001, or B001 within the order) finds the bundle; several matches are listed to pick | `bundleScan.ts` `bundlesEndingWith`; `GET /production/bundles/scan` |
| Masters → Employees (code EMP-001 made up, name, department, designation, phone, active) | `master.routes.ts` `/employees`; `masters/employees/page.tsx`; menu and role access |
| Issued by (send, send back) and Received by (count in) picked from Employees, new ones added from the window; the logged-in user kept apart | `EmployeeField.tsx`; `floor.service.ts` dispatch, sendBack, receive |
| Counting in more than was sent: refused, unless a production manager accepts it with a reason (kept on the entry) | `floor.service.ts` receive; `CountInDialog.tsx` |
| Pieces settled as "never sent" can be sent again | `floor.service.ts` destinationsOf |
| Sticker: MO0001-B001 large, the full code small; "Made from MO0001-B012" | `print/bundles/page.tsx` |
| A bundle of an undone receipt reads "Cancelled" | `lookup.ts`, `bundleScan.ts` |

Checks, all on the test copy: Step 0 server check 16/16 (the re-send and over-count checks failed on the old code first), receipts in batches 29/29, receive rules 21/21, roll figures 28/28 and 28/28, floor capture 9/9, floor reasons 27/27, Step 0 browser check 12/12 (nothing saved). The project's sticker-tracking check has 4 failures from its own old code formats (PK-000123, G-123) on this copy's newer readable codes; they are not from Step 0.

---

## 9. Bundle picker as built (24 Dec 2026, test system only)

Built after Step 0 and before Step 1, from the owner's "Bundle picker (scan or tap)" prompt. Branch `feat/after-cutting-flow`, commit 850533ec5, local only. Migration `20261224150000_wip_event_added_how` (one nullable column on wip_events) applied on `lderp_restore_production` only; not on live.

| What | Where |
|---|---|
| One picker in every window that adds bundles: Send on, Send back, Count in, Back from the unit, Work, Decide, Start / Close wash lot. Scan, camera, tap and typing all add the same way | `BundlePicker.tsx`; `BundleQtyTable.tsx` hands over to it when the window scans |
| Compact rows per size ("B001 · 15", "B001 · 14 of 15" when changed); tap the size for all of it; grouped by MO when there are several; typing filters live, Enter adds the one match; "+N more" past 40 | `BundlePicker.tsx` |
| Scan box on one line, camera icon only where there is a camera, "This device has a scanner" remembered on the device | `BundlePicker.tsx` |
| Handheld scan without clicking the box; nothing lands in Note or quantity boxes, also when a scan pauses up to 100 ms or its first key is late; fast typing by a person stays typing | `BundlePicker.tsx` (keys within 35 ms start a scan; the whole run must average 50 ms or less) |
| Refusals: "Already added.", "This bundle is from MO0002, not this order.", "Already sent to Fusing on 24 Dec.", "Cancelled bundle.", "Not a bundle sticker."; two sounds; the bundle highlighted and scrolled to | `BundlePicker.tsx`; `bundleScan.ts` returns `cancelled` |
| "Not available (n)", folded, with reasons; Count in and Receive list only pending bundles; Count in starts empty (Pick all instead of "As sent") | `SendOnDialog.tsx`, `CountInDialog.tsx` |
| Sticker preview from the Sticker button, a long press or a right click: the printed sticker itself; Print again keeps the number and counts as a reprint | `BundleStickerFace.tsx` (moved out of the print page, unchanged), `BundleStickerPreview.tsx` |
| Footer: "x of y bundles · a of b pcs", Pick all, Clear; the window's Send button once, in the footer | `BundlePicker.tsx`; `primaryInHeader={false}` on each window |
| How each bundle was added (Scanned / Picked by hand / Typed) saved by bundle on the event and shown in its history | `wip_events.addedHow`; `floorCapture.ts`, `wip.service.ts` postEvent, `stories.ts` |
| The short number helper for every screen and the barcode session: `shortBundleNo` (LDCM-2627-MO0001-B001 → MO0001-B001), `bundleTail` (→ B001), `bundleMoShort` (→ MO0001) | `packages/shared/src/bundleNumber.ts`, from `@ld-erp/shared` |

Not changed, for the barcode session: `packForReceipt`, `balancesOf`, the PACKED / PACKED_B buckets, the PACK trace links; nothing in `floor.service.ts`, `finishedGoods.routes.ts` or `production.routes.ts`; one field in `schema.prisma`; no `prisma format`.

Checks, all on the test copy: picker browser check 33/33, three runs (nothing saved); picker server check 11/11 (rolled back); sticker-tracking check updated to today's codes (ITEMCODE-FY-SERIAL packages, old PK- stickers still scanning, LDCM-… pieces) 106/106; Step 0 16/16; batches 29/29; receive rules 21/21; lay figures 28/28, lay groups 28/28; floor capture 9/9, reasons 27/27, reports 16/16; sticker resolve 45/45. Opening floor 27/28: its own test brand prefix makes an MO number one character too long (ZBZSH-2627-MO0006), not from this work. Production floor and move-opening-WIP checks need the demo database and do not run on this copy.

---

## 10. Bundle picker quantities, sticker links, brand prefixes (24 Dec 2026, test system only)

From the owner's "Bundle picker quantities" prompt and seven follow-up points. Commits 2f45d2158, 81887c4ca, e15ffa8fb on `feat/after-cutting-flow`; the branch is pushed as a backup, not merged. No new migration.

| What | Where |
|---|---|
| One row per bundle, grouped by size: Size · Bundle (how it came) · Available or Pending pcs · the window's pieces columns · QR. Picking and pieces in step (typing pieces picks; an empty or 0 box, once left, takes it off; Pick all and size taps keep typed pieces; a repeat scan changes nothing). Over-available is kept as typed, marked red, "Only 15 pcs available for B002", Send blocked | `BundlePicker.tsx` (component name `BundlePicker`, also `pickerProblem` for a window's save check) |
| Options for Pack cartons: `allowPart` (whole bundles only when false), `grade` (one grade's pieces, named in headings and messages), `check` and `onUnknown` (the window's own refusals), `unavailable` (reasons), `besideScan` (a control beside the scan box, the grade switch). It only picks; each window saves its own data | `BundlePicker.tsx`, passed through `BundleQtyTable` `scan` |
| Scanner timing: keys timed by when they were pressed; a scan may pause up to 150 ms; up to 6 slow first keys are taken back out of the field; the whole run must average 50 ms or less, else it is typing and goes back to its field | `BundlePicker.tsx` |
| Send window: the route in one heading ("Cutting → Fusing · next on the route"), the two explanations removed, the fields in one row with the note across, the order number as the only subtitle | `SendOnDialog.tsx` |
| Part of a bundle sent: the rest stays at the stage under the same number; "N bundles have pieces left here. Print a copy sticker for them?" (same number and QR); the bundle page lists every place ("10 pcs on the way to Fusing · 5 pcs done at Cutting") | `SendOnDialog.tsx`, `lookup.ts` |
| Sticker links follow the system: `STICKER_LINK_ADDRESS` when set; else the bare code on a copy whose database is on this computer; else (live) Settings, unchanged | `resolve.ts` `ownStickerAddress` / `stickerAddressHere`, every route that serves a QR |
| Brand document prefix at most 4 letters, with a clear message; a new own brand whose code cannot stand in is asked for one. Live brands: LDCM and LDVH (both fit) | `brandNumber.ts` `DOC_PREFIX_PATTERN` / `DOC_PREFIX_RULE`, `master.schemas.ts`, `master.routes.ts` |

Checks: picker quantities browser check 40/40 (twice), picker scanning browser check 17/17 (five runs), picker server check 21/21 (rolled back); sticker tracking 106/106, opening floor 156/156, Step 0 16/16, batches 29/29, receive rules 21/21, lay 28/28 and 28/28, floor capture 9/9, reasons 27/27, reports 16/16, sticker resolve 45/45. Production floor 120/120 and move-opening-WIP 37/37 on `lderp_demo_ac`, a throwaway copy of the local `lderp_demo` brought up to this branch's migrations (the demo loader empties a database, so it was not run on the test copy, and `lderp_demo` itself was left as it was).

---

## 11. Steps 1 and 2 as built (24 Dec 2026, test system only)

The owner: "complete step 1 then continue with step 2 … do all steps now onwards fast, accuracy should not get compromised". Commits 2e7da18ae (Step 1), 5882ed46b, a4ee7d868, 9428e811b, 597540b5a, aca0652de (Step 2) on `feat/after-cutting-flow`, local. Migrations `20261224170000_bundle_sticker_confirmed` and `20261224180000_transfer_parts_and_acknowledge` (adds only) applied on `lderp_restore_production` and the throwaway `lderp_demo_ac`; not on live.

### Step 1 — sticker confirmation and the bundle page (G7, G10, G18, G25; decision 6)

| What | Where |
|---|---|
| Confirm stickers on the cutting sheet ("Confirm stickers (n to scan)"): scans only (handheld or camera), typing refused, rows cannot be ticked; each scan saved at once; refusals: not a bundle sticker, another order, cancelled bundle, already confirmed | `ConfirmStickersDialog.tsx`; `POST /production/bundles/confirm`; `sticker/confirm.service.ts` |
| Only a confirmed bundle is sent on; a scan in the Send window confirms it in the same save; tap or typed pieces on an unconfirmed bundle ask for a scan | `floor.service.ts` dispatch → `confirmOnSend`; `SendOnDialog.tsx` `check` |
| One-time "Existing bundle, not scanned" update with a dry run that lists the bundles first; opening-stock bundles count as existing. Test copy: 9 bundles of MO0001 marked. Live: no bundles yet | `tools/confirm-existing-bundles.ts`; `openingFloor.service.ts` |
| Bundle page: each place (who has it — the contractor actually named, else "planned, not confirmed" — card, since, "Out for N days", due date, days late), fabric lot and rolls, sticker, rejected pieces, "Re-bundled into …" | `sticker/bundlePage.service.ts`, `BundleFacts.tsx` |
| The handheld scanner and camera shared by the picker and Confirm stickers | `scanInput.ts` |

### Step 2 — Send, Acknowledge, Receive (G2, G4, G5 High; G11, G13, G23; decisions 2, 3, 7, 8)

| What | Where |
|---|---|
| Send: "Done by: In-house / Outside contractor" (from the stage); due date on every send from the process's normal days (optional; none means never late, "Out for N days"); "Parts sent"; dates checked on the server | `SendOnDialog.tsx`; `floor.service.ts` `sendDatesOk`; `process_transfers.partsSent` |
| A QR on every card and challan ("Scan this card"); due date and parts sent printed | `ProcessTransferDocument.tsx` |
| Acknowledge handover (outside units): scan the challan on a phone → the unit's count per bundle, who signed, optional photo; what was sent never changes; recorded as STAFF_SCAN so a contractor's link can be added later | `/s/<card>` → `TransferFacts.tsx`, `AcknowledgeDialog.tsx`; `sticker/acknowledge.service.ts` |
| Differences flagged to the production manager (bell notification): handover count, count-in closed short or over, return short or over | `sticker/flagPm.service.ts` |
| Back from the unit: Good, Rejected, Damaged, Short; more back than they held only by a production manager with a reason (taken off the sender, as at count-in) | `floor.service.ts` vendorReturn; `VendorReturnDialog.tsx` |
| Who holds pieces: the contractor actually named (Live WIP and the bundle page) | `bundlePage.service.ts` `namedHolder`; `live-wip-map.ts` |
| A contractor named on a floor entry must be in use | `wip.service.ts` postEvent |

Not changed: `packForReceipt`, `balancesOf`, the PACKED / PACKED_B buckets, the PACK trace links. Left for later in Step 2's list: errors beside every box in every window (G19 — done in the Send, Acknowledge and return windows), the same words and main button everywhere (G20, G21), and in-house "is the contractor named" for contractor logins (My Work keeps the planned contractor).

Checks (test copy unless said): Step 1 server 22/22 and browser 20/20; Step 2 server 15/15 and browser 7/7; production floor 123/123 and move-opening-WIP 37/37 on `lderp_demo_ac`; picker 40/40 and scanning 17/17; contractor box 6/6; sticker tracking 106/106; opening floor 156/156; floor capture 9/9, reasons 27/27, reports 16/16; sticker resolve 45/45; batches 29/29; receive rules 21/21.

## 12. Steps 3 and 4 as built (24 Dec 2026, test system only)

Commits e4e327810 (Step 3), 837c67e4d and 355d4fd99 (Step 4) on `feat/after-cutting-flow`, local. Migration `20261224190000_transfer_trims` (adds one table) applied on `lderp_restore_production` and `lderp_demo_ac`; not on live.

### Step 3 — trims with the contractor (G17; decision 9)

| What | Where |
|---|---|
| The Send window suggests the trims the receiving department needs for the pieces sent, from the BOM (size by size, rounded up), and gives no more than the store issued to that department on the order's requisition, less what other cards already took | `sticker/challanTrims.service.ts` `trimsFor`, `attachTrims`; `SendOnDialog.tsx` "Trims going with it" |
| No second stock record: issued trims are already out of stock; a card holds what went with it | `process_transfer_trims` |
| The card prints its trims ("Trims with this card") | `ProcessTransferDocument.tsx` |
| The card's page lists the trims with the contractor; "Settle trims": used, returned, damaged, short — never more than they still have; returned trims go back into the store on the requisition's floor return, at the rate they went out at | `TransferFacts.tsx`, `TrimsSettleDialog.tsx`; `sticker/trimSettle.service.ts` |
| A card whose trims are partly settled cannot be cancelled | `floor.service.ts` cancelTransfer (TRIMS_SETTLED) |

Our own floor only. Trims to an outside unit go on a store job-work challan (Job Work Out), so GST counts them as the unit's inputs; the Send window says so.

### Step 4 — the later stages (G6 High; decision 11; and the window rules G19, G20, G21 left from Step 2)

| What | Where |
|---|---|
| A wash lot the washer mixed is counted out by colour, size **and fabric lot**: bundles of different fabric lots are never merged, and each new bundle keeps its lot. One row for a size of two lots is refused, naming them | `sticker/washLot.service.ts` regroup; `CloseWashLotDialog.tsx` |
| Fusing and Embroidery: Contractor by default comes from the order's stage, set from Masters → Processes "Usually done" when the routing is made (test copy: all processes are still In-house — the owner's setting); Parts sent on every send since Step 2 | — |
| Save stays on in every window after cutting: a click with something missing turns the words red and goes to the first box marked wrong | `saveAttempt.tsx` |
| One main button with the quantity: "Send · 120 pcs", "Receive · 120 pcs", "Record · 15 pcs", "Count out · 120 pcs" | the floor windows |
| The owner's words on the floor: Receive (was Count in), Good and Rejected at a check (were Passed and Failed), Pending (was Balance), "Send from Cutting" | the floor windows, sheets, board, My Work, the floor's messages, the bundle history |

Not changed: Job Work Out and Sampling keep "Due back" and "Count in" (other modules); the store's package hand-over keeps "Counted in".

Checks (test copy unless said): Step 3 server 15/15, browser 11/11; Step 4 server 16/16 — MO0001's 120 pcs through Stitching, Kaj Button, Washing (a wash lot with two fabric lots of one size, mixed), Finishing and Final QC, rolled back — and browser 4/4 and 8/8; picker 41/41, scanning 17/17, Steps 1–2 browser 20/20 and 7/7, contractor box 6/6; on `lderp_demo_ac`: production floor 123/123, opening floor 156/156, floor capture 9/9, reasons 27/27, wash lots 49/49, paper cards 82/82, size change 47/47, process fields 56/56. Four of those older checks were brought up to Step 1 (they now scan stickers before sending) and Step 2 (an overdue lot is sent two days ago, as a due date is never before the sent date).

## 13. Steps 5, 6, 8 and 9 as built (24 Dec 2026, test system only)

Commits 33d5ac73c (Step 5), 11ce412b9 (Step 6), 9a606d342 (Step 8), db39a977b (Step 9) on `feat/after-cutting-flow`, local. Migrations `20261224200000_wip_entry_caused_at` and `20261224210000_replacement_cuts` (adds only) applied on `lderp_restore_production` and `lderp_demo_ac`; not on live. Step 7 (packing) is the barcode session's.

### Step 5 — checking (G15)

| What | Where |
|---|---|
| Record the check: rejected pieces get a "Caused at" box, only when a bundle has rejections, offering the earlier stages that do the work; no default, Save says which bundle still needs it | `WorkDialog.tsx` |
| The server takes only an earlier, not skipped, working stage; kept on the rejection's entry and on its undo | `sticker/causedAt.ts`; `wip_entries.causedAtStepId` |
| The bundle page: "2 pcs at Final QC · caused at Stitching" | `bundlePage.service.ts`, `BundleFacts.tsx` |

### Step 6 — Rejected: Repair and Replace (decision 1)

| What | Where |
|---|---|
| The bundle page lists rejected pieces with **Repair** and **Replace**; neither is in the normal receive flow | `BundleFacts.tsx` |
| Repair opens the check's Decide, set to "Repair (put right)" by the stage that caused it, the bundle's pieces filled in; pieces under repair are pending ("under repair at Final QC"); put right, they go back to the check | the floor's link `?card&step&repair=<bundle>&by=<stage>`; `DecideDialog.tsx` |
| Replace opens the cutting issue as "Cut again: replace rejected pieces" for the bundle's size and pieces. A production manager's (it is a cut over the order); never more than the bundle's rejected pieces not already being cut again; its pieces cannot be changed later | `CutterIssueDialog.tsx`; `sticker/replaceCut.service.ts` |
| Receive cut makes new bundles with their own numbers, linked to the original both ways (and a REPLACE trace link); the original's pieces stay rejected | `cutting.service.ts` createCutting; `production_bundles.replacesId`, `cutting_orders.replacesBundleId/replacesQty` |

The fabric for a replacement comes from the store as usual (a requisition issue) before the cut.

### Step 8 — split and merge (G22; G6 for any merge)

| What | Where |
|---|---|
| A split's new bundle is numbered from its parent: B012-A, B012-B; a split of B012-A is B012-C; a letter is never given twice, even after an undo. Its own number on the order is the next one, out of sight | `washLot.service.ts` splitBundle; `splitLetter` in `packages/shared/src/bundleNumber.ts` |
| The short-number helpers read MO0001-B012-A; every older code reads as before (checked) | `shortBundleNo`, `bundleTail`, `bundleMoShort` |
| The parent's sticker says "Split into B012-A, B012-B"; the new one's "Made from MO0001-B012"; the pages link both ways; typing MO0001-B012-A finds it | `BundleStickerFace.tsx`; `bundlePage.service.ts`; `bundleScan.ts` |
| Merging: only a wash lot's re-bundling merges bundles, and since Step 4 only like bundles | — |

### Step 9 — reports (G16, G24; G12 and decision 8)

| What | Where |
|---|---|
| Turnaround: each lot against the due date on its own card or challan (or at a unit its order's); with none, never late, its days shown | `floor-shared.ts` stageTimes; `floor-performance.ts` |
| Floor Differences: "Caused at" and "Caused by", with panels ranking pieces lost by each | `floor-differences.ts` |
| Production Progress: the order's balance — cut and opening pieces against where they are now; a difference in red, nothing refused | `sticker/moBalance.service.ts`; `MoProductionPanel.tsx` |
| Process Stock to Excel: each order line, then its sizes | `inventory/process-stock/page.tsx` |
| Contractor stock by the actual holder: Live WIP Map, since Step 2 | `live-wip-map.ts` |

Checks (test copy unless said): Step 5 server 14/14, browser 5/5; Step 6 server 19/19, browser 8/8; Step 8 server 18/18, browser 3/3; Step 9 server 9/9, browser 5/5; Steps 1–4 again 22, 15, 15, 16; receive rules 21/21, batches 29/29; on `lderp_demo_ac`: production floor 123/123, opening floor 156/156, floor reports 16/16, wash lots 51/51, production flow 31/31, sticker tracking 106/106, paper cards 82/82, size change 47/47, process fields 56/56, floor capture 9/9, reasons 27/27, lay figures 28/28, lay groups 28/28, move-opening-WIP 37/37. Older checks brought up to the new rules: production flow (scans stickers, a loss reason, finds its card by order), wash lots (Turnaround by each lot's own due date), floor reports (the same), and the test-data setups. `check-manufacturing-reconciliation` stops at the store's issue-by-sticker rule (from the sticker-tracking release, not this work).

## 14. The owner's follow-ups (24–26 Dec 2026, test system only)

Commits 252aa138f and 1758a5ed0 on `feat/after-cutting-flow`, local. Migration `20261224220000_transfer_trims_outside` (adds only) applied on `lderp_restore_production` and `lderp_demo_ac`; not on live.

| The owner said | What was done |
|---|---|
| Replace: "keep Operations and admins, Super Admin, Store Manager also" | Replace is for the Production Manager, Operations, Store Manager, Admin and Super Admin, and anyone with production approval. One list (`packages/shared/src/floorRights.ts`) for the server, the bundle page and the cutting issue; a refusal names who may |
| Repair on the stage sheet — "as per standard practice" | Kept on the check's own Decide as well as the bundle page: the rework decision is made at the check, where the checker works; the bundle page opens the same window. Nothing removed |
| Turnaround on live — "as per standard practice" | No back-filling of old due dates (history is not rewritten). Live has no floor sends yet (read-only check, 26 Dec: 0 bundles, 0 sends), so nothing on live reads "No due date" |
| Trims to outside units — "as per standard practice" | GST rule 45: on the same job-work challan as the bundles, each at the rate it left the store at, with HSN and value; counted in the challan's value and its e-way bill check; ITC-04 Table 4 (sent) and Table 5A (returned unused, and damaged or short as losses, on the day settled, against the unit's challan number). A customer's job-work order stays out of ITC-04 |
| "Has the barcode session completed Step 7?" | Yes: Pack cartons is on main in PR #231 (live, switched off there until `PACK_CARTONS=on`). It packs named bundles with the floor's picker, scans stickers, reads "ready to pack" from the floor's entries and packs through `packForReceipt`, as §4.3 asked. #231 also carried this branch's Step 0, bundle picker and picker-quantity commits, and their migrations `20261224120000` and `20261224150000`, which are on live. Left for us: the bundle page's "Packed in CT-…" line, once main is merged into this branch |

Checks: trims to an outside unit, server 10/10 and browser 8/8; Steps 1–9 again 22, 15, 15, 16, 14, 21, 18, 9; on `lderp_demo_ac`: production floor, production flow 31/31, wash lots 51/51, opening floor 156/156, floor reports 16/16, paper cards 82/82. Not run: `check-job-work-out` and `check-inventory-reports`, which need a running API on the shared `lderp_demo` (not migrated to this branch); the ITC-04 change only adds rows.

## 15. Main merged in, and the bundle page's packing line (26 Dec 2026, test system only)

Main (#229–#234) merged into `feat/after-cutting-flow` as 3ea815d9b, local. Where both sides changed a file, both are kept; every line main added since this branch's backup is in the result. The one real overlap, the sticker address in the floor routes, now uses main's shared helper.

What main changed that this branch's screens now follow: in the bundle picker, a tap, typed pieces, a size or Pick all only show the bundle's sticker; the bundle goes in when it is scanned (the barcode session's change, 24 Dec). The floor's browser checks were updated to scan, and still check every quantity rule (pieces changed after a scan, over a bundle, the copy-sticker question).

Step 7, our part: a bundle's page now lists what was packed under "Where its pieces are" — "10 pcs packed in CT-000123", "3 pcs packed as B-grade in CT-…", or "packed into stock" with its receipt when there was no carton — and the carton opens its own page. With nothing left on the floor, its status reads "Packed in CT-…" instead of "Finished on the floor". It reads the packing's own entries, as Pack cartons names a bundle's cartons; an undone carton is not named. Nothing in the packing itself was changed.

Checks: `tools/check-bundle-packed.ts` 13/13 (on a throwaway copy of the barcode session's test database, rolled back) and its browser check 7/7; after the merge, the type checks; Steps 1–9 on the test copy; the floor checks on `lderp_demo_ac`; the barcode session's Pack cartons, packing list, garment code and buyer barcode checks on the throwaway copy; and the floor windows in the browser.

Migrations still to run on live, in order, before this branch merges: `20261224170000`, `20261224180000`, `20261224190000`, `20261224200000`, `20261224210000`, `20261224220000` — all add only, and all applied cleanly on a copy matching live (249 migrations).
