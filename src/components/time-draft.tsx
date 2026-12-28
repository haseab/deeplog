"use client";

import * as React from "react";

type TimeDraft = { start: string; stop: string | null };
type Drafts = ReadonlyMap<number, TimeDraft>;
const TimelineDrafts = React.createContext<{
  drafts: Drafts;
  update: (key: number, draft: TimeDraft | null) => void;
} | null>(null);

export function TimelineDraftProvider({ children }: React.PropsWithChildren) {
  const [drafts, setDrafts] = React.useState<Drafts>(() => new Map());
  const update = React.useCallback((key: number, draft: TimeDraft | null) => {
    setDrafts(current => {
      if (!draft && !current.has(key)) return current;
      const next = new Map(current);
      if (draft) next.set(key, draft);
      else next.delete(key);
      return next;
    });
  }, []);
  return <TimelineDrafts.Provider value={{ drafts, update }}>{children}</TimelineDrafts.Provider>;
}

export const TimeDraftContext = React.createContext<{
  draft?: TimeDraft;
  previousStop?: string | null;
  nextStart?: string;
  setDraft: (draft: TimeDraft | null) => void;
} | null>(null);

// Only the edited row and neighbors sharing its boundaries receive new cell values.
export function TimeDraftProvider({ children, rowKey, previousKey, nextKey }: React.PropsWithChildren<{
  rowKey: number;
  previousKey?: number;
  nextKey?: number;
}>) {
  const { drafts, update } = React.useContext(TimelineDrafts)!;
  const draft = drafts.get(rowKey);
  const previousStop = previousKey === undefined ? undefined : drafts.get(previousKey)?.stop;
  const nextStart = nextKey === undefined ? undefined : drafts.get(nextKey)?.start;
  const setDraft = React.useCallback((value: TimeDraft | null) => update(rowKey, value), [rowKey, update]);
  const value = React.useMemo(() => ({ draft, previousStop, nextStart, setDraft }),
    [draft, previousStop, nextStart, setDraft]);
  return <TimeDraftContext.Provider value={value}>{children}</TimeDraftContext.Provider>;
}
