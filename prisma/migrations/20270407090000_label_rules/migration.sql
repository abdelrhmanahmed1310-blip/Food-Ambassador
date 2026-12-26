-- Label checks against labelling requirements (ADR-311). Additive only.
CREATE TABLE "label_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "requirement_id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "nutrient" VARCHAR(16),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "label_rules_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "label_rules_organization_id_id_key" ON "label_rules"("organization_id", "id");
CREATE INDEX "label_rules_organization_id_requirement_id_idx" ON "label_rules"("organization_id", "requirement_id");
ALTER TABLE "label_rules" ADD CONSTRAINT "label_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "label_rules" ADD CONSTRAINT "label_rules_organization_id_requirement_id_fkey" FOREIGN KEY ("organization_id", "requirement_id") REFERENCES "regulatory_requirements"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-311) --------------------------------------------------------
ALTER TABLE "label_rules" ADD CONSTRAINT "label_rules_check" CHECK (
  "kind" IN ('ARABIC_NAME', 'ARABIC_INGREDIENTS', 'INGREDIENT_LIST', 'NUTRIENT_DECLARED', 'PER_100_DECLARED', 'PER_PORTION_DECLARED')
  AND (("kind" = 'NUTRIENT_DECLARED') = ("nutrient" IS NOT NULL))
  AND ("nutrient" IS NULL OR "nutrient" IN ('energyKcal', 'energyKj', 'fat', 'saturatedFat', 'carbohydrate', 'sugars', 'fibre', 'protein', 'salt', 'sodium'))
);
-- One live check of a kind (and nutrient) per requirement.
CREATE UNIQUE INDEX "label_rules_live_key" ON "label_rules"("organization_id", "requirement_id", "kind", COALESCE("nutrient", ''))
  WHERE "archived_at" IS NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON "label_rules" TO fa_tenant;
ALTER TABLE "label_rules" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "label_rules" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
