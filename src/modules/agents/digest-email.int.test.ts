import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDate } from "@/modules/inventory/rules";
import {
  notificationPreferences,
  saveNotificationPreferences,
} from "@/modules/notifications/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { setEmailTransport, type EmailMessage } from "@/server/email/transport";
import { createTenant } from "../../../test/support/factories";
import { weeklyAgentDigest } from "./digest";
import { nextMonday } from "./digest-rules";
import { runAgentNow, updateAgent } from "./service";

/** The weekly agent summary by email, for those who ask (ADR-255). */

let ctx: TenantContext;
const sent: EmailMessage[] = [];

beforeAll(async () => {
  ({ ctx } = await createTenant("digest-email"));
  await updateAgent(ctx, "DAILY_CLOSE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  await runAgentNow(ctx, "DAILY_CLOSE");
});

afterAll(() => setEmailTransport(null));

describe("weekly summary by email", () => {
  it("is off by default and kept apart from the in-app choice", async () => {
    const before = (await notificationPreferences(ctx)).find(
      (p) => p.kind === "AGENT_WEEKLY_DIGEST",
    );
    expect(before).toMatchObject({ inApp: true, email: false });
    // Only some kinds can go by email.
    expect((await notificationPreferences(ctx)).find((p) => p.kind === "AGENT_HEALTH")?.email).toBe(
      null,
    );
    const all = (await notificationPreferences(ctx)).map((p) => p.kind);
    await saveNotificationPreferences(ctx, {
      on: all,
      email: ["AGENT_WEEKLY_DIGEST", "AGENT_HEALTH"],
    });
    const after = await notificationPreferences(ctx);
    expect(after.find((p) => p.kind === "AGENT_WEEKLY_DIGEST")).toMatchObject({
      inApp: true,
      email: true,
    });
    expect(after.find((p) => p.kind === "AGENT_HEALTH")?.email).toBe(null);
  });

  it("sends nothing while no email provider is connected", async () => {
    setEmailTransport(null);
    const monday = nextMonday(businessDate(ctx.timeZone));
    const r = await weeklyAgentDigest(ctx.organizationId, monday);
    expect(r).toMatchObject({ notified: 1, emailed: 0 });
  });

  it("sends it once a week in the person's language, with the in-app notice", async () => {
    setEmailTransport({ send: async (m) => void sent.push(m) });
    await getDb().user.update({ where: { id: ctx.userId }, data: { locale: "ar" } });
    const next = nextMonday(nextMonday(businessDate(ctx.timeZone)));
    expect(await weeklyAgentDigest(ctx.organizationId, next)).toMatchObject({ emailed: 1 });
    expect(sent).toHaveLength(1);
    const user = await getDb().user.findUniqueOrThrow({ where: { id: ctx.userId } });
    expect(sent[0]).toMatchObject({ to: user.email });
    expect(sent[0]!.subject).toContain("وكلاؤك الأسبوع الماضي");
    expect(sent[0]!.html).toContain('dir="rtl"');
    expect(sent[0]!.text).toContain(`/o/${ctx.organizationSlug}/agents/week?week=`);
    // The same week again: no second email.
    expect(await weeklyAgentDigest(ctx.organizationId, next)).toMatchObject({ emailed: 0 });
    expect(sent).toHaveLength(1);
  });
});
