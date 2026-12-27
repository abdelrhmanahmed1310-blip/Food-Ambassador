import { describe, expect, it } from "vitest";
import { parseMaterial, questionSchema, scoreQuiz } from "./material-rules";

describe("course material and quizzes (ADR-313)", () => {
  it("reads a question from a form, keeping the correct option after dropping empty ones", () => {
    expect(
      questionSchema.parse({
        prompt: "Where?",
        option1: "A",
        option2: "",
        option3: "C",
        correct: "3",
      }),
    ).toEqual({ prompt: "Where?", options: ["A", "C"], correctOption: 1, explanation: undefined });
    expect(
      questionSchema.safeParse({ prompt: "Q", option1: "A", option2: "B", correct: "3" }).success,
    ).toBe(false);
    expect(questionSchema.safeParse({ prompt: "Q", option1: "A", correct: "1" }).success).toBe(
      false,
    );
  });

  it("scores exactly and passes at the pass mark", () => {
    const qs = [
      { id: "a", correctOption: 0 },
      { id: "b", correctOption: 1 },
      { id: "c", correctOption: 2 },
    ];
    expect(scoreQuiz(qs, { a: 0, b: 1, c: 0 }, 67)).toEqual({
      correctCount: 2,
      total: 3,
      scorePercent: "66.67",
      passed: false,
    });
    expect(scoreQuiz(qs, { a: 0, b: 1, c: 0 }, 66)).toMatchObject({ passed: true });
    expect(scoreQuiz([], {}, 50)).toMatchObject({ passed: false });
  });

  it("drops drafted questions whose answer is out of range", () => {
    const d = parseMaterial(
      JSON.stringify({
        content: "Wash hands before handling food.",
        questions: [
          {
            prompt: "When?",
            options: ["Before", "Never"],
            correctOption: 0,
            explanation: "Section 1",
          },
          { prompt: "Bad", options: ["A", "B"], correctOption: 4, explanation: "" },
        ],
        verifyPoints: [],
      }),
    );
    expect(d?.questions.map((q) => q.prompt)).toEqual(["When?"]);
    expect(parseMaterial("not json")).toBeNull();
  });
});
