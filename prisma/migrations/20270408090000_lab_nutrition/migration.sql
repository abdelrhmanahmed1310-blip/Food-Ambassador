-- Lab-measured nutrition (ADR-312): a lab result may name the nutrient it measures,
-- and a nutrition profile may come from a lab sample. Additive only.
ALTER TABLE "lab_results" ADD COLUMN "nutrient" VARCHAR(16);
ALTER TABLE "nutrition_profiles" ADD COLUMN "lab_sample_id" UUID;
ALTER TABLE "nutrition_profiles" ADD CONSTRAINT "nutrition_profiles_organization_id_lab_sample_id_fkey" FOREIGN KEY ("organization_id", "lab_sample_id") REFERENCES "lab_samples"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-312) --------------------------------------------------------
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_nutrient_check" CHECK (
  "nutrient" IS NULL OR "nutrient" IN ('energyKcal', 'energyKj', 'fat', 'saturatedFat', 'carbohydrate', 'sugars', 'fibre', 'protein', 'salt', 'sodium')
);
ALTER TABLE "nutrition_profiles" ADD CONSTRAINT "nutrition_profiles_lab_sample_check" CHECK (
  "lab_sample_id" IS NULL OR "source" = 'LAB'
);
CREATE INDEX "nutrition_profiles_organization_id_lab_sample_id_idx" ON "nutrition_profiles"("organization_id", "lab_sample_id");
