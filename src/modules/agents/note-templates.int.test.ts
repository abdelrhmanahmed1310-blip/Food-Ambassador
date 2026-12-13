import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentControls, setAgentNoteTemplates } from "./service";

/** Quick notes on agent proposals (ADR-198). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("note-templates"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("quick notes (ADR-198)", () => {
  it("keeps one per line, drops blanks, duplicates and contact details", async () => {
    expect((await agentControls(ctx)).noteTemplates).toEqual([]);
    const saved = await setAgentNoteTemplates(
      ctx,
      "  Checking with Mill Co \n\nDone by hand\nDone by hand\nCall 0501234567 first\n",
    );
    expect(saved).toEqual([
      "Checking with Mill Co",
      "Done by hand",
      expect.stringMatching(/^Call/),
    ]);
    expect(saved[2]).not.toContain("0501234567");
    expect((await agentControls(ctx)).noteTemplates).toEqual(saved);
    // Empty restores the built-in ones.
    expect(await setAgentNoteTemplates(ctx, "\n \n")).toEqual([]);
  });

  it("limits the count and length, and is for settings managers only", async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `Note ${i}`).join("\n");
    await expectAppError(setAgentNoteTemplates(ctx, eleven), "BUSINESS_RULE_VIOLATION");
    await expectAppError(setAgentNoteTemplates(ctx, "x".repeat(81)), "BUSINESS_RULE_VIOLATION");
    const buyer = (await addMember(ctx, "procurement", {}, "templates-buyer")).ctx;
    await expectAppError(setAgentNoteTemplates(buyer, "Hi"), "FORBIDDEN");
    // The database holds the count too.
    await expect(
      getDb().organization.update({
        where: { id: ctx.organizationId },
        data: { agentNoteTemplates: Array.from({ length: 11 }, (_, i) => `n${i}`) },
      }),
    ).rejects.toThrow();
  });
});
