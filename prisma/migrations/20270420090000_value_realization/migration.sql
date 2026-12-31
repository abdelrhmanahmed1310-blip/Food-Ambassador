-- Value Realization Center (ADR-322): improvement initiatives. Additive only.

CREATE TABLE "value_initiatives" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" VARCHAR(12) NOT NULL,
    "branch_id" UUID,
    "currency" CHAR(3) NOT NULL,
    "estimated_monthly" DECIMAL(19,4),
    "estimated_hours" DECIMAL(9,2),
    "status" VARCHAR(8) NOT NULL DEFAULT 'PLANNED',
    "started_on" DATE,
    "ended_on" DATE,
    "validated_monthly" DECIMAL(19,4),
    "validated_hours" DECIMAL(9,2),
    "evidence" TEXT,
    "validated_by_user_id" UUID,
    "validated_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "value_initiatives_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "value_initiatives_organization_id_status_idx" ON "value_initiatives"("organization_id", "status");

ALTER TABLE "value_initiatives" ADD CONSTRAINT "value_initiatives_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-322) --------------------------------------------------------
ALTER TABLE "value_initiatives" ADD CONSTRAINT "value_initiatives_check" CHECK (
  "category" IN ('FOOD_COST','PROCUREMENT','WASTE','INVENTORY','REVENUE','MARGIN','ADMIN_TIME','COMPLIANCE','RISK','AUDIT','OTHER')
  AND "status" IN ('PLANNED','ACTIVE','ENDED')
  AND ("status" = 'PLANNED' OR "started_on" IS NOT NULL)
  AND (("status" = 'ENDED') = ("ended_on" IS NOT NULL))
  AND ("ended_on" IS NULL OR "ended_on" >= "started_on")
  -- Validated means evidence, a person other than its author, and a time.
  AND (("validated_at" IS NULL AND "validated_by_user_id" IS NULL AND "validated_monthly" IS NULL AND "validated_hours" IS NULL)
    OR ("validated_at" IS NOT NULL AND "validated_by_user_id" IS NOT NULL AND "evidence" IS NOT NULL
        AND "validated_by_user_id" <> "created_by_user_id"
        AND ("validated_monthly" IS NOT NULL OR "validated_hours" IS NOT NULL)))
  AND ("estimated_monthly" IS NULL OR "estimated_monthly" >= 0) AND ("validated_monthly" IS NULL OR "validated_monthly" >= 0)
  AND ("estimated_hours" IS NULL OR "estimated_hours" >= 0) AND ("validated_hours" IS NULL OR "validated_hours" >= 0)
);
GRANT SELECT, INSERT, UPDATE ON "value_initiatives" TO fa_tenant;
ALTER TABLE "value_initiatives" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "value_initiatives" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
