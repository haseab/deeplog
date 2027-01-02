// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useOptimisticEntries } from "./src/hooks/use-optimistic-entries";
import { reconcileSplit } from "./src/lib/reconcile-split";
import type { TimeEntry } from "./src/types";

it("chains combine and time edits against the latest rows before a render", async () => {
  type Entry = { id: number; start: number; stop: number; description: string };
  let state!: ReturnType<typeof useOptimisticEntries<Entry>>;
  function Probe() {
    state = useOptimisticEntries<Entry>();
    return null;
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await React.act(async () =>
      root.render(React.createElement(React.StrictMode, null, React.createElement(Probe))),
    );
    const transition = vi.fn((entries: Entry[]) => [{ ...entries[1], start: entries[0].start }]);
    await React.act(async () => {
      state[1]([
        { id: 1, start: 0, stop: 10, description: "" },
        { id: 2, start: 10, stop: 20, description: "kept" },
      ]);
      state[1](transition);
      expect(state[2].current).toEqual([{ id: 2, start: 0, stop: 20, description: "kept" }]);
      state[1]((entries) => entries.map((entry) => ({ ...entry, stop: 30 })));
      expect(state[2].current[0].start).toBe(0);
    });
    expect(transition).toHaveBeenCalledTimes(1);
    expect(state[0]).toEqual([{ id: 2, start: 0, stop: 30, description: "kept" }]);
  } finally {
    await React.act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});


it("observes the actual synchronous transition once and tolerates diagnostic failures", async () => {
  let state!: ReturnType<typeof useOptimisticEntries<number>>;
  const observe = vi.fn((_before: number[], _after: number[]) => { throw new Error("diagnostics unavailable"); });
  function Probe() { state = useOptimisticEntries<number>(observe); return null; }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  try {
    await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(Probe))));
    await React.act(async () => { state[1]([1, 2]); state[1](rows => rows.slice(1)); });
    expect(observe.mock.calls).toEqual([[[], [1, 2]], [[1, 2], [2]]]);
    expect(state[0]).toEqual([2]);
  } finally { await React.act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("a failed split rollback preserves a newer entry and newer edits through the actual React hook", async () => {
  type Entry={id:number;start:number;stop:number;description:string};
  let state!:ReturnType<typeof useOptimisticEntries<Entry>>;
  function Probe(){state=useOptimisticEntries<Entry>();return null;}
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const root=createRoot(document.createElement("div"));
  try {
    await React.act(async()=>root.render(React.createElement(Probe)));
    await React.act(async()=>{
      const original=[{id:41,start:0,stop:10,description:"original"}];
      state[1](original);
      state[1]([{...original[0],stop:5},{id:-1,start:5,stop:10,description:"split"}]);
      const rollback=state[3]([41,-1],()=>state[1](original));
      state[1](rows=>[...rows.map(row=>row.id===41?{...row,description:"newer description"}:row),{id:-2,start:10,stop:20,description:"new entry"}]);
      rollback();
      expect(state[2].current).toEqual([{id:41,start:0,stop:10,description:"newer description"},{id:-2,start:10,stop:20,description:"new entry"}]);
    });
  } finally {await React.act(async()=>root.unmount());vi.unstubAllGlobals();}
});

const saved: TimeEntry = {
  id: 12, description: "", project_id: null, project_name: "", project_color: "",
  start: "2025-01-01T10:00:00Z", stop: "2025-01-01T10:06:00Z", duration: 360,
  tags: [], tag_ids: [],
};
const preview = { ...saved, id: -1, tempId: -1, description: "draft" };
const source = { ...saved, id: 11, start: "2025-01-01T09:54:00Z", stop: saved.start };

it("keeps one edited extension when refresh beats the negative split response", () => {
  const refreshed = [saved, preview, source];
  const rows = reconcileSplit(refreshed, preview.id, saved, source.id);
  expect(rows).toEqual([{ ...preview, id: saved.id, syncStatus: "syncing" }, source]);
  expect(reconcileSplit(rows, preview.id, saved, source.id)).toEqual(rows);
});

it("keeps a refreshed child if the preview has already gone", () => {
  expect(reconcileSplit([saved, source], preview.id, saved, source.id)).toEqual([saved, source]);
});

it("confirms a normal split without losing newer source edits or an unrelated equal-time row", () => {
  const other = { ...saved, id: 13 };
  const updated = { ...source, revision: "2" };
  const edited = { ...source, description: "newer" };
  const rows = reconcileSplit([preview, other, saved, edited], preview.id, saved, source.id, updated);
  expect(rows).toEqual([
    { ...preview, id: saved.id, syncStatus: "syncing" }, other, { ...updated, ...edited },
  ]);
});
