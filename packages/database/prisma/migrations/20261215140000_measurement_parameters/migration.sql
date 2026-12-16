-- Masters → Measurement Parameters (owner, 15 Dec 2026): the measurement
-- points a sample's Measurements part picks from, with the garment types each
-- is for, a default tolerance and unit, and how to measure it.
--
-- Additive only: one new table, nothing else changes. A sample still keeps
-- each point by its name, so no existing row points here. Safe to apply
-- before the code that uses it.

-- CreateTable
CREATE TABLE "measurement_parameters" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "garmentTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "tolerance" DECIMAL(6,2),
    "unit" TEXT NOT NULL DEFAULT 'cm',
    "howToMeasure" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "measurement_parameters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "measurement_parameters_name_key" ON "measurement_parameters"("name");
