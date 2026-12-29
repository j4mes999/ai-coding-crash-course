import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "~/components/ui/card";

export function EmptyState({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="py-8 text-center">
        <Icon className="mx-auto mb-3 size-8 text-muted-foreground/50" />
        <p className="font-medium">{title}</p>
        <p className="mt-1 text-sm text-muted-foreground">{children}</p>
      </CardContent>
    </Card>
  );
}
