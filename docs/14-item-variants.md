# Item variants: colours and sizes

From 30 Nov 2026, one item can come in many colours and sizes, each kept as its own variant with its own code and stock. It works as RM0186/BK did in the old ERP.

## Setting it up (once)

1. **Masters → Parameters.**
   - Colour and Size are already there.
   - Add the values you use, each with a short code: Black **BK**, White **WH**, 24L **24L**.
   - The code goes into each variant's code, so keep it short.
2. **Masters → Item Categories.**
   - In a sub-category's **Colours & sizes** column, choose what its items come in. For example: Buttons & Fasteners in Colour and Size, Fabric in Colour.
   - A sub-category with none set takes its main category's.

## Making an item's variants

1. Add the item as usual (Items & Products → New Item), filed under a sub-category that has colours or sizes. Its **Variants** window opens as soon as it is saved.
2. Tick its colours and sizes. The window shows every code it is about to make: 3 colours × 2 sizes = 6 variants, BUT-048/BK-18L to BUT-048/WH-24L.
3. Press **Make variants**. Each variant takes the item's unit, HSN, rate, sticker settings and buying units. Its own stock levels are set in the Items list.
4. Later, open the window from the **"6 variants"** button beside the item:
   - tick more colours or sizes to add variants;
   - **Switch off** a variant to stop offering it, keeping its stock and history.

## The rules

- **The parent item holds no stock.** Its stock is its variants'. Every receipt, issue, transfer, job-work challan, dispatch and count is made against a variant, and the system refuses stock booked to the parent.
  - Item pickers on purchase, store, job-work, requisition, BOM and MO screens list the variants, not the parent.
  - A purchase order or BOM line on the parent is refused with "pick one of its variants".
- **No duplicates:**
  - a colour-and-size combination is made once;
  - a value already on variants stays ticked;
  - a parameter its variants use stays on the category.
- **An item that already has stock or orders of its own** can't take variants. Set up a new item for its colours and sizes.
- **Existing items** set up one colour per item (fabric, thread) are left as they are for now.
- **Renaming:**
  - renaming an item renames its variants;
  - renaming a colour or size shows on its variants, and codes already given out stay.

## Entering opening stock

Opening Stock → Raw Materials → pick the category, then the item. For an item with variants, a **grid** opens:
- its colours run down and its sizes run across;
- type a quantity in each cell and a rate for each colour;
- empty cells are left out.

Each cell is saved as its own variant's line.

## Reports

**Stock Summary** has a **Size** column, a **Size** filter, and **Item & its variants**: pick a parent to see every one of its colours and sizes.

Every other report already lists variants one by one, by code, with their colour and size beside the name.

## Checks

`tools/check-item-variants.ts` runs on the demo only, and switches off its own test data when it finishes.
