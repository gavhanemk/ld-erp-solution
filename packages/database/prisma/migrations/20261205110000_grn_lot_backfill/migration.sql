-- Lot numbers for receipts made before automatic lots (5 Dec 2026, the
-- owner's "Replace all"): every receipt, in GRN number order from the first,
-- gets the lot it would have been given, L001, L002 and so on, and each
-- material on it a lot under that, -01, -02 (lib/lotNumber.ts has the rules).
--
-- Only the lot labels change: the receipt's lot, its lines' lots, the lot on
-- its stock ledger rows and on its stickers. No quantity, rate, date or
-- balance is touched, and no ledger row is added or removed. Every change is
-- written to lot_renumber_log, old lot beside new:
--   receipt row   grnLineId and itemId empty   the receipt's lot, with totals
--   line row      grnLineId set                that line's lot
--   material row  itemId set, grnLineId empty  ledger rows and stickers relabelled
--
-- Runs once: if lot_renumber_log already has rows it does nothing.

CREATE TABLE IF NOT EXISTS "lot_renumber_log" (
    "id" TEXT NOT NULL,
    "grnId" TEXT NOT NULL,
    "grnNumber" TEXT NOT NULL,
    "grnLineId" TEXT,
    "itemId" TEXT,
    "oldLot" TEXT,
    "newLot" TEXT,
    "ledgerRows" INTEGER NOT NULL DEFAULT 0,
    "stickers" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lot_renumber_log_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "lot_renumber_log_grnId_idx" ON "lot_renumber_log"("grnId");

DO $$
DECLARE
  fy_start   INT;
  company_id TEXT;
  g          RECORD;
  it         RECORD;
  l          RECORD;
  n          INT := 0;
  seq        INT;
  d          DATE;
  start_year INT;
  fy         TEXT;
  head       TEXT;
  receipt    TEXT;
  line_lot   TEXT;
  ledger_n   INT;
  sticker_n  INT;
BEGIN
  IF EXISTS (SELECT 1 FROM "lot_renumber_log") THEN
    RAISE NOTICE 'Receipt lots were already renumbered; nothing to do.';
    RETURN;
  END IF;

  SELECT id, "fyStartMonth" INTO company_id, fy_start FROM "company" LIMIT 1;
  fy_start := COALESCE(fy_start, 4);

  -- Each receipt's material lots, by item; and the receipt lots as they were.
  CREATE TEMP TABLE lot_map (grn_id TEXT, item_id TEXT, lot TEXT) ON COMMIT DROP;
  CREATE TEMP TABLE lot_old ON COMMIT DROP AS SELECT id, "lotNo" FROM "grn";

  -- Cleared first, so a new lot never meets an old one on the unique index
  -- part-way through.
  UPDATE "grn" SET "lotNo" = NULL WHERE "lotNo" IS NOT NULL;

  FOR g IN
    SELECT gr.id, gr."grnNumber", gr."grnDate", po."poNumber",
           COALESCE(substring(po."poNumber" FROM '(\d+)\D*$'), '0')::int::text AS po_run,
           COALESCE(substring(gr."grnNumber" FROM '(\d+)\D*$'), '0')::int::text AS grn_run
    FROM "grn" gr JOIN "purchase_orders" po ON po.id = gr."poId"
    ORDER BY gr."grnNumber", gr."createdAt"
  LOOP
    n := n + 1;

    -- The financial year of the receipt's date, in India's time: 26-27.
    d := ((g."grnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date;
    start_year := CASE WHEN EXTRACT(MONTH FROM d)::int >= fy_start THEN EXTRACT(YEAR FROM d)::int
                       ELSE EXTRACT(YEAR FROM d)::int - 1 END;
    fy := lpad((start_year % 100)::text, 2, '0') || '-' || lpad(((start_year + 1) % 100)::text, 2, '0');

    -- P<order no.>-G<receipt no.>-L<lot count>, padded to three, never cut.
    head := 'P'  || lpad(g.po_run,  GREATEST(3, length(g.po_run)),  '0')
         || '-G' || lpad(g.grn_run, GREATEST(3, length(g.grn_run)), '0')
         || '-L' || lpad(n::text,   GREATEST(3, length(n::text)),   '0');
    receipt := head || '-' || fy;

    -- Material numbers: the items accepted on the receipt, in the order of
    -- their order lines; then any item only its stock ledger still holds
    -- (taken off the receipt by an edit), so those rows keep a lot of this
    -- receipt too.
    seq := 0;
    FOR it IN
      SELECT x.item_id FROM (
        SELECT l2."itemId" AS item_id, 0 AS grp,
               MIN(COALESCE(pl."sortOrder", 2147483647)) AS ord, MIN(l2.id) AS tie
        FROM "grn_lines" l2 LEFT JOIN "purchase_order_lines" pl ON pl.id = l2."poLineId"
        WHERE l2."grnId" = g.id AND l2."acceptedQty" > 0
        GROUP BY l2."itemId"
        UNION ALL
        SELECT s."itemId", 1, 0, MIN(s."createdAt")::text
        FROM "stock_ledger" s
        WHERE s."referenceId" = g.id AND s."referenceType" LIKE 'GRN%'
          AND NOT EXISTS (SELECT 1 FROM "grn_lines" l3
                          WHERE l3."grnId" = g.id AND l3."itemId" = s."itemId" AND l3."acceptedQty" > 0)
        GROUP BY s."itemId"
      ) x
      ORDER BY x.grp, x.ord, x.tie
    LOOP
      seq := seq + 1;
      INSERT INTO lot_map VALUES
        (g.id, it.item_id, head || '-' || lpad(seq::text, GREATEST(2, length(seq::text)), '0') || '-' || fy);
    END LOOP;

    -- The receipt's own lot.
    INSERT INTO "lot_renumber_log" ("id", "grnId", "grnNumber", "oldLot", "newLot")
    VALUES ('lotlog_' || g.id, g.id, g."grnNumber", (SELECT "lotNo" FROM lot_old WHERE id = g.id), receipt);
    UPDATE "grn" SET "lotNo" = receipt, "lotSeq" = seq WHERE id = g.id;

    -- Each line: its material's lot; none where nothing was accepted.
    FOR l IN SELECT id, "itemId", "acceptedQty", "batchNumber" FROM "grn_lines" WHERE "grnId" = g.id LOOP
      line_lot := CASE WHEN l."acceptedQty" > 0
                       THEN (SELECT lot FROM lot_map WHERE grn_id = g.id AND item_id = l."itemId") END;
      INSERT INTO "lot_renumber_log" ("id", "grnId", "grnNumber", "grnLineId", "itemId", "oldLot", "newLot")
      VALUES ('lotlog_' || l.id, g.id, g."grnNumber", l.id, l."itemId", l."batchNumber", line_lot);
      UPDATE "grn_lines" SET "batchNumber" = line_lot WHERE id = l.id;
    END LOOP;

    -- Each material: its stock ledger rows (the label only) and its stickers,
    -- with any cut from them.
    FOR it IN SELECT item_id, lot FROM lot_map WHERE grn_id = g.id LOOP
      UPDATE "stock_ledger" SET "batchNumber" = it.lot
      WHERE "referenceId" = g.id AND "referenceType" LIKE 'GRN%' AND "itemId" = it.item_id;
      GET DIAGNOSTICS ledger_n = ROW_COUNT;

      WITH RECURSIVE pk AS (
        SELECT p.id FROM "stock_packages" p
        WHERE p."itemId" = it.item_id
          AND (p."grnLineId" IN (SELECT id FROM "grn_lines" WHERE "grnId" = g.id)
               OR (p."sourceType" = 'GRN' AND p."sourceId" = g.id))
        UNION
        SELECT c.id FROM "stock_packages" c JOIN pk ON c."parentId" = pk.id
      )
      UPDATE "stock_packages" SET "lotNo" = it.lot WHERE id IN (SELECT id FROM pk);
      GET DIAGNOSTICS sticker_n = ROW_COUNT;

      INSERT INTO "lot_renumber_log" ("id", "grnId", "grnNumber", "itemId", "newLot", "ledgerRows", "stickers")
      VALUES ('lotlog_' || g.id || '_' || it.item_id, g.id, g."grnNumber", it.item_id, it.lot, ledger_n, sticker_n);
    END LOOP;

    UPDATE "lot_renumber_log" r SET
      "ledgerRows" = (SELECT COALESCE(SUM(m."ledgerRows"), 0) FROM "lot_renumber_log" m
                      WHERE m."grnId" = g.id AND m."grnLineId" IS NULL AND m."itemId" IS NOT NULL),
      "stickers"   = (SELECT COALESCE(SUM(m."stickers"), 0) FROM "lot_renumber_log" m
                      WHERE m."grnId" = g.id AND m."grnLineId" IS NULL AND m."itemId" IS NOT NULL)
    WHERE r.id = 'lotlog_' || g.id;
  END LOOP;

  -- The lot count carries on from the last lot given here.
  IF company_id IS NOT NULL THEN
    INSERT INTO "number_series" ("id", "companyId", "docType", "prefix", "separator", "financialYear", "lastNumber", "padding")
    VALUES ('lotseries_' || company_id, company_id, 'LOT', 'L', '-', '', n, 3)
    ON CONFLICT ("companyId", "docType", "financialYear") DO UPDATE SET "lastNumber" = EXCLUDED."lastNumber";
  END IF;

  RAISE NOTICE 'Lots given to % receipts.', n;
END $$;
