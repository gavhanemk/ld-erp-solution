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

/** What `isExpenseLine` reads off a bill line's item, for a select. */
export const EXPENSE_CATEGORY_SELECT = {
  parentId: true,
  itemGroup: true,
  parent: { select: { itemGroup: true } },
} satisfies Prisma.ItemCategorySelect

/**
 * `EXPENSE_LINE`, on a line already read: a report row says Goods or Expense
 * by the same rule its filter and the two bill screens use (audit 14 Dec 2026:
 * Purchases by Item labelled a row by "no receipt", so goods billed straight
 * from the invoice were listed under Goods and called Expense).
 */
export function isExpenseLine(l: {
  grnLineId: string | null
  item: { category: { parentId: string | null; itemGroup: string | null; parent: { itemGroup: string | null } | null } | null }
  poLine: { po: { isService: boolean } } | null
}): boolean {
  if (l.grnLineId) return false
  const c = l.item.category
  const expenseHead = !!c && ((c.parentId === null && c.itemGroup === 'EXPENSES') || c.parent?.itemGroup === 'EXPENSES')
  return expenseHead || Boolean(l.poLine?.po.isService)
}
