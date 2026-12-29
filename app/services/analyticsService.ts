import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  quizAttempts,
  quizzes,
  videoWatchEvents,
  CourseStatus,
  LessonProgressStatus,
} from "~/db/schema";
import { INACTIVE_AFTER_DAYS } from "~/lib/analytics";
import { getCourseRatingSummaries } from "~/services/courseRatingService";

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

export type StudentStatus =
  | "completed"
  | "inactive"
  | "not_started"
  | "in_progress";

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
