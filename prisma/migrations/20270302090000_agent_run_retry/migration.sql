-- A scheduled run that failed unexpectedly is tried once more an hour later (ADR-213).
ALTER TYPE "AgentRunTrigger" ADD VALUE 'RETRY';
