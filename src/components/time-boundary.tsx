import type { ReactNode } from "react";

// Compare actual instants so dates, offsets and DST transitions are respected.
export function TimeBoundary({ earlier, later, children }: {
  earlier?: string | null; later?: string | null; children: ReactNode;
}) {
  const delta = earlier && later ? Math.floor(Date.parse(later) / 1000) - Math.floor(Date.parse(earlier) / 1000) : 0;
  if (!delta) return <>{children}</>;
  const kind = delta > 0 ? "Gap" : "Overlap";
  const seconds = Math.abs(delta);
  const duration = seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m" + (seconds % 60 ? " " + seconds % 60 + "s" : "");
  return <span data-boundary={kind.toLowerCase()} title={kind + " · " + duration}>{children}</span>;
}
