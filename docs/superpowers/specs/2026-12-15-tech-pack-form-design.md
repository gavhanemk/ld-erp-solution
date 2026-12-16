# Tech pack form — design

Date: 15 Dec 2026 · Owner: "please create exact way like … the merchandiser or
technical designer builds the tech pack for each style. It's revised every
sample round and sent to the factory and the buyer. The usual sections, one per
page" · Approach chosen: "Own record, live sample data".

## Why

Files → Create tech pack today has one button, "Quick tech pack from the
specification", that makes a PDF at once from the specification. The owner
wants a **form** first, in the industry's own shape: the merchandiser fills a
tech pack section by section, revises it every sample round, and sends it to
the factory and the buyer. The quick PDF has no sketches, construction,
colourways, artwork, labels and packing, revisions or quality, and cannot be
edited before it is made.

## Goals

- A tech pack window with the ten standard sections, each on its own page of
  the PDF:
  1. Cover, 2. Technical sketches, 3. Construction, 4. Bill of materials,
  5. Colourways, 6. Measurement sheet, 7. Artwork, 8. Labels and packing,
  9. Fit comments and revisions, 10. Quality.
- What the ERP already knows is filled in; the rest is typed in the form.
- A tech pack is kept: saved as a draft to finish later, and each "Make PDF"
  freezes a numbered version (v1, v2…) filed in Files.
- Revised every round: a new round's tech pack starts from the last version.

## Non-goals

- Drawing on sketches (arrows, circles). Callouts are numbered notes beside
  the picture.
- Grading rules (size increments); the figures per size come from the sample.
- Sending to the buyer from the ERP, Excel export, a Pantone library.
- Changing how the sample's specification, QC or handover work.

## Anti-goals

- The tech pack and the sample must never say different things about
  materials, measurements, colours or sizes.
- A version once made is never changed; a change makes the next version.

## Approaches considered

1. **Own record, live sample data (chosen).** A tech pack is its own record
   per round (draft, then versions). Materials, Measurements and Colours and
   pieces are read from the round's specification — changed there, in one
   place. The other sections are typed in the form. One new table.
2. **Own record, own copies.** Same record, but materials and measurements
   copied in and editable in the tech pack. Freer, but the tech pack and the
   sample can drift apart (the anti-goal).
3. **Inside the specification.** No new table, but a released round is
   locked, so its tech pack could not be revised without reopening the
   round. Rejected.

## Decided

### Record

New table `sample_tech_packs` (migration; runs on live before the release
merges):

- request, round, `version` (0 = the draft; 1, 2… made), `content` (JSON of
  the typed sections and which sections are included), `printed` (JSON
  snapshot, on a made version only, of the live parts as printed: materials,
  measurements, colours and pieces), the PDF's file (a `TECH_PACK` file in
  Files), who made it and when, created/updated.
- One draft per round at most. Made versions are numbered per request (v1,
  v2, v3 across rounds), never edited, never deleted while their file exists.
- Starting a tech pack on a round with no draft: the draft is copied from the
  request's last made version (if any), with the cover and revision log moved
  on to this round; otherwise it starts from the ERP's facts below.

### The window

A full window (FormFrame, as every process window): title "Tech pack —
SMP-… · Round N", buttons **Save draft** (Ctrl+S) and **Make PDF**. Sections
listed down the left with a tick each (included or left out of the PDF) and
a dot for unsaved changes; the chosen section on the right. On a phone the
list becomes a dropdown above the section.

Who: whoever may make or edit a sample (Sampling create/edit) fills and
makes it; anyone who may view the sample sees the versions and opens their
PDFs. Unsaved changes are asked about before the window closes.

### Sections and their fields

1. **Cover** — filled and shown, not typed: style no. and name, buyer, brand,
   season, garment type, round and its milestone (the sample stage, e.g. Fit
   sample), sample no., version and date (on Make PDF). Typed: made by
   (defaults to the user's name), buyer's style ref (filled from the
   request), a short description. The **front and back sketch** are picked
   from the sketches (section 2).
2. **Technical sketches** — pictures picked from the sample's Files (pictures
   only: png/jpg/gif/webp/bmp, as the preview allows), each with a view
   (Front, Back, Side, Detail, Other), a title, and numbered callout notes
   ("1. Patch pocket 2 cm below yoke"). Up to 12 sketches.
3. **Construction** — a table: area (Collar, Cuff, Placket, Pocket, Side
   seam, Sleeve, Hem, Yoke, Other — a list, other words allowed), seam or
   stitch type, stitches per inch, top-stitch/finish detail, notes. Above it,
   the specification's construction instructions, shown (changed there).
4. **Bill of materials** — read from the round's specification: part,
   material (name, code), colour, quantity per piece and unit, wastage,
   source (bought / buyer supplied). Shown, not typed; "Change in
   Specification → Materials". Typed per line only: supplier/article no. and
   placement, kept in the tech pack by the material line's id.
5. **Colourways** — a grid: one column per colour the round makes (from the
   specification), one row per component (Body fabric, Thread, Buttons,
   Labels, Zip, Print… — a list, other words allowed); each cell the colour or
   Pantone reference, typed.
6. **Measurement sheet** — read from the round's specification: point, how to
   measure (Measurement Parameters), tolerance ±, unit, the figure for each
   size. Shown, not typed; "Change in Specification → Measurements".
7. **Artwork** — rows: placement, technique (Print, Embroidery, Applique,
   Heat transfer, Other), size (width × height, cm), colours, a picture from
   Files, notes. Left out of the PDF by default (ticked off) until a row is
   added.
8. **Labels and packing** —
   - Care label: wash care symbols and composition shown from the style;
     country of origin typed (default "India").
   - Main label, size label, hangtag, price ticket (MRP shown from the
     style): placement and notes, typed.
   - Packing: folding method, polybag, pieces per polybag, carton marking,
     size ratio per carton (a row of the round's sizes), typed.
9. **Fit comments and revisions** — a log, one line per version: version,
   date, round, what changed, by whom. Each new version adds a line, its
   "what changed" typed before Make PDF (required for v2 onward). Earlier
   rounds' buyer comments (the round decisions' notes) are shown beside it
   to copy from.
10. **Quality** — shrinkage allowed (%), colour fastness (grade), AQL level
    (default 2.5), other tests, notes; typed.

### Make PDF

- Saves the draft, then makes an A4 PDF: one section per page (a section
  that runs long continues onto the next page, its heading repeated), left-out
  sections skipped. Every page: the company's print header, "TECH PACK", the
  style no., sample no., round, version, date and "page x of y". The cover
  shows the front and back sketch side by side.
- Files it in the sample's Files as a `TECH_PACK` file named
  "Tech pack SMP-… R<round> v<version> <date>.pdf", marks the draft as that
  version with its printed snapshot, and starts nothing else — the next edit
  opens a fresh draft copied from it.
- Make PDF waits until the specification's unsaved changes are saved (as the
  quick tech pack does today), so the PDF prints what is saved.

### Files → Create tech pack block

- The button reads **Create tech pack**, or **Continue tech pack (draft)**
  when the round has one.
- Below it, the made versions, newest first: "v2 · Round 2 · 15 Dec 2026 ·
  Priya" with Open (the PDF preview) — the same files as in the Files list.
- "Quick tech pack from the specification" is removed; PDFs it made stay in
  Files.

### Every colour of the style (owner, 15 Dec 2026)

A tech pack covers every colour of the style, not only the round's: after a
partial approval (White approved in Round 1, Navy back in Round 2), Round 2's
tech pack has both. Each colour's materials, colourway cells and pieces come
from the newest round that makes it (White from Round 1, Navy from Round 2),
each labelled with its round; the measurement sheet comes from the newest
round. Colours the buyer dropped (none approved, none in a newer round) are
left out.

### Calls made after the builder check (mine, for the owner to check)

- **Files limit and lock.** A made version's PDF is filed in Files but does
  not count toward the request's 20-file limit, and it cannot be removed from
  Files (its version keeps it). Sketch and artwork pictures are ordinary files
  and do count.
- **After handover.** A tech pack can still be drafted and made after the
  round's handover (the final production tech pack); its PDF is the one file
  allowed past the handover freeze. Never on a cancelled request.
- **Only the latest round** can have its tech pack drafted or made, as only
  the latest round can be changed.
- **Colourways from the materials.** A cell is filled from the materials list
  where a material line exists for that part and colour (its colour and design
  no., shown, changed in Specification → Materials); only a cell with no line
  (a print's Pantone, say) is typed.
- **Saving a draft** does not change the sample's version or its activity, so
  it never clashes with the sample page. **Make PDF** files the PDF, numbers
  the version and writes one activity line in one step on the server; a Make
  that fails half-way leaves no stray file.
- **Supplier/article no. and placement** typed against material lines are
  matched again by part, material and colour when a new round's draft is
  copied (a new round's lines have new ids).
- **Colours and pieces** (the colour × size grid) print on the Colourways
  page. The making route and the pattern/tech-pack references are not in the
  new PDF; the specification's notes print under Construction.
- **"Changed since v2"**: the block says when the specification has changed
  since the newest version, worked out from that version's printed snapshot
  (as the quick tech pack's "outdated" note did).
- **Letterhead and symbols.** The print header comes through a Sampling route
  (the existing one needs Purchase rights); wash-care symbols are drawn from
  the existing symbol pictures.

## Constraints

- Plain English on screen; no `dark:` classes; every number box a StepInput;
  every window a FormFrame; works at phone width.
- The PDF is made in the browser with jsPDF + jspdf-autotable (as today) and
  uploaded through the sample's existing file upload.
- Pictures are only ever drawn from the image types the preview allows.

## Left to the builder

Column widths, the exact page layout within each section, the empty-state
wording, and the order of fields within a section.
