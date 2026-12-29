import type { StudentStatus } from "~/lib/analytics";
import { cn } from "~/lib/utils";

export const STUDENT_STATUS_LABELS: Record<StudentStatus, string> = {
  inactive: "Inactive",
  not_started: "Not Started",
  in_progress: "In Progress",
  completed: "Completed",
};

const COLORS: Record<StudentStatus, string> = {
  inactive:
    "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
  not_started:
    "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400",
  in_progress:
    "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400",
  completed:
    "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
};

export function StudentStatusBadge({ status }: { status: StudentStatus }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
        COLORS[status]
      )}
    >
      {STUDENT_STATUS_LABELS[status]}
    </span>
  );
}
