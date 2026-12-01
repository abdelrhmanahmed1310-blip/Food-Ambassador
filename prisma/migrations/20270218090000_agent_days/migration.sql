-- ADR-179: agent-days switched on, a metered item a plan can price.
ALTER TABLE "usage_daily" DROP CONSTRAINT "usage_daily_metric_check";
ALTER TABLE "usage_daily" ADD CONSTRAINT "usage_daily_metric_check" CHECK ("metric" IN (
  'agent.runs', 'agent.actions', 'agent.approvals', 'ai.input_tokens', 'ai.output_tokens', 'mcp.calls',
  'agent.days_on'));
