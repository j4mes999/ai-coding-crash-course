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
import { getAnalyticsOverview, getStudentStandings } from "./analyticsService";
import { isCourseCompleted } from "./progressService";

const NOW = new Date("2026-06-30T12:00:00.000Z");

function daysBeforeNow(days: number) {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString();
}

let created = 0;

function createStudent() {
  created += 1;
  return testDb
    .insert(schema.users)
    .values({
      name: `Student ${created}`,
      email: `student-${created}@example.com`,
      role: schema.UserRole.Student,
    })
    .returning()
    .get();
}

function createCourse(
  title: string,
  status: schema.CourseStatus = schema.CourseStatus.Published
) {
  created += 1;
  return testDb
    .insert(schema.courses)
    .values({
      title,
      slug: `course-${created}`,
      description: title,
      salesCopy: title,
      instructorId: base.instructor.id,
      categoryId: base.category.id,
      status,
    })
    .returning()
    .get();
}

function enroll(userId: number, courseId: number, daysAgo = 1) {
  testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt: daysBeforeNow(daysAgo) })
    .run();
}

function addLessons(courseId: number, count: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: "Module", position: 1 })
    .returning()
    .get();

  return Array.from({ length: count }, (_, i) =>
    testDb
      .insert(schema.lessons)
      .values({ moduleId: mod.id, title: `Lesson ${i + 1}`, position: i + 1 })
      .returning()
      .get()
  );
}

function completeLessons(
  userId: number,
  lessons: { id: number }[],
  daysAgo = 1
) {
  for (const lesson of lessons) {
    testDb
      .insert(schema.lessonProgress)
      .values({
        userId,
        lessonId: lesson.id,
        status: schema.LessonProgressStatus.Completed,
        completedAt: daysBeforeNow(daysAgo),
      })
      .run();
  }
}

function attemptQuiz(userId: number, lessonId: number, daysAgo: number) {
  const quiz = testDb
    .insert(schema.quizzes)
    .values({ lessonId, title: "Quiz", passingScore: 0.7 })
    .returning()
    .get();
  testDb
    .insert(schema.quizAttempts)
    .values({
      userId,
      quizId: quiz.id,
      score: 0.5,
      passed: false,
      attemptedAt: daysBeforeNow(daysAgo),
    })
    .run();
}

function watchVideo(userId: number, lessonId: number, daysAgo: number) {
  testDb
    .insert(schema.videoWatchEvents)
    .values({
      userId,
      lessonId,
      eventType: "play",
      positionSeconds: 0,
      createdAt: daysBeforeNow(daysAgo),
    })
    .run();
}

function standing(userId: number, courseId: number) {
  return getStudentStandings([courseId], NOW).find((s) => s.userId === userId)!;
}

function overviewCourse(courseId: number) {
  const overview = getAnalyticsOverview([courseId], NOW);
  return overview.courses.find((course) => course.id === courseId)!;
}

describe("analyticsService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("who counts", () => {
    it("counts a student in two courses as one student and two enrollments", () => {
      const second = createCourse("Second");
      const other = createStudent();
      enroll(base.user.id, base.course.id);
      enroll(base.user.id, second.id);
      enroll(other.id, base.course.id);

      const { totals } = getAnalyticsOverview([base.course.id, second.id], NOW);

      expect(totals.uniqueStudents).toBe(2);
      expect(totals.enrollments).toBe(3);
    });

    it("counts a student once per course despite duplicate enrollment rows", () => {
      enroll(base.user.id, base.course.id);
      enroll(base.user.id, base.course.id);

      const { totals, courses } = getAnalyticsOverview([base.course.id], NOW);

      expect(totals.enrollments).toBe(1);
      expect(courses[0].enrolledStudents).toBe(1);
    });

    it("covers only the courses it is given", () => {
      const excluded = createCourse("Excluded");
      enroll(base.user.id, base.course.id);
      enroll(createStudent().id, excluded.id);

      const { totals, courses } = getAnalyticsOverview([base.course.id], NOW);

      expect(courses.map((course) => course.id)).toEqual([base.course.id]);
      expect(totals.uniqueStudents).toBe(1);
      expect(totals.enrollments).toBe(1);
    });

    it("returns no courses and empty totals when given no courses", () => {
      enroll(base.user.id, base.course.id);

      expect(getAnalyticsOverview([], NOW)).toEqual({
        totals: {
          uniqueStudents: 0,
          enrollments: 0,
          completionRate: null,
          inactiveEnrollments: 0,
        },
        courses: [],
      });
    });
  });

  describe("progress and completion", () => {
    it("averages progress over every enrolled student", () => {
      const lessons = addLessons(base.course.id, 4);
      const halfway = createStudent();
      enroll(base.user.id, base.course.id);
      enroll(halfway.id, base.course.id);
      enroll(createStudent().id, base.course.id);
      completeLessons(base.user.id, lessons);
      completeLessons(halfway.id, lessons.slice(0, 2));

      const course = overviewCourse(base.course.id);

      expect(course.averageProgress).toBe(50); // 100, 50 and 0
      expect(course.completionRate).toBe(33); // 1 of 3
      expect(course.noLessonsCompletedRate).toBe(33); // 1 of 3
    });

    it("does not count a lesson that is only in progress", () => {
      const [lesson] = addLessons(base.course.id, 1);
      enroll(base.user.id, base.course.id);
      testDb
        .insert(schema.lessonProgress)
        .values({
          userId: base.user.id,
          lessonId: lesson.id,
          status: schema.LessonProgressStatus.InProgress,
        })
        .run();

      const course = overviewCourse(base.course.id);

      expect(course.averageProgress).toBe(0);
      expect(course.noLessonsCompletedRate).toBe(100);
    });

    it("does not let duplicate enrollment rows skew the rates", () => {
      const lessons = addLessons(base.course.id, 2);
      enroll(base.user.id, base.course.id);
      enroll(base.user.id, base.course.id);
      enroll(createStudent().id, base.course.id);
      completeLessons(base.user.id, lessons);

      const course = overviewCourse(base.course.id);

      expect(course.averageProgress).toBe(50);
      expect(course.completionRate).toBe(50);
    });

    it("ignores lessons completed by someone who is not enrolled", () => {
      const lessons = addLessons(base.course.id, 2);
      enroll(base.user.id, base.course.id);
      completeLessons(createStudent().id, lessons);

      const { totals, courses } = getAnalyticsOverview([base.course.id], NOW);

      expect(courses[0].enrolledStudents).toBe(1);
      expect(courses[0].averageProgress).toBe(0);
      expect(courses[0].completionRate).toBe(0);
      expect(totals.completionRate).toBe(0);
    });

    it("reopens a completed course when a lesson is added", () => {
      const lessons = addLessons(base.course.id, 3);
      enroll(base.user.id, base.course.id);
      completeLessons(base.user.id, lessons);
      expect(overviewCourse(base.course.id).completionRate).toBe(100);

      addLessons(base.course.id, 1);

      const course = overviewCourse(base.course.id);
      expect(course.completionRate).toBe(0);
      expect(course.averageProgress).toBe(75);
    });

    it("has no percentages for a course with no lessons", () => {
      enroll(base.user.id, base.course.id);

      expect(overviewCourse(base.course.id)).toMatchObject({
        enrolledStudents: 1,
        noLessonsCompletedRate: null,
        averageProgress: null,
        completionRate: null,
      });
    });

    it("has no percentages for a course with no students", () => {
      addLessons(base.course.id, 2);

      expect(overviewCourse(base.course.id)).toMatchObject({
        enrolledStudents: 0,
        noLessonsCompletedRate: null,
        averageProgress: null,
        completionRate: null,
      });
    });

    it("leaves courses without lessons out of the overall completion rate", () => {
      const empty = createCourse("No lessons");
      const lessons = addLessons(base.course.id, 1);
      enroll(base.user.id, base.course.id);
      enroll(createStudent().id, base.course.id);
      enroll(base.user.id, empty.id);
      completeLessons(base.user.id, lessons);

      const { totals } = getAnalyticsOverview([base.course.id, empty.id], NOW);

      expect(totals.enrollments).toBe(3);
      expect(totals.completionRate).toBe(50); // 1 of the 2 that can complete
    });
  });

  describe("last activity", () => {
    let lessons: { id: number }[];

    beforeEach(() => {
      lessons = addLessons(base.course.id, 3);
      enroll(base.user.id, base.course.id, 40);
    });

    it("falls back to the enrollment date when nothing has been done", () => {
      expect(standing(base.user.id, base.course.id).lastActivityAt).toBe(
        daysBeforeNow(40)
      );
    });

    it("is the lesson completion when that is the latest", () => {
      completeLessons(base.user.id, [lessons[0]], 20);
      completeLessons(base.user.id, [lessons[1]], 3);
      attemptQuiz(base.user.id, lessons[0].id, 5);
      watchVideo(base.user.id, lessons[0].id, 6);

      expect(standing(base.user.id, base.course.id).lastActivityAt).toBe(
        daysBeforeNow(3)
      );
    });

    it("is the quiz attempt when that is the latest", () => {
      completeLessons(base.user.id, [lessons[0]], 5);
      attemptQuiz(base.user.id, lessons[0].id, 3);
      watchVideo(base.user.id, lessons[0].id, 6);

      expect(standing(base.user.id, base.course.id).lastActivityAt).toBe(
        daysBeforeNow(3)
      );
    });

    it("is the video event when that is the latest", () => {
      completeLessons(base.user.id, [lessons[0]], 5);
      attemptQuiz(base.user.id, lessons[0].id, 6);
      watchVideo(base.user.id, lessons[0].id, 3);

      expect(standing(base.user.id, base.course.id).lastActivityAt).toBe(
        daysBeforeNow(3)
      );
    });

    it("ignores activity in another course", () => {
      const other = createCourse("Other");
      const [otherLesson] = addLessons(other.id, 1);
      enroll(base.user.id, other.id, 40);
      watchVideo(base.user.id, otherLesson.id, 1);

      expect(standing(base.user.id, base.course.id).lastActivityAt).toBe(
        daysBeforeNow(40)
      );
    });

    it("ignores activity from people who are not enrolled", () => {
      const outsider = createStudent();
      attemptQuiz(outsider.id, lessons[0].id, 1);
      watchVideo(outsider.id, lessons[0].id, 1);

      const standings = getStudentStandings([base.course.id], NOW);

      expect(standings.map((s) => s.userId)).toEqual([base.user.id]);
      expect(standings[0].lastActivityAt).toBe(daysBeforeNow(40));
    });
  });

  describe("status", () => {
    let lessons: { id: number }[];

    beforeEach(() => {
      lessons = addLessons(base.course.id, 2);
    });

    it("is not started with recent enrollment and no completed lessons", () => {
      enroll(base.user.id, base.course.id, 2);
      expect(standing(base.user.id, base.course.id).status).toBe("not_started");
    });

    it("is in progress with recent activity and some lessons completed", () => {
      enroll(base.user.id, base.course.id, 40);
      completeLessons(base.user.id, [lessons[0]], 2);
      expect(standing(base.user.id, base.course.id).status).toBe("in_progress");
    });

    it("is inactive after 14 days, whether or not they had started", () => {
      const started = createStudent();
      enroll(base.user.id, base.course.id, 40);
      enroll(started.id, base.course.id, 40);
      completeLessons(started.id, [lessons[0]], 30);

      expect(standing(base.user.id, base.course.id).status).toBe("inactive");
      expect(standing(started.id, base.course.id).status).toBe("inactive");
    });

    it("is completed, not inactive, however long ago they finished", () => {
      enroll(base.user.id, base.course.id, 90);
      completeLessons(base.user.id, lessons, 60);
      expect(standing(base.user.id, base.course.id).status).toBe("completed");
    });

    it("is not inactive at exactly 14 days, and is just after", () => {
      const justAfter = createStudent();
      enroll(base.user.id, base.course.id, 14);
      enroll(justAfter.id, base.course.id, 14 + 1 / 86_400_000);

      expect(standing(base.user.id, base.course.id).status).toBe("not_started");
      expect(standing(justAfter.id, base.course.id).status).toBe("inactive");
    });

    it("agrees with the student dashboard and roster on who has completed", () => {
      const empty = createCourse("No lessons");
      const partway = createStudent();
      enroll(base.user.id, base.course.id);
      enroll(partway.id, base.course.id);
      enroll(base.user.id, empty.id);
      completeLessons(base.user.id, lessons);
      completeLessons(partway.id, [lessons[0]]);

      const pairs: [number, number, boolean][] = [
        [base.user.id, base.course.id, true],
        [partway.id, base.course.id, false],
        [base.user.id, empty.id, false],
      ];
      for (const [userId, courseId, completed] of pairs) {
        expect(standing(userId, courseId).status === "completed").toBe(
          completed
        );
        expect(isCourseCompleted(userId, courseId)).toBe(completed);
      }
    });

    it("becomes inactive when a lesson is added long after completion", () => {
      enroll(base.user.id, base.course.id, 90);
      completeLessons(base.user.id, lessons, 60);

      addLessons(base.course.id, 1);

      expect(standing(base.user.id, base.course.id).status).toBe("inactive");
    });
  });

  describe("inactive students", () => {
    it("counts them per course and in total", () => {
      const second = createCourse("Second");
      addLessons(base.course.id, 2);
      enroll(base.user.id, base.course.id, 40);
      enroll(createStudent().id, base.course.id, 2);
      enroll(base.user.id, second.id, 40);

      const { totals } = getAnalyticsOverview([base.course.id, second.id], NOW);

      expect(overviewCourse(base.course.id).inactiveStudents).toBe(1);
      expect(totals.inactiveEnrollments).toBe(2);
    });

    it("includes them in the share with no completed lessons", () => {
      addLessons(base.course.id, 2);
      enroll(base.user.id, base.course.id, 40);
      enroll(createStudent().id, base.course.id, 2);

      expect(overviewCourse(base.course.id).noLessonsCompletedRate).toBe(100);
    });
  });

  describe("the course list", () => {
    it("shows each course's average rating, or none", () => {
      const unrated = createCourse("Unrated");
      for (const rating of [5, 4, 4]) {
        testDb
          .insert(schema.courseRatings)
          .values({
            userId: createStudent().id,
            courseId: base.course.id,
            rating,
          })
          .run();
      }

      expect(overviewCourse(base.course.id).rating).toEqual({
        average: 4.3,
        count: 3,
      });
      expect(overviewCourse(unrated.id).rating.average).toBeNull();
    });

    it("puts the most enrolled students first, then sorts by title", () => {
      const zebra = createCourse("Zebra");
      const apple = createCourse("Apple");
      const popular = createCourse("Popular");
      enroll(base.user.id, popular.id);

      const { courses } = getAnalyticsOverview(
        [zebra.id, apple.id, popular.id],
        NOW
      );

      expect(courses.map((course) => course.title)).toEqual([
        "Popular",
        "Apple",
        "Zebra",
      ]);
    });

    it("includes published and archived courses even without students", () => {
      const archived = createCourse("Archived", schema.CourseStatus.Archived);

      const { courses } = getAnalyticsOverview(
        [base.course.id, archived.id],
        NOW
      );

      expect(courses.map((course) => course.status).sort()).toEqual([
        "archived",
        "published",
      ]);
    });

    it("includes a draft only when it has enrolled students", () => {
      const withStudents = createCourse("Taken", schema.CourseStatus.Draft);
      const without = createCourse("Untaken", schema.CourseStatus.Draft);
      enroll(base.user.id, withStudents.id);

      const { courses, totals } = getAnalyticsOverview(
        [withStudents.id, without.id],
        NOW
      );

      expect(courses.map((course) => course.title)).toEqual(["Taken"]);
      expect(totals.enrollments).toBe(1);
    });
  });
});
