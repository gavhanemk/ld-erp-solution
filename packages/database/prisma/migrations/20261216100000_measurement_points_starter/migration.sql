-- Masters → Measurement Parameters starts with the standard points of a shirt
-- and a T-shirt (owner, 16 Dec 2026: "allow users to select predefined
-- measurement points from the master instead of typing them repeatedly"). They
-- are ordinary rows: edited, switched off or added to in Masters.
--
-- Data only: no table changes. Safe to apply before the code. A point the
-- company already named the same is kept as it is (ON CONFLICT DO NOTHING).

INSERT INTO "measurement_parameters"
  ("id", "name", "garmentTypes", "tolerance", "unit", "howToMeasure", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES
  ('mp-std-01', 'Chest ½', ARRAY['Shirt','T-Shirt'], 1, 'cm', 'Flat, 2.5 cm below the armhole, side seam to side seam.', 10, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-02', 'Waist ½', ARRAY['Shirt'], 1, 'cm', 'Flat, at the narrowest point of the body, side to side.', 20, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-03', 'Bottom ½', ARRAY['Shirt','T-Shirt'], 1, 'cm', 'Flat, along the hem, side seam to side seam.', 30, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-04', 'Front length from HPS', ARRAY['Shirt','T-Shirt'], 1, 'cm', 'From the high point of the shoulder straight down to the hem.', 40, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-05', 'Back length (centre back)', ARRAY['Shirt'], 1, 'cm', 'At centre back, from the collar seam down to the hem.', 50, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-06', 'Across shoulder', ARRAY['Shirt','T-Shirt'], 0.5, 'cm', 'From shoulder point to shoulder point, across the back.', 60, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-07', 'Across back', ARRAY['Shirt'], 0.5, 'cm', '12 cm below the collar seam, armhole seam to armhole seam.', 70, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-08', 'Sleeve length', ARRAY['Shirt','T-Shirt'], 0.5, 'cm', 'From the shoulder point along the sleeve to the cuff edge or sleeve hem.', 80, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-09', 'Armhole (straight)', ARRAY['Shirt','T-Shirt'], 0.5, 'cm', 'Straight, from the shoulder point to the underarm point.', 90, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-10', 'Biceps ½', ARRAY['Shirt','T-Shirt'], 0.5, 'cm', 'Flat, 2.5 cm below the armhole, across the sleeve.', 100, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-11', 'Cuff length (buttoned)', ARRAY['Shirt'], 0.5, 'cm', 'Cuff buttoned and laid flat, edge to edge.', 110, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-12', 'Cuff height', ARRAY['Shirt'], 0.3, 'cm', 'At the middle of the cuff, from the sleeve seam to the edge.', 120, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-13', 'Collar length (neckband)', ARRAY['Shirt'], 0.5, 'cm', 'Neckband opened flat, from button centre to the far end of the buttonhole.', 130, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-14', 'Collar point length', ARRAY['Shirt'], 0.3, 'cm', 'From the collar seam to the tip of the collar point.', 140, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-15', 'Collar band height (centre back)', ARRAY['Shirt'], 0.3, 'cm', 'At centre back, the height of the neckband.', 150, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-16', 'Sleeve opening ½', ARRAY['T-Shirt'], 0.5, 'cm', 'Flat, along the sleeve hem, edge to edge.', 160, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-17', 'Neck width', ARRAY['T-Shirt'], 0.5, 'cm', 'Seam to seam, between the two high points of the shoulder.', 170, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-18', 'Front neck drop', ARRAY['T-Shirt'], 0.3, 'cm', 'From the line between the high points down to the neck seam at centre front.', 180, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-19', 'Back neck drop', ARRAY['T-Shirt'], 0.3, 'cm', 'From the line between the high points down to the neck seam at centre back.', 190, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('mp-std-20', 'Neck rib width', ARRAY['T-Shirt'], 0.2, 'cm', 'The width of the neck rib, at centre back.', 200, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;
