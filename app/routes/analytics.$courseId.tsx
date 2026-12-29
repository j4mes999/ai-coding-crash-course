import { data, Form, isRouteErrorResponse, Link } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/analytics.$courseId";
import { getCourseStudents } from "~/services/analyticsService";
import { getCourseById } from "~/services/courseService";
import {
  INACTIVE_AFTER_DAYS,
  STUDENT_SORTS,
  STUDENT_STATUSES,
  STUDENTS_PER_PAGE,
  type StudentSort,
} from "~/lib/analytics";
import { requireInstructorOrAdmin, requireStaff } from "~/lib/access.server";
import { parseParams } from "~/lib/validation";
import { CourseStatusBadge } from "~/components/course-status-badge";
import { ProgressBar } from "~/components/progress-bar";
import {
  STUDENT_STATUS_LABELS,
  StudentStatusBadge,
} from "~/components/student-status-badge";
import { Card, CardContent } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { AlertTriangle, ArrowLeft, Search, Users } from "lucide-react";

const courseAnalyticsParamsSchema = z.object({
  courseId: z.coerce.number().int(),
});

/** Each invalid or missing value falls back on its own. */
const studentListSchema = z.object({
  q: z.string().trim().catch(""),
  status: z.enum(STUDENT_STATUSES).nullable().catch(null),
  sort: z.enum(STUDENT_SORTS).catch(STUDENT_SORTS[0]),
  page: z.coerce.number().int().min(1).catch(1),
});

const SORT_LABELS: Record<StudentSort, string> = {
  inactive_first: "Inactive first",
  progress_asc: "Progress: low to high",
  progress_desc: "Progress: high to low",
  activity_asc: "Last activity: oldest first",
  activity_desc: "Last activity: newest first",
};

export function meta({ loaderData }: Route.MetaArgs) {
  const title = loaderData?.course.title ?? "Course";
  return [
    { title: `Analytics: ${title} — Cadence` },
    { name: "description", content: `How students are doing in ${title}` },
  ];
}

export async function loader({ request, params, url }: Route.LoaderArgs) {
  // Both are needed: requireStaff alone would let in a former instructor whose
  // course still names them.
  await requireInstructorOrAdmin(request);
  const { courseId } = parseParams(params, courseAnalyticsParamsSchema);
  await requireStaff(request, courseId);

  const course = getCourseById(courseId);
  if (!course) {
    throw data("Course not found.", { status: 404 });
  }

  const {
    q: search,
    status,
    sort,
    page,
  } = studentListSchema.parse(Object.fromEntries(url.searchParams));

  return {
    course: { id: course.id, title: course.title, status: course.status },
    search,
    status,
    sort,
    ...getCourseStudents(courseId, search, status, sort, page, new Date()),
  };
}

function formatDate(date: string) {
  return new Date(date).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    // The same day on the server and in the browser.
    timeZone: "UTC",
  });
}

function PageLink({
  to,
  disabled,
  children,
}: {
  to: string;
  disabled: boolean;
  children: string;
}) {
  if (disabled) {
    return (
      <Button variant="outline" size="sm" disabled>
        {children}
      </Button>
    );
  }

  return (
    <Button variant="outline" size="sm" asChild>
      <Link to={to}>{children}</Link>
    </Button>
  );
}

const COLUMNS = ["Student", "Progress", "Status", "Last activity"];

const SELECT_CLASS =
  "h-10 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export default function CourseAnalytics({ loaderData }: Route.ComponentProps) {
  const {
    course,
    students,
    search,
    status,
    sort,
    page,
    pageCount,
    matchCount,
    enrolledCount,
  } = loaderData;

  function pageUrl(target: number) {
    const params = new URLSearchParams();
    if (search) params.set("q", search);
    if (status) params.set("status", status);
    if (sort !== STUDENT_SORTS[0]) params.set("sort", sort);
    if (target > 1) params.set("page", String(target));
    return `/analytics/${course.id}?${params}`;
  }

  const firstShown = (page - 1) * STUDENTS_PER_PAGE + 1;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <Link to="/analytics" className="hover:text-foreground">
          Analytics
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">{course.title}</span>
      </nav>

      <Link
        to="/analytics"
        className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 size-4" />
        Back to Analytics
      </Link>

      <div className="mb-8">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-bold">{course.title}</h1>
          <CourseStatusBadge status={course.status} />
        </div>
        <p className="mt-1 text-muted-foreground">
          {enrolledCount} {enrolledCount === 1 ? "student" : "students"}{" "}
          enrolled
        </p>
      </div>

      <h2 className="mb-4 text-xl font-semibold">Students</h2>

      {enrolledCount === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <Users className="mx-auto mb-3 size-8 text-muted-foreground/50" />
            <p className="font-medium">No students enrolled yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Students appear here as soon as they enroll in this course.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Submitting leaves the page out, so a new view starts at page 1.
              The key resets the fields when the URL changes by a link. */}
          <Form
            key={`${search}|${status}|${sort}`}
            method="get"
            className="mb-4 flex flex-col gap-4 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                name="q"
                defaultValue={search}
                aria-label="Search students"
                placeholder="Search by name or email..."
                className="h-10 w-full rounded-md border border-input bg-background pl-10 pr-4 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <select
              name="status"
              defaultValue={status ?? ""}
              aria-label="Filter by status"
              className={SELECT_CLASS}
            >
              <option value="">All statuses</option>
              {STUDENT_STATUSES.map((option) => (
                <option key={option} value={option}>
                  {STUDENT_STATUS_LABELS[option]}
                </option>
              ))}
            </select>
            <select
              name="sort"
              defaultValue={sort}
              aria-label="Sort students"
              className={SELECT_CLASS}
            >
              {STUDENT_SORTS.map((option) => (
                <option key={option} value={option}>
                  {SORT_LABELS[option]}
                </option>
              ))}
            </select>
            <Button type="submit" className="h-10">
              Apply
            </Button>
          </Form>

          {matchCount === 0 ? (
            <Card>
              <CardContent className="py-8 text-center">
                <Users className="mx-auto mb-3 size-8 text-muted-foreground/50" />
                <p className="font-medium">No students match</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Try a different search or status, or{" "}
                  <Link
                    to={`/analytics/${course.id}`}
                    className="text-primary hover:underline"
                  >
                    show all students
                  </Link>
                  .
                </p>
              </CardContent>
            </Card>
          ) : (
            <>
              <Card className="py-0">
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border bg-muted/50">
                          {COLUMNS.map((column) => (
                            <th
                              key={column}
                              className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                            >
                              {column}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {students.map((student) => (
                          <tr
                            key={student.userId}
                            className="border-b border-border text-sm tabular-nums last:border-0"
                          >
                            <td className="px-4 py-3">
                              <p className="font-medium">{student.name}</p>
                              <p className="text-xs text-muted-foreground">
                                {student.email}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <ProgressBar
                                value={
                                  student.totalLessons === 0
                                    ? null
                                    : student.progress
                                }
                              />
                            </td>
                            <td className="px-4 py-3">
                              <StudentStatusBadge status={student.status} />
                            </td>
                            <td className="px-4 py-3 text-muted-foreground">
                              {formatDate(student.lastActivityAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-4 text-sm text-muted-foreground">
                <p>
                  Showing {firstShown}–{firstShown + students.length - 1} of{" "}
                  {matchCount}
                </p>
                {pageCount > 1 && (
                  <nav aria-label="Pages" className="flex items-center gap-3">
                    <PageLink to={pageUrl(page - 1)} disabled={page === 1}>
                      Previous
                    </PageLink>
                    <span>
                      Page {page} of {pageCount}
                    </span>
                    <PageLink
                      to={pageUrl(page + 1)}
                      disabled={page === pageCount}
                    >
                      Next
                    </PageLink>
                  </nav>
                )}
              </div>
            </>
          )}

          <p className="mt-4 text-sm text-muted-foreground">
            Inactive means not finished, with no lesson, quiz or video activity
            for more than {INACTIVE_AFTER_DAYS} days.
          </p>
        </>
      )}
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading this course.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
    } else if (error.status === 403) {
      title = "Access denied";
    } else if (error.status === 404) {
      title = "Course not found";
    } else {
      title = `Error ${error.status}`;
    }
    message = typeof error.data === "string" ? error.data : error.statusText;
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <Link to="/analytics">
            <Button variant="outline">Analytics</Button>
          </Link>
          <Link to="/">
            <Button>Go Home</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
