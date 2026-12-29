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
import { computeResult, getScore } from "./quizScoringService";
import { getAttemptById } from "./quizService";

function createQuizWithQuestions(passingScore: number, questionCount: number) {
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
  const quiz = testDb
    .insert(schema.quizzes)
    .values({ lessonId: lesson.id, title: "Quiz", passingScore })
    .returning()
    .get();

  const questions = Array.from({ length: questionCount }, (_, i) => {
    const question = testDb
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz.id,
        questionText: `Question ${i + 1}`,
        questionType: schema.QuestionType.MultipleChoice,
        position: i + 1,
      })
      .returning()
      .get();
    const [right, wrong] = testDb
      .insert(schema.quizOptions)
      .values([
        { questionId: question.id, optionText: "Right", isCorrect: true },
        { questionId: question.id, optionText: "Wrong", isCorrect: false },
      ])
      .returning()
      .all();
    return { id: question.id, rightId: right.id, wrongId: wrong.id };
  });

  return { quiz, questions };
}

type Questions = ReturnType<typeof createQuizWithQuestions>["questions"];

/** Answers the first `correctCount` questions correctly and the rest wrongly. */
function answer(questions: Questions, correctCount: number) {
  return Object.fromEntries(
    questions.map((q, i) => [q.id, i < correctCount ? q.rightId : q.wrongId])
  );
}

const passingScoreCases = [
  { passingScore: 0.6, correct: 2, total: 5, passed: false, when: "below" },
  { passingScore: 0.6, correct: 3, total: 5, passed: true, when: "equal to" },
  { passingScore: 0.6, correct: 4, total: 5, passed: true, when: "above" },
  { passingScore: 0.8, correct: 3, total: 4, passed: false, when: "below" },
  { passingScore: 0.8, correct: 4, total: 5, passed: true, when: "equal to" },
  { passingScore: 0.8, correct: 5, total: 5, passed: true, when: "above" },
];

describe("quizScoringService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("computeResult", () => {
    it.each(passingScoreCases)(
      "returns and records passed=$passed for $correct/$total, $when a passing score of $passingScore",
      ({ passingScore, correct, total, passed }) => {
        const { quiz, questions } = createQuizWithQuestions(
          passingScore,
          total
        );

        const result = computeResult(
          base.user.id,
          quiz.id,
          answer(questions, correct)
        );

        expect(result.passed).toBe(passed);
        expect(getAttemptById(result.attemptId)?.passed).toBe(passed);
      }
    );

    it("grades on the score alone, regardless of the passing score", () => {
      const { quiz, questions } = createQuizWithQuestions(0.9, 10);

      const grades = [10, 9, 8, 7, 6, 5].map(
        (correct) =>
          computeResult(base.user.id, quiz.id, answer(questions, correct)).grade
      );

      expect(grades).toEqual(["A", "A", "B", "C", "D", "F"]);
    });

    it("leaves stored attempts as they were", () => {
      const { quiz, questions } = createQuizWithQuestions(0.6, 5);
      const stored = testDb
        .insert(schema.quizAttempts)
        .values({
          userId: base.user.id,
          quizId: quiz.id,
          score: 0.6,
          passed: false,
        })
        .returning()
        .get();

      computeResult(base.user.id, quiz.id, answer(questions, 3));

      expect(getAttemptById(stored.id)).toEqual(stored);
    });
  });

  describe("getScore", () => {
    it.each(passingScoreCases)(
      "returns passed=$passed for $correct/$total, $when a passing score of $passingScore",
      ({ passingScore, correct, total, passed }) => {
        const { quiz, questions } = createQuizWithQuestions(
          passingScore,
          total
        );
        const answers = Object.entries(answer(questions, correct)).map(
          ([questionId, selectedOptionId]) => ({
            questionId: Number(questionId),
            selectedOptionId,
          })
        );

        expect(getScore(quiz.id, answers).passed).toBe(passed);
      }
    );
  });
});
