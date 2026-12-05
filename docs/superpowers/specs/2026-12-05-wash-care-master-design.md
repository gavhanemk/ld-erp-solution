# Wash Care as a master, with "+ New wash care" on the style form

5 December 2026. Asked for by the owner (Harshali) the same day; the how was
left to Claude ("do what you feel best"). Approved by the owner the same
day, Claude's calls included (marked *Claude's call*).

## Why

The style form's **Wash Care** chips are a fixed list of 14 in the code
(`apps/web/src/components/packages/WashCare.tsx`, and the same 14 codes in
`WASH_CARE` in `apps/api/src/schemas/master.schemas.ts`). A wash-care
instruction that is not one of the 14 cannot be added at all.

The owner wants Wash Care to work like the other style lists (Garment Type,
Collar, Sleeve, Fit): its options kept in **Masters → Dropdown Lists**, and a
new one added from the style form without closing it, saved to the master too.

The catch: each of the 14 prints on the retail tag as a **drawn symbol**, not
as words. A new option needs a way to print. The owner: "if we can add symbol,
give that option, user can select".

## Goals

- A **Wash care** list in Masters → Dropdown Lists: add, rename, switch off,
  each option with a name and a symbol (or "no symbol").
- The symbol is **picked from a built-in set** of the standard care-label
  symbols, drawn in the code, so it prints sharp on the thermal printer.
- An option with **no symbol prints as words** on the retail tag.
- On the style form, **"+ New wash care"** opens the same form over the style,
  saves the option to the master and ticks it; the style form stays open with
  everything typed in it.
- Every style printed today prints **exactly the same** after the change.

## Non-goals

- Uploading a symbol image, or drawing a new symbol from the screen.
- Wash care per colour or per size (it stays per style).
- Wash care on the style import sheet (it is not on it today).
- Any change to Garment Type / Collar / Sleeve / Fit. (They have the same
  delete gap as described under "Deleting for good" below; not fixed here.)

## Anti-goals (a failure even if it works)

- A style's tag changing without anyone choosing it: the migration and the
  deploy must not change a single printed symbol. (Someone editing an
  option's symbol on purpose is a choice, and is told which styles follow.)
- Two options in the list that differ only in capitals or spaces.
- A switched-off, renamed or deleted option silently vanishing from a style.

## Approaches considered

1. **Pick from a built-in symbol set (chosen).** About 32 standard symbols
   drawn as line SVG, as the 14 are today. Sharp on a thermal tag, no files to
   store, staff only tap one. Limited to the set, but the set is the standard
   care-label system, and anything outside it prints as words.
2. **Upload an image per option.** Any symbol at all, but needs file storage,
   prints blurry on a 203-dpi thermal tag, and anything can be uploaded.
3. **New options print as words only.** Smallest, but the retail tag has
   little room for text, and the owner asked for a symbol choice.

Where the options live: **the existing `dropdown_values` table**, list
`WASH_CARE`, the symbol in its `behavesAs` column — the same slot Return
reasons use for "Works like" and Garment types for the short code. No new
table, no schema change.

## The design

### The symbol set (`packages/shared/src/washCare.ts`, new)

One list, shared by API (to validate) and web (to draw and order): key, a
plain description, and its group. The order of this list is the order
symbols print on the tag (the standard: wash → bleach → dry → iron → dry
clean). The 14 keys used today keep their exact keys.

| Group | Keys (★ = one of today's 14) |
|---|---|
| Washing | WASH_30★, WASH_30_GENTLE, WASH_30_VERY_GENTLE, WASH_40★, WASH_40_GENTLE, WASH_50, WASH_60, WASH_95, HAND_WASH★, NO_WASH★ |
| Bleaching | BLEACH_ANY, BLEACH_NON_CHLORINE, NO_BLEACH★ |
| Tumble drying | TUMBLE_LOW★, TUMBLE_NORMAL, NO_TUMBLE★ |
| Natural drying | LINE_DRY★, DRIP_DRY, DRY_FLAT, DRY_SHADE★ |
| Ironing | IRON_LOW★, IRON_MED★, IRON_HIGH, NO_STEAM, NO_IRON★ |
| Dry cleaning | DRY_CLEAN★ (P), DRY_CLEAN_F (F), DRY_CLEAN_GENTLE (P, one bar), NO_DRY_CLEAN★, WET_CLEAN (W), NO_WET_CLEAN |

Gentle = one bar under the tub/circle, very gentle = two bars, as on any
care label.

**5 Dec 2026, the owner:** only the international set (ISO 3758), 31
symbols. NO_WRING (an American-only symbol) is taken out: "Do not wring" is
added with no symbol and prints as words. DRIP_DRY is drawn with two
vertical lines, as ISO, not the American three. The drawings live in `WashCare.tsx` (web), extending today's
`Icon`.

### Data

- **Option:** a `dropdown_values` row, `list = 'WASH_CARE'`, `label` = its
  name, `behavesAs` = a symbol key or null (no symbol). `WASH_CARE` joins
  `DROPDOWN_LISTS`. Names unique within the list ignoring capitals and spaces
  (the existing `dropdownValueOnSave` rule). Two options may share a symbol.
- **Style:** `styles.washCare` (text[]) keeps the **option names**, in the
  list's spelling — the same rule as collar/fit ("the style keeps the words,
  not a link"), so reports and prints read it as they are.
- **Migration** (rows only, no schema change), one file:
  1. Insert the 14 options with today's names and their own key as symbol,
     each skipped if the list already has that name (any capitals).
  2. On every style, replace each old code in `washCare` with its name
     (WASH_30 → "Machine wash 30°"), keeping the order. A value that is not
     one of the 14 codes is left as it is.
  Plus a MIGRATION-NOTES entry. Applying it to the shared database is a
  separate step, done only when the owner says so.
- **Old codes still read** (*Claude's call*, so the deploy and the migration
  can happen in either order without breaking a tag or a save): wherever a
  style's `washCare` is read — style form, style save, print data — one of
  the 14 old codes (`WASH_30`) is taken as its built-in name ("Machine wash
  30°"), and a style saved is saved with names. Order on the live database:
  **deploy the code first, then run the migration** (the running code today
  refuses names on save and prints nothing for them). Until the migration
  runs, the Wash care list is empty, so the style form offers no new ticks;
  styles keep and print what they have. The MIGRATION-NOTES entry says this.

### Server

- **Saving an option** (Dropdown Lists create/edit): for `WASH_CARE`,
  `behavesAs` must be a key from the symbol set, or empty → null. Anything
  else refused: "Pick one of the symbols, or No symbol."
- **Renaming an option** renames it on every style that has it, in the same
  transaction, with the audit rows the other style lists write (extend the
  existing `PATCH /dropdown-values/:id` path; `washCare` is an array, so the
  matching entry is replaced inside it, ignoring capitals).
- **Changing an option's symbol** (or to "No symbol") is allowed: the symbol
  is looked up at print time, so every style with that option prints the new
  one, reprints included. The saved message names them, as rename does:
  `Symbol changed. 12 styles print the new one: LD-SH-2601, …`. *Claude's
  call: a wrong symbol is fixed in one place.*
- **Switching an option off** (the existing deactivate): it is no longer
  offered for ticking; styles that have it keep it and still print it.
- **Deleting for good** (Admin / Super Admin, since #115): refused while any
  style has the option, naming them: `Do not wring is on 3 styles (LD-SH-2601,
  …). Take it off them first, or switch it off instead.` The CRUD's in-use
  check only sees database links and styles keep the name as text, so this
  needs its own check, in both `GET /dropdown-values/:id/delete-check` (so the
  screen says it before asking) and `DELETE /dropdown-values/:id`, ahead of
  the CRUD for `WASH_CARE` values, as the PATCH is. *Claude's call: the
  house rule is that a record something uses cannot be deleted.*
- **Saving a style:** `washCare` becomes a list of names (max 20). Each must
  be a switched-on option (any capitals → saved in the list's spelling) or a
  name the style already had (kept as it was). Anything else refused, naming
  it: `Wash care "X" is not in Masters → Dropdown Lists → Wash care. Add it
  there, or with "+ New wash care" on the style form.` The same name twice is
  kept once. Replaces `z.enum(WASH_CARE)` in the style schema.
- **Garment tag print data** (`garments.routes.ts`, both places that send
  `washCare`): each name sent with its symbol — `{ label, symbol | null }` —
  from one read of the Wash care list (switched-off options included). A name
  not in the list goes as words (symbol null).

### Screens

**Masters → Dropdown Lists → Wash care** (new tile, WashingMachine icon,
hint "Style form · retail tag"):

- Columns: Symbol (drawn), Wash care, Status. No "Add values already used on
  styles" (every style's wash care is converted by the migration).
- Form: **Name** (required, e.g. "Do not wring") and **Symbol**: the set as a
  grid of buttons grouped as in the table above, each with its description on
  hover, plus **"No symbol — print the words"**. Nothing picked = no symbol.

**Style form → Wash Care** (replaces the fixed chips with a picker that reads
the master, like the Colours picker):

```
Wash Care                                              + New wash care
[✓ ⌂30 Machine wash 30°] [⌂✋ Hand wash] [✓ △̸ Do not bleach] [□| Line dry] …
[✓ Wash inside out]   ← no symbol: name only
Tick what prints on the retail tag. A wash care with no symbol prints as words.
```

- Chips: each option's symbol and name, in the symbol-set order, then the
  no-symbol ones by name. Switched-off options are not offered, except ones
  this style already has, shown ticked and marked "switched off".
- **"+ New wash care"** (shown to whoever may add masters, the same check as
  "+ Add new" on Collar/Fit): opens the Dropdown Lists Wash care form stacked
  over the style form. On Save the option is in the master and ticked here;
  Cancel leaves everything as it was.

**Printing:**

- **Retail tag:** symbols in set order, each symbol once even if two ticked
  options share it; below them, the no-symbol options as one tiny line
  ("Wash inside out · Wash dark colours separately"), cut off after two lines.
- **Detail tag:** symbols only (its foot is one line beside the barcode).
  *Claude's call.*

## Testing

- `tools/check-wash-care.ts`, through the API on the demo database, ZZTEST
  data, removed at the end (as `check-style-dropdowns.ts`): an option with a
  symbol and one without; a duplicate (other capitals) refused; an unknown
  symbol key refused; a style saved with names in other capitals keeps the
  list's spelling; an unknown name refused, naming it; a switched-off option
  kept on a style that has it, refused on another; a rename renames it on
  the style; a symbol change names the styles; deleting one a style has is
  refused (and delete-check says so), one no style has is deleted; a style
  still holding an old code (`WASH_30`) prints its symbol and saves as the
  name; the print data gives `{ label, symbol }`.
- The migration run on the local test database first, then checked: every
  style's old codes are names, and each prints the same symbols as before.
- Web `type-check` and `lint`; then by hand in the browser: add one from the
  style form without losing what was typed, and print a retail tag.

## Left to the builder

- The exact SVG drawing of each new symbol (line style as today's).
- File layout inside the API (a `lib/washCare.ts` or inside
  `lib/styleLists.ts`) and the picker's component name.
- Wording of help lines, following the house style of the screens around it.
