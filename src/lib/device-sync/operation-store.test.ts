// @vitest-environment jsdom
import { saveTimeAlignment } from "../time-alignment";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { SyncQueueManager, type QueuedOperation } from "../sync-queue";
import { EntryMutations } from "../entry-mutations";
import { apiFetch } from "../api-fetch";
import {
  captureProtection,
  localProtections,
  observeEntries,
  selectBaselineAccount,
} from "./local";
import { setProtectionAccount } from "./transport";
import { entryVersion } from "./model";
import { pendingOperations, stageOperation } from "./operation-store";
import { recoverOperations } from "./recover-operations";
vi.mock("@/lib/timer-audit-transport", () => ({ reportTimerAudit: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));
const namespace = "toggl:17:31";
const value = entryVersion({
  id: -1,
  start: "2026-01-01T10:01:00Z",
  duration: -1,
});
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.setItem("toggl_session_token", "invented-session");
  setProtectionAccount("17:31");
  selectBaselineAccount(namespace);
});
afterEach(() => {
  setProtectionAccount("");
  localStorage.clear();
  selectBaselineAccount("");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const item = (execute: QueuedOperation["execute"]): QueuedOperation => ({
  tempId: -1,
  type: "UPDATE_BULK",
  payload: {},
  timestamp: 0,
  retryCount: 0,
  execute,
});
it("sends every field once across concurrent flushes and explicit recovery", async () => {
  const queue = new SyncQueueManager();
  const calls: string[] = [];
  let rejected = true;
  for (const field of ["description", "project", "tags"]) {
    const operation = item(async () => {
      calls.push(field);
      if (field === "project" && rejected)
        throw Object.assign(Error("Rejected"), {
          status: 409,
          definitive: true,
        });
    });
    operation.payload = { [field]: true };
    queue.queueOperation(operation);
  }
  queue.registerIdMapping(-1, 41);
  await Promise.all([
    queue.flushOperations(-1, 41),
    queue.flushOperations(-1, 41),
  ]);
  expect(calls).toEqual(["description", "project"]);
  expect(queue.getQueueSize()).toBe(2);
  rejected = false;
  await queue.retryFailedOperations(41);
  expect(calls).toEqual(["description", "project", "project", "tags"]);
  expect(queue.getQueueSize()).toBe(0);
});

it.each(["complete", "partial", "edited", "other-account", "wrong-id"])(
  "verifies lost split acknowledgements without replay (%s)",
  async (mode) => {
    const key = crypto.randomUUID();
    const saved = { ...value, id: 42 };
    const release = vi.fn();
    captureProtection(namespace, -1, value, null);
    let writes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === "POST") {
          writes++;
          expect((await pendingOperations(namespace))[0].phase).toBe("sending");
          throw new TypeError("Lost reply");
        }
        expect(url).toContain("requestId=" + key);
        return Response.json({
          kind: "split",
          source: 41,
          result: mode === "wrong-id" ? 43 : 42,
          phase: mode === "partial" ? "updated" : "confirmed",
          entry: saved,
        });
      }),
    );
    await expect(
      apiFetch("/api/time-entries/split", {
        method: "POST",
        headers: {
          "x-deeplog-request-id": key,
          "x-toggl-session-token": "invented-session",
        },
        body: JSON.stringify({
          entryId: 41,
          clientEntryId: -1,
          offsetMinutes: 1,
          at: "2026-01-01T10:02:00Z",
          unknown: "not-allowed",
        }),
      }),
    ).rejects.toThrow("Lost reply");
    const pending = await pendingOperations(namespace);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      id: key,
      phase: "checking",
      kind: "split",
      targets: [41],
    });
    expect(JSON.stringify(pending)).not.toMatch(/invented-session|not-allowed/);
    if (mode === "edited")
      captureProtection(
        namespace,
        -1,
        { ...value, description: "Newer draft" },
        null,
      );
    await recoverOperations(
      mode === "other-account" ? "toggl:18:32" : namespace,
      () => true,
      new AbortController().signal,
      release,
    );
    expect(writes).toBe(1);
    expect(release).toHaveBeenCalledTimes(mode === "complete" ? 1 : 0);
    expect(localProtections(namespace)[0].state).toBe(
      mode === "complete" ? "resolved" : "active",
    );
    expect(await pendingOperations(namespace)).toHaveLength(
      mode === "complete" ? 0 : 1,
    );
  },
);

it("keeps a conditional native edit available through a temporary backup outage", async () => {
  const account = "deeplog:17:31";
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  setProtectionAccount("17:31");
  selectBaselineAccount(account);
  observeEntries([{ ...value, id: 41 }]);
  const send = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("protections")) return Response.json({}, { status: 503 });
    expect(new Headers(init.headers).get("x-deeplog-backup")).toBe(
      "unpublished",
    );
    expect(JSON.parse(String(init.body))._deeplog_fields).toEqual({
      description: "",
    });
    return Response.json({ ...value, id: 41, description: "Example" });
  });
  vi.stubGlobal("fetch", send);
  expect(
    (
      await apiFetch("/api/time-entries/41", {
        method: "PATCH",
        body: JSON.stringify({ description: "Example" }),
      })
    ).ok,
  ).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await pendingOperations(account)).toHaveLength(0);
});

it.each(["confirmed", "discarded", "newer", "paired", "unpublished"])(
  "resumes only submitted, owned native splits after a reload (%s)",
  async (mode) => {
    const account = "deeplog:17:31";
    localStorage.setItem("toggl_session_token", "deeplog-storage");
    setProtectionAccount("17:31");
    selectBaselineAccount(account);
    observeEntries([{ ...value, id: 41, start: "2026-01-01T10:00:00Z" }]);
    const { command, stageOperation } = await import("./operation-store");
    const { putProtection, resolveLocal } = await import("./local");
    const id = crypto.randomUUID();
    const row = {
      ...captureProtection(account, -1, value, null),
      createRequestId: id,
    };
    putProtection(account, row);
    const op = command(account, "/api/time-entries/split", {
      method: "POST",
      headers: {
        "x-deeplog-operation-sequence": "3",
        "x-deeplog-request-id": id,
      },
      body: JSON.stringify({
        entryId: 41,
        clientEntryId: -1,
        offsetMinutes: 1,
        at: "2026-01-01T10:02:00Z",
        ...(mode === "paired" ? { _deeplog_pair: crypto.randomUUID() } : {}),
      }),
    })!;
    await stageOperation(op, "queued");
    if (mode === "discarded") resolveLocal(account, row);
    if (mode === "newer")
      captureProtection(account, -1, { ...value, description: "Later" }, null);
    const send = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("x-deeplog-request-id")).toBe(id);
      expect(new Headers(init.headers).get("x-deeplog-resume-split")).toBe(
        row.id,
      );
      expect(JSON.parse(String(init.body)).expected[41].start).toBe(
        "2026-01-01T10:00:00Z",
      );
      return Response.json({
        updatedEntry: { id: 41 },
        createdEntry: { ...value, id: 42 },
      });
    });
    vi.stubGlobal("fetch", send);
    const release = vi.fn();
    const recover = () =>
      recoverOperations(
        account,
        () => true,
        new AbortController().signal,
        release,
        () => mode !== "unpublished",
      );
    await recover();
    await recover();
    expect(send).toHaveBeenCalledTimes(mode === "confirmed" ? 1 : 0);
    expect(release).toHaveBeenCalledTimes(mode === "confirmed" ? 1 : 0);
  },
);

it("keeps 2000 generated queue sequences ordered under failures and overlapping flushes", async () => {
  let seed = 7;
  function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  }
  for (let scenario = 0; scenario < 2000; scenario++) {
    const queue = new SyncQueueManager();
    const expected = Array.from({ length: 1 + random(12) }, (_, i) => i);
    const applied: number[] = [];
    for (const index of expected) {
      let failures = random(3);
      queue.queueOperation(
        item(async () => {
          if (failures-- > 0) throw new Error("Unconfirmed");
          applied.push(index);
        }),
      );
    }
    queue.registerIdMapping(-1, 41);
    for (let pass = 0; queue.getQueueSize() && pass < 30; pass++) {
      await Promise.all(
        Array.from({ length: 1 + random(3) }, () =>
          queue.flushOperations(-1, 41),
        ),
      );
    }
    expect(applied).toEqual(expected);
    expect(queue.getQueueSize()).toBe(0);
  }
});

it("resumes only the exact metadata the user submitted, excluding other Undo previews", async () => {
  const account = "deeplog:17:31";
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  setProtectionAccount("17:31");
  selectBaselineAccount(account);
  const base = { ...value, id: 41 };
  observeEntries([base]);
  captureProtection(
    account,
    41,
    { ...base, description: "Change", project_id: 5 },
    base,
  );
  const { command } = await import("./operation-store");
  const build = (body: object) =>
    command(account, "/api/time-entries/41", {
      method: "PATCH",
      headers: {
        "x-deeplog-request-id": crypto.randomUUID(),
        "x-deeplog-operation-sequence": "7",
      },
      body: JSON.stringify(body),
    });
  expect(build({ description: "Change" })?.conditionalEdit).toBeUndefined();
  expect(build({ description: "Change", project_id: 5 })?.conditionalEdit).toBe(
    true,
  );
  expect(
    build({ description: "Change", project_id: 5, start: value.start })
      ?.conditionalEdit,
  ).toBeUndefined();
});

it("keeps a malformed split acknowledgement available for verification", async () => {
  captureProtection(namespace, -1, value, null);
  const send = vi.fn(async () =>
    Response.json({ updatedEntry: { ...value, id: 41 } }),
  );
  vi.stubGlobal("fetch", send);
  await apiFetch("/api/time-entries/split", {
    method: "POST",
    body: JSON.stringify({ entryId: 41, clientEntryId: -1, offsetMinutes: 1 }),
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(await pendingOperations(namespace)).toMatchObject([
    { phase: "checking" },
  ]);
  expect(localProtections(namespace)[0].state).toBe("active");
});

it("fails before dispatch when browser storage is blocked", async () => {
  captureProtection(namespace, -1, value, null);
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const open = {} as IDBOpenDBRequest;
  vi.stubGlobal("indexedDB", {
    open: () => {
      queueMicrotask(() =>
        open.onblocked?.call(open, {} as IDBVersionChangeEvent),
      );
      return open;
    },
  });
  await expect(
    apiFetch("/api/time-entries/split", {
      method: "POST",
      body: JSON.stringify({
        entryId: 41,
        clientEntryId: -1,
        offsetMinutes: 1,
      }),
    }),
  ).rejects.toThrow("Operation storage is busy");
  expect(send).not.toHaveBeenCalled();
  expect(localProtections(namespace)[0].state).toBe("active");
});

it("checks all adjacent times before changing even the first entry", async () => {
  const rows = [{id:41,start:"2026-01-01T10:00:00Z",stop:value.start},{...value,id:42}];
  observeEntries(rows);
  const fetcher = vi.fn(async () => Response.json({times:[rows[0],{...rows[1],start:"2026-01-01T10:01:01Z"}]}));
  vi.stubGlobal("fetch",fetcher);
  await expect(saveTimeAlignment(rows,"invented-session")).rejects.toThrow("adjacent timer changed");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("recovers a lost combine without a draft and never repeats the write", async () => {
  const calls:string[] = [];
  let checked = "41";
  vi.stubGlobal("fetch",async (_url:string,init:RequestInit) => {
    calls.push(init.method ?? "GET");
    if (init.method === "POST") throw new TypeError("Lost reply");
    expect(new Headers(init.headers).get("x-deeplog-recheck")?.split(",").sort()).toEqual(["41","42"]);
    return Response.json({timeEntries:[]},{headers:{"x-deeplog-checked":checked}});
  });
  await expect(apiFetch("/api/time-entries/combine", {
    method:"POST", body:JSON.stringify({currentEntryId:42,olderEntryId:41}),
  })).rejects.toThrow("Lost reply");
  // Model a page close after dispatch but before the error handler ran.
  const [interrupted] = await pendingOperations(namespace);
  await stageOperation(interrupted, "sending");
  const recover = () => recoverOperations(namespace,()=>true,new AbortController().signal,vi.fn());
  await recover();
  await apiFetch("/api/time-entries?page=0");
  expect(await pendingOperations(namespace)).toHaveLength(1);
  checked="41,42";
  await apiFetch("/api/time-entries?page=0");
  expect(await pendingOperations(namespace)).toHaveLength(0);
  expect(calls).toEqual(["POST","GET","GET"]);
});

it.each(["UPDATE_BULK", "UPDATE_DESCRIPTION"] as const)(
  "a split child edit (%s) waits for submission and its permanent ID",
  async type => {
    const mutations = new EntryMutations();
    const queue = new SyncQueueManager();
    queue.beginSplitPreview(-1);
    const dismiss = vi.fn(() => queue.submitSplitPreview(-1));
    const edit = vi.fn<QueuedOperation["execute"]>(async () => {});
    const unrelated = mutations.reserve([72], async () => {});
    const split = mutations.reserve([41, -1], async () => {
      queue.registerIdMapping(-1, 42);
      await queue.flushOperations(-1, 42);
    }, dismiss, { kind: "split", creates: [-1] });
    queue.queueEdit({ ...item(edit), type }, mutations);
    expect(dismiss).not.toHaveBeenCalled();
    const submitted = split.run();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(split.cancel()).toBe(false);
    expect(unrelated.cancel()).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    await submitted;
    expect(edit).toHaveBeenCalledExactlyOnceWith(42);
  },
);
