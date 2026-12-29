import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  quizAttempts,
  quizzes,
  users,
  videoWatchEvents,
  CourseStatus,
  LessonProgressStatus,
} from "~/db/schema";
import {
  INACTIVE_AFTER_DAYS,
  STUDENTS_PER_PAGE,
  type StudentSort,
  type StudentStatus,
} from "~/lib/analytics";
import { getCourseRatingSummaries } from "~/services/courseRatingService";
import { isPassingScore } from "~/services/quizService";

// ─── Analytics Service ───
// Owns every course metric and the definitions behind them: who counts,
// progress, last activity, inactive, and status.
//
// Functions take course ids rather than assuming "all courses", so the caller
// decides whose courses are covered and the totals follow from that. They also
// take the current time, which the inactivity rule depends on.
//
// Uses positional parameters (project convention).

const INACTIVE_AFTER_MS = INACTIVE_AFTER_DAYS * 86_400_000;

/** Where one enrolled student stands in one course. */
export type StudentStanding = {
  courseId: number;
  userId: number;
  enrolledAt: string;
  completedLessons: number;
  totalLessons: number;
  /** Rounded percentage. 0 when the course has no lessons. */
  progress: number;
  lastActivityAt: string;
  status: StudentStatus;
};

// ─── Definitions ───

/** Rounded percentage, or null when there is nothing to take a share of. */
function percentage(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((part / whole) * 100);
}

/**
 * Exactly one status applies. The order of the checks is part of the rule.
 *
 * "completed" is the same rule as isCourseCompleted in progressService, worked
 * out from grouped counts instead of a query per lesson. Change them together.
 */
function getStatus(
  completedLessons: number,
  totalLessons: number,
  lastActivityAt: string,
  now: Date
): StudentStatus {
  if (totalLessons > 0 && completedLessons === totalLessons) return "completed";
  if (now.getTime() - new Date(lastActivityAt).getTime() > INACTIVE_AFTER_MS) {
    return "inactive";
  }
  return completedLessons === 0 ? "not_started" : "in_progress";
}

// ─── Grouped queries ───
// One query per kind of data, however many courses or students there are.

function studentKey(row: { courseId: number; userId: number }) {
  return `${row.courseId}:${row.userId}`;
}

function getLessonCounts(courseIds: number[]) {
  const rows = db
    .select({ courseId: modules.courseId, count: sql<number>`count(*)` })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(inArray(modules.courseId, courseIds))
    .groupBy(modules.courseId)
    .all();

  return new Map(rows.map((row) => [row.courseId, row.count]));
}

function getLessonCompletions(courseIds: number[]) {
  const rows = db
    .select({
      courseId: modules.courseId,
      userId: lessonProgress.userId,
      count: sql<number>`count(distinct ${lessonProgress.lessonId})`,
      latestAt: sql<string | null>`max(${lessonProgress.completedAt})`,
    })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(
        inArray(modules.courseId, courseIds),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .groupBy(modules.courseId, lessonProgress.userId)
    .all();

  return new Map(rows.map((row) => [studentKey(row), row]));
}

function getLatestQuizAttempts(courseIds: number[]) {
  const rows = db
    .select({
      courseId: modules.courseId,
      userId: quizAttempts.userId,
      latestAt: sql<string>`max(${quizAttempts.attemptedAt})`,
    })
    .from(quizAttempts)
    .innerJoin(quizzes, eq(quizAttempts.quizId, quizzes.id))
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(inArray(modules.courseId, courseIds))
    .groupBy(modules.courseId, quizAttempts.userId)
    .all();

  return new Map(rows.map((row) => [studentKey(row), row.latestAt]));
}

function getLatestVideoEvents(courseIds: number[]) {
  const rows = db
    .select({
      courseId: modules.courseId,
      userId: videoWatchEvents.userId,
      latestAt: sql<string>`max(${videoWatchEvents.createdAt})`,
    })
    .from(videoWatchEvents)
    .innerJoin(lessons, eq(videoWatchEvents.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(inArray(modules.courseId, courseIds))
    .groupBy(modules.courseId, videoWatchEvents.userId)
    .all();

  return new Map(rows.map((row) => [studentKey(row), row.latestAt]));
}

// ─── Standings ───

/**
 * One row per enrolled student per course. Duplicate enrollment rows collapse
 * into one, dated by the latest. Starting from enrollments is what keeps out
 * progress, attempts and events from people who are not enrolled.
 */
export function getStudentStandings(
  courseIds: number[],
  now: Date
): StudentStanding[] {
  const lessonCounts = getLessonCounts(courseIds);
  const completions = getLessonCompletions(courseIds);
  const quizAttemptDates = getLatestQuizAttempts(courseIds);
  const videoEventDates = getLatestVideoEvents(courseIds);

  const enrolled = db
    .select({
      courseId: enrollments.courseId,
      userId: enrollments.userId,
      enrolledAt: sql<string>`max(${enrollments.enrolledAt})`,
    })
    .from(enrollments)
    .where(inArray(enrollments.courseId, courseIds))
    .groupBy(enrollments.courseId, enrollments.userId)
    .all();

  return enrolled.map((enrollment) => {
    const key = studentKey(enrollment);
    const totalLessons = lessonCounts.get(enrollment.courseId) ?? 0;
    const completedLessons = completions.get(key)?.count ?? 0;

    // Stored dates are all ISO strings in UTC, so they sort chronologically.
    const lastActivityAt =
      [
        completions.get(key)?.latestAt,
        quizAttemptDates.get(key),
        videoEventDates.get(key),
      ]
        .filter((date) => date != null)
        .sort()
        .at(-1) ?? enrollment.enrolledAt;

    return {
      ...enrollment,
      completedLessons,
      totalLessons,
      progress: percentage(completedLessons, totalLessons) ?? 0,
      lastActivityAt,
      status: getStatus(completedLessons, totalLessons, lastActivityAt, now),
    };
  });
}

// ─── Overview ───

/** Percentages only cover students whose course has lessons to complete. */
function withLessons(standings: StudentStanding[]) {
  return standings.filter((s) => s.totalLessons > 0);
}

/** Null when no students are in a course with lessons. */
function getCompletionRate(standings: StudentStanding[]) {
  const measurable = withLessons(standings);
  return percentage(
    measurable.filter((s) => s.status === "completed").length,
    measurable.length
  );
}

function countInactive(standings: StudentStanding[]) {
  return standings.filter((s) => s.status === "inactive").length;
}

/** Null when the course has no lessons or no students. */
function getAverageProgress(standings: StudentStanding[]) {
  const measurable = withLessons(standings);
  if (measurable.length === 0) return null;
  const sum = measurable.reduce((total, s) => total + s.progress, 0);
  return Math.round(sum / measurable.length);
}

/**
 * Students with no completed lessons, including inactive ones — so not the
 * same as the number whose status is "not_started".
 */
function getNoLessonsCompletedRate(standings: StudentStanding[]) {
  const measurable = withLessons(standings);
  return percentage(
    measurable.filter((s) => s.completedLessons === 0).length,
    measurable.length
  );
}

/**
 * Headline totals and a side-by-side comparison for the given courses, most
 * enrolled students first. Drafts are left out unless they have students.
 */
export function getAnalyticsOverview(courseIds: number[], now: Date) {
  const standings = getStudentStandings(courseIds, now);
  const ratings = getCourseRatingSummaries(courseIds);

  const courseRows = db
    .select({ id: courses.id, title: courses.title, status: courses.status })
    .from(courses)
    .where(inArray(courses.id, courseIds))
    .all()
    .map((course) => {
      const students = standings.filter((s) => s.courseId === course.id);
      return {
        ...course,
        enrolledStudents: students.length,
        noLessonsCompletedRate: getNoLessonsCompletedRate(students),
        averageProgress: getAverageProgress(students),
        completionRate: getCompletionRate(students),
        inactiveStudents: countInactive(students),
        rating: ratings.get(course.id)!,
      };
    })
    .filter(
      (course) =>
        course.status !== CourseStatus.Draft || course.enrolledStudents > 0
    )
    .sort(
      (a, b) =>
        b.enrolledStudents - a.enrolledStudents ||
        a.title.localeCompare(b.title)
    );

  return {
    totals: {
      uniqueStudents: new Set(standings.map((s) => s.userId)).size,
      enrollments: standings.length,
      completionRate: getCompletionRate(standings),
      inactiveEnrollments: countInactive(standings),
    },
    courses: courseRows,
  };
}

// ─── Where students stop ───

type LessonStop = {
  id: number;
  title: string;
  /** Inactive students whose first incomplete lesson is this one. */
  stoppedStudents: number;
  /** Share of all enrolled students who completed it. Null when there are none. */
  completedByRate: number | null;
};

/** Course order: by module, then by lesson. Ids settle equal positions. */
const COURSE_ORDER = [
  asc(modules.position),
  asc(modules.id),
  asc(lessons.position),
  asc(lessons.id),
];

function getLessonsInOrder(courseId: number) {
  return db
    .select({
      id: lessons.id,
      title: lessons.title,
      moduleId: modules.id,
      moduleTitle: modules.title,
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .orderBy(...COURSE_ORDER)
    .all();
}

type CourseLesson = ReturnType<typeof getLessonsInOrder>[number];

/** Keeps the order it is given. Modules without lessons never appear. */
function groupByModule<T>(
  courseLessons: CourseLesson[],
  toLesson: (lesson: CourseLesson) => T
) {
  const byModule = new Map<
    number,
    { id: number; title: string; lessons: T[] }
  >();
  for (const lesson of courseLessons) {
    const module = byModule.get(lesson.moduleId) ?? {
      id: lesson.moduleId,
      title: lesson.moduleTitle,
      lessons: [],
    };
    module.lessons.push(toLesson(lesson));
    byModule.set(module.id, module);
  }
  return [...byModule.values()];
}

/** The ids of the students who completed each lesson, enrolled or not. */
function getLessonCompleters(courseId: number) {
  const rows = db
    .select({
      lessonId: lessonProgress.lessonId,
      userId: lessonProgress.userId,
    })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(
        eq(modules.courseId, courseId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .all();

  const completers = new Map<number, Set<number>>();
  for (const { lessonId, userId } of rows) {
    const userIds = completers.get(lessonId) ?? new Set();
    completers.set(lessonId, userIds.add(userId));
  }
  return completers;
}

/**
 * Every lesson in course order, grouped by module, with how many inactive
 * students stopped there. Each of them counts at one lesson only. Modules
 * without lessons are left out, so a course with no lessons gives an empty list.
 */
export function getCourseStoppingPoints(courseId: number, now: Date) {
  const courseLessons = getLessonsInOrder(courseId);
  const completers = getLessonCompleters(courseId);
  const standings = getStudentStandings([courseId], now);

  const stoppedAt = new Map<number, number>();
  for (const { userId, status } of standings) {
    if (status !== "inactive") continue;
    const stop = courseLessons.find(
      (lesson) => !completers.get(lesson.id)?.has(userId)
    );
    if (stop) stoppedAt.set(stop.id, (stoppedAt.get(stop.id) ?? 0) + 1);
  }

  return groupByModule(courseLessons, (lesson): LessonStop => {
    const completed = standings.filter((s) =>
      completers.get(lesson.id)?.has(s.userId)
    );
    return {
      id: lesson.id,
      title: lesson.title,
      stoppedStudents: stoppedAt.get(lesson.id) ?? 0,
      completedByRate: percentage(completed.length, standings.length),
    };
  });
}

// ─── Quiz results ───

/**
 * The best score, from 0 to 1, of each enrolled student who attempted a quiz.
 * Joining enrollments is what keeps out everyone else's attempts.
 */
function getBestScores(courseId: number) {
  const rows = db
    .select({
      quizId: quizAttempts.quizId,
      score: sql<number>`max(${quizAttempts.score})`,
    })
    .from(quizAttempts)
    .innerJoin(quizzes, eq(quizAttempts.quizId, quizzes.id))
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(
      enrollments,
      and(
        eq(enrollments.courseId, modules.courseId),
        eq(enrollments.userId, quizAttempts.userId)
      )
    )
    .where(eq(modules.courseId, courseId))
    .groupBy(quizAttempts.quizId, quizAttempts.userId)
    .all();

  const bestScores = new Map<number, number[]>();
  for (const { quizId, score } of rows) {
    const scores = bestScores.get(quizId) ?? [];
    scores.push(score);
    bestScores.set(quizId, scores);
  }
  return bestScores;
}

/**
 * Every quiz in course order, with results counted per student on their best
 * attempt. Whether that passed is worked out from the quiz's current passing
 * score, because older attempts were stored under a different rule.
 */
export function getCourseQuizResults(courseId: number) {
  const bestScores = getBestScores(courseId);

  return db
    .select({
      id: quizzes.id,
      title: quizzes.title,
      lessonTitle: lessons.title,
      passingScore: quizzes.passingScore,
    })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .orderBy(...COURSE_ORDER, asc(quizzes.id))
    .all()
    .map(({ passingScore, ...quiz }) => {
      const scores = bestScores.get(quiz.id) ?? [];
      const passed = scores.filter((s) => isPassingScore(s, passingScore));
      const sum = scores.reduce((total, score) => total + score, 0);
      return {
        ...quiz,
        /** Rounded percentage needed to pass. */
        passingPercentage: Math.round(passingScore * 100),
        studentsAttempted: scores.length,
        /** Share of the students who attempted it. Null when none have. */
        passRate: percentage(passed.length, scores.length),
        /** Rounded percentage. Null when no students have attempted it. */
        averageBestScore: percentage(sum, scores.length),
      };
    });
}

// ─── Student list ───

type ListedStudent = Omit<StudentStanding, "progress"> & {
  name: string;
  email: string;
  /** Rounded percentage. Null when the course has no lessons. */
  progress: number | null;
};

function getEnrolledUsers(courseId: number) {
  const rows = db
    .selectDistinct({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .innerJoin(enrollments, eq(enrollments.userId, users.id))
    .where(eq(enrollments.courseId, courseId))
    .all();

  return new Map(rows.map((row) => [row.id, row]));
}

/** Everyone enrolled in a course, each with where they stand in it. */
function getEnrolledStudents(courseId: number, now: Date): ListedStudent[] {
  const enrolledUsers = getEnrolledUsers(courseId);
  return getStudentStandings([courseId], now).map((standing) => {
    const { name, email } = enrolledUsers.get(standing.userId)!;
    const progress = percentage(
      standing.completedLessons,
      standing.totalLessons
    );
    return { ...standing, name, email, progress };
  });
}

type StudentOrder = (a: ListedStudent, b: ListedStudent) => number;

const byProgress: StudentOrder = (a, b) =>
  (a.progress ?? 0) - (b.progress ?? 0);

/** Longest quiet first. ISO strings in UTC sort chronologically. */
const byActivity: StudentOrder = (a, b) =>
  a.lastActivityAt < b.lastActivityAt
    ? -1
    : Number(a.lastActivityAt > b.lastActivityAt);

const byInactiveFirst: StudentOrder = (a, b) =>
  Number(b.status === "inactive") - Number(a.status === "inactive") ||
  byActivity(a, b);

const STUDENT_ORDERS: Record<StudentSort, StudentOrder> = {
  inactive_first: byInactiveFirst,
  progress_asc: byProgress,
  progress_desc: (a, b) => byProgress(b, a),
  activity_asc: byActivity,
  activity_desc: (a, b) => byActivity(b, a),
};

/** Never ties, so a student cannot appear on two pages or on none. */
const byName: StudentOrder = (a, b) =>
  a.name.localeCompare(b.name) || a.userId - b.userId;

/**
 * One page of the students enrolled in a course who match the search and
 * status. A page past the end falls back to the first.
 */
export function getCourseStudents(
  courseId: number,
  search: string,
  status: StudentStatus | null,
  sort: StudentSort,
  page: number,
  now: Date
) {
  const enrolled = getEnrolledStudents(courseId, now);

  const term = search.toLowerCase();
  const matches = enrolled
    .filter(
      (student) =>
        (status === null || student.status === status) &&
        (student.name.toLowerCase().includes(term) ||
          student.email.toLowerCase().includes(term))
    )
    .sort((a, b) => STUDENT_ORDERS[sort](a, b) || byName(a, b));

  const pageCount = Math.max(1, Math.ceil(matches.length / STUDENTS_PER_PAGE));
  const shownPage = page <= pageCount ? page : 1;
  const start = (shownPage - 1) * STUDENTS_PER_PAGE;

  return {
    students: matches.slice(start, start + STUDENTS_PER_PAGE),
    page: shownPage,
    pageCount,
    matchCount: matches.length,
    enrolledCount: enrolled.length,
  };
}

// ─── A student in a course ───

/**
 * The student's progress row for each lesson they have opened or completed.
 * Should a lesson have several, the latest completion wins.
 */
function getLessonRecords(courseId: number, userId: number) {
  const rows = db
    .select({
      lessonId: lessonProgress.lessonId,
      state: lessonProgress.status,
      completedAt: lessonProgress.completedAt,
    })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(eq(modules.courseId, courseId), eq(lessonProgress.userId, userId))
    )
    .orderBy(
      // The last row for a lesson is the one kept.
      asc(eq(lessonProgress.status, LessonProgressStatus.Completed)),
      asc(lessonProgress.completedAt)
    )
    .all();

  return new Map(rows.map((row) => [row.lessonId, row]));
}

/** Every attempt, by quiz in course order, then oldest first. */
function getQuizAttempts(courseId: number, userId: number) {
  return db
    .select({
      id: quizAttempts.id,
      quizTitle: quizzes.title,
      lessonTitle: lessons.title,
      score: quizAttempts.score,
      passingScore: quizzes.passingScore,
      attemptedAt: quizAttempts.attemptedAt,
    })
    .from(quizAttempts)
    .innerJoin(quizzes, eq(quizAttempts.quizId, quizzes.id))
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(and(eq(modules.courseId, courseId), eq(quizAttempts.userId, userId)))
    .orderBy(
      ...COURSE_ORDER,
      asc(quizzes.id),
      asc(quizAttempts.attemptedAt),
      asc(quizAttempts.id)
    )
    .all()
    .map(({ score, passingScore, ...attempt }) => ({
      ...attempt,
      scorePercentage: Math.round(score * 100),
      passingPercentage: Math.round(passingScore * 100),
      /** Judged now, because older attempts were stored under another rule. */
      passed: isPassingScore(score, passingScore),
    }));
}

/**
 * One student's record in one course, with the same position as the student
 * list. Null when they are not enrolled.
 */
export function getStudentInCourse(
  courseId: number,
  userId: number,
  now: Date
) {
  const student = getEnrolledStudents(courseId, now).find(
    (s) => s.userId === userId
  );
  if (!student) return null;

  const records = getLessonRecords(courseId, userId);
  return {
    ...student,
    modules: groupByModule(getLessonsInOrder(courseId), (lesson) => {
      const state =
        records.get(lesson.id)?.state ?? LessonProgressStatus.NotStarted;
      return {
        id: lesson.id,
        title: lesson.title,
        state,
        /** Null unless the lesson is completed. */
        completedAt:
          state === LessonProgressStatus.Completed
            ? (records.get(lesson.id)?.completedAt ?? null)
            : null,
      };
    }),
    quizAttempts: getQuizAttempts(courseId, userId),
  };
}
