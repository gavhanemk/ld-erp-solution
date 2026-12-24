# Barcodes, unit labels, cartons and the packing list — design

Status: approved in principle by the owner on 23 Dec 2026 ("yes" to the recommendation below), with two answers after the builder check (§15). This document is the written design for the owner's final check before the build.

## 1. Intent and why

LD Cotton Mills makes garments for three in-house brands, LD Cotton Mills (the parent), VHAGAR and a third brand, and also for outside customers.
- Stock it keeps for its own brands is labelled and tracked piece by piece.
- Customer orders often carry the customer's own stickers, but the mill still tracks them internally.
- Finished goods move in cartons. Scanning a carton must show what is in it, what has left and what is still inside.
- A packing list goes with every dispatch.

The owner asked for the approach to follow standard industry practice, using only the company's own codes (no GS1). The practice being followed:
- one code per product (style, colour and size), the same on every piece;
- a serial added for a single physical piece, only where pieces are tracked one by one;
- one unique code per carton, with its contents carried in the packing list;
- a code that never changes or gets reused once printed;
- the details printed beside the barcode, and everything else looked up on scan.

## 2. Goals

1. **Product code:** one per style, colour and size, readable at a glance, and unique.
2. **Piece code:** one per physical piece of an own-brand product, whether it is kept in stock or sold to a shop. The brand comes from the style's In House Brand, and the serial runs once across every piece the mill makes.
3. **Customer goods** (made under a customer's brand, or job work on the customer's material):
   - they carry the customer's sticker, whether we print it in their format or they send it ready-printed;
   - the customer's barcode scans in our ERP, because each one is saved against our product;
   - none of our piece tags go on their goods.
4. **Carton code and label:** for own and customer goods. Scanning a carton shows:
   - total pieces;
   - pieces by style, colour and size;
   - pieces taken out;
   - pieces still inside.
5. **Packing flow:** packing happens at the Packing step, right after Final QC. Packing a carton books its pieces into finished goods, makes their tags and prints the labels, in one flow.
6. **Packing list:**
   - it builds up per order as cartons are packed;
   - at dispatch it is finalised for the cartons on that challan, with its own number;
   - it is printed alone or with the challan and invoice.

## 3. Non-goals

- GS1 numbers of any kind (GTIN/EAN, SSCC). The GS1 prefix setting and the 13-digit numbers leave the screens (§9).
- RFID, label-printer languages (ZPL), EDI or advance shipping notices. Printing stays in the browser, as today.
- Pallets, carton dimensions worked out from item sizes, or weights worked out from item weights. Weights are typed when wanted.
- Changing how the floor runs before the Packing step, or how Final QC passes pieces.
- Sales returns of tagged pieces, beyond what scanning already shows.

## 4. Anti-goals: what would make this a failure even if it works

- The same quantities typed again on several screens: on finished goods in, then tags, then cartons.
- A printed code that later stops telling the truth, for example a brand prefix that no longer matches.
- Any write to live data outside an agreed migration. Live holds real entries, and the owner's strict rule of 23 Dec applies.
- New steps or screens where an existing one can carry the job ("keep fixes simple"; "reuse, never duplicate").

## 5. Constraints and house rules

- **Stock:** the stock ledger stays the stock. Cartons and tags only say where pieces are, and never move stock by themselves.
- **Sealed pieces:** pieces sealed in a carton leave only through that carton's challan. The `PACKED_IN_CARTONS` guard today covers only owned stock; it must cover customer-owned stock too.
- **Screens and forms:**
  - every window sits in a FormFrame;
  - date, person and note go at the top of a process window;
  - Save stays enabled and shows what is missing;
  - a preview comes before a save;
  - the screens are keyboard-first and mobile-friendly, because the packing table may use a phone or a handheld scanner;
  - wording is plain English, with no `dark:` styling variants.
- **Migrations:** only additive. They run on live only with the owner's go-ahead: backup, then `migrate status`, then `migrate deploy`. They go on before the merge.
- **Data:** no live garments are tagged yet (true of the live copy as at 21 Dec 2026), so changing the piece-code format now needs no data conversion.

## 6. Approaches considered

| Approach | What it means | Trade-off |
|---|---|---|
| **A. Pack at the Packing step (chosen)** | After Final QC, one "Pack cartons" flow books pieces into finished goods carton by carton, makes the own-brand tags and the buyer stickers, and prints the tags and carton labels. The packing list builds up per order and is finalised at dispatch. | Matches standard practice and the owner's own understanding. Quantities are entered once. It changes the moment finished goods come in: from a typed receipt to carton by carton. |
| B. Keep packing in the finished-goods store (today) | Receive into finished goods as now, tag on Garment Tags, then pack cartons in the store. Add partial cartons and piece links. | Smaller change. But pieces are handled three times, cartons exist only after the fact, and the packing list can't start at packing. |
| C. Tag at Final QC, scanning each piece to pass it | A tag per piece at the QC table. | The most traceable, but the heaviest floor work. Scan-at-QC was not chosen in October either. |

A was chosen (owner, 23 Dec 2026). Approach B's store packing stays available for mixed cartons and for stock already in finished goods (§8.4).

## 7. Codes

### 7.1 Product code (SKU)
- **Format:** `<garment>-<style no>-<colour>-<size>`, for example `SH-2701-BL-M`.
- It is the style code without its leading company or brand part, plus the colour's code and the size's code.
- The garment letters stay, because style numbers restart for each garment type (SH-2701 and TR-2701 both exist).
- **Older style codes:**
  - LDCM-SHT-2601 gives SHT-2601-… once its leading LDCM is taken off.
  - TE-TS-2601 has an outside brand's code (TE) in front, which is taken off the same way, giving TS-2601-….
  - Rule: take off the first part when it is the company's style prefix (LDCM) or a brand's code, at the time the style part is made. Otherwise keep the code whole.
- **Where it lives:** the style part (garment + style number, SH-2701) is worked out once, when the style is made, and kept on the style as `Style.productCode`, unique. Existing styles get it in the migration. It never changes afterwards, so codes printed for life stay true. Item (style + colour) × size stays the product in the ERP; colour and size codes are added when a code is shown or a piece is tagged.
- **No two styles share a style part.** Style codes made before 12 Dec 2026 were numbered separately per brand (LD-SH-2601 and VH-SH-2601 can both exist), and today's LDCM numbering starts its own count (LDCM-SH-2601). Where taking off the front part would give a style part that another style already has, that style keeps its front part: VH-SH-2601. (The live copy of 21 Dec 2026 has two styles, so this is rare in practice.)
- **Where it shows:** printed on every tag, carton line and packing list, and shown on scan.
- **Colour code:** the colour's code in Masters → Parameters → Colour. Fall back to the item code's suffix (SHI-001/BL), then to the first letters of the colour's name.
- **Size code:** the size run's code (M, 2XL).

### 7.2 Piece code (own-brand products)
- **Format:** `<brand>-<product code>-<serial>`, for example `VHA-SH-2701-BL-M-000123`.
- **Brand:** the code of the style's In House Brand (§7.4), for example LDCM or VHA. It never follows stock moves between brands: a VHAGAR style's piece stays VHA, even when its stock is held as central or reallocated.
- **Serial:**
  - one running number for every piece of every style, from the existing counter `garment_code_seq`;
  - six digits, growing past 999,999;
  - never reused (a withdrawn tag keeps its number), and gaps after a failed save are allowed.
- **Which pieces get it** (owner, 23 Dec 2026): every piece of an own-brand product, kept in stock or sold to a shop. The order decides:
  - an order with no outside brand and not job work: our tags;
  - an order made under a customer's brand (the order's outside brand, such as RAYMOND): the customer's stickers, never our tags;
  - job work on the customer's material: never our tags;
  - an own-brand order for a customer that also wants its own sticker (the customer has a label profile, or the order line has label details): both.
- **The "Tag garments" switch** follows this rule: on by default for an own-brand order, and it can't be turned on for a customer-brand or job-work order, so our tags never go on customer goods.
- **No month in the code.** The month made prints on the tag as MFD.
- **Fixed for life:** once printed, the code never changes. A reprint prints the same code.
- **Shape check** (for scanning and search): a brand code (1–8 letters or digits, as the Brands master allows), then the product code, then six or more digits at the end.
  - It must not catch carton, package, bundle, lot or document numbers. The scanner test `tools/check-sticker-resolve.ts` gets cases for each.
- **Replaces** today's `LDCM-<style code>-<colour>-<size>-<YYMM>-<serial>`. That format is not in use on live, so no conversion is needed.

### 7.3 Carton code
- **Format:** `CT-` plus a running number, for example `CT-000045`.
- It comes from the existing counter `fg_carton_code_seq`, padded to six digits for new cartons; existing CT-0001-style codes still scan.
- It is never reused, and a carton keeps its code for life. Opened or emptied, it stays on file.

### 7.4 In House Brand on the style
- **New field** on the style form: **In House Brand**. It offers only in-house brands (type not CUSTOM). It is required for a production style, and defaults to the default in-house brand (LD Cotton Mills).
- It sits beside the style's existing Brand, which may be an outside brand such as RAYMOND.
- It shows only when that Brand is an outside brand. A style under one of our own brands takes that brand as its In House Brand, so the two can never disagree.
- **Migration** (additive): a nullable `Style.inHouseBrandId`, with a foreign key to brands.
  - Existing styles are backfilled: the style's own brand where that is in-house, else the default in-house brand.
  - The backfill writes the new column on live style rows, so the go-ahead question must say so.
- **Brand codes on live** (the live copy as at 21 Dec 2026): LD Cotton Mills is already LDCM, so its pieces read `LDCM-SH-2701-…`; VHAGAR is VH.
- **Owner's own steps, on live, after release:**
  - change VHAGAR's brand code from VH to VHA;
  - add the third in-house brand with its code.

### 7.5 Customer (buyer) barcodes
- Buyer stickers stay as built: the customer's label profile, the order line's article, colour, product and MRP, and a barcode pattern.
- **A buyer barcode stands for a product, not an order.** A customer's barcode names their article, colour and size, so repeat orders print the same barcode for the same product.
  - New table: `buyer_barcodes`, with customerId, barcode, itemId, sizeId, how it came (PRINTED or SENT), the first order line it came with, and who and when. It is unique per customer and barcode.
  - A print or a registration that would give one barcode to two different products of ours is refused, naming both. For a printed one, that means the customer's pattern needs {size} or {colour}.
- **Printed by us:** every buyer barcode we print is saved this way.
- **Sent by the customer, ready-printed** (owner, 23 Dec 2026: both ways happen): at packing, the packer scans one sticker of each colour and size once, and links it to our item and size ("Link customer stickers" in Pack cartons, §8.2). From then on those stickers scan everywhere.
- **Scanning:** the scanner looks up a buyer barcode it does not otherwise recognise and shows our product, item, size and order. Counting pieces into a carton or onto a challan can then be done by scanning the customer's own stickers.
- Customer-owned (job-work) goods are treated the same way.

## 8. The packing flow

### 8.1 Where it starts
- The floor's Packing step sheet (and the board view) today offers "Into finished goods", a link to the receipt page. That becomes **Pack cartons**.
- An order without a route keeps the finished-goods receipt page as it is, and gains the same carton packing there.

### 8.2 Pack cartons (one window)
- **Top:** date, packed by, note.
- **Left:** what this order has passed Final QC and not yet packed, by colour and size, with grade A and grade B shown apart.
- **Right:** the carton being filled. The packer types or steps the quantities per colour and size, or scans bundles.
  - Brand or customer and the order come from the MO.
  - Optional fields: gross and net weight (kg), and a carton type label, worked out from the contents and shown, not chosen. One product is solid; one colour in several sizes is ratio; several colours or styles is mixed.
- **Preview, then "Close carton".** Closing does three things:
  1. **Books into finished goods:** the carton's pieces go into the store, through today's receipt and floor-pack logic. Its lines are linked to the carton.
  2. **Makes labels**, per the rule in §7.2:
     - own-brand order: one tag per piece, with codes per §7.2;
     - customer-brand or job-work order: the customer's stickers. Printed ones are made per the customer's profile and saved per §7.5. Ready-printed ones are used as they are, and a colour and size not linked yet asks for one sticker to be scanned first;
     - an own-brand order for a customer that also wants its own sticker: both.
  3. **Seals the carton** with its contents. Tags made for it are linked to it (`garment.cartonId`).
- **Printing:** the window then prints the carton's tags or stickers and its carton label together. "Next carton" starts the next one.
- **Grade B** is packed in its own carton, flagged B on the label. A carton never mixes grades. Own-brand grade B pieces get our tags, marked B. Customer goods of grade B get no customer stickers, as today, because grade B is billed separately.
- **Correcting a mistake:** "Undo carton" is available while nothing in the carton has moved on. It removes the receipt lines, withdraws its tags (VOID; their serials are not reused) and clears its buyer-barcode rows if nothing else uses them.
- **Leaving it to the store:** packing nothing at the Packing step is still possible, and the pieces wait as packed-but-not-cartoned. That keeps today's path working.

### 8.3 Checking a carton (optional)
"Check carton" scans the tags or buyer stickers of a closed carton and compares them with its contents: pieces missing, extra, or from another carton. It changes nothing; it only reports.

### 8.4 Cartons in the finished-goods store (kept)
- The Cartons tab's "Pack a carton" stays, for mixed cartons put together for a dispatch and for stock already in finished goods (opening stock, returns).
- It packs from free stock (not sealed in another carton).
- Tagged pieces packed this way are scanned in, so they are linked.
- Customer-owned stock may be packed too (today only owned stock).

### 8.5 Taking pieces out of a carton
- **Opening:** a carton can be **opened for picking**. Its status becomes Open.
- **Taking out:** pieces come out by scanning their tags (own brand), by scanning buyer stickers, or by typing quantities per size.
- **Remaining:** the carton keeps its packed contents. What's taken out is recorded against it (who, when, where to: a challan, another carton, the store loose). Remaining = packed − taken out.
- **When the remaining is zero** the carton becomes Empty.
- **Sealed cartons:** pieces can't be taken out without opening the carton first.
- **Moving within the store:** a carton can be moved whole between stores without opening it (a gap today). The pieces' store moves with it.

### 8.6 What scanning a carton shows
- the carton code, status, brand or customer, order and PO, and store;
- a style × colour × size table of packed, taken out and inside;
- the totals of each;
- the packing list and challan it is on, if any;
- its packed date and the person who packed it;
- its weights.

## 9. Dispatch and the packing list

- **One challan, cartons and pieces together.** A challan takes scanned cartons and scanned loose pieces (tags or buyer stickers) together. Today a challan refuses to mix the two (`MIXED`).
- **Tags inside a carton count as scanned.** This fixes the dispatch of a carton of tagged pieces: the challan's tag check (`TAGS_NEEDED`) accepts pieces inside its cartons.
- **Partly emptied cartons:** a carton loaded on a challan sends whatever is still inside it.
- **The packing list builds up per order:** each closed carton is listed with its number, as carton 1, 2, 3 of the order. This draft list can be printed at any time, for a buyer's inspector.
- **The packing list is finalised at dispatch.** When the challan is dispatched, its packing list is issued:
  - number `PL-<FY>-<nnnn>` (a new series, one per dispatch);
  - the cartons on that challan, numbered 1 of n in loading order;
  - each carton's contents;
  - loose pieces;
  - totals by style, colour and size;
  - total cartons, pieces and weights (if typed);
  - the challan's and invoice's numbers.
- **Printing:** the packing list prints on its own and with the challan and invoice. The challan print's current carton table becomes this document.
- **Cancelling a dispatched challan** cancels its packing list (the number is kept, marked cancelled). The cartons go back to the store with their contents.

## 10. Labels

| Label | Carries | Barcode |
|---|---|---|
| Piece tag (own brand): hang tag, small tags, polybag, full detail, shop tag | Brand, style name, product code, colour, size, MRP, maker, country of origin, net qty, MFD month/year, care, customer care | QR of the piece code. A straight barcode only on labels 75 mm wide or more |
| Buyer sticker | As each customer's profile sets it | The customer's barcode |
| Carton label, 100 × 150 mm | Company and logo, carton code, brand or customer, order/PO, carton x of the order, a style × colour × size table, total pieces, grade (B flagged), weights, packed date | QR and a straight barcode of the carton code |
| Packing list (A4) | §9 | The PL number as a straight barcode |

The shop tag keeps today's layout and drops the 13-digit EAN area completely.

## 11. GS1 leaves the screens

- **Settings → Company:** remove the GS1 company prefix field and the "Change to GS1 barcodes" card.
- **MRP by size:** remove the 13-digit column and "Give barcodes". Size MRP stays.
- **Retail tag print:** remove the EAN branch.
- **Data model:** the `retail_barcodes` table stays as the store of each size's MRP. Its numbers are internal and never shown, and no column is dropped.
- **Scanner:** the 13-digit "shop barcode" shape may stay harmlessly, or be removed (left to the builder).

## 12. Reports and lists

- **Cartons list:** filter by status (Packed / Open / Empty / Dispatched), order, brand or customer, and store. Shows packed, out and inside counts.
- **Packing lists register:** number, date, challan, customer, cartons, pieces; opens the print.
- **Track & Trace:**
  - scanning or searching a carton code, piece code, buyer barcode or PL number goes to the right card;
  - a new event type goes on every new action (packed into carton, taken out, carton moved, packing list issued), per the house rule.

## 13. Migrations (all additive)

1. **`Style.inHouseBrandId`:** a nullable foreign key, plus its backfill (§7.4). **`Style.productCode`:** unique, plus its backfill (§7.1). Both backfills write the new columns on live style rows, so the go-ahead question says so.
2. **`buyer_barcodes` table**, unique per customer and barcode (§7.5).
3. **Cartons:**
   - carton status Open and Empty;
   - `FgCartonLine` taken-out quantities, or a `fg_carton_moves` table (left to the builder);
   - `fg_cartons` gross and net weight, `fgReceiptId`, and `packedFromStep` (whether it was packed at the Packing step or in the store);
   - `FgCarton` customer ownership, `ownerCustomerId`.
4. **`garments.cartonId`:** a nullable foreign key.
5. **Packing lists:** a `packing_lists` table (number, FY, challan, status) and a `PL` number series for every company.

Each goes on live only with the owner's go-ahead, before the merge.

## 14. Left to the builder

- Table shapes for carton moves and packing lists, and their indexes.
- Whether "Pack cartons" reuses the finished-goods receipt window or is a new FormFrame window. Either way it is one flow, with the layout in §8.2.
- How bundles are scanned into a carton (reusing the floor's bundle scan).
- Whether to keep the scanner's 13-digit shop-barcode shape.
- Test tools, following the existing ones:
  - `tools/check-fg-cartons.ts` extended;
  - a new pack-cartons check;
  - the piece-code check updated to the new format;
  - browser checks on the test copy only (5153/3353), never on the owner's localhost or live.

## 15. Decisions after the builder check (23 Dec 2026)

**The owner's answers:**
1. Our piece tags go on own-brand products, kept in stock or sold to a shop. Customer-brand goods get the customer's stickers, and job work never gets our tags. An own-brand order for a customer that also wants its own sticker gets both (§7.2).
2. Customers' stickers come both ways: some we print in their format, and some they send ready-printed, linked by scanning one sticker of each colour and size once (§7.5).

**Settled in the design** (the owner can correct any of these):
- A customer's barcode stands for a product, not an order. A barcode that would point to two products is refused (§7.5).
- The style part of the product code is made once and kept on the style, so it never changes. Where two older styles would end up with the same part, the later one keeps its front part (§7.1).
- LD Cotton Mills' brand code is already LDCM on live. Only VHAGAR (VH to VHA) and the third brand are the owner's to set (§7.4).
- Grade B: own-brand pieces are tagged and marked B. Customer goods of grade B get no customer stickers. B cartons are labelled B and never mixed (§8.2).
- The "Tag garments" switch follows the rule and can't put our tags on customer goods (§7.2).

## 16. Owner's change: we don't print customers' stickers (23 Dec 2026)

The owner, on testing Phase 2: "we dont print their stickers they send their stickers or we just send them materials without any label / please dont make process complex". Asked what the Print button should do, the owner chose to remove printing.

This replaces the printing parts of §7.5, §8.2, §10 and §15 (answer 2):
- Customers' stickers come ready-printed from the customer, or the goods leave with no label at all.
- The Buyer stickers window keeps the sticker details and "Link their ready-printed stickers". It has no Print button and no sticker counts; the buyer sticker print page and the print-and-save route are gone.
- `buyer_barcodes` holds linked stickers only (SENT). PRINTED stays in the enum, unused.
- Pack cartons (§8.2) makes no customer stickers and never asks for a sticker, a link scan or a print for customer goods. Their goods are counted by quantity; scanning their stickers is optional.
- Grade B customer goods: nothing changes (no stickers either way).
