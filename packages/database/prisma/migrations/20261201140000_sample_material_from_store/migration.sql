-- A sample's material can come from what a main store already holds (source
-- STORE), as well as bought for it or sent by the buyer. It is our own stock,
-- so OWNED. Both checks are widened; no row changes and nothing else moves.
-- SAMPLE_MATERIAL_SOURCES in packages/shared lists the same three.
ALTER TABLE sample_materials DROP CONSTRAINT sample_material_source;
ALTER TABLE sample_materials ADD CONSTRAINT sample_material_source CHECK ("source" IN ('PURCHASE','BUYER_SUPPLIED','STORE'));

ALTER TABLE sample_materials DROP CONSTRAINT sample_material_source_owner;
ALTER TABLE sample_materials ADD CONSTRAINT sample_material_source_owner CHECK (
  ("source"='PURCHASE' AND "ownership"='OWNED')
  OR ("source"='BUYER_SUPPLIED' AND "ownership"='CUSTOMER_OWNED')
  OR ("source"='STORE' AND "ownership"='OWNED')
);
