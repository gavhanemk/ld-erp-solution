-- A piece's serial (the last part of LDCM-SH-2701-BL-M-2612-000457) comes from garment_code_seq, one counter
-- for every piece of every style (23 Dec 2026). The owner: the system is not live yet, so tags start afresh.
-- Where no piece has been tagged at all, the counter starts again at 1, so the first piece is 000001.
-- Where any piece is tagged, nothing changes: a serial is never given twice.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "garments") THEN
    PERFORM setval('"garment_code_seq"', 1, false);
  END IF;
END
$$;
