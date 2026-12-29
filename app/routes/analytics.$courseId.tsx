import { data, Form, isRouteErrorResponse, Link } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/analytics.$courseId";
import {
  getCourseQuizResults,
  getCourseStoppingPoints,
  getCourseStudents,
} from "~/services/analyticsService";
import { getCourseById } from "~/services/courseService";
import {
  DEFAULT_STUDENT_SORT,
  INACTIVE_AFTER_DAYS,
  STUDENT_SORTS,
  STUDENT_STATUSES,
  STUDENTS_PER_PAGE,
  formatDate,
  type StudentSort,
} from "~/lib/analytics";
import { requireInstructorOrAdmin, requireStaff } from "~/lib/access.server";
import { parseParams } from "~/lib/validation";
import { CourseStatusBadge } from "~/components/course-status-badge";
import { EmptyState } from "~/components/empty-state";
import { ProgressBar } from "~/components/progress-bar";
import { ModuleRows, TableCard } from "~/components/table-card";
import {
  STUDENT_STATUS_LABELS,
  StudentStatusBadge,
} from "~/components/student-status-badge";
import { Button } from "~/components/ui/button";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ClipboardCheck,
  Search,
  Users,
} from "lucide-react";

const courseAnalyticsParamsSchema = z.object({
  courseId: z.coerce.number().int(),
});

/** Each invalid or missing value falls back on its own. */
const studentListSchema = z.object({
  q: z.string().trim().catch(""),
  status: z.enum(STUDENT_STATUSES).nullable().catch(null),
  sort: z.enum(STUDENT_SORTS).catch(DEFAULT_STUDENT_SORT),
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

  const now = new Date();

  return {
    course: { id: course.id, title: course.title, status: course.status },
    search,
    status,
    sort,
    stoppingPoints: getCourseStoppingPoints(courseId, now),
    quizResults: getCourseQuizResults(courseId),
    ...getCourseStudents(courseId, search, status, sort, page, now),
  };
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

const STOPPING_POINT_COLUMNS = ["Lesson", "Stopped here", "Completed by"];

function StoppingPoints({
  modules,
  enrolledCount,
}: {
  modules: Route.ComponentProps["loaderData"]["stoppingPoints"];
  enrolledCount: number;
}) {
  if (modules.length === 0) {
    return (
      <EmptyState icon={BookOpen} title="No lessons yet">
        Stopping points appear here once this course has lessons.
      </EmptyState>
    );
  }

  if (enrolledCount === 0) {
    return (
      <EmptyState icon={BookOpen} title="No stopping points yet">
        They appear here once students enroll in this course.
      </EmptyState>
    );
  }

  // The longest bar is the lesson where most students stopped.
  const mostStopped = Math.max(
    ...modules.flatMap((module) =>
      module.lessons.map((lesson) => lesson.stoppedStudents)
    )
  );

  return (
    <>
      <TableCard columns={STOPPING_POINT_COLUMNS}>
        {modules.map((module) => (
          <ModuleRows
            key={module.id}
            title={module.title}
            columnCount={STOPPING_POINT_COLUMNS.length}
          >
            {module.lessons.map((lesson) => (
              <tr key={lesson.id} className="text-sm tabular-nums">
                <td className="px-4 py-2">{lesson.title}</td>
                <td className="px-4 py-2">
                  <div className="flex items-center gap-2">
                    <div className="h-2 w-32">
                      {lesson.stoppedStudents > 0 && (
                        <div
                          className="h-2 rounded-full bg-destructive"
                          style={{
                            width: `${(lesson.stoppedStudents / mostStopped) * 100}%`,
                          }}
                        />
                      )}
                    </div>
                    <span>{lesson.stoppedStudents}</span>
                  </div>
                </td>
                <td className="px-4 py-2">
                  <ProgressBar value={lesson.completedByRate} />
                </td>
              </tr>
            ))}
          </ModuleRows>
        ))}
      </TableCard>
      <p className="mt-4 text-sm text-muted-foreground">
        Each inactive student is counted once, at the first lesson they have not
        completed. Completed by is the share of all enrolled students.
      </p>
    </>
  );
}

const QUIZ_COLUMNS = [
  "Quiz",
  "Students attempted",
  "Passed",
  "Average best score",
];

function QuizResults({
  quizzes,
}: {
  quizzes: Route.ComponentProps["loaderData"]["quizResults"];
}) {
  if (quizzes.length === 0) {
    return (
      <EmptyState icon={ClipboardCheck} title="No quizzes yet">
        Results appear here once this course has a quiz.
      </EmptyState>
    );
  }

  return (
    <>
      <TableCard columns={QUIZ_COLUMNS}>
        <tbody>
          {quizzes.map((quiz) => (
            <tr
              key={quiz.id}
              className="border-b border-border text-sm tabular-nums last:border-0"
            >
              <td className="px-4 py-3">
                <p className="font-medium">{quiz.title}</p>
                <p className="text-xs text-muted-foreground">
                  {quiz.lessonTitle} · {quiz.passingPercentage}% to pass
                </p>
              </td>
              <td className="px-4 py-3">{quiz.studentsAttempted}</td>
              <td className="px-4 py-3">
                <ProgressBar value={quiz.passRate} />
              </td>
              <td className="px-4 py-3">
                <ProgressBar value={quiz.averageBestScore} />
              </td>
            </tr>
          ))}
        </tbody>
      </TableCard>
      <p className="mt-4 text-sm text-muted-foreground">
        Each student counts once per quiz, on their best attempt. Passed is the
        share of the students who attempted it.
      </p>
    </>
  );
}

const STUDENT_COLUMNS = ["Student", "Progress", "Status", "Last activity"];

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
    stoppingPoints,
    quizResults,
  } = loaderData;

  /** The current view of the list, on the given page, as a query string. */
  function listQuery(target: number) {
    const params = new URLSearchParams();
    if (search) params.set("q", search);
    if (status) params.set("status", status);
    if (sort !== DEFAULT_STUDENT_SORT) params.set("sort", sort);
    if (target > 1) params.set("page", String(target));
    return `?${params}`;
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

      <section className="mb-8">
        <h2 className="mb-4 text-xl font-semibold">Where students stop</h2>
        <StoppingPoints
          modules={stoppingPoints}
          enrolledCount={enrolledCount}
        />
      </section>

      <section className="mb-8">
        <h2 className="mb-4 text-xl font-semibold">Quiz results</h2>
        <QuizResults quizzes={quizResults} />
      </section>

      <h2 className="mb-4 text-xl font-semibold">Students</h2>

      {enrolledCount === 0 ? (
        <EmptyState icon={Users} title="No students enrolled yet">
          Students appear here as soon as they enroll in this course.
        </EmptyState>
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
            <EmptyState icon={Users} title="No students match">
              Try a different search or status, or{" "}
              <Link
                to={`/analytics/${course.id}`}
                className="text-primary hover:underline"
              >
                show all students
              </Link>
              .
            </EmptyState>
          ) : (
            <>
              <TableCard columns={STUDENT_COLUMNS}>
                <tbody>
                  {students.map((student) => (
                    <tr
                      key={student.userId}
                      className="border-b border-border text-sm tabular-nums last:border-0"
                    >
                      <td className="px-4 py-3">
                        {/* The query brings the list back as it was. */}
                        <Link
                          to={`/analytics/${course.id}/students/${student.userId}${listQuery(page)}`}
                          className="font-medium hover:underline"
                        >
                          {student.name}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {student.email}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <ProgressBar value={student.progress} />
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
              </TableCard>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-4 text-sm text-muted-foreground">
                <p>
                  Showing {firstShown}–{firstShown + students.length - 1} of{" "}
                  {matchCount}
                </p>
                {pageCount > 1 && (
                  <nav aria-label="Pages" className="flex items-center gap-3">
                    <PageLink
                      to={`/analytics/${course.id}${listQuery(page - 1)}`}
                      disabled={page === 1}
                    >
                      Previous
                    </PageLink>
                    <span>
                      Page {page} of {pageCount}
                    </span>
                    <PageLink
                      to={`/analytics/${course.id}${listQuery(page + 1)}`}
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
