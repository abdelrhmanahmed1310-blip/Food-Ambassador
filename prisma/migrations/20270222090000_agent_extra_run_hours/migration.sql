-- ADR-191: agents that may run more than once a day.
ALTER TABLE "agents" ADD COLUMN "extra_run_hours" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "agents" ADD CONSTRAINT "agents_extra_run_hours_check"
  CHECK (cardinality("extra_run_hours") <= 3 AND 0 <= ALL("extra_run_hours") AND 23 >= ALL("extra_run_hours"));
