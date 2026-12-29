import { formatPercentage } from "~/lib/analytics";

/** Null shows "–", for when a percentage has no meaning. */
export function ProgressBar({ value }: { value: number | null }) {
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
