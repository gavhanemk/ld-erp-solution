# Purchase dashboard: numbers first (design)

Date: 11 Dec 2026. The owner asked for this ("charts users can't read; make it key figures, structured tables") and approved the sketch the same day. Branch: `fix/hover-slide-speed` (local).

## Why

The page had 7 charts: a donut, a treemap, a radar, lead-time bars, unit tiles, an area chart on two scales, and due bars. Users could not read them.

The category table stacked five units in every Quantity cell, which made the rows tall and mixed metres with pieces.

The home dashboard was already redone under the owner's rules on 9 Dec. This page follows the same rules:
- at most 3 charts;
- each chart has a one-line takeaway above it;
- one unit per chart;
- values are written on the bars;
- with no data, a plain line says where to fix it;
- everything else is figures or small tables.

## The page, top to bottom

1. **The header stays as it is**: Supplier, Category, period (7D / 30D / 90D / 1Y), refresh.
2. **To do now**: clickable tags for what needs doing today:
   - indent lines to order;
   - orders late and their value;
   - deliveries to bill and their value;
   - orders not sent;
   - open orders with no wanted-by date.
3. **Key figures**: 8 tiles, the home dashboard's `Figure`:
   - Value ordered, with the change on the previous period;
   - Goods received, Billed and Paid, each as a % of ordered;
   - Open orders, with the value still to arrive;
   - Late;
   - Received, not billed;
   - Delivered on time, with the average days to come.
4. **From indent to payment**: a table of Stage · Value · Orders/lines · % of ordered (with a bar). The stages are indent lines waiting, ordered, received, billed and paid.
5. **Category › Sub-category / Department › Category**: Items · Lines · Value (₹) · % of value (with a bar).
   - The Quantity column goes.
   - The tabs, Expand all and the total row stay.
6. **Quantity by unit**: a small table of Unit · Ordered · Received · Still to come · Value (₹), one row per unit.
7. **3 charts**, each with a takeaway:
   - **Buying over time**: value ordered against value received, as bars. This replaces the two-scale area chart.
   - **When the goods are due**: the existing bars. A bar opens its orders.
   - **Biggest suppliers**: the existing bars. A bar narrows the page to that supplier.
8. **Tables**:
   - Orders to chase, Price watch, Supplier scorecard and Most-ordered items, all as they are;
   - **How long goods take**, a new small table of days · orders, plus the average.

**Removed:** the donut, treemap, radar, lead-time bars, unit tiles, the pipeline steps card, the sparkline and the highlights line. Each is replaced by the figures and tables above.

## Decided along the way (owner can correct)

- **Shared parts.** `Figure`, `MiniTable`, `ChangeTag` and `ActionTag` move from the home dashboard to `components/dashboard/DashFigures.tsx`. Both dashboards use them, so there is one copy ("reuse, never duplicate"). `Figure` also takes a click, for the tiles that jump to Orders to chase.
- **Unused chart components** for this page are deleted, rather than left as dead code.
- **No server change.** Every figure is already in `/purchase/orders-dashboard`.

## Done when

- The browser check shows:
  - the to-do tags and the 8 figures;
  - the indent-to-payment table;
  - the category table without the Quantity column;
  - the unit table;
  - no more than 3 charts, each with a takeaway;
  - no pie, radar or treemap;
  - the five tables;
  - no sideways scroll on a phone.
- The home dashboard looks as before.
