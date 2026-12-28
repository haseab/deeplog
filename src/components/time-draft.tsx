"use client";

import * as React from "react";

type TimeDraft = { start: string; stop: string | null };

export const TimeDraftContext = React.createContext<{
  draft: TimeDraft | null;
  setDraft: (draft: TimeDraft | null) => void;
} | null>(null);

// Keep unsubmitted times between the two cells, outside the entry and save queue.
export function TimeDraftProvider({ children }: React.PropsWithChildren) {
  const [draft, setDraft] = React.useState<TimeDraft | null>(null);
  const value = React.useMemo(() => ({ draft, setDraft }), [draft]);
  return <TimeDraftContext.Provider value={value}>{children}</TimeDraftContext.Provider>;
}
