import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { SyncQueueManager } from "./src/lib/sync-queue";
import * as entryState from "./src/lib/time-entry-state";
import type { TimeEntry } from "./src/types";

// Exercise the actual legacy table action without mounting its unrelated UI.
const table = readFileSync(new URL("./src/components/time-tracker-table.tsx", import.meta.url), "utf8");
const action = table.slice(table.indexOf("  const startNewTimeEntry ="), table.indexOf("  const handleCopyAndStartEntry ="));
const compiled = ts.transpileModule(action, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

it("reads a queued timer's stop time and description when its POST can actually start", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const timeEntriesRef = { current: [] as TimeEntry[] };
  const writes: Record<string, unknown>[] = [];
  const commits: (() => Promise<void>)[] = [];
  const pendingCreates = { current: new Set<number>() };
  const context = {
    protectEntryTransition: () => () => {},
    traceSaveStage: () => () => {},
    browserTrackingBackend: () => "toggl",
    CURRENT_TIMER_RESOURCE: -9000000000000000,
    React: { useCallback: (callback: unknown) => callback },
    console: { log: vi.fn(), error: vi.fn() },
    beginClientMutation: vi.fn(), projects: [], availableTags: [], isFullscreen: false,
    auditTimer: vi.fn(), recordSyncDiagnostic: vi.fn(), lastStartTempIdRef: { current: 0 },
    pendingCreateEntryIdsRef: pendingCreates, timeEntriesRef,
    setTimeEntries: (update: (rows: TimeEntry[]) => TimeEntry[]) => { timeEntriesRef.current = update(timeEntriesRef.current); },
    setEntrySyncStatus: (update: (statuses: Map<number, string>) => Map<number, string>) => update(new Map()),
    entrySyncStatusRef: { current: new Map() }, setSelectedCell: vi.fn(),
    localStorage: { getItem: () => "invented-session" },
    encryption: { isE2EEEnabled: false, swapEncryptedEntryId: vi.fn() },
    projectsRef: { current: [] }, availableTagsRef: { current: [] },
    projectSelection: () => ({}),
    startRequestChainRef: { current: Promise.resolve() },
    syncQueueRef: { current: new SyncQueueManager() },
    entryMutations: { identify: vi.fn() }, activeEditorEntryIdsRef: { current: {} },
    remapRowEditorEntry: vi.fn(), entryRetryFunctions: { current: new Map() },
    pendingCreateCommitCallbacksRef: { current: new Map() },
    queueEntryMutation: (_message: string, _id: number, _undo: unknown, commit: () => Promise<void>) => commits.push(commit),
    apiFetch: async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      writes.push(body);
      if (writes.length === 1) await gate;
      return Response.json({ id: writes.length, ...body, duration: body.stop ? 1 : -1 });
    },
    ...entryState,
  };
  const start = new Function(...Object.keys(context), `${compiled}; return startNewTimeEntry;`)(...Object.values(context));
  try {
    start("First", undefined, undefined, undefined, undefined, false);
    const first = commits[0]();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    start("Second", undefined, undefined, undefined, undefined, false);
    const secondId = timeEntriesRef.current[0].id;
    const second = commits[1]();
    expect(pendingCreates.current.has(secondId)).toBe(true);
    start("Third", undefined, undefined, undefined, undefined, false);
    const stoppedSecond = timeEntriesRef.current.find(entry => entry.id === secondId)!;
    timeEntriesRef.current = timeEntriesRef.current.map(entry => entry.id === secondId ? { ...entry, description: "Updated while queued" } : entry);
    expect(writes).toHaveLength(1);
    release();
    await Promise.all([first, second]);
    expect(writes[1]).toMatchObject({ stop: stoppedSecond.stop, description: "Updated while queued" });
    expect(timeEntriesRef.current.filter(entryState.isRunningTimeEntry)).toHaveLength(1);
  } finally { release(); vi.useRealTimers(); }
});
