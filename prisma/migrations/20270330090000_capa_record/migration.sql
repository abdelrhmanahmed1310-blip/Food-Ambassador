-- CAPA record (ADR-302): containment, root-cause method, preventive actions,
-- effectiveness check and closure approval for P1 issues. Additive only.
ALTER TABLE "non_conformances" ADD COLUMN "containment" TEXT,
ADD COLUMN "contained_at" TIMESTAMPTZ(3),
ADD COLUMN "contained_by_user_id" UUID,
ADD COLUMN "rca_method" VARCHAR(16),
ADD COLUMN "rca_detail" JSONB,
ADD COLUMN "effectiveness_result" VARCHAR(16),
ADD COLUMN "effectiveness_note" TEXT,
ADD COLUMN "effectiveness_checked_at" TIMESTAMPTZ(3),
ADD COLUMN "effectiveness_checked_by_user_id" UUID,
ADD COLUMN "closure_requested_at" TIMESTAMPTZ(3),
ADD COLUMN "closure_requested_by_user_id" UUID,
ADD COLUMN "closure_request_note" TEXT;

ALTER TABLE "corrective_actions" ADD COLUMN "kind" VARCHAR(12) NOT NULL DEFAULT 'CORRECTIVE';

-- Hand-written (ADR-302) --------------------------------------------------------
ALTER TABLE "non_conformances" ADD CONSTRAINT "non_conformances_capa_check" CHECK (
  ("rca_method" IS NULL OR "rca_method" IN ('FIVE_WHYS', 'FISHBONE', 'PARETO', 'FMEA', 'PDCA', 'DMAIC', 'OTHER'))
  AND ("effectiveness_result" IS NULL OR "effectiveness_result" IN ('EFFECTIVE', 'NOT_EFFECTIVE'))
  AND (("containment" IS NULL) = ("contained_at" IS NULL))
  AND (("effectiveness_result" IS NULL) = ("effectiveness_checked_at" IS NULL))
  AND (("closure_requested_at" IS NULL) = ("closure_requested_by_user_id" IS NULL))
);
ALTER TABLE "corrective_actions" ADD CONSTRAINT "corrective_actions_kind_check"
  CHECK ("kind" IN ('CORRECTIVE', 'PREVENTIVE'));
