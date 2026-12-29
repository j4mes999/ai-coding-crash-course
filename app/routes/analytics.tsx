import { isRouteErrorResponse, Link } from "react-router";
import type { Route } from "./+types/analytics";
import { getAnalyticsOverview } from "~/services/analyticsService";
import { getAllCourses, getCoursesByInstructor } from "~/services/courseService";
import { INACTIVE_AFTER_DAYS } from "~/lib/analytics";
import { requireInstructorOrAdmin } from "~/lib/access.server";
import { CourseStatusBadge } from "~/components/course-status-badge";
import { StarRating } from "~/components/star-rating";
import { Card, CardContent } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { AlertTriangle, ChartColumn } from "lucide-react";

export function meta() {
  return [
    { title: "Analytics — Cadence" },
    { name: "description", content: "Compare how your courses are performing" },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { userId, isAdmin } = await requireInstructorOrAdmin(request);

  // Chosen from the signed-in user, never from the URL.
  const courses = isAdmin ? getAllCourses() : getCoursesByInstructor(userId);
  const overview = getAnalyticsOverview(
    courses.map((course) => course.id),
    new Date()
  );

  return { ...overview, isAdmin };
}

/** "–" rather than 0% where a percentage has no meaning. */
function formatPercentage(value: number | null) {
  return value === null ? "–" : `${value}%`;
}

function TotalCard({ label, value }: { label: string; value: string | number }) {
  return (
    <Card>
      <CardContent>
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-1 text-3xl font-bold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

function ProgressBar({ value }: { value: number | null }) {
  if (value === null) return formatPercentage(value);

  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 rounded-full bg-muted">
        <div
          className="h-2 rounded-full bg-primary"
          style={{ width: `${value}%` }}
        />
      </div>
      <span>{formatPercentage(value)}</span>
    </div>
  );
}

const COLUMNS = [
  "Course",
  "Status",
  "Students",
  "No lessons completed",
  "Average progress",
  "Completion rate",
  "Inactive",
  "Rating",
];

export default function AnalyticsOverview({ loaderData }: Route.ComponentProps) {
  const { totals, courses, isAdmin } = loaderData;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Analytics</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Analytics</h1>
        <p className="mt-1 text-muted-foreground">
          {isAdmin
            ? "How every course on the platform is performing"
            : "How the courses assigned to you are performing"}
        </p>
      </div>

      {courses.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <ChartColumn className="mx-auto mb-3 size-8 text-muted-foreground/50" />
            <p className="font-medium">No courses to show yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {isAdmin ? "Courses" : "Courses assigned to you"} appear here once
              they are published, or as soon as a draft has students.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <TotalCard label="Unique students" value={totals.uniqueStudents} />
            <TotalCard label="Enrollments" value={totals.enrollments} />
            <TotalCard
              label="Overall completion rate"
              value={formatPercentage(totals.completionRate)}
            />
            <TotalCard
              label="Inactive enrollments"
              value={totals.inactiveEnrollments}
            />
          </div>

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
                    {courses.map((course) => (
                      <tr
                        key={course.id}
                        className="border-b border-border text-sm tabular-nums last:border-0"
                      >
                        <td className="px-4 py-3 font-medium">
                          {course.title}
                        </td>
                        <td className="px-4 py-3">
                          <CourseStatusBadge status={course.status} />
                        </td>
                        <td className="px-4 py-3">{course.enrolledStudents}</td>
                        <td className="px-4 py-3">
                          {formatPercentage(course.noLessonsCompletedRate)}
                        </td>
                        <td className="px-4 py-3">
                          <ProgressBar value={course.averageProgress} />
                        </td>
                        <td className="px-4 py-3">
                          <ProgressBar value={course.completionRate} />
                        </td>
                        <td className="px-4 py-3">{course.inactiveStudents}</td>
                        <td className="px-4 py-3">
                          <StarRating {...course.rating} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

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
  let message = "An unexpected error occurred while loading analytics.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
    } else if (error.status === 403) {
      title = "Access denied";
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
        <Link to="/">
          <Button>Go Home</Button>
        </Link>
      </div>
    </div>
  );
}
