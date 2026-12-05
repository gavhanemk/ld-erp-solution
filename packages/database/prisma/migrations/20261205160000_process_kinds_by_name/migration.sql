-- What each process does, from its name, for the processes still "Other"
-- (5 Dec 2026). The 12 Oct migration did this for the processes on file then;
-- a database set up after it had every process "Other" — Cutting too — so no
-- routing could start with cutting and none could be saved. A process already
-- given a kind by hand keeps it. A check first, so "Cutting QC" is a check and
-- not a cutting.
UPDATE "operations" SET "kind" = 'QC'        WHERE "kind" = 'OTHER' AND "name" ~* '(\mqc\M|quality|inspection|audit|check)';
UPDATE "operations" SET "kind" = 'CUTTING'   WHERE "kind" = 'OTHER' AND "name" ~* 'cutting';
UPDATE "operations" SET "kind" = 'STITCHING' WHERE "kind" = 'OTHER' AND "name" ~* '(stitch|sewing)';
UPDATE "operations" SET "kind" = 'FINISHING' WHERE "kind" = 'OTHER' AND "name" ~* '(finish|ironing|pressing)';
UPDATE "operations" SET "kind" = 'PACKING'   WHERE "kind" = 'OTHER' AND "name" ~* 'packing';
