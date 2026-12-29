import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId } from "~/lib/session";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import { loader } from "./analytics.$courseId";

/** Calls the loader with a real signed session cookie, or none. */
async function load(
  userId: number | null,
  courseId: number | string,
  query = ""
) {
  const url = new URL(`http://localhost/analytics/${courseId}${query}`);
  const headers = new Headers();
  if (userId !== null) {
    headers.set("Cookie", await setCurrentUserId(new Request(url), userId));
  }
  return loader({
    request: new Request(url, { headers }),
    url,
    params: { courseId: String(courseId) },
  } as Parameters<typeof loader>[0]);
}

function createUser(name: string, role: schema.UserRole) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name}@example.com`, role })
    .returning()
    .get();
}

describe("course analytics loader", () => {
  let admin: ReturnType<typeof createUser>;
  let otherCourse: { id: number };

  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);

    admin = createUser("admin", schema.UserRole.Admin);
    const otherInstructor = createUser("other", schema.UserRole.Instructor);
    otherCourse = testDb
      .insert(schema.courses)
      .values({
        title: "Other Course",
        slug: "other-course",
        description: "Other",
        salesCopy: "Other",
        instructorId: otherInstructor.id,
        categoryId: base.category.id,
        status: schema.CourseStatus.Published,
      })
      .returning()
      .get();

    testDb
      .insert(schema.enrollments)
      .values({ userId: base.user.id, courseId: base.course.id })
      .run();
  });

  describe("access", () => {
    it("rejects a signed-out visitor with 401", async () => {
      await expect(load(null, base.course.id)).rejects.toMatchObject({
        init: { status: 401 },
      });
    });

    it("rejects a student with 403, enrolled in the course or not", async () => {
      await expect(load(base.user.id, base.course.id)).rejects.toMatchObject({
        init: { status: 403 },
      });
      await expect(load(base.user.id, otherCourse.id)).rejects.toMatchObject({
        init: { status: 403 },
      });
    });

    it("allows an administrator into any course", async () => {
      const first = await load(admin.id, base.course.id);
      const second = await load(admin.id, otherCourse.id);

      expect(first.course.title).toBe("Test Course");
      expect(second.course.title).toBe("Other Course");
    });

    it("allows an instructor into a course assigned to them", async () => {
      const { course, students } = await load(
        base.instructor.id,
        base.course.id
      );

      expect(course.title).toBe("Test Course");
      expect(students.map((student) => student.email)).toEqual([
        "test@example.com",
      ]);
    });

    it("rejects an instructor from another instructor's course", async () => {
      await expect(
        load(base.instructor.id, otherCourse.id)
      ).rejects.toMatchObject({ init: { status: 403 } });
    });

    it("rejects a former instructor whose course still names them", async () => {
      testDb
        .update(schema.users)
        .set({ role: schema.UserRole.Student })
        .where(eq(schema.users.id, base.instructor.id))
        .run();

      await expect(
        load(base.instructor.id, base.course.id)
      ).rejects.toMatchObject({ init: { status: 403 } });
    });

    it("returns 404 to an administrator for a course that does not exist", async () => {
      await expect(load(admin.id, 9999)).rejects.toMatchObject({
        init: { status: 404 },
      });
    });
  });

  describe("the view kept in the URL", () => {
    it("uses the defaults when nothing is given", async () => {
      const result = await load(admin.id, base.course.id);

      expect(result).toMatchObject({
        search: "",
        status: null,
        sort: "inactive_first",
        page: 1,
      });
    });

    it("applies the search, status, sort and page it is given", async () => {
      const learners = testDb
        .insert(schema.users)
        .values(
          Array.from({ length: 51 }, (_, i) => ({
            name: `Learner ${String(i + 1).padStart(2, "0")}`,
            email: `learner-${i + 1}@example.com`,
            role: schema.UserRole.Student,
          }))
        )
        .returning()
        .all();
      const now = Date.now();
      testDb
        .insert(schema.enrollments)
        .values(
          learners.map((learner, i) => ({
            userId: learner.id,
            courseId: base.course.id,
            // Learner 01 is the most recently active.
            enrolledAt: new Date(now - (i + 1) * 60_000).toISOString(),
          }))
        )
        .run();

      const result = await load(
        admin.id,
        base.course.id,
        "?q=learner&status=not_started&sort=activity_desc&page=2"
      );

      expect(result).toMatchObject({
        search: "learner",
        status: "not_started",
        sort: "activity_desc",
        page: 2,
      });
      expect(result.students.map((student) => student.name)).toEqual([
        "Learner 51",
      ]);
    });

    it.each(["0", "-1", "1.5", "two", "", "999"])(
      "falls back to the defaults for invalid values, with page %j",
      async (page) => {
        const result = await load(
          admin.id,
          base.course.id,
          `?status=asleep&sort=shoe_size&page=${page}`
        );

        expect(result).toMatchObject({
          status: null,
          sort: "inactive_first",
          page: 1,
        });
        expect(result.students).toHaveLength(1);
      }
    );

    it("keeps the valid values when another is invalid", async () => {
      const result = await load(
        admin.id,
        base.course.id,
        "?q=test&status=not_started&sort=shoe_size"
      );

      expect(result).toMatchObject({
        search: "test",
        status: "not_started",
        sort: "inactive_first",
      });
    });
  });

  it("shows where students stop for the whole course, whatever the list shows", async () => {
    const module = testDb
      .insert(schema.modules)
      .values({ courseId: base.course.id, title: "Module", position: 1 })
      .returning()
      .get();
    testDb
      .insert(schema.lessons)
      .values({ moduleId: module.id, title: "Lesson", position: 1 })
      .run();
    const quiet = createUser("quiet", schema.UserRole.Student);
    testDb
      .insert(schema.enrollments)
      .values({
        userId: quiet.id,
        courseId: base.course.id,
        enrolledAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
      })
      .run();

    const result = await load(
      admin.id,
      base.course.id,
      "?q=nobody&status=completed&sort=progress_desc&page=2"
    );

    expect(result.students).toEqual([]);
    expect(result.stoppingPoints).toMatchObject([
      {
        title: "Module",
        lessons: [{ title: "Lesson", stoppedStudents: 1, completedByRate: 0 }],
      },
    ]);
  });

  it("shows quiz results for the whole course, whatever the list shows", async () => {
    const module = testDb
      .insert(schema.modules)
      .values({ courseId: base.course.id, title: "Module", position: 1 })
      .returning()
      .get();
    const lesson = testDb
      .insert(schema.lessons)
      .values({ moduleId: module.id, title: "Lesson", position: 1 })
      .returning()
      .get();
    const quiz = testDb
      .insert(schema.quizzes)
      .values({ lessonId: lesson.id, title: "Quiz", passingScore: 0.7 })
      .returning()
      .get();
    testDb
      .insert(schema.quizAttempts)
      .values({
        userId: base.user.id,
        quizId: quiz.id,
        score: 0.8,
        passed: true,
      })
      .run();

    const result = await load(
      admin.id,
      base.course.id,
      "?q=nobody&status=completed&sort=progress_desc&page=2"
    );

    expect(result.students).toEqual([]);
    expect(result.quizResults).toMatchObject([
      {
        title: "Quiz",
        studentsAttempted: 1,
        passRate: 100,
        averageBestScore: 80,
      },
    ]);
  });
});
