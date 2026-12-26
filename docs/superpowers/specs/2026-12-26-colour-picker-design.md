# One colour picker, quicker on desk and phone — design

Owner, 26 Dec 2026: "make selection of colour more user friendly and dynamic way in both phone and desktop" (screenshot: New Style → Colours, 110 colours). Approved with "ok" on the design below.

## Why

Styles carry many colours (some 61), most of them shade numbers (1630A, 86100). Ticking them one at a time in a small floating list is slow, and on a phone the rows are too small for a finger. The colour boxes also behave differently: the sales order box has Select all, the Style form's does not.

## What the user gets (approved)

- **Paste or type many at once.** Paste "white, navy, 1630A, 1631B" (from Excel or WhatsApp: commas, new lines, tabs or semicolons) and every match is ticked. Anything not found is named, with "+ New colour" beside it where the user may add colours.
- **Enter ticks the top match** and clears the search: type, Enter, type, Enter.
- **Select all and Clear.** With a search typed, Select all ticks only what matches ("Select all 12 matching").
- **Used most** at the top: the colours most used across items and styles (only when the list is long).
- **Desktop:** the list in 2–3 columns, so 110 colours need less scrolling.
- **Phone:** a full-screen sheet with big rows, the search at the top and "Done (7 picked)" at the bottom.
- **The box** shows every picked colour as a removable tag, wrapping, not just 6.
- **Nothing is ever ticked for you** when it opens (standing rule: never pre-tick variants).

## Approaches

1. **One shared list panel, used inside the existing boxes (chosen).** The parameter box (Style form, New Item form, item Variants window, customer material, purchase variant groups) and the sales colour box (sales orders, quotations, Direct MO) both open the same panel. Every place improves at once and no form's own rules change (a colour a finished-goods item is in still can't be unticked on a style; a variant already made is still marked "made").
2. A new component replacing every box. Same result for the user, far more churn in forms with their own rules.
3. Improve only the Style form. Quick, but the boxes would differ even more.

## Rules

- Matching is by the colour's name or code, ignoring case and spaces.
- Select all, Clear, paste and Enter go through each form's own tick, so a form's refusals still apply (a fixed colour stays).
- Used most: the top 8 by use, shown only when there are more than 12 colours and the counts are known; it never ticks anything. The counts come from a read-only server call: how many items carry each value, and for colours how many styles list it.
- Report filters (the small filter buttons on lists and reports) are not colour picking and stay as they are.

## Left to the builder

Column count by the panel's width; the phone breakpoint (under 640 px wide); the exact wording of the "not found" line.

## Later

The purchase order / enquiry line colour field (it shows the last rate paid per colour) moves onto the same panel as a second step.
