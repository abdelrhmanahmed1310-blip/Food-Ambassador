import { describe, expect, it } from "vitest";
import {
  haccpSystemPrompt,
  parseHaccp,
  parseSop,
  sopContent,
  sopSystemPrompt,
} from "./ai-draft-rules";

const sop = {
  title: "Hand washing",
  purpose: "Clean hands.",
  scope: "",
  responsibilities: [" All staff ", ""],
  materials: [],
  steps: ["Wet hands", "Soap for [to be set] seconds"],
  monitoring: [],
  correctiveActions: [],
  records: [],
  verifyPoints: ["Washing time per local guidance"],
};

describe("AI draft rules (ADR-304)", () => {
  it("never lets the prompt claim regulation, and writes in the asked language", () => {
    expect(sopSystemPrompt("ar")).toContain("in Arabic");
    expect(sopSystemPrompt("en")).toContain("Never state a regulation");
    expect(haccpSystemPrompt("en")).toContain("Do not set critical limits");
  });

  it("reads an SOP reply, trims empties, and refuses one without steps or JSON", () => {
    expect(parseSop(JSON.stringify(sop))!.responsibilities).toEqual(["All staff"]);
    expect(parseSop(JSON.stringify({ ...sop, steps: [] }))).toBeNull();
    expect(parseSop("not json")).toBeNull();
  });

  it("writes the SOP with the AI notice first and the points to verify last", () => {
    const text = sopContent(parseSop(JSON.stringify(sop))!, "Hand washing for kitchen staff", "en");
    const lines = text.split("\n");
    expect(lines[0]).toMatch(/^AI draft/);
    expect(text).toContain("Request: Hand washing for kitchen staff");
    expect(text).toContain("1. Wet hands\n2. Soap for [to be set] seconds");
    expect(text).not.toContain("Scope");
    expect(lines.at(-1)).toBe("- Washing time per local guidance");
    expect(sopContent(parseSop(JSON.stringify(sop))!, "x", "ar")).toMatch(
      /^مسودة بالذكاء الاصطناعي/,
    );
  });

  it("drops hazards that point to no step and holds scores to 1–5", () => {
    const d = parseHaccp(
      JSON.stringify({
        scope: "Soup",
        intendedUse: "",
        steps: [{ name: "Cook", description: "" }],
        hazards: [
          {
            step: 1,
            type: "BIOLOGICAL",
            description: "Survival",
            likelihood: 0,
            severity: 8,
            controlMeasures: "",
          },
          {
            step: 2,
            type: "PHYSICAL",
            description: "Nowhere",
            likelihood: 1,
            severity: 1,
            controlMeasures: "",
          },
        ],
        verifyPoints: [],
      }),
    )!;
    expect(d.hazards).toEqual([
      {
        step: 1,
        type: "BIOLOGICAL",
        description: "Survival",
        likelihood: 1,
        severity: 5,
        controlMeasures: "",
      },
    ]);
    expect(
      parseHaccp(
        JSON.stringify({ scope: "x", intendedUse: "", steps: [], hazards: [], verifyPoints: [] }),
      ),
    ).toBeNull();
  });
});
