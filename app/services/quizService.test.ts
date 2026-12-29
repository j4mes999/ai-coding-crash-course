import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import {
  createQuiz,
  getAttemptById,
  getBestAttempt,
  recordAttempt,
  updateQuiz,
} from "./quizService";

function createQuizWithPassingScore(passingScore: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  const lesson = testDb
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: "Lesson", position: 1 })
    .returning()
    .get();
  return createQuiz(lesson.id, "Quiz", passingScore);
}

describe("quizService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("getBestAttempt", () => {
    it("returns the highest-scoring attempt", () => {
      const quiz = createQuizWithPassingScore(0.6);
      recordAttempt(base.user.id, quiz.id, 0.4, false);
      const best = recordAttempt(base.user.id, quiz.id, 0.8, true);
      recordAttempt(base.user.id, quiz.id, 0.6, true);

      expect(getBestAttempt(base.user.id, quiz.id)).toEqual(best);
    });

    it("returns undefined when the student has no attempts", () => {
      const quiz = createQuizWithPassingScore(0.6);

      expect(getBestAttempt(base.user.id, quiz.id)).toBeUndefined();
    });

    it.each([
      { score: 0.65, stored: false, passed: true, when: "above" },
      { score: 0.6, stored: false, passed: true, when: "equal to" },
      { score: 0.5, stored: true, passed: false, when: "below" },
    ])(
      "is passed=$passed for a score $when the passing score, though stored as $stored",
      ({ score, stored, passed }) => {
        const quiz = createQuizWithPassingScore(0.6);
        const attempt = recordAttempt(base.user.id, quiz.id, score, stored);

        expect(getBestAttempt(base.user.id, quiz.id)?.passed).toBe(passed);
        // Judged on read: the stored attempt is not rewritten
        expect(getAttemptById(attempt.id)).toEqual(attempt);
      }
    );

    it("follows the quiz's current passing score when it changes", () => {
      const quiz = createQuizWithPassingScore(0.6);
      recordAttempt(base.user.id, quiz.id, 0.7, true);

      updateQuiz(quiz.id, null, 0.8);

      expect(getBestAttempt(base.user.id, quiz.id)?.passed).toBe(false);
    });
  });
});
