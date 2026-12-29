import { data, isRouteErrorResponse, Link, useLocation } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/analytics.$courseId.students.$studentId";
import { LessonProgressStatus } from "~/db/schema";
import { getStudentInCourse } from "~/services/analyticsService";
import { getCourseById } from "~/services/courseService";
import { formatDate } from "~/lib/analytics";
import { requireInstructorOrAdmin, requireStaff } from "~/lib/access.server";
import { parseParams } from "~/lib/validation";
import { EmptyState } from "~/components/empty-state";
import { ProgressBar } from "~/components/progress-bar";
import { StudentStatusBadge } from "~/components/student-status-badge";
import { ModuleRows, TableCard } from "~/components/table-card";
import { Card, CardContent } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  PlayCircle,
} from "lucide-react";

const studentAnalyticsParamsSchema = z.object({
  courseId: z.coerce.number().int(),
  studentId: z.coerce.number().int(),
});

export function meta({ loaderData }: Route.MetaArgs) {
  const name = loaderData?.student.name ?? "Student";
  const course = loaderData?.course.title ?? "a course";
  return [
    { title: `Analytics: ${name} — Cadence` },
    { name: "description", content: `How ${name} is doing in ${course}` },
  ];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  // Both are needed: requireStaff alone would let in a former instructor whose
  // course still names them.
  await requireInstructorOrAdmin(request);
  const { courseId, studentId } = parseParams(
    params,
    studentAnalyticsParamsSchema
  );
  await requireStaff(request, courseId);

  const course = getCourseById(courseId);
  if (!course) {
    throw data("Course not found.", { status: 404 });
  }

  const student = getStudentInCourse(courseId, studentId, new Date());
  if (!student) {
    throw data("This person is not enrolled in the course.", { status: 404 });
  }

  return { course: { id: course.id, title: course.title }, student };
}

const LESSON_STATES = {
  [LessonProgressStatus.NotStarted]: {
    label: "Not started",
    icon: Circle,
    color: "text-muted-foreground",
  },
  [LessonProgressStatus.InProgress]: {
    label: "In progress",
    icon: PlayCircle,
    color: "text-blue-500",
  },
  [LessonProgressStatus.Completed]: {
    label: "Completed",
    icon: CheckCircle2,
    color: "text-green-500",
  },
};

function LessonState({ state }: { state: LessonProgressStatus }) {
  const { label, icon: Icon, color } = LESSON_STATES[state];
  return (
    <span className="flex items-center gap-2">
      <Icon className={`size-4 shrink-0 ${color}`} />
      {label}
    </span>
  );
}

function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent>
        <dt className="text-sm text-muted-foreground">{label}</dt>
        <dd className="mt-2 font-medium tabular-nums">{children}</dd>
      </CardContent>
    </Card>
  );
}

const LESSON_COLUMNS = ["Lesson", "State", "Completed on"];
const ATTEMPT_COLUMNS = ["Quiz", "Score", "Result", "Date"];

export default function StudentAnalytics({ loaderData }: Route.ComponentProps) {
  const { course, student } = loaderData;
  // Set by the student list, so going back shows the same view of it.
  const { search } = useLocation();
  const courseUrl = `/analytics/${course.id}${search}`;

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
        <Link to={courseUrl} className="hover:text-foreground">
          {course.title}
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">{student.name}</span>
      </nav>

      <Link
        to={courseUrl}
        className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 size-4" />
        Back to {course.title}
      </Link>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">{student.name}</h1>
        <p className="mt-1 text-muted-foreground">{student.email}</p>
      </div>

      <dl className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Progress">
          <ProgressBar value={student.progress} />
        </Fact>
        <Fact label="Status">
          <StudentStatusBadge status={student.status} />
        </Fact>
        <Fact label="Enrolled">{formatDate(student.enrolledAt)}</Fact>
        <Fact label="Last activity">{formatDate(student.lastActivityAt)}</Fact>
      </dl>

      <section className="mb-8">
        <h2 className="mb-4 text-xl font-semibold">Lessons</h2>
        {student.modules.length === 0 ? (
          <EmptyState icon={BookOpen} title="No lessons yet">
            Progress appears here once this course has lessons.
          </EmptyState>
        ) : (
          <TableCard columns={LESSON_COLUMNS}>
            {student.modules.map((module) => (
              <ModuleRows
                key={module.id}
                title={module.title}
                columnCount={LESSON_COLUMNS.length}
              >
                {module.lessons.map((lesson) => (
                  <tr key={lesson.id} className="text-sm tabular-nums">
                    <td className="px-4 py-2">{lesson.title}</td>
                    <td className="px-4 py-2">
                      <LessonState state={lesson.state} />
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {lesson.completedAt
                        ? formatDate(lesson.completedAt)
                        : "–"}
                    </td>
                  </tr>
                ))}
              </ModuleRows>
            ))}
          </TableCard>
        )}
      </section>

      <section>
        <h2 className="mb-4 text-xl font-semibold">Quiz attempts</h2>
        {student.quizAttempts.length === 0 ? (
          <EmptyState icon={ClipboardCheck} title="No quiz attempts yet">
            Attempts appear here once {student.name} takes a quiz.
          </EmptyState>
        ) : (
          <TableCard columns={ATTEMPT_COLUMNS}>
            <tbody>
              {student.quizAttempts.map((attempt) => (
                <tr
                  key={attempt.id}
                  className="border-b border-border text-sm tabular-nums last:border-0"
                >
                  <td className="px-4 py-3">
                    <p className="font-medium">{attempt.quizTitle}</p>
                    <p className="text-xs text-muted-foreground">
                      {attempt.lessonTitle} · {attempt.passingPercentage}% to
                      pass
                    </p>
                  </td>
                  <td className="px-4 py-3">{attempt.scorePercentage}%</td>
                  <td className="px-4 py-3">
                    {attempt.passed ? "Passed" : "Not passed"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {formatDate(attempt.attemptedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
      </section>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading this student.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
    } else if (error.status === 403) {
      title = "Access denied";
    } else if (error.status === 404) {
      title = "Not found";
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
