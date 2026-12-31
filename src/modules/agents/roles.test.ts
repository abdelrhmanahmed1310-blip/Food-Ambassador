import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/i18n/messages/en.json";
import { PERMISSIONS } from "@/modules/access/permissions";
import { ROLE_KEYS, ROLES, roleOfAgent } from "./roles";
import { AGENT_KINDS } from "./rules";

/** The agent role catalogue (ADR-324). */

describe("agent roles (ADR-324)", () => {
  it("has 18 roles and puts every task agent under exactly one", () => {
    expect(ROLE_KEYS).toHaveLength(18);
    for (const kind of AGENT_KINDS) {
      expect(ROLE_KEYS.filter((k) => ROLES[k].agents.includes(kind))).toHaveLength(1);
      expect(ROLES[roleOfAgent(kind)].agents).toContain(kind);
    }
    expect(ROLE_KEYS.filter((k) => ROLES[k].agents.length === 0)).toEqual([
      "MARKETING",
      "PRODUCT_DEVELOPMENT",
      "BUSINESS_DEVELOPMENT",
      "QUALITY",
      "MAINTENANCE",
    ]);
  });

  it("links only to pages that exist, behind real permissions, with a name in the text", () => {
    const root = join(process.cwd(), "src/app/o/[orgSlug]");
    const areas = en.agentRoles.areas as Record<string, string>;
    for (const key of ROLE_KEYS) {
      expect(en.agentRoles.roles[key].name).toBeTruthy();
      for (const a of ROLES[key].areas) {
        expect(existsSync(join(root, a.path, "page.tsx")), a.path).toBe(true);
        expect(PERMISSIONS).toContain(a.permission);
        expect(areas[a.key], a.key).toBeTruthy();
      }
    }
  });
});
