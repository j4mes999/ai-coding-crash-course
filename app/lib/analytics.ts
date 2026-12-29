// Analytics constants live here rather than in analyticsService so that pages
// can use them without pulling the database driver into the browser bundle.

/** A student who has not completed is inactive after more than this long. */
export const INACTIVE_AFTER_DAYS = 14;

export const STUDENT_STATUSES = [
  "inactive",
  "not_started",
  "in_progress",
  "completed",
] as const;

export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export const STUDENT_SORTS = [
  "inactive_first",
  "progress_asc",
  "progress_desc",
  "activity_asc",
  "activity_desc",
] as const;

export type StudentSort = (typeof STUDENT_SORTS)[number];

export const DEFAULT_STUDENT_SORT: StudentSort = "inactive_first";

export const STUDENTS_PER_PAGE = 50;

/** "–" rather than 0% where a percentage has no meaning. */
export function formatPercentage(value: number | null) {
  return value === null ? "–" : `${value}%`;
}

export function formatDate(date: string) {
  return new Date(date).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    // The same day on the server and in the browser.
    timeZone: "UTC",
  });
}
