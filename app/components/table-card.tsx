import { Card, CardContent } from "~/components/ui/card";

/** A table in a card. Children are its `tbody` elements. */
export function TableCard({
  columns,
  children,
}: {
  columns: string[];
  children: React.ReactNode;
}) {
  return (
    <Card className="py-0">
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                {columns.map((column) => (
                  <th
                    key={column}
                    className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            {children}
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

/** The rows for one module's lessons, under the module's title. */
export function ModuleRows({
  title,
  columnCount,
  children,
}: {
  title: string;
  columnCount: number;
  children: React.ReactNode;
}) {
  return (
    <tbody className="border-b border-border last:border-0">
      <tr>
        <th
          colSpan={columnCount}
          scope="rowgroup"
          className="px-4 pb-1 pt-4 text-left text-sm font-semibold"
        >
          {title}
        </th>
      </tr>
      {children}
    </tbody>
  );
}
