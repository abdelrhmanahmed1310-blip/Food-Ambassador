import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FOLLOW_UP_EXAMPLES, FOLLOW_UP_FIELDS, PROPOSAL_CATALOG } from "./proposal-catalog";
import { AGENT_KINDS } from "./rules";

/** The proposal catalog for outside agents (ADR-259). */
describe("proposal catalog", () => {
  // mayDecide lists every proposal kind a person may decide; runKind lists the agents.
  const source = readFileSync(join(__dirname, "service.ts"), "utf8");
  const made = new Set([...source.matchAll(/case "([A-Z_]+)":/g)].map((m) => m[1]));

  it("describes every kind someone may decide", () => {
    const decided = [...made].filter((k) => !(AGENT_KINDS as readonly string[]).includes(k));
    expect(decided.length).toBeGreaterThan(10);
    expect(Object.keys(PROPOSAL_CATALOG).sort()).toEqual(decided.sort());
  });

  it("names only real agents, and every agent can have follow-ups", () => {
    for (const info of Object.values(PROPOSAL_CATALOG))
      for (const a of info.agents) expect(AGENT_KINDS).toContain(a);
    expect([...PROPOSAL_CATALOG.FOLLOW_UP.agents].sort()).toEqual([...AGENT_KINDS].sort());
  });

  it("gives examples within the field limits", () => {
    const max = Object.fromEntries(
      FOLLOW_UP_FIELDS.map((f) => [f.name, "maxLength" in f ? f.maxLength : 0]),
    );
    for (const e of FOLLOW_UP_EXAMPLES) {
      expect(e.title.length).toBeLessThanOrEqual(max.title);
      expect(e.body.length).toBeLessThanOrEqual(max.body);
    }
  });
});
