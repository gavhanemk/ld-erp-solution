-- The Parameter Master and item variants (30 Nov 2026). Additive: new tables, three new item columns,
-- nothing dropped, no rows written. A variant is an item under its parent, so stock is per variant.

-- AlterTable
ALTER TABLE "items" ADD COLUMN     "parentItemId" TEXT,
ADD COLUMN     "size" TEXT,
ADD COLUMN     "variantKey" TEXT;

-- CreateTable
CREATE TABLE "parameters" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "parameters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parameter_values" (
    "id" TEXT NOT NULL,
    "parameterId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "parameter_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item_category_parameters" (
    "categoryId" TEXT NOT NULL,
    "parameterId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "item_category_parameters_pkey" PRIMARY KEY ("categoryId","parameterId")
);

-- CreateTable
CREATE TABLE "item_parameter_values" (
    "itemId" TEXT NOT NULL,
    "parameterId" TEXT NOT NULL,
    "valueId" TEXT NOT NULL,

    CONSTRAINT "item_parameter_values_pkey" PRIMARY KEY ("itemId","parameterId")
);

-- CreateIndex
CREATE UNIQUE INDEX "parameters_name_key" ON "parameters"("name");

-- CreateIndex
CREATE UNIQUE INDEX "parameters_code_key" ON "parameters"("code");

-- CreateIndex
CREATE UNIQUE INDEX "parameter_values_parameterId_name_key" ON "parameter_values"("parameterId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "parameter_values_parameterId_code_key" ON "parameter_values"("parameterId", "code");

-- CreateIndex
CREATE INDEX "item_parameter_values_valueId_idx" ON "item_parameter_values"("valueId");

-- CreateIndex
CREATE INDEX "items_parentItemId_idx" ON "items"("parentItemId");

-- CreateIndex
CREATE UNIQUE INDEX "items_parentItemId_variantKey_key" ON "items"("parentItemId", "variantKey");

-- AddForeignKey
ALTER TABLE "items" ADD CONSTRAINT "items_parentItemId_fkey" FOREIGN KEY ("parentItemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parameter_values" ADD CONSTRAINT "parameter_values_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "parameters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_category_parameters" ADD CONSTRAINT "item_category_parameters_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "item_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_category_parameters" ADD CONSTRAINT "item_category_parameters_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "parameters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_parameter_values" ADD CONSTRAINT "item_parameter_values_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_parameter_values" ADD CONSTRAINT "item_parameter_values_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "parameters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_parameter_values" ADD CONSTRAINT "item_parameter_values_valueId_fkey" FOREIGN KEY ("valueId") REFERENCES "parameter_values"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

