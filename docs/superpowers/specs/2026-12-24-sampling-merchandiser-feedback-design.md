# Sampling: the merchandiser's first test (LD-559)

24 Dec 2026. The owner tested the live Sampling module with the merchandiser on SMP-2627-0002 (MILANGE) and brought back four changes. The owner approved the approaches below in conversation ("go with the worked-out average, build all four").

## Why

The merchandiser is the person who uses Sampling every day, and the screens still assume things that are not how sampling really starts:
- many samples are our own development, with no buyer;
- a buyer's tech pack is often not there at the start;
- what the merchandiser measures from a sample is the **average** consumption per piece, not waste;
- the tech pack window looked locked, because its sections show data that is kept elsewhere.

Success: the merchandiser can start an in-house or a client sample without fields that do not apply, attach a tech pack the moment there is one, see the average per piece as material is used, and fill in a tech pack from scratch without hunting for where each part comes from.

## Constraints (all four)

- No database migration. In-house means a request with no buyer, as today (`customerId` null).
- The usual sampling rules apply: plain English, every window in `FormFrame`, Save stays enabled and says what is missing, `StepInput` on number boxes, theme tokens and no `dark:` classes.
- All 20 sampling check sets keep passing, plus new checks for what changes. Test data stays local.
- Work in worktree `ld-erp-LD-559`, branch `LD-559-sampling-act-on-the-merchandiser-s-first`.

## 1. In-house or Client/Party, before Brand

**Today.** The New sample request window has Buyer as a dropdown whose blank choice reads "Internal development". Brand lists every active brand: our own, and customers' outside brands (`BrandType.CUSTOM`).

**Change.**
- A choice, **Sample for: In-house / Client or party**, comes first in "Buyer & request", before Brand. It defaults to In-house.
- **In-house:**
  - Buyer, Buyer reference and Buyer style reference are hidden;
  - Brand lists only our own brands (type not `CUSTOM`);
  - the brief's label reads "Brief & design references".
- **Client or party:** Buyer is required (Save says so when it is empty), and Brand lists every active brand, as today.
- The same choice is in the request's Edit details window (`SampleRequestEditor`). Switching an existing request to In-house clears its buyer, buyer reference and buyer style reference when saved, and the window says so before Save.
- The sampling lookups return each brand's type, so the window can filter.
- *Builder's call:* where the screens and prints say "Internal development" for a request with no buyer, they now say "In-house".
- *Builder's call:* the server does not refuse an outside brand on an in-house request. Older requests may already have one, and refusing would block their edits. The filter is in the window.

## 2. The tech pack, earlier

**Today.** The window says "Start with the buyer brief. The tech pack is attached in the next step." It asks for "From the tech pack" fields (Buyer style reference, Season, Garment category) before any file can be added. Files can only be added once the request exists.

**Change.**
- An optional **Tech pack** upload box in the New sample request window, above "From the tech pack". One file: PDF, JPG or PNG, within the Files size limit. The request must exist before a file can be stored, so the window keeps the file, makes the request, then uploads it to the request's Files.
- If the tech pack reader is set up and a file was added, the new request opens with the **Read** window already started on that file. Its findings fill style ref, season, category and the rest through the existing Fill.
- The "From the tech pack" fields stay, still optional, with the line "Or leave them for Read to fill from the tech pack." They are hidden for In-house (see 1), except Season and Garment category, which apply to our own development too.
- The primary button reads **Create request**, and the subtitle no longer says the tech pack comes next.
- If the upload fails after the request is made, the request still opens, with a message to upload the file in Files. Nothing is lost.
- *Builder's call:* the Files line "Needed: the tech pack…" becomes "Add the buyer's tech pack when you have it, or create our own. Add photos, patterns or anything else the sample needs."

## 3. Average per piece instead of Waste

**Approaches considered:**
- (A) **Worked out by the ERP** from what is used. **Chosen.**
- (B) Typed by the merchandiser: rejected, because two figures could disagree.
- (C) As A, and carried into the bulk BOM at handover: later, if wanted.

**Change.**
- **Record what was used** (`UseAllWindow`):
  - the Waste box goes;
  - Used still starts at everything the line holds, so whatever is not returned counts as used;
  - a new **Average per piece** column shows, as Used is typed, Used ÷ pieces of that line's colour, with the unit, such as "1.35 m/pc". Beside it, smaller, is the line's planned per-piece quantity (`qtyPerPiece`), such as "planned 1.20".
- **Pieces** are the pieces made, counted the way the sample cost counts them: the last step's done count for the line's colour, or for the whole round on a line for every colour. Until making has recorded pieces, it is the pieces planned (`piecesFor`), marked "on planned pieces". With no pieces, it shows "—".
- **The round's material table:** an **Average** column replaces Waste, from the line's used quantity. The Waste column still shows on a round where a line already has waste, so old records are not hidden.
- **A line's own Record window** no longer offers "Record waste". Issue, use and return stay.
- *Builder's call:* the server still accepts a WASTE movement. Nothing on screen offers it, and an old client or script is not broken. The sample cost still counts recorded waste.
- No database change. The bulk BOM is not changed.

## 4. The tech pack window, from scratch

**Today.** Several sections are fed from elsewhere, so they are typed once and print the same everywhere:
- **Technical sketches** use pictures in the sample's Files, so "Add sketch" is disabled until a picture is there;
- **Construction** is the specification's (Specification → Style & colours);
- **Bill of materials** is the sample BOM;
- **Colourways** and **Measurement sheet** are the specification's.

To someone starting from scratch, these sections look locked.

**Approaches considered:**
- (a) Edit everything inside the tech pack and keep it separately: rejected, because it duplicates data that the BOM, the cost and the handover read.
- (b) Buttons only, which send the merchandiser off to each place.
- (c) **Chosen:** edit where it is cheap and safe, and send them off where it is not.

**Change.**
- **Technical sketches:** an **Upload picture** button in the section adds a picture to the sample's Files, through the same upload as Files, and lets it be picked for a sketch at once. "Add sketch" then works.
- **Construction:** editable in the tech pack window while the latest round is a draft. It saves to that round's specification. When the round is released, it is read-only, with the reason: "Fixed for round N; start a new round to change it."
- **Bill of materials, Colourways, Measurement sheet:** each says where it comes from. Each has a button, **Open Specification → Materials** (or **Style & colours**, or **Measurements**), that opens that part. Unsaved tech pack changes are offered for saving first, as the window's Close does today. The bill of materials section names the sample BOM; today it only says "None yet."
- *Builder's call:* the specification can also be open, with changes, in the workspace behind. If it is, construction stays read-only in the tech pack with "Save or discard the specification first", so neither overwrites the other.

## Not in this

- The Making & QC work still in progress.
- Changing a BOM line's planned wastage % or quantity per piece.
- Carrying the average into the bulk BOM (option C).

## Left to the builder

- Exact layout and wording within the rules above.
- Which components the new upload box reuses: the Files upload and the reader's Read window.
- Where the piece counts come from in the web app: the same source as the sample cost sheet.
- Checks for each change, in the existing sampling check files or new ones.
