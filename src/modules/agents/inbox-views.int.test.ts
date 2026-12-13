import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import {
  deleteInboxView,
  inboxViewQuery,
  listInboxViews,
  MAX_INBOX_VIEWS,
  saveInboxView,
} from "./inbox-views";

/** Saved inbox views (ADR-227). */

let ctx: TenantContext;
let other: TenantContext;
let jed: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-inbox-views", { timeZone: "UTC" }));
  jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  other = (await addMember(ctx, "branch_manager", {}, "views-other")).ctx;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("saved inbox views (ADR-227)", () => {
  it("saves a person's filters by name, replacing the same name, and lists only theirs", async () => {
    await saveInboxView(ctx, { name: "Jeddah safety", agent: "FOOD_SAFETY", branch: jed });
    await saveInboxView(ctx, { name: "Mine", mine: "1", kind: "" });
    await saveInboxView(ctx, { name: "Jeddah safety", agent: "FOOD_SAFETY", kind: "RAISE_NC" });
    const views = await listInboxViews(ctx);
    expect(views.map((v) => [v.name, v.filters])).toEqual([
      ["Jeddah safety", { agent: "FOOD_SAFETY", kind: "RAISE_NC" }],
      ["Mine", { mine: true }],
    ]);
    expect(inboxViewQuery(views[0].filters)).toBe("status=OPEN&agent=FOOD_SAFETY&kind=RAISE_NC");
    expect(await listInboxViews(other)).toEqual([]);
  });

  it("refuses no filters, wrong filters and too many views", async () => {
    await expectAppError(saveInboxView(ctx, { name: "Empty" }), "BUSINESS_RULE_VIOLATION");
    await expectAppError(
      saveInboxView(ctx, { name: "Bad", agent: "NOT_AN_AGENT" }),
      "VALIDATION_FAILED",
    );
    await expectAppError(saveInboxView(ctx, { name: "", mine: "1" }), "VALIDATION_FAILED");
    for (let i = (await listInboxViews(other)).length; i < MAX_INBOX_VIEWS; i++)
      await saveInboxView(other, { name: `View ${i}`, mine: "1" });
    await expectAppError(
      saveInboxView(other, { name: "One more", mine: "1" }),
      "BUSINESS_RULE_VIOLATION",
    );
  });

  it("removes only the person's own view", async () => {
    const [mine] = await listInboxViews(ctx);
    await expectAppError(deleteInboxView(other, mine.id), "NOT_FOUND");
    await expectAppError(deleteInboxView(ctx, "not-an-id"), "NOT_FOUND");
    await deleteInboxView(ctx, mine.id);
    expect((await listInboxViews(ctx)).map((v) => v.name)).toEqual(["Mine"]);
  });
});
