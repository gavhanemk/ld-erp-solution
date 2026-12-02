import type { Prisma } from '@prisma/client'

/**
 * Whether a supplier bill is an expense or a purchase of goods.
 *
 * Decided by what was bought — never by whether a goods receipt was picked.
 * The old rule, "no line came from a GRN", put a bill for collar bones booked
 * straight from the supplier's invoice onto the Expenses screen and took it
 * off Purchase Bills, though collar bones are goods all the same.
 *
 * An expense line bills an expense head (an item filed under the Expenses
 * group of categories) or a line of a service order, and was never received.
 * A bill is an expense when every line is one, or when it bills a job
 * worker's challan. Everything else — any goods item on it, received or not —
 * is a goods bill.
 */

/** An expense head's category: the Expenses main category, or one filed under it. */
const EXPENSE_CATEGORY: Prisma.ItemCategoryWhereInput = {
  OR: [{ parentId: null, itemGroup: 'EXPENSES' }, { parent: { itemGroup: 'EXPENSES' } }],
}

export const EXPENSE_LINE: Prisma.PurchaseInvoiceLineWhereInput = {
  grnLineId: null,
  OR: [{ item: { category: EXPENSE_CATEGORY } }, { poLine: { po: { isService: true } } }],
}

export const EXPENSE_BILL: Prisma.PurchaseInvoiceWhereInput = {
  OR: [{ jobWorkChallanId: { not: null } }, { lines: { every: EXPENSE_LINE } }],
}

export const GOODS_BILL: Prisma.PurchaseInvoiceWhereInput = { NOT: EXPENSE_BILL }

/** The goods lines of any bill: what "Purchases by Item" counts as goods. */
export const GOODS_LINE: Prisma.PurchaseInvoiceLineWhereInput = { NOT: EXPENSE_LINE }
