# Inventory reports

Reports → **Inventory** has nine reports (30 Nov 2026). There used to be eighteen. Where two looked at one subject from different sides, they are now one report with a **tab** for each side. Each tab keeps its own columns, filters, totals, Excel and PDF, so no figure was lost. An old report's link or bookmark still opens, on its tab.

## The nine reports

| Report | Tabs | It took in |
|---|---|---|
| **Stock Summary** | one table | Stock Summary, Fabric Stock (choose What = Fabric; filters for brand, design no., colour and cost centre) |
| **Inventory Matrix: Company, Brands & Cost Centres** | By brand · By cost centre · Brand × cost centre | Inventory Matrix |
| **Stock Movement Register** | Movement by item · FIFO exceptions | Stock Movement Summary, FIFO Exceptions |
| **Item Stock Ledger** | Ledger · Packets on hand | Item Stock Ledger, Packet Balances |
| **Stock Ageing & Reorder Analysis** | Ageing · Reorder | Stock Ageing & Slow-Moving, Reorder & Low Stock |
| **Material Consumption & Requisition Analysis** | Consumption · Requisition fulfilment | Material Issues & Consumption, Requisition Fulfilment |
| **Job Work & Customer Material Reconciliation** | At job workers · Customer material · Customer orders: ready to close? | Job Work Material, Customer Material, Job-Work Orders: Customer Material |
| **Stock Audit & Reconciliation** | Count variance · Ledger checks | Stock Count Variance, Stock Reconciliation |
| **GST ITC-04** | Table 4: Sent · Table 5A: Received back · Table 5B: Sent on | ITC-04 Tables 4, 5A and 5B |

## Brand, store and cost centre

- **A store** is where stock is.
- **A brand** is whose it is: central stock, or a brand's earmark. Moving stock between stores or process floors never changes the brand.
- **A cost centre** is a department. It **holds** what is on its own process floor and **consumes** what is issued to it against its requisitions, less what it returns. Stock in a store belongs to no cost centre until it is issued.

The Inventory Matrix shows all three. Its totals, Stock Summary's, the Movement Register's closing value and Ageing's all equal the closing stock the books carry. Fixed assets are not stock and are left out of all of them.

## On every report screen (every module)

- **Sort:** click a column heading: biggest first for figures, A to Z for words. Click again to turn it round, and a third time to clear it. A bill's lines stay together, and month totals come back when the sort is cleared.
- **Columns:** the **Columns** button hides or shows columns. The choice is kept for that report on that computer, and the PDF follows it. Excel always has every column.
- **Pages:** long reports show 100 at a time. The grand total always covers every row, and print and Excel carry every row.
- **Documents:** a document number in blue opens its printed copy (Enter does the same from the keyboard).

## What the figures now mean

These were corrected on 30 Nov 2026:

- **Movement:**
  - A return from the floor comes off **Issued**.
  - A customer's return or a cancelled challan comes off **Despatched**.
  - Cutting and finished goods are **Made in Production**.
  - Moving stock between brands is **Brand Reallocation**, which nets to nought across the company.
  - Every row adds up: opening, plus everything in, less issued and despatched, equals closing.
- **Consumption** is net of floor returns, and agrees with the Matrix and the Movement Register.
- **Free and reserved** are today's figures, so they are blank for a past date.
- **Ageing:** stock under 90 days old that hasn't been used yet is **New, not used yet**, not idle.
- **Reorder** works from usable stock only: first quality, in a store goods are issued from.
- **Requisition fulfilment:**
  - Requisitions waiting for approval, rejected or cancelled are not counted as owed or late.
  - Late is measured to the issue that completed the line.
- **Ledger checks:** the last figure is **Dated after today**, which is all it can measure: the books take closing stock from the same ledger.

## Checks

`tools/check-inventory-reports.ts` reads only, and refuses any database but the demo. It checks that:
- every old report address still opens;
- every report and tab runs;
- the totals agree with the books;
- consumption agrees three ways;
- every movement row adds up.
