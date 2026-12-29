"use client";

import * as React from "react";

type TimeDraft = { start: string; stop: string | null };
type Preview = TimeDraft & { align?: "previous" | "both" };
type Drafts = ReadonlyMap<number, TimeDraft & { owner: number }>;
const TimelineDrafts = React.createContext<{
  drafts: Drafts;
  update: (key: number, changes: Map<number, TimeDraft> | null) => void;
} | null>(null);

export function TimelineDraftProvider({ children }: React.PropsWithChildren) {
  const [drafts, setDrafts] = React.useState<Drafts>(() => new Map());
  const update = React.useCallback((key: number, changes: Map<number, TimeDraft> | null) => {
    setDrafts(current => {
      // A force edit owns its neighboring previews too. Clear them together.
      const next = new Map(current);
      for (const [id, draft] of current) {
        if (draft.owner === key) next.delete(id);
      }
      changes?.forEach((draft, id) => next.set(id, { ...draft, owner: key }));
      return next;
    });
  }, []);
  return <TimelineDrafts.Provider value={{ drafts, update }}>{children}</TimelineDrafts.Provider>;
}

export const TimeDraftContext = React.createContext<{
  draft?: TimeDraft;
  previousStop?: string | null;
  nextStart?: string;
  setDraft: (draft: Preview | null) => void;
} | null>(null);

// Only the edited row and neighbors sharing its boundaries receive new cell values.
export function TimeDraftProvider({ children, rowKey, previousKey, nextKey, previousStart, nextStop }: React.PropsWithChildren<{
  rowKey: number;
  previousKey?: number;
  nextKey?: number;
  previousStart?: string;
  nextStop?: string | null;
}>) {
  const { drafts, update } = React.useContext(TimelineDrafts)!;
  const draft = drafts.get(rowKey);
  const previousStop = previousKey === undefined ? undefined : drafts.get(previousKey)?.stop;
  const nextStart = nextKey === undefined ? undefined : drafts.get(nextKey)?.start;
  const setDraft = React.useCallback((value: Preview | null) => {
    if (!value) return update(rowKey, null);
    const { start, stop, align } = value;
    const changes = new Map<number, TimeDraft>([[rowKey, { start, stop }]]);
    // Match force-save validation. Never preview a zero or negative neighbor.
    const moveNext = align === "both" && nextKey !== undefined && stop;
    if (align && (!previousStart || Date.parse(start) > Date.parse(previousStart)) &&
        (!moveNext || !nextStop || Date.parse(stop) < Date.parse(nextStop))) {
      if (previousKey !== undefined && previousStart) {
        changes.set(previousKey, { start: previousStart, stop: start });
      }
      if (moveNext) changes.set(nextKey, { start: stop, stop: nextStop || null });
    }
    update(rowKey, changes);
  }, [rowKey, previousKey, previousStart, nextKey, nextStop, update]);
  const value = React.useMemo(() => ({ draft, previousStop, nextStart, setDraft }),
    [draft, previousStop, nextStart, setDraft]);
  return <TimeDraftContext.Provider value={value}>{children}</TimeDraftContext.Provider>;
}
