import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import {
  STUDENT_SORTS,
  type StudentSort,
  type StudentStatus,
} from "~/lib/analytics";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import {
  getAnalyticsOverview,
  getCourseQuizResults,
  getCourseStoppingPoints,
  getCourseStudents,
  getStudentInCourse,
  getStudentStandings,
} from "./analyticsService";
import { isCourseCompleted } from "./progressService";

const NOW = new Date("2026-06-30T12:00:00.000Z");

function daysBeforeNow(days: number) {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString();
}

let created = 0;

function createStudent(name?: string, email?: string) {
  created += 1;
  return testDb
    .insert(schema.users)
    .values({
      name: name ?? `Student ${created}`,
      email: email ?? `student-${created}@example.com`,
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

  describe("the student list", () => {
    let lessons: { id: number }[];

    beforeEach(() => {
      lessons = addLessons(base.course.id, 4);
    });

    function names(result: ReturnType<typeof getCourseStudents>) {
      return result.students.map((student) => student.name);
    }

    it("shows who each student is and where they stand", () => {
      const ada = createStudent("Ada Park", "ada@example.com");
      enroll(ada.id, base.course.id, 10);
      completeLessons(ada.id, [lessons[0]], 3);

      const { students } = getCourseStudents(
        base.course.id,
        "",
        null,
        "inactive_first",
        1,
        NOW
      );

      expect(students).toHaveLength(1);
      expect(students[0]).toMatchObject({
        userId: ada.id,
        name: "Ada Park",
        email: "ada@example.com",
        progress: 25,
        status: "in_progress",
        lastActivityAt: daysBeforeNow(3),
      });
    });

    it("has no progress for students in a course with no lessons", () => {
      const empty = createCourse("No lessons");
      enroll(base.user.id, empty.id);

      const { students } = getCourseStudents(
        empty.id,
        "",
        null,
        "inactive_first",
        1,
        NOW
      );

      expect(students[0].progress).toBeNull();
    });

    it("puts inactive students first, then the longest quiet", () => {
      const finished = createStudent("Finished");
      enroll(finished.id, base.course.id, 90);
      completeLessons(finished.id, lessons, 80);
      enroll(createStudent("Recent").id, base.course.id, 2);
      enroll(createStudent("Quiet").id, base.course.id, 20);
      enroll(createStudent("Quietest").id, base.course.id, 40);

      const result = getCourseStudents(
        base.course.id,
        "",
        null,
        "inactive_first",
        1,
        NOW
      );

      expect(names(result)).toEqual([
        "Quietest",
        "Quiet",
        "Finished",
        "Recent",
      ]);
    });

    describe("search and status filter", () => {
      beforeEach(() => {
        const ada = createStudent("Ada Park", "ada@example.com");
        enroll(ada.id, base.course.id, 40);
        const ben = createStudent("Ben Shaw", "ben@parkside.test");
        enroll(ben.id, base.course.id, 2);
        const cleo = createStudent("Cleo Diaz", "cleo@example.com");
        enroll(cleo.id, base.course.id, 2);
        completeLessons(cleo.id, lessons, 1);
        const dev = createStudent("Dev Rao", "dev@example.com");
        enroll(dev.id, base.course.id, 2);
        completeLessons(dev.id, [lessons[0]], 1);
      });

      function find(search: string, status: StudentStatus | null) {
        return names(
          getCourseStudents(
            base.course.id,
            search,
            status,
            "inactive_first",
            1,
            NOW
          )
        );
      }

      it("searches by name or email, ignoring case", () => {
        expect(find("PARK", null)).toEqual(["Ada Park", "Ben Shaw"]);
        expect(find("cleo@", null)).toEqual(["Cleo Diaz"]);
      });

      it("treats wildcard characters in a search as plain text", () => {
        expect(find("%", null)).toEqual([]);
        expect(find("_", null)).toEqual([]);
      });

      it.each([
        ["inactive", "Ada Park"],
        ["not_started", "Ben Shaw"],
        ["completed", "Cleo Diaz"],
        ["in_progress", "Dev Rao"],
      ] as const)("filters by the status %s", (status, name) => {
        expect(find("", status)).toEqual([name]);
      });

      it("applies the search and the status together", () => {
        expect(find("park", "not_started")).toEqual(["Ben Shaw"]);
      });

      it("tells no matches apart from no students", () => {
        const empty = createCourse("Empty");

        const noMatches = getCourseStudents(
          base.course.id,
          "nobody",
          null,
          "inactive_first",
          1,
          NOW
        );
        const noStudents = getCourseStudents(
          empty.id,
          "",
          null,
          "inactive_first",
          1,
          NOW
        );

        expect(noMatches).toMatchObject({
          students: [],
          matchCount: 0,
          enrolledCount: 4,
        });
        expect(noStudents).toMatchObject({
          students: [],
          matchCount: 0,
          enrolledCount: 0,
        });
      });
    });

    describe("sorting", () => {
      function sorted(sort: StudentSort) {
        return names(getCourseStudents(base.course.id, "", null, sort, 1, NOW));
      }

      it("orders by progress or last activity, in either direction", () => {
        const low = createStudent("Low");
        enroll(low.id, base.course.id, 60);
        completeLessons(low.id, lessons.slice(0, 1), 5);
        const high = createStudent("High");
        enroll(high.id, base.course.id, 60);
        completeLessons(high.id, lessons.slice(0, 3), 30);
        const mid = createStudent("Mid");
        enroll(mid.id, base.course.id, 60);
        completeLessons(mid.id, lessons.slice(0, 2), 1);

        expect(sorted("progress_asc")).toEqual(["Low", "Mid", "High"]);
        expect(sorted("progress_desc")).toEqual(["High", "Mid", "Low"]);
        expect(sorted("activity_asc")).toEqual(["High", "Low", "Mid"]);
        expect(sorted("activity_desc")).toEqual(["Mid", "Low", "High"]);
      });

      it("breaks ties by name", () => {
        for (const name of ["Cy", "Al", "Bo"]) {
          enroll(createStudent(name).id, base.course.id, 2);
        }

        for (const sort of STUDENT_SORTS) {
          expect(sorted(sort)).toEqual(["Al", "Bo", "Cy"]);
        }
      });
    });

    describe("paging", () => {
      function getPage(page: number, search = "") {
        return getCourseStudents(
          base.course.id,
          search,
          null,
          "inactive_first",
          page,
          NOW
        );
      }

      function enrollMany(count: number) {
        for (let i = 1; i <= count; i++) {
          const name = `Learner ${String(i).padStart(3, "0")}`;
          enroll(createStudent(name).id, base.course.id, 2);
        }
      }

      it("shows 50 students per page and the rest on the last", () => {
        enrollMany(51);

        const first = getPage(1);
        const second = getPage(2);

        expect(first.students).toHaveLength(50);
        expect(first).toMatchObject({ page: 1, pageCount: 2, matchCount: 51 });
        expect(names(second)).toEqual(["Learner 051"]);
        expect(second).toMatchObject({ page: 2, pageCount: 2, matchCount: 51 });
      });

      it("fits exactly 50 students on one page", () => {
        enrollMany(50);

        expect(getPage(1)).toMatchObject({ pageCount: 1, matchCount: 50 });
      });

      it("counts pages from the students who match", () => {
        enrollMany(51);

        expect(getPage(1, "Learner 00")).toMatchObject({
          pageCount: 1,
          matchCount: 9,
        });
      });

      it("falls back to the first page when the page does not exist", () => {
        enrollMany(51);

        const result = getPage(3);

        expect(result.page).toBe(1);
        expect(result.students[0].name).toBe("Learner 001");
      });

      it("has one empty page when there are no students", () => {
        expect(getPage(1)).toMatchObject({
          students: [],
          page: 1,
          pageCount: 1,
        });
      });
    });
  });

  describe("where students stop", () => {
    function addModule(title: string, position: number) {
      return testDb
        .insert(schema.modules)
        .values({ courseId: base.course.id, title, position })
        .returning()
        .get();
    }

    function addLesson(moduleId: number, title: string, position: number) {
      return testDb
        .insert(schema.lessons)
        .values({ moduleId, title, position })
        .returning()
        .get();
    }

    it("lists modules and their lessons in position order", () => {
      const second = addModule("Second module", 2);
      const first = addModule("First module", 1);
      addLesson(second.id, "D", 2);
      addLesson(second.id, "C", 1);
      addLesson(first.id, "B", 2);
      addLesson(first.id, "A", 1);

      const outline = getCourseStoppingPoints(base.course.id, NOW).map(
        (module) => [module.title, module.lessons.map((l) => l.title)]
      );

      expect(outline).toEqual([
        ["First module", ["A", "B"]],
        ["Second module", ["C", "D"]],
      ]);
    });

    /** Lesson title to one of its numbers, for every lesson in the course. */
    function byLesson(field: "stoppedStudents" | "completedByRate") {
      return Object.fromEntries(
        getCourseStoppingPoints(base.course.id, NOW)
          .flatMap((module) => module.lessons)
          .map((lesson) => [lesson.title, lesson[field]])
      );
    }

    it("counts an inactive student only at their first incomplete lesson", () => {
      const [one] = addLessons(base.course.id, 3);
      const started = createStudent();
      enroll(base.user.id, base.course.id, 40);
      enroll(started.id, base.course.id, 40);
      completeLessons(started.id, [one], 30);

      expect(byLesson("stoppedStudents")).toEqual({
        "Lesson 1": 1,
        "Lesson 2": 1,
        "Lesson 3": 0,
      });
    });

    it("stops at the first gap when lessons are completed out of order", () => {
      const [one, , three] = addLessons(base.course.id, 4);
      enroll(base.user.id, base.course.id, 40);
      completeLessons(base.user.id, [three, one], 30);

      expect(byLesson("stoppedStudents")).toEqual({
        "Lesson 1": 0,
        "Lesson 2": 1,
        "Lesson 3": 0,
        "Lesson 4": 0,
      });
    });

    it("follows module position, not the order lessons were created", () => {
      const later = addModule("Later", 2);
      const earlier = addModule("Earlier", 1);
      addLesson(later.id, "Second", 1);
      addLesson(earlier.id, "First", 1);
      enroll(base.user.id, base.course.id, 40);

      expect(byLesson("stoppedStudents")).toEqual({ First: 1, Second: 0 });
    });

    it("does not count completed, in progress or not started students", () => {
      const lessons = addLessons(base.course.id, 2);
      const inProgress = createStudent();
      const notStarted = createStudent();
      enroll(base.user.id, base.course.id, 40);
      enroll(inProgress.id, base.course.id, 40);
      enroll(notStarted.id, base.course.id, 2);
      completeLessons(base.user.id, lessons, 30);
      completeLessons(inProgress.id, [lessons[0]], 2);

      expect(byLesson("stoppedStudents")).toEqual({
        "Lesson 1": 0,
        "Lesson 2": 0,
      });
    });

    it("takes each lesson's completion rate from all enrolled students", () => {
      const lessons = addLessons(base.course.id, 3);
      const inactive = createStudent();
      enroll(base.user.id, base.course.id, 40);
      enroll(inactive.id, base.course.id, 40);
      enroll(createStudent().id, base.course.id, 2);
      enroll(createStudent().id, base.course.id, 40);
      completeLessons(base.user.id, lessons.slice(0, 2), 2);
      completeLessons(inactive.id, [lessons[0]], 30);

      expect(byLesson("completedByRate")).toEqual({
        "Lesson 1": 50, // 2 of 4
        "Lesson 2": 25, // 1 of 4
        "Lesson 3": 0,
      });
    });

    it("ignores people who are not enrolled", () => {
      const lessons = addLessons(base.course.id, 2);
      enroll(base.user.id, base.course.id, 40);
      completeLessons(createStudent().id, [lessons[0]], 30);

      expect(byLesson("stoppedStudents")).toEqual({
        "Lesson 1": 1,
        "Lesson 2": 0,
      });
      expect(byLesson("completedByRate")).toEqual({
        "Lesson 1": 0,
        "Lesson 2": 0,
      });
    });

    it("counts a student once despite duplicate enrollment rows", () => {
      const [one] = addLessons(base.course.id, 2);
      enroll(base.user.id, base.course.id, 40);
      enroll(base.user.id, base.course.id, 40);
      completeLessons(base.user.id, [one], 30);

      expect(byLesson("stoppedStudents")).toEqual({
        "Lesson 1": 0,
        "Lesson 2": 1,
      });
      expect(byLesson("completedByRate")).toEqual({
        "Lesson 1": 100,
        "Lesson 2": 0,
      });
    });

    it("has no completion rates for a course with no students", () => {
      addLessons(base.course.id, 1);

      expect(byLesson("stoppedStudents")).toEqual({ "Lesson 1": 0 });
      expect(byLesson("completedByRate")).toEqual({ "Lesson 1": null });
    });

    it("is empty for a course with no lessons", () => {
      addModule("Empty module", 1);
      enroll(base.user.id, base.course.id, 40);

      expect(getCourseStoppingPoints(base.course.id, NOW)).toEqual([]);
    });
  });

  describe("quiz results", () => {
    let lesson: { id: number };

    beforeEach(() => {
      [lesson] = addLessons(base.course.id, 1);
      enroll(base.user.id, base.course.id);
    });

    function addQuiz(title: string, passingScore = 0.7, lessonId = lesson.id) {
      return testDb
        .insert(schema.quizzes)
        .values({ lessonId, title, passingScore })
        .returning()
        .get();
    }

    /** The stored result defaults to a fail, since it should never matter. */
    function attempt(
      userId: number,
      quizId: number,
      score: number,
      passed = false
    ) {
      testDb
        .insert(schema.quizAttempts)
        .values({ userId, quizId, score, passed })
        .run();
    }

    it("counts each student once, on their best attempt", () => {
      const quiz = addQuiz("Quiz");
      const other = createStudent();
      enroll(other.id, base.course.id);
      attempt(base.user.id, quiz.id, 0.2);
      attempt(base.user.id, quiz.id, 0.9);
      attempt(base.user.id, quiz.id, 0.4);
      attempt(other.id, quiz.id, 0.5);

      expect(getCourseQuizResults(base.course.id)).toMatchObject([
        {
          title: "Quiz",
          studentsAttempted: 2,
          passRate: 50, // 1 of 2
          averageBestScore: 70, // 90 and 50
        },
      ]);
    });

    it("passes a best score exactly at the quiz's own passing score", () => {
      const quiz = addQuiz("Quiz", 0.8);
      const justUnder = createStudent();
      enroll(justUnder.id, base.course.id);
      attempt(base.user.id, quiz.id, 0.8);
      attempt(justUnder.id, quiz.id, 0.79);

      expect(getCourseQuizResults(base.course.id)).toMatchObject([
        { passingPercentage: 80, studentsAttempted: 2, passRate: 50 },
      ]);
    });

    it("judges older attempts by their score, not their stored result", () => {
      const lenient = addQuiz("Lenient", 0.5);
      const strict = addQuiz("Strict", 0.9);
      attempt(base.user.id, lenient.id, 0.6, false);
      attempt(base.user.id, strict.id, 0.8, true);

      expect(getCourseQuizResults(base.course.id)).toMatchObject([
        { title: "Lenient", passRate: 100 },
        { title: "Strict", passRate: 0 },
      ]);
    });

    it("ignores attempts by people who are not enrolled", () => {
      const quiz = addQuiz("Quiz");
      attempt(base.user.id, quiz.id, 0.6);
      attempt(createStudent().id, quiz.id, 1);

      expect(getCourseQuizResults(base.course.id)).toMatchObject([
        { studentsAttempted: 1, passRate: 0, averageBestScore: 60 },
      ]);
    });

    it("counts a student once despite duplicate enrollment rows", () => {
      const quiz = addQuiz("Quiz");
      enroll(base.user.id, base.course.id);
      attempt(base.user.id, quiz.id, 0.6);

      expect(getCourseQuizResults(base.course.id)).toMatchObject([
        { studentsAttempted: 1, averageBestScore: 60 },
      ]);
    });

    it("has no pass rate or average score for a quiz with no attempts", () => {
      addQuiz("Quiz");

      expect(getCourseQuizResults(base.course.id)).toMatchObject([
        { studentsAttempted: 0, passRate: null, averageBestScore: null },
      ]);
    });

    it("lists quizzes in course order, leaving out other courses", () => {
      const course = createCourse("Ordered");
      const [first, second] = addLessons(course.id, 2);
      addQuiz("On lesson 2", 0.7, second.id);
      addQuiz("On lesson 1", 0.7, first.id);
      addQuiz("Elsewhere");

      expect(
        getCourseQuizResults(course.id).map((q) => [q.title, q.lessonTitle])
      ).toEqual([
        ["On lesson 1", "Lesson 1"],
        ["On lesson 2", "Lesson 2"],
      ]);
    });

    it("is empty for a course with no quizzes", () => {
      expect(getCourseQuizResults(base.course.id)).toEqual([]);
    });
  });

  describe("a student in a course", () => {
    let lessons: { id: number }[];

    beforeEach(() => {
      lessons = addLessons(base.course.id, 3);
      enroll(base.user.id, base.course.id, 40);
    });

    function getStudent(userId = base.user.id) {
      return getStudentInCourse(base.course.id, userId, NOW);
    }

    it("shows the same position as the student list", () => {
      completeLessons(base.user.id, lessons.slice(0, 1), 30);

      const student = getStudent()!;

      expect(student).toMatchObject({
        name: "Test User",
        email: "test@example.com",
        progress: 33,
        status: "inactive",
        enrolledAt: daysBeforeNow(40),
        lastActivityAt: daysBeforeNow(30),
      });
      const [listed] = getCourseStudents(
        base.course.id,
        "",
        null,
        "inactive_first",
        1,
        NOW
      ).students;
      expect(student).toMatchObject(listed);
    });

    it("finds nobody when the person is not enrolled", () => {
      const outsider = createStudent();
      completeLessons(outsider.id, lessons);

      expect(getStudent(outsider.id)).toBeNull();
      expect(getStudent(9999)).toBeNull();
    });

    it("shows the state of every lesson, dated only when completed", () => {
      completeLessons(base.user.id, [lessons[1]], 5);
      testDb
        .insert(schema.lessonProgress)
        .values({
          userId: base.user.id,
          lessonId: lessons[2].id,
          status: schema.LessonProgressStatus.InProgress,
        })
        .run();
      completeLessons(createStudent().id, lessons);

      expect(getStudent()!.modules).toMatchObject([
        {
          title: "Module",
          lessons: [
            { title: "Lesson 1", state: "not_started", completedAt: null },
            {
              title: "Lesson 2",
              state: "completed",
              completedAt: daysBeforeNow(5),
            },
            { title: "Lesson 3", state: "in_progress", completedAt: null },
          ],
        },
      ]);
    });

    it("lists modules and their lessons in position order", () => {
      const course = createCourse("Ordered");
      enroll(base.user.id, course.id);
      for (const [title, position] of [
        ["Later", 2],
        ["Earlier", 1],
      ] as const) {
        const { id: moduleId } = testDb
          .insert(schema.modules)
          .values({ courseId: course.id, title, position })
          .returning()
          .get();
        testDb
          .insert(schema.lessons)
          .values([
            { moduleId, title: `${title} B`, position: 2 },
            { moduleId, title: `${title} A`, position: 1 },
          ])
          .run();
      }

      const student = getStudentInCourse(course.id, base.user.id, NOW)!;

      expect(
        student.modules.map((m) => [m.title, m.lessons.map((l) => l.title)])
      ).toEqual([
        ["Earlier", ["Earlier A", "Earlier B"]],
        ["Later", ["Later A", "Later B"]],
      ]);
    });

    function addQuiz(title: string, lessonId: number, passingScore = 0.7) {
      return testDb
        .insert(schema.quizzes)
        .values({ lessonId, title, passingScore })
        .returning()
        .get();
    }

    function attempt(
      quizId: number,
      score: number,
      daysAgo: number,
      passed = false,
      userId = base.user.id
    ) {
      testDb
        .insert(schema.quizAttempts)
        .values({
          userId,
          quizId,
          score,
          passed,
          attemptedAt: daysBeforeNow(daysAgo),
        })
        .run();
    }

    it("lists every attempt, quizzes in course order and oldest first", () => {
      const later = addQuiz("Later quiz", lessons[2].id);
      const earlier = addQuiz("Earlier quiz", lessons[0].id);
      attempt(later.id, 1, 9);
      attempt(earlier.id, 0.9, 3);
      attempt(earlier.id, 0.4, 8);
      attempt(earlier.id, 1, 5, true, createStudent().id);

      expect(getStudent()!.quizAttempts).toMatchObject([
        {
          quizTitle: "Earlier quiz",
          scorePercentage: 40,
          passed: false,
          attemptedAt: daysBeforeNow(8),
        },
        {
          quizTitle: "Earlier quiz",
          scorePercentage: 90,
          passed: true,
          attemptedAt: daysBeforeNow(3),
        },
        {
          quizTitle: "Later quiz",
          scorePercentage: 100,
          passed: true,
          attemptedAt: daysBeforeNow(9),
        },
      ]);
    });

    it("judges attempts by the current passing score, not the stored result", () => {
      const quiz = addQuiz("Quiz", lessons[0].id, 0.8);
      attempt(quiz.id, 0.75, 9, true);
      attempt(quiz.id, 0.8, 8, false);

      expect(
        getStudent()!.quizAttempts.map((a) => [a.scorePercentage, a.passed])
      ).toEqual([
        [75, false],
        [80, true],
      ]);
    });

    it("leaves out activity in other courses", () => {
      const other = createCourse("Other");
      const otherLessons = addLessons(other.id, 1);
      const otherQuiz = addQuiz("Other quiz", otherLessons[0].id);
      enroll(base.user.id, other.id, 40);
      completeLessons(base.user.id, otherLessons, 2);
      attempt(otherQuiz.id, 1, 1);

      const student = getStudent()!;

      expect(student).toMatchObject({
        progress: 0,
        status: "inactive",
        lastActivityAt: daysBeforeNow(40),
        quizAttempts: [],
      });
      expect(student.modules).toHaveLength(1);
      expect(student.modules[0].lessons.map((l) => l.state)).toEqual([
        "not_started",
        "not_started",
        "not_started",
      ]);
    });

    it("has no modules or progress for a course with no lessons", () => {
      const empty = createCourse("Empty");
      enroll(base.user.id, empty.id);

      expect(getStudentInCourse(empty.id, base.user.id, NOW)).toMatchObject({
        progress: null,
        modules: [],
        quizAttempts: [],
      });
    });
  });
});
