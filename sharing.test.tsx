// @vitest-environment jsdom
import { triggerToastSubmit, triggerUndo } from "./src/lib/toast";
import { SyncStatusBadge } from "./src/components/sync-status-badge";
import { PairMonitor } from "./src/components/together";
import { readVisiblePair } from "./src/lib/together";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Viewer from "./src/app/share/page";
import { SharingSettings } from "./src/components/sharing-settings";

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const fetcher = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetcher);
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fetcher.mockReset();
});

async function selectDescription(element: HTMLElement, text: string) {
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(element.firstChild!, 0);
  range.setEnd(element.firstChild!, text.length);
  selection.removeAllRanges();
  selection.addRange(range);
  await act(async () => {
    for (const type of ["mouseup", "click"]) {
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }));
    }
  });
  expect(selection.toString()).toBe(text);
  selection.removeAllRanges();
}

it("requires an explicit activation, removes the invitation and clears expired data", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/share#invite");
  await act(async () => root.render(<Viewer />));
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json(null)).mockResolvedValueOnce(Response.json({
    expires: new Date(Date.now() + 5000), from: "2026-01-01", to: "2026-01-07", zone: "UTC",
    rows: [{ project: "Example project", seconds: 7200, start: "2026-01-04T01:00Z", stop: "2026-01-04T03:00Z", description: "Review", tags: ["Focus"] }],
  })).mockResolvedValueOnce(Response.json(null, { status: 401 }));
  await act(async () => container.querySelector("button")!.click());
  expect(fetcher.mock.calls[0][1].body).toBe(JSON.stringify({ invite: "invite" }));
  expect(location.hash).toBe("");
  expect(container.querySelector("table")?.textContent).toContain("Example project");
  expect(container.querySelector("table")?.textContent).toContain("Focus");
  expect(container.querySelector("table")?.textContent).toContain("Review");
  expect(container.querySelector("[data-deeplog-timeline] [data-deeplog-toolbar] #date")).toBeTruthy();
  expect(container.querySelector("[data-deeplog-toolbar]")?.textContent).toContain("Read only");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "f" })); });
  expect(container.querySelector(".fullscreen-mode [data-deeplog-toolbar]")?.textContent).toContain("Read only");
  expect(container.querySelector('[aria-label="Settings"], [data-testid="actions-menu"], [role="checkbox"], [aria-label^="Remove "]')).toBeNull();
  const row = container.querySelector("tr[data-entry-id]")!;
  expect(row.querySelectorAll("button:disabled")).toHaveLength(3);
  await act(async () => {
    row.querySelectorAll<HTMLElement>("button, [data-testid=duration-editor], .description-cell > div").forEach(el => el.click());
  });
  expect(document.querySelector('[role="dialog"], [contenteditable=true], td input')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Search time entries"]')!.click());
  expect(container.querySelector('[aria-label="Search descriptions"]')).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(5001); });
  expect(container.textContent).not.toContain("Example project");
});

it("expands and collapses long single-line descriptions without editing", async () => {
  history.replaceState(null, "", "/share");
  const description = "Notes from the planning meeting. ".repeat(12);
  fetcher.mockResolvedValueOnce(Response.json({
    expires: new Date(Date.now() + 60000), from: "2026-03-01", to: "2026-03-07", zone: "UTC",
    rows: [{ description, start: "2026-03-01T01:00Z", stop: "2026-03-01T02:00Z", seconds: 3600, tags: [] }],
  }));
  await act(async () => root.render(<Viewer />));
  const preview = container.querySelector<HTMLElement>('.description-cell [role="button"]')!;
  expect(preview.getAttribute("aria-expanded")).toBe("false");
  await act(async () => preview.click());
  expect(preview.getAttribute("aria-expanded")).toBe("true");
  expect(preview.firstElementChild?.classList.contains("whitespace-pre-wrap")).toBe(true);
  expect(preview.textContent).toBe(description.trim());
  await selectDescription(preview.querySelector("span")!, "Notes");
  expect(preview.getAttribute("aria-expanded")).toBe("true");
  await act(async () => preview.click());
  expect(preview.getAttribute("aria-expanded")).toBe("false");
  await act(async () => preview.click());
  expect(container.querySelector("[contenteditable=true], td input")).toBeNull();
  await act(async () => preview.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(preview.getAttribute("aria-expanded")).toBe("false");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("submits the chosen expiry and removes the link on revocation", async () => {
  const expiry = new Date(Date.now() + 86400000);
  expiry.setSeconds(0, 0);
  const share = { id: "test", label: "Review", viewer_count: 1, expires_at: expiry.toISOString() };
  fetcher.mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ share, link: "/share#invite" }))
    .mockResolvedValueOnce(Response.json(null));
  await act(async () => root.render(<SharingSettings />));
  const [label, date] = container.querySelectorAll("input");
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(label, share.label);
    label.dispatchEvent(new Event("input", { bubbles: true }));
    set.call(date, new Date(+expiry - expiry.getTimezoneOffset() * 60000).toISOString().slice(0,16));
    date.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => container.querySelector("button")!.click());
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ label: "Review", access: "tracker", expires: share.expires_at });
  expect(container.querySelector("input[readonly]")).toBeTruthy();
  await act(async () => Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Revoke")!.click());
  expect(fetcher.mock.calls[2][1].method).toBe("DELETE");
  expect(container.querySelector("input[readonly]")).toBeNull();
});

it("shows a live timer and requests earlier weeks without owner routes", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/share");
  const data = {
    expires: new Date(Date.now() + 60000), from: "2026-03-01", to: "2026-03-07", zone: "UTC",
    rows: [{ description: "In progress", start: new Date(Date.now() - 5000), stop: null, tags: [] }],
  };
  fetcher.mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json(data));
  await act(async () => root.render(<Viewer />));
  expect(container.textContent).toContain(" - Now");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(container.querySelector("table")?.textContent).toContain("00:00:06");
  await act(async () => Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Load more entries")!.click());
  expect(fetcher.mock.calls[1][0]).toBe("/api/viewer?from=2026-02-22&to=2026-02-28");
});

it("uses mobile cards and the current timer dock without settings, swipe actions or editors", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  history.replaceState(null, "", "/share");
  fetcher.mockResolvedValueOnce(Response.json({
    expires: new Date(Date.now() + 60000), from: "2026-03-01", to: "2026-03-07", zone: "UTC",
    rows: [
      { description: "Running", start: new Date(), stop: null, tags: [] },
      { description: "Finished", start: "2026-03-01T01:00Z", stop: "2026-03-01T02:00Z", seconds: 3600, tags: [] },
    ],
  }));
  await act(async () => root.render(<Viewer />));
  expect(container.querySelector('[data-testid="mobile-entry-card"]')?.textContent).toContain("Finished");
  expect(document.querySelector('[data-testid="mobile-timer-dock"]')?.textContent).toContain("Running");
  expect(container.querySelector("[data-deeplog-toolbar]")?.textContent).toContain("Read only");
  expect(document.querySelector('[aria-label="Settings"], [aria-label="New timer"], [aria-label="Edit running timer"]')).toBeNull();
  const card = container.querySelector<HTMLButtonElement>("[data-mobile-entry-id]")!;
  expect(card.getAttribute("aria-expanded")).toBe("false");
  await act(async () => {
    card.click();
    card.dispatchEvent(new CustomEvent("deeplog-mobile-edit", { detail: "description", bubbles: true }));
  });
  expect(card.getAttribute("aria-expanded")).toBe("true");
  await selectDescription([...card.querySelectorAll("span")].find(span => span.textContent === "Finished")!, "Finish");
  expect(card.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("keeps the shared search and selected filters when the calendar changes", async () => {
  history.replaceState(null, "", "/share");
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const report = { expires: new Date(Date.now() + 600000), zone: "UTC" };
  const row = (day: string, description: string, project = "Sample", tag = "Focus") => ({
    start: day + "T12:00Z", stop: day + "T13:00Z", seconds: 3600, description, project, tags: [tag],
  });
  fetcher.mockResolvedValueOnce(Response.json({
    ...report, from: "2026-01-01", to: "2026-01-07", rows: [row("2026-01-05", "Review previous")],
  })).mockResolvedValueOnce(Response.json({
    ...report, from: "2026-01-08", to: "2026-01-14", rows: [
      row("2026-01-12", "Review notes", "Other"), row("2026-01-11", "Planning"),
      row("2026-01-10", "Review draft", "Sample", "Other"), row("2026-01-09", "Review results"),
    ],
  }));
  const click = async (element: HTMLElement) => act(async () => { element.focus(); element.click(); });
  await act(async () => root.render(<Viewer />));
  await click(container.querySelector('[aria-label="Search time entries"]')!);
  const input = container.querySelector<HTMLInputElement>('[aria-label="Search descriptions"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Review");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (const filter of ["projects", "tags"]) {
    await click(container.querySelector('[aria-label="Filter ' + filter + '"]')!);
    await click(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[filter === "projects" ? 1 : 0]);
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
  await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(container.querySelector("table")?.textContent).toContain("Review previous");
  await click(container.querySelector("#date")!);
  for (const day of [8, 14]) {
    await click(document.querySelector('button[data-day="' + new Date(2026, 0, day).toLocaleDateString() + '"]')!);
  }
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe("/api/viewer?from=2026-01-08&to=2026-01-14");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Search descriptions"]')?.value).toBe("Review");
  expect(container.querySelectorAll("tr[data-entry-id]")).toHaveLength(1);
  expect(container.querySelector("table")?.textContent).toContain("Review results");
});

it("filters shared rows by full description length even when the preview is collapsed", async () => {
  history.replaceState(null, "", "/share");
  const row = (day: string, description: string) => ({
    start: day + "T12:00Z", stop: day + "T13:00Z", seconds: 3600, description, tags: [],
  });
  fetcher.mockResolvedValueOnce(Response.json({
    expires: new Date(Date.now() + 60000), from: "2026-03-01", to: "2026-03-07", zone: "UTC",
    rows: [row("2026-03-05", "a".repeat(100)), row("2026-03-04", "Notes\n" + "b".repeat(95))],
  }));
  await act(async () => root.render(<Viewer />));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Search time entries"]')!.click());
  const td = [...container.querySelectorAll("button")].find(button => button.textContent === "Has TD")!;
  for (const count of [1, 2]) {
    await act(async () => td.click());
    expect(container.querySelectorAll("tr[data-entry-id]")).toHaveLength(count);
    expect(container.querySelector("table")?.textContent).toContain("Notes");
  }
});

it("requires consent for a temporary Toggl connection and strips the accepted invite", async () => {
  const {default: Invitation} = await import("./src/app/together/page");
  vi.useFakeTimers();
  localStorage.setItem("toggl_session_token","fixture-session");
  history.replaceState(null,"","/together#sample");
  fetcher.mockResolvedValueOnce(Response.json({inviter:"Example owner",expires:new Date(Date.now()+60000),until:new Date(Date.now()+60000)}))
    .mockResolvedValueOnce(Response.json({valid:true,user:{fullname:"Example guest"}}))
    .mockResolvedValueOnce(Response.json({connected:true}));
  try {
    await act(async()=>root.render(<Invitation/>));
    expect(fetcher.mock.calls[0][1].headers["x-toggl-session-token"]).toBeUndefined();
    await act(async()=>{await vi.advanceTimersByTimeAsync(650);});
    expect(container.textContent).toContain("Example owner");
    expect(container.textContent).toContain("Example guest");
    const accept=container.querySelector("button")!;
    expect(accept.disabled).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async()=>container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async()=>accept.click());
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({secret:"sample",action:"accept",consent:true});
    expect(location.hash).toBe("");
    expect(container.textContent).toContain("Shared tracking connected");
  }finally{
    localStorage.clear();
  }
});

it("mirrors confirmed edits to a newly linked entry but never shares an unrelated entry", async()=>{
  const {setPair,mirrorSavedEntries}=await import("./src/lib/together");
  const state={pair:"test",entries:[] as number[],expires:new Date(Date.now()+60000).toISOString(),connected:true,until:""};
  setPair(state);
  try{
    fetcher.mockResolvedValueOnce(Response.json({...state,entries:[10]})).mockResolvedValueOnce(Response.json(true));
    await mirrorSavedEntries(state,"/api/time-entries/align",Response.json({timeEntries:[{id:10},{id:15}]}));
    expect(fetcher.mock.calls.map(([,init])=>JSON.parse(init.body))).toEqual([
      {action:"status"},{action:"save",pair:"test",source:10,create:false,fields:["start","stop"],operation:expect.any(String),versions:{}}
    ]);
  }finally{setPair(null);}
});

it("matches only the edited fields of a linked entry", async () => {
  const {setPair, mirrorSavedEntries} = await import("./src/lib/together");
  const state = {pair:"test", entries:[10], expires:new Date(Date.now()+60000).toISOString(), connected:true, until:""};
  setPair(state);
  try {
    for (const change of [{project_id:12}, {tag_ids:[9]}, {description:"Update"}]) {
      fetcher.mockResolvedValueOnce(Response.json(true));
      await mirrorSavedEntries(state, "/api/time-entries/10", Response.json({id:10}), JSON.stringify(change));
    }
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      {action:"save", pair:"test", source:10, fields:["project"], versions:{}, operation:expect.any(String), create:false, matchProject:true},
      {action:"save", pair:"test", source:10, fields:["tags"], versions:{}, operation:expect.any(String), create:false, matchTags:true},
      {action:"save", pair:"test", source:10, fields:["description"], versions:{}, operation:expect.any(String), create:false},
    ]);
  } finally {
    setPair(null);
  }
});

it("refreshes links after a split or combine without copying the survivor's description", async () => {
  const { setPair, readPair, mirrorSavedEntries } = await import("./src/lib/together");
  const pair = { pair:"test", connected:true, entries:[10], until:"", expires:new Date(Date.now()+60000).toISOString() };
  setPair(pair);
  try {
    fetcher.mockResolvedValueOnce(Response.json({...pair, entries:[10,11]}))
      .mockResolvedValueOnce(Response.json(pair));
    await mirrorSavedEntries(pair, "/api/time-entries/split", Response.json({
      updatedEntry:{id:10}, createdEntry:{id:11}, together:"synced",
    }));
    expect(readPair()?.entries).toEqual([10,11]);
    await mirrorSavedEntries(readPair()!, "/api/time-entries/combine", Response.json({
      updatedEntry:{id:10}, deletedEntryId:11, together:"synced",
    }));
    expect(readPair()?.entries).toEqual([10]);
    expect(fetcher.mock.calls.map(([,init]) => JSON.parse(init.body).action)).toEqual(["status","status"]);
  } finally { setPair(null); }
});

it("keeps both copies independent after unlink, even with a queued mirror", async () => {
  const { setPair, readPair, unlinkEntry, mirrorSavedEntries } = await import("./src/lib/together");
  const pair = { pair: "test", connected: true, entries: [10, 11], until: "", expires: new Date(Date.now()+60000).toISOString() };
  setPair(pair);
  try {
    fetcher.mockResolvedValueOnce(Response.json(true));
    await Promise.all([
      unlinkEntry(pair.pair, 10),
      mirrorSavedEntries(pair, "/api/time-entries/10", Response.json({ id: 10, description: "Private" })),
    ]);
    expect(readPair()?.entries).toEqual([11]);
    expect(fetcher.mock.calls.map(([,init]) => JSON.parse(init.body))).toEqual([
      { action: "unlink", pair: "test", source: 10 },
    ]);
  } finally { setPair(null); }
});

it("toggles one saved entry without repeating a queued share or reversing a stale action", async () => {
  const { setPair, readPair, toggleEntrySharing } = await import("./src/lib/together");
  const pair = { pair: "test", connected: true, entries: [11], until: "", expires: new Date(Date.now()+60000).toISOString() };
  setPair(pair);
  fetcher.mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json(true));
  try {
    await toggleEntrySharing(pair, -1);
    await Promise.all([toggleEntrySharing(pair, 10), toggleEntrySharing(pair, 10)]);
    expect(readVisiblePair()?.entries).toEqual([11,10]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(triggerToastSubmit()).toBe(true);
    await vi.waitFor(()=>expect(readPair()?.entries).toEqual([11, 10]));
    const linked = readPair()!;
    await toggleEntrySharing(pair, 10);
    await toggleEntrySharing(linked, 10);
    await toggleEntrySharing(linked, 10);
    expect(readVisiblePair()?.entries).toEqual([11]);
    expect(triggerToastSubmit()).toBe(true);
    await vi.waitFor(()=>expect(readPair()?.entries).toEqual([11]));
    expect(fetcher.mock.calls.map(([,init]) => JSON.parse(init.body))).toEqual([
      { action: "save", pair: "test", source: 10, create: true, newLink: true, operation:expect.any(String) },
      { action: "unlink", pair: "test", source: 10 },
    ]);
  } finally { setPair(null); }
});

it("reconnects without publishing either private draft", async () => {
  const {setPair,readPair,toggleEntrySharing}=await import("./src/lib/together");
  const pair={pair:"test",connected:true,entries:[],detached:[11],expires:new Date(Date.now()+60000).toISOString(),until:""};
  setPair(pair);
  try {
    fetcher.mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({...pair,entries:[11],detached:[]}));
    toggleEntrySharing(pair,11);
    expect(readVisiblePair()?.entries).toEqual([11]);
    expect(triggerUndo()).toBeTruthy();
    expect(readVisiblePair()?.detached).toEqual([11]);
    expect(fetcher).not.toHaveBeenCalled();
    toggleEntrySharing(pair,11);
    expect(triggerToastSubmit()).toBe(true);
    await vi.waitFor(()=>expect(readPair()?.entries).toEqual([11]));
    expect(fetcher.mock.calls.map(([,init])=>JSON.parse(init.body))).toEqual([{action:"relink",source:11,pair:"test"},{action:"status"}]);
    expect(readPair()?.entries).toEqual([11]);
  } finally { setPair(null); }
});

it("retains unconfirmed changes for review without storing text or replaying a write",async()=>{
  const {setPair,sharedReviews,acknowledgeReview,mirrorSavedEntries}=await import("./src/lib/together");
  const pair={pair:"test-review",connected:true,entries:[11],expires:new Date(Date.now()+60000).toISOString(),until:""};
  setPair(pair);
  try {
    fetcher.mockRejectedValueOnce(Error("lost response")).mockResolvedValueOnce(Response.json(pair));
    await mirrorSavedEntries(pair,"/api/time-entries/11",Response.json({id:11}),JSON.stringify({description:"Sensitive draft"}));
    setPair(null); setPair(pair);
    const reviews=sharedReviews(pair);
    expect(reviews).toHaveLength(1);
    expect(reviews[0].fields).toEqual(["description"]);
    expect(JSON.stringify(localStorage)).not.toContain("Sensitive draft");
    await acknowledgeReview(pair,reviews[0]);
    expect(sharedReviews(pair)).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { setPair(null); }
});

it("marks only non-contiguous boundaries across date changes", async()=>{
  const {TimeBoundary}=await import("./src/components/time-boundary");
  const end="2026-01-02T00:00:00Z";
  await act(async()=>root.render(<>
    <TimeBoundary earlier={end} later="2026-01-01T23:59:00Z">A</TimeBoundary>
    <TimeBoundary earlier={end} later="2026-01-02T00:02:00Z">B</TimeBoundary>
    <TimeBoundary earlier={end} later={end}>C</TimeBoundary>
    <TimeBoundary earlier={null} later={end}>D</TimeBoundary>
  </>));
  expect(container.querySelectorAll("[data-boundary]")).toHaveLength(2);
  expect(container.querySelector('[data-boundary="gap"]')?.textContent).toBe("B");
  expect(container.querySelector('[data-boundary="overlap"]')?.textContent).toBe("A");
});

it("leaves a different partner start intact when only the end moved",async()=>{
  const {setPair,mirrorSavedEntries}=await import("./src/lib/together");
  const pair={pair:"test",connected:true,entries:[11],expires:new Date(Date.now()+60000).toISOString(),until:""};
  const original={id:11,start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:00:00Z",duration:3600,description:"",tag_ids:[],project_id:null};
  const saved={...original,start:"2026-01-01T10:00:00.000Z",stop:"2026-01-01T11:01:00Z"};
  setPair(pair);
  try {
    fetcher.mockResolvedValueOnce(Response.json(true));
    await mirrorSavedEntries(pair,"/api/time-entries/11",Response.json(saved),JSON.stringify(saved),original);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).fields).toEqual(["stop"]);
  } finally { setPair(null); }
});

it("requires a deliberate confirmation bound to the current link to delete both copies",async()=>{
  const {setPair}=await import("./src/lib/together");
  const {DeleteConfirmationDialog}=await import("./src/components/delete-confirmation-dialog");
  const confirm=vi.fn();
  setPair({pair:"test",connected:true,entries:[11],versions:{11:{link:"revision"}},expires:new Date(Date.now()+60000).toISOString(),until:""});
  try {
    await act(async()=>root.render(<DeleteConfirmationDialog open onOpenChange={()=>{}} onConfirm={confirm}
      entry={{id:11,start:"2026-01-01T10:00:00Z"} as import("./src/types").TimeEntry}/>));
    expect(document.body.textContent).toContain("your partner’s timeline");
    const button=(label:string)=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent===label)!;
    await act(async()=>button("Cancel").click());
    expect(confirm).not.toHaveBeenCalled();
    await act(async()=>button("Delete both copies").click());
    expect(confirm).toHaveBeenCalledWith("test:revision");
  } finally { act(()=>setPair(null)); }
});

it("requests private continuity only for a confirmed private switch",async()=>{
  const {setPair,mirrorSavedEntries}=await import("./src/lib/together");
  const pair={pair:"switch",connected:true,entries:[11],expires:new Date(Date.now()+60000).toISOString(),until:""};
  const stop="2026-01-01T11:00:00Z";
  const stoppedEntry={id:11,stop};
  const createdEntry={id:12,start:stop,description:"Private",project_id:3,tag_ids:[5]};
  setPair(pair);
  try {
    fetcher.mockImplementation(async()=>Response.json(true));
    for (const shared of [undefined,pair.pair])
      await mirrorSavedEntries(pair,"/api/time-entries",Response.json({stoppedEntry,createdEntry}),null,null,shared);
    await mirrorSavedEntries(pair,"/api/time-entries",Response.json({stoppedEntry}));
    const requests=fetcher.mock.calls.map(([,init])=>JSON.parse(init.body));
    expect(requests.map(r=>r.continueAt)).toEqual([stop,undefined,undefined]);
    expect(requests[0]).toMatchObject({source:11,fields:["stop"]});
    expect(JSON.stringify(requests)).not.toContain("Private");
  } finally { setPair(null); fetcher.mockReset(); }
});

it("keeps pending links across polls and cancels without touching either account", async()=>{
  const {setPair,readPair,refreshPair,toggleEntrySharing}=await import("./src/lib/together");
  const pair={pair:"example",connected:true,entries:[12],expires:new Date(Date.now()+60000).toISOString(),until:""};
  setPair(pair);
  vi.useFakeTimers();
  try {
    toggleEntrySharing(pair,11);
    toggleEntrySharing(pair,12);
    expect(readVisiblePair()?.entries).toEqual([11]);
    fetcher.mockResolvedValueOnce(Response.json({...pair,entries:[12,13]}));
    await refreshPair();
    expect(readVisiblePair()?.entries).toEqual([13,11]);
    expect(readPair()?.entries).toEqual([12,13]);
    expect(triggerUndo()).toBeTruthy();
    expect(triggerUndo()).toBeTruthy();
    await vi.advanceTimersByTimeAsync(5000);
    expect(readVisiblePair()?.entries).toEqual([12,13]);
    expect(fetcher).toHaveBeenCalledOnce();
  } finally { setPair(null); }
});

it("rolls back a rejected unlink after the configured undo window",async()=>{
  const {setPair,toggleEntrySharing}=await import("./src/lib/together");
  const pair={pair:"example",connected:true,entries:[11],expires:new Date(Date.now()+60000).toISOString(),until:""};
  setPair(pair);
  vi.useFakeTimers();
  localStorage.setItem("toast_duration","1500");
  try {
    fetcher.mockResolvedValueOnce(Response.json({error:"rejected"},{status:409})).mockResolvedValueOnce(Response.json(pair));
    toggleEntrySharing(pair,11);
    await vi.advanceTimersByTimeAsync(1499);
    expect(readVisiblePair()?.entries).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(readVisiblePair()?.entries).toEqual([11]);
    expect(triggerUndo()).toBe(false);
  } finally { localStorage.removeItem("toast_duration"); setPair(null); }
});

it("blocks a dependent private edit when unlinking fails", async()=>{
  const {setPair,toggleEntrySharing}=await import("./src/lib/together");
  const {entryMutations}=await import("./src/lib/entry-mutations");
  const pair={pair:"example",connected:true,entries:[11],expires:new Date(Date.now()+60000).toISOString(),until:""};
  const write=vi.fn().mockResolvedValue(true);
  setPair(pair);
  try {
    fetcher.mockResolvedValueOnce(Response.json({error:"failed"},{status:409})).mockResolvedValueOnce(Response.json(pair));
    toggleEntrySharing(pair,11);
    await expect(entryMutations.run([11],write)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(readVisiblePair()?.entries).toEqual([11]);
  } finally { setPair(null); }
});

const connectedPair = () => ({
  pair: "example", connected: true, entries: [11], until: "",
  expires: new Date(Date.now() + 60000).toISOString(),
});

it("previews a shared start without authorizing writes to a temporary entry", async () => {
  const { setPair, readPair, previewSharedStart } = await import("./src/lib/together");
  setPair(connectedPair());
  try {
    const clear = previewSharedStart("example", -5);
    expect(readVisiblePair()?.entries).toEqual([11, -5]);
    expect(readPair()?.entries).toEqual([11]);
    clear?.();
    expect(readVisiblePair()?.entries).toEqual([11]);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { setPair(null); }
});

it("cancels a manual sync or submits it once with the original versions", async () => {
  const { setPair, syncSharedEntry } = await import("./src/lib/together");
  const pair = { ...connectedPair(), versions: {11: {description:"first"}} };
  setPair(pair);
  try {
    syncSharedEntry(pair, 11);
    expect(readVisiblePair()?.pendingSync).toEqual([11]);
    expect(triggerUndo()).toBeTruthy();
    expect(readVisiblePair()?.pendingSync).toBeUndefined();
    syncSharedEntry(pair, 11);
    syncSharedEntry(pair, 11);
    setPair({...pair, versions: {11: {description:"second"}}});
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({}));
    triggerToastSubmit();
    await vi.waitFor(() => expect(readVisiblePair()?.pendingSync).toBeUndefined());
    expect(fetcher).toHaveBeenCalledOnce();
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
      action:"save", create:false, matchTags:true, matchProject:true, versions:pair.versions[11],
    });
  } finally { setPair(null); }
});

it("keeps reviews hidden across polls and restores them on Undo or rejection", async () => {
  const { setPair, markReviewed, sharedReviews, readPair } = await import("./src/lib/together");
  const item = {operation:"example", source:11, kind:"edit", fields:["tags"], started:""};
  const pair = {...connectedPair(), reviews:[item]};
  setPair(pair);
  try {
    markReviewed(pair, item);
    setPair({...pair});
    expect(sharedReviews(readPair()!)).toEqual([]);
    triggerUndo();
    expect(sharedReviews(readPair()!)).toEqual([item]);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({error:"rejected"}, {status:409}));
    markReviewed(pair, item);
    triggerToastSubmit();
    await vi.waitFor(() => expect(sharedReviews(readPair()!)).toEqual([item]));
    fetcher.mockResolvedValueOnce(Response.json({}));
    markReviewed(pair, item);
    triggerToastSubmit();
    await vi.waitFor(() => expect(readPair()?.reviews).toEqual([]));
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { setPair(null); }
});

it.each(["project","tag"] as const)("previews a %s and publishes only a confirmed ID", async kind => {
  const { useCatalogCreation } = await import("./src/hooks/use-catalog-creation");
  let picker!: ReturnType<typeof useCatalogCreation>;
  function Probe() { picker = useCatalogCreation(kind); return null; }
  await act(async () => root.render(<Probe/>));
  const apply = vi.fn();
  const item = {name:"Example"};
  const create = () => act(() => { picker.create(item, apply); });
  create();
  expect(picker.preview).toEqual(item);
  act(() => { triggerUndo(); });
  expect(picker.preview).toBeNull();
  create();
  localStorage.setItem("toggl_session_token","changed");
  try { act(() => { triggerToastSubmit(); }); }
  finally { localStorage.removeItem("toggl_session_token"); }
  expect(picker.preview).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json({}, {status:409}));
  create();
  await act(async () => { triggerToastSubmit(); });
  expect(picker.preview).toBeNull();
  expect(apply).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json({...item,id:9}));
  create();
  create();
  await act(async () => { triggerToastSubmit(); });
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({...item,id:9}));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(picker.preview).toBeNull();
});

it("undoes pin and unpin without disturbing other pins or their order", async () => {
  const { usePinnedEntries } = await import("./src/hooks/use-pinned-entries");
  let pins!: ReturnType<typeof usePinnedEntries>;
  function Probe() { pins = usePinnedEntries(); return null; }
  const item = {id:"one",description:"",project_name:"",project_color:"",tags:[]};
  const other = {...item,id:"two"};
  const key = "deeplog_pinned_entries";
  localStorage.setItem(key, JSON.stringify([item]));
  try {
    await act(async () => root.render(<Probe/>));
    act(() => { pins.pinEntry(other); pins.unpinEntry(item.id); });
    expect(pins.pinnedEntries).toEqual([other]);
    act(() => { triggerUndo(); });
    expect(pins.pinnedEntries).toEqual([item,other]);
    act(() => { triggerUndo(); });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([item]);
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("Full"); });
    try {
      act(() => { pins.pinEntry(other); });
      expect(pins.pinnedEntries).toEqual([item]);
      expect(triggerUndo()).toBe(false);
    } finally { storage.mockRestore(); }
  } finally { localStorage.removeItem(key); }
});

it("keeps a local review recoverable until its Undo window ends", async () => {
  const { setPair, markReviewed, sharedReviews, trackSharedWrite } = await import("./src/lib/together");
  const pair = connectedPair();
  setPair(pair);
  const cleanup = trackSharedWrite(pair, 11, "edit", ["tags"]);
  try {
    const [review] = sharedReviews(pair);
    markReviewed(pair, review);
    expect(sharedReviews(pair)).toEqual([]);
    triggerUndo();
    expect(sharedReviews(pair)).toEqual([review]);
    markReviewed(pair, review);
    triggerToastSubmit();
    await Promise.resolve();
    expect(sharedReviews(pair)).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { cleanup(); setPair(null); }
});

it("keeps the sharing dialog open until the last entry is marked reviewed", async () => {
  vi.useFakeTimers();
  fetcher.mockResolvedValueOnce(Response.json({
    connected: true, pair: "test-pair", entries: [],
    expires: new Date(Date.now() + 60000),
    reviews: [1, 2].map(source => ({
      operation: String(source), source, kind: "save", fields: [], started: new Date(),
    })),
  }));
  await act(async () => root.render(<PairMonitor />));
  act(() => { window.dispatchEvent(new CustomEvent("deeplog-shared-session",{detail:"all"})); });
  const dialog = () => document.querySelector('[role="dialog"]');
  const buttons = () => Array.from(dialog()!.querySelectorAll("button"))
    .filter(button => button.textContent === "Dismiss reminder");
  expect(buttons()).toHaveLength(2);
  act(() => buttons()[0].click());
  expect(dialog()?.textContent).toContain("Entry 2");
  expect(dialog()?.textContent).not.toContain("Entry 1");
  expect(buttons()).toHaveLength(1);
  act(() => buttons()[0].click());
  expect(dialog()).toBeNull();
  act(() => { triggerUndo(); triggerUndo(); });
});

const earlier = {description:"Reading",start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:00:00Z"};
const pending = {operation:"test-operation",source:12,kind:"edit",fields:["stop"],started:earlier.start};
const connected = {pair:"test-pair",connected:true,entries:[12],expires:new Date(Date.now()+600000).toISOString(),until:"",reviews:[pending]};
it("clears matching fields without replaying an edit or touching unrelated details",async()=>{
  const {setPair,reconcileReviews,readPair}=await import("./src/lib/together");
  setPair(connected);
  fetcher.mockResolvedValueOnce(Response.json({mine:earlier,theirs:{...earlier,description:"Different",stop:"2026-01-01T11:00:00.125Z"},versions:{}}))
    .mockResolvedValueOnce(Response.json(true));
  await Promise.all([reconcileReviews(connected),reconcileReviews(connected)]);
  expect(fetcher.mock.calls.map(([,init])=>JSON.parse(init.body).action)).toEqual(["compare","reviewed"]);
  expect(readPair()?.reviews).toEqual([]);
  setPair(null);
});
it("shows both copies and sends only the chosen difference after rechecking",async()=>{
  vi.useFakeTimers();
  const result={mine:earlier,theirs:{...earlier,stop:null},versions:{stop:"prior"}};
  fetcher.mockResolvedValueOnce(Response.json(connected)).mockResolvedValueOnce(Response.json(result));
  await act(async()=>root.render(<><PairMonitor/><SyncStatusBadge status="synced" /></>));
  expect(container.textContent).not.toContain("Review sharing");
  await act(async()=>vi.advanceTimersByTimeAsync(1));
  act(()=>{Array.from(container.querySelectorAll("button")).find(b=>b.textContent==="Review sharing")!.click();});
  const dialog=document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Reading");
  expect(dialog.textContent).toContain("running");
  expect(dialog.textContent).toContain("Keep both as is");
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json(true));
  await act(async()=>{Array.from(dialog.querySelectorAll("button")).find(b=>b.textContent==="Send my stop time")!.click();});
  const calls=fetcher.mock.calls.map(([,init])=>JSON.parse(init.body));
  expect(calls.map(c=>c.action)).toEqual(["status","compare","compare","save","reviewed"]);
  expect(calls[3]).toMatchObject({fields:["stop"],versions:result.versions,create:false,expected:earlier});
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("retains uncertain, disconnected and private changes without presenting them as conflicts",async()=>{
  const {setPair,reconcileReviews,readPair,comparisonFor}=await import("./src/lib/together");
  const pair={...connected,reviews:[pending,
    {...pending,operation:"unlinked",source:99,kind:"share"},
    {...pending,operation:"private",kind:"continuation"},
    {...pending,operation:"tags",fields:["tags"]}]};
  setPair(pair);
  fetcher.mockRejectedValueOnce(Error("offline"));
  await reconcileReviews(pair);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(readPair()?.reviews).toEqual(pair.reviews);
  expect(comparisonFor(pending)).toBeNull();
  setPair(null);
});

it("does not overwrite a newer partner change after opening a comparison",async()=>{
  vi.useFakeTimers();
  const result={mine:earlier,theirs:{...earlier,stop:null},versions:{}};
  const updated={...result,theirs:{...earlier,stop:"2026-01-01T11:30:00Z"}};
  fetcher.mockResolvedValueOnce(Response.json(connected)).mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json(updated)).mockResolvedValueOnce(Response.json(updated));
  await act(async()=>root.render(<PairMonitor/>));
  await act(async()=>vi.advanceTimersByTimeAsync(1));
  act(()=>{window.dispatchEvent(new Event("deeplog-shared-session"));});
  const dialog=document.querySelector('[role="dialog"]')!;
  await act(async()=>{Array.from(dialog.querySelectorAll("button")).find(b=>b.textContent==="Send my stop time")!.click();});
  expect(dialog.textContent).toContain("entries changed");
  expect(fetcher.mock.calls.map(([,init])=>JSON.parse(init.body).action)).toEqual(["status","compare","compare","compare"]);
});
