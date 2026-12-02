# Item variants: colours and sizes

From 30 Nov 2026, one item can come in many colours and sizes, each kept as its own variant with its own code and stock. It works as RM0186/BK did in the old ERP.

## Setting it up (once)

1. **Masters → Parameters.**
   - Colour and Size are already there.
   - Pick the Colour or Size tile, then **New Colour** / **New Size**: each value has a short code, such as Black **BK**, White **WH** or 24L **24L**.
   - The code goes into each variant's code, so keep it short.
   - A value on variants can be switched off but not deleted; a value never used can be deleted.
   - **Add a parameter** (Width, GSM, Count…) adds another tile; tick it for a category on Item Categories.
2. **Masters → Item Categories** (Raw Materials only).
   - In a sub-category's **Colours & sizes** column, choose what its items come in. For example: Buttons & Fasteners in Colour and Size, Fabric and Thread in Colour.
   - A new fabric or thread picks its colour here, never in a typed Colour box. If its category has no colours set yet, the New Item form says so and links here. Fabric and thread items saved earlier with a typed colour keep that box when edited.
   - **Colours & sizes for all**, in the Raw Materials heading, sets them for every sub-category that has none of its own. Such a sub-category shows them as "Colour, Size (all)".
   - Finished goods take their colours and sizes from their style, and fixed assets are tagged one by one, so neither has this setting.

## Making an item's variants

1. Add the item as usual (Items & Products → New Item), filed under a sub-category that has colours or sizes. The form shows a **Colours & sizes** panel.
2. Tick its colours and sizes. The panel says how many variants that makes: 2 colours × 1 size = 2 variants.
3. Press **Save item**. The item and its variants are made together, and its **Variants** window opens on them, coded BUT-048/BK-18L and so on. Each variant takes the item's unit, HSN, rate, sticker settings and buying units.
4. Leaving everything unticked makes one plain item. Its colours and sizes can still be ticked later.
5. Later, open the window from the **"6 variants"** button beside the item:
   - tick more colours or sizes to add variants;
   - **Switch off** a variant to stop offering it, keeping its stock and history.

## The rules

- **The parent item holds no stock.** Its stock is its variants'. Every receipt, issue, transfer, job-work challan, dispatch and count is made against a variant, and the system refuses stock booked to the parent.
  - Item pickers on purchase, store, job-work, requisition, BOM, MO and Sampling screens list the variants, not the parent.
  - A purchase order or BOM line on the parent is refused with "pick one of its variants".
- **No duplicates:**
  - a colour-and-size combination is made once;
  - a value already on variants stays ticked;
  - a parameter its variants use stays on the category.
- **An item that already has stock or orders of its own** can't take variants. Set up a new item for its colours and sizes.
- **Fabric and thread set up one colour per item** keep working as before. Once colours are ticked on the form, the typed Colour box steps aside: the variants' colours are the item's.
- **Renaming:**
  - renaming an item renames its variants;
  - renaming a colour or size shows on its variants, and codes already given out stay.

## Entering opening stock

Opening Stock → Raw Materials → pick the category, then the item. For an item with variants, a **grid** opens:
- its colours run down and its sizes run across;
- type a quantity in each cell and a rate for each colour;
- empty cells are left out.

Each cell is saved as its own variant's line.

On an Excel sheet, give the variant's own **Item Code** (BUT-048/BK-18L), or the item's name with its **Colour** and **Size**. The Raw Materials template has a Size column for this. The item's name alone is refused, since the item itself holds no stock.

## Customers' material as opening stock (1 Dec 2026)

Material a customer has left in our store for job work (their fabric, trims, cut panels or garments) can be entered as opening stock **as theirs**:

- In Step 2, **Stock details → Customer**, pick the customer. It is blank by default, which means our own stock. Fixed Assets have no Customer box.
- With a customer picked, no rate is asked: their material comes in at **₹0**, is **never valued** and never counts in our stock value or the books.
- Review (Step 3) and Saved (Step 4) name the customer.
- On an Excel sheet, the last column, **Customer**, takes the customer's name or code. A rate on a customer's row is refused.
- Their stock is kept apart from ours, customer by customer, even in the same store and for the same item. It can't be earmarked for one of our brands.
- **Where to see it:**
  - Brand Stock → **Customers' material**, with a customer filter and quantities only;
  - Stock (Whose and Customer filters);
  - Stock Documents (customer filter);
  - the Opening Stock list (Whose column and filter);
  - the Job Work In Stock report.
- A correction may change a customer's line's quantity, never give it a rate. **Set rate** is refused on it. A reversal takes each owner's stock out of their own balance.

## Reports

**Stock Summary** has a **Size** column, a **Size** filter, and **Item & its variants**: pick a parent to see every one of its colours and sizes.

Every other report already lists variants one by one, by code, with their colour and size beside the name.

## Checks

On the demo only:
- `tools/check-item-variants.ts` switches off its own test data when it finishes.
- `tools/check-opening-customer.ts` covers customers' opening stock.
