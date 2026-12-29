import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { SyncQueueManager } from "./src/lib/sync-queue";
import * as entryState from "./src/lib/time-entry-state";
import type { TimeEntry } from "./src/types";
import { entrySyncStatus } from "./src/lib/entry-sync-status";

// Exercise the actual legacy table action without mounting its unrelated UI.
const table = readFileSync(new URL("./src/components/time-tracker-table.tsx", import.meta.url), "utf8");
const action = table.slice(table.indexOf("  const startNewTimeEntry ="), table.indexOf("  const handleCopyAndStartEntry ="));
const compiled = ts.transpileModule(action, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

it.each(["toggl", "deeplog"])("reads queued desktop edits when the %s POST can start and attributes only confirmed mobile starts", async backend => {
  let mobile = true;
  vi.useFakeTimers();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const timeEntriesRef = { current: [] as TimeEntry[] };
  let statuses = new Map<number, "pending" | "syncing" | "synced" | "error">();
  const writes: Record<string, unknown>[] = [];
  const commits: (() => Promise<void>)[] = [];
  const pendingCreates = { current: new Map<number,string>() };
  const requestIds: (string|null)[] = [];
  const context = {
    protectEntryTransition: () => () => {},
    traceSaveStage: () => () => {},
    browserTrackingBackend: () => backend,
    isMobileTrackingLayout: () => mobile,
    bulkAccount: "example-account",
    mobileHistoryKey: (account: string) => account,
    updateMobileStart: vi.fn(),
    CURRENT_TIMER_RESOURCE: -9000000000000000,
    React: { useCallback: (callback: unknown) => callback },
    console: { log: vi.fn(), error: vi.fn() },
    beginClientMutation: vi.fn(), projects: [], availableTags: [], isFullscreen: false,
    auditTimer: vi.fn(), recordSyncDiagnostic: vi.fn(), lastStartTempIdRef: { current: 0 },
    pendingCreateEntryIdsRef: pendingCreates, timeEntriesRef,
    setTimeEntries: (update: (rows: TimeEntry[]) => TimeEntry[]) => { timeEntriesRef.current = update(timeEntriesRef.current); },
    setEntrySyncStatus: (update: (current: typeof statuses) => typeof statuses) => { statuses = update(statuses); },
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
      requestIds.push(new Headers(init.headers).get("x-deeplog-request-id"));
      writes.push(body);
      if (writes.length === 1) await gate;
      return Response.json({ id: writes.length, ...body, duration: body.stop ? 1 : -1 });
    },
    ...entryState,
  };
  const start = new Function(...Object.keys(context), `${compiled}; return startNewTimeEntry;`)(...Object.values(context));
  try {
    start("First", undefined, undefined, undefined, undefined, false);
    mobile = false;
    const first = commits[0]();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(context.setSelectedCell).not.toHaveBeenCalled();
    start("Second");
    expect(context.setSelectedCell).toHaveBeenCalledWith({ rowIndex: 0, cellIndex: 1 });
    const secondId = timeEntriesRef.current[0].id;
    const second = commits[1]();
    const secondKey = pendingCreates.current.get(secondId);
    expect(secondKey).toBeTruthy();
    start("Third", undefined, undefined, undefined, undefined, false);
    const stoppedSecond = timeEntriesRef.current.find(entry => entry.id === secondId)!;
    timeEntriesRef.current = timeEntriesRef.current.map(entry => entry.id === secondId ? { ...entry, description: "Updated while queued" } : entry);
    expect(writes).toHaveLength(1);
    expect(context.updateMobileStart).not.toHaveBeenCalled();
    // A push can deliver the confirmed row before the POST resolves.
    const draft = timeEntriesRef.current.find(row => row.description === "First")!;
    const originalKey = context.syncQueueRef.current.entryKey(draft);
    timeEntriesRef.current.unshift({ ...draft, id: 1, description: "Server copy" });
    release();
    await Promise.all([first, second]);
    const confirmed = timeEntriesRef.current.filter(row => row.id === 1);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0].description).toBe("First");
    expect(context.syncQueueRef.current.entryKey(confirmed[0])).toBe(originalKey);
    expect(context.updateMobileStart).toHaveBeenCalledExactlyOnceWith(
      "example-account", 1, expect.objectContaining({ description: "First" })
    );
    expect(requestIds[1]).toBe(secondKey);
    expect(requestIds[0]).not.toBe(secondKey);
    expect(writes[1]).toMatchObject({ stop: stoppedSecond.stop, description: "Updated while queued" });
    expect(timeEntriesRef.current.filter(entryState.isRunningTimeEntry)).toHaveLength(1);
    expect(entrySyncStatus(confirmed[0], statuses)).toBe("synced");
    await vi.advanceTimersByTimeAsync(2000);
    expect(statuses.has(confirmed[0].id)).toBe(false);
    expect(entrySyncStatus(confirmed[0], statuses)).toBeUndefined();
  } finally { release(); vi.useRealTimers(); }
});

import { EntryMutations, CURRENT_TIMER_RESOURCE } from "./src/lib/entry-mutations";

const toastSource = table.slice(table.indexOf("  const showUpdateToast ="), table.indexOf("  React.useEffect(() => entryMutations.prepareWith"));
function mutationHarness(mobile = true) {
  const actions: (() => void)[] = [];
  const context = {
    React: { useCallback: (fn: unknown) => fn, useRef: (current: unknown) => ({current}) },
    isMobileTrackingLayout: () => mobile,
    timeEntriesRef: {current: [{id: 11, stop: null}]}, toastDuration: 4000, CURRENT_TIMER_RESOURCE,
    entryMutations: new EntryMutations(), setSearchNeedsRefresh: vi.fn(),
    protectRollback: (_ids: number[], undo: () => void) => undo,
    entryMutationVersionsRef: {current: new Map()}, entryRetryFunctions: {current: new Map()},
    entrySyncStatusRef: {current: new Map()}, setEntrySyncStatus: vi.fn(),
    localStorage: {getItem: () => "example"}, browserTrackingBackend: () => "deeplog",
    toast: Object.assign((_message: string, options: {action:{onClick:()=>void}}) => actions.push(options.action.onClick),
      {dismiss: vi.fn(), info: vi.fn(), error: vi.fn()}),
    recordToastDiagnostic: vi.fn(), markToastSaving: vi.fn(), publishSaveFeedback: vi.fn(),
    pendingEntryMutationsRef:{current:new Map()}, pendingEntryToastControllersRef:{current:new Map()},
    pendingEntryToastFactoriesRef:{current:new Map()}, activeEditorEntryIdsRef:{current:new Map()},
    clearSaveFeedback:vi.fn(),
  };
  const source = ts.transpileModule(toastSource, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const queue = new Function(...Object.keys(context), source + ";return queueEntryMutation;")(...Object.values(context));
  return {queue, actions, ...context};
}

it.each(["create","stop","time","time-alignment"])("dispatches mobile %s immediately and serializes a single Undo behind the write", async kind => {
  vi.useFakeTimers();
  try {
    const {queue, actions} = mutationHarness();
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const reverse = vi.fn(async () => {});
    queue("Change", 11, vi.fn(), save, undefined, kind, [], reverse);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledOnce();
    actions[0]();
    actions[0]();
    expect(reverse).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(4100);
    expect(reverse).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("keeps manual entry creation behind the original Undo delay", async () => {
  vi.useFakeTimers();
  try {
    const {queue} = mutationHarness();
    const save = vi.fn(async () => {});
    queue("Manual", 11, vi.fn(), save, undefined, "create", []);
    await vi.advanceTimersByTimeAsync(3999);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it.each(["create", "stop", "time", "time-alignment"])("delays desktop %s and allows cancellation without a write", async kind => {
  vi.useFakeTimers();
  try {
    const {queue, actions} = mutationHarness(false);
    const save = vi.fn(async () => {});
    const reverse = vi.fn(async () => {});
    const undo = vi.fn();
    queue("Change", 11, undo, save, undefined, kind, [], reverse);
    await vi.advanceTimersByTimeAsync(3999);
    expect(save).not.toHaveBeenCalled();
    actions[0]();
    await vi.advanceTimersByTimeAsync(1);
    expect(undo).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(reverse).not.toHaveBeenCalled();

    queue("Change", 11, undo, save, undefined, kind, [], reverse);
    await vi.advanceTimersByTimeAsync(3999);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

// Run the split's actual queue completion and delayed cleanup with a controlled save.
it.each([
  ["pending", true, "pending"],
  ["syncing", true, "syncing"],
  ["error", true, "error"],
  ["synced", true, "synced"],
  [null, false, "error"],
  [null, true, undefined],
] as const)("preserves split edits during and after flush (new status %s, success %s)", async (newStatus, success, expected) => {
  vi.useFakeTimers();
  try {
    const start = table.indexOf("// Flush any queued operations for this entry");
    const end = table.indexOf('toast.success(data.message || "Entry split successfully")', start);
    const source = table.slice(start, end).trim().slice(0, -1);
    const body = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const realId = 42;
    const versions = new Map<number, number>();
    let statuses = new Map([[realId, "syncing"]]);
    const context = {
      tempId: -1, realId,
      entryMutationVersionsRef: { current: versions },
      setEntrySyncStatus: (update: (prev: typeof statuses) => typeof statuses) => { statuses = update(statuses); },
      syncQueue: { flushOperations: async () => [{ success }] },
    };
    const flush = new Function(...Object.keys(context), `return (async () => { ${body} })()`);
    const result = flush(...Object.values(context));
    if (newStatus === "pending") {
      versions.set(realId, 1);
      statuses.set(realId, newStatus);
    }
    await result;
    if (newStatus && newStatus !== "pending") {
      versions.set(realId, 1);
      statuses.set(realId, newStatus);
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(statuses.get(realId)).toBe(expected);
  } finally {
    vi.useRealTimers();
  }
});

it("does not rearm a submitted creation while it waits for the previous timer", async () => {
  vi.useFakeTimers();
  try {
    const h = mutationHarness(false);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const previous = h.entryMutations.run([CURRENT_TIMER_RESOURCE], () => gate);
    const save = vi.fn(async () => {});
    h.queue("Start", -2, vi.fn(), save, undefined, "create", [CURRENT_TIMER_RESOURCE]);
    const controller = h.pendingEntryToastControllersRef.current.get(-2);
    controller.submit();
    expect(controller.cancel()).toBe(false);
    h.pendingEntryToastFactoriesRef.current.get(-2)();
    release();
    await previous;
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
