# Opening Stock: tick many items at once, and a direct blank sheet

**Intent and why.** Counting raw materials before go-live means working through a
few hundred stock codes. The owner's own count-sheet rebuild (26 Dec, PR #243)
already made the sheet itself fast — paste, fill-down, undo, and the colour box
already got "search, paste a list, Select all" that same day. The "Add items to
count" picker never got the same treatment for items themselves: every item is
still ticked one at a time, however many you want from a category. That is the
real remaining friction when adding many items.

**Goals.**
- Tick a whole category, or everything the current search matches, in one
  action — the same shape of improvement colours already got.
- Let someone download a blank count sheet for a whole category straight away,
  without first ticking every item in the picker.
- Wire the wizard's Save action to Ctrl+S, matching every other form in the
  app.

**Non-goals.** Nothing here touches the sheet itself (CountSheet.tsx), the
draft-on-server mechanism, the lock/unlock-with-reason flow, the API's
data shapes, or the wizard's four steps. All of that was decided and shipped
on 26 Dec and is not in question.

**Anti-goals.** This must not make "tick all" the easy path for a messy,
half-stocked category — ticking many items at once still only adds rows for
the colours/sizes someone goes on to choose for each (or "all", if they mean
all); it must never silently add every colour/size of every bulk-ticked item
without the person saying so.

**Constraints.** No `dark:` variants (theme tokens only). `StepInput` already
used throughout; nothing new to add there. Plain words, no internal codes on
screen. Reuse existing patterns (`PickPanel`'s "Select all N matching", the
`data-hotkey="save"` convention from PR #53) rather than inventing new ones.

**Approaches considered.**
1. *A "tick all" button beside the category tabs / search box*, mirroring
   `PickPanel`'s own "Select all N matching" wording and placement exactly —
   ticks every item currently shown (respecting the category tab, the search
   box, and "Only items bought before"), each still arriving with no colours
   or sizes picked (matching "Nothing is ticked for you"). **Chosen**: smallest
   change, most consistent with the colour box's own recent precedent, and
   keeps the existing "pick the colours/sizes you actually have" safeguard
   intact for every item, bulk-ticked or not.
2. *A per-item "tick with all its colours/sizes" button*, skipping the
   colour/size step entirely for items the person is sure they have in full.
   Rejected for now: faster for the all-colours case, but it's a second,
   different kind of "all" (all items vs. all colours) layered on the same
   screen, and risks silently over-counting an item whose colours have since
   changed. Can follow later if asked for.
3. *Fold ticking into the search box itself* ("type a category name, press
   Enter to tick everything shown"). Rejected: a hidden, undiscoverable
   keyboard-only action; worse for touch/phone than a visible button.

**What's decided.**
- "Tick all" ticks every item the category tab + search box + "bought before"
  filter currently shows — not literally every item in the system — exactly
  matching what "Select all N matching" already means in the colour box.
- It sits beside the category tabs, visible whenever more than one item is
  shown (same visibility rule `PickPanel` already uses for its own "Select
  all").
- The direct "blank sheet for this category" download uses the existing `GET
  /opening-stock/count-sheet?categoryIds=` endpoint (already built, already
  used internally) — a new button in the picker, not a new API.
- Ctrl+S: add `data-hotkey="save"` to the wizard's "Confirm and save" (and
  "Review stock") buttons, the same convention 26 other forms already use.

**Left to the builder.** Exact wording and placement of the new buttons within
`FormFrame`'s existing header/footer conventions; whether the category
download needs its own small dialog (pick a category, then download) or can
hang directly off each category tab.
