// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileProjectChoices } from "./src/components/mobile-entry-pickers";
import { type MobileTimerInput, MobileTimeTracker } from "./src/components/mobile-time-tracker";
import { mobileHistoryKey, refreshMobileStarts, updateMobileStart } from "./src/lib/mobile-recent-timers";
import { setPair } from "./src/lib/together";
import type { TimeEntry } from "./src/types";
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
const entry: TimeEntry = {
  id: 41,
  description: "Example activity",
  project_id: 31,
  project_name: "Example project",
  project_color: "#123456",
  start: "2026-01-01T10:00:00Z",
  stop: "2026-01-01T11:00:00Z",
  duration: 3600,
  tags: ["Example tag"],
  tag_ids: [51],
};
const props = () => ({
  current: null,
  entries: [entry],
  projects: [{ id: 31, name: "Example project", color: "#123456" }],
  tags: [{ id: 51, name: "Example tag" }],
  account: "example-account",
  persistDraft: true,
  locked: false,
  unavailable: false,
  onStart: vi.fn<(input: MobileTimerInput) => boolean>(() => true),
  onStop: vi.fn(async () => true),
  onToday: vi.fn(),
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const click = async (element: Element) =>
  React.act(async () => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === name || button.getAttribute("aria-label") === name,
  )!;
const setInput = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  React.act(async () => {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
it("offers older drafts for explicit resume and submits their project and tags", async () => {
  localStorage.setItem(
    "deeplog.mobile-draft.v1:example-account",
    JSON.stringify({ description: "Unfinished example", projectId: 31, tagIds: [51] }),
  );
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("");
  await click(button("Resume saved draft"));
  expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Unfinished example");
  await React.act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(p.onStart).toHaveBeenCalledExactlyOnceWith(
    {
      description: "Unfinished example",
      projectId: 31,
      tagIds: [51],
      minutes: null,
    },
  );
  expect(localStorage.getItem("deeplog.mobile-draft.v1:example-account")).toBeNull();
});
it("adds past time without invoking Stop", async () => {
  const p = { ...props(), current: { ...entry, stop: "", duration: -1 } };
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("New timer"));
  await click(button("Past time"));
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="Duration"]')!, "45");
  await React.act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(p.onStart).toHaveBeenCalledWith(
    expect.objectContaining({ minutes: 45 }),
  );
  expect(p.onStop).not.toHaveBeenCalled();
});
it("covers both dock controls with the shared accent and keeps the new timer focused when opening options", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const expires = new Date(Date.now() + 60000).toISOString();
  const p = { ...props(), current: { ...entry, stop: "", duration: -1 } };
  try {
    setPair({ pair: "example", connected: true, expires, until: expires, entries: [entry.id] });
    await React.act(async () => root.render(<MobileTimeTracker {...p} />));
    const surface = button("Edit running timer").closest("[data-shared-entry]");
    expect(surface?.contains(button("New timer"))).toBe(true);
    await click(button("New timer"));
    const input = document.querySelector("textarea")!;
    await setInput(input, "Working draft");
    input.setSelectionRange(3, 3);
    expect(document.activeElement).toBe(input);
    const more = button("More save options");
    const press = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    await React.act(async () => { more.dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(true);
    await click(more);
    expect(button("Save for both")).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(3);
    await click(more);
    expect(document.activeElement).toBe(input);
    expect(p.onStart).not.toHaveBeenCalled();
  } finally {
    await React.act(async () => setPair(null));
  }
});

it("shows one prominent New action in the live dock and opens a draft without stopping", async () => {
  const p = { ...props(), current: { ...entry, stop: "", duration: -1 } };
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  const dock = document.querySelector('[data-testid="mobile-timer-dock"]')!;
  expect([...dock.querySelectorAll('button:not([aria-label="Edit running timer"])')].filter(button => !button.closest('[inert]'))).toHaveLength(1);
  expect(dock.querySelector('[aria-label="Stop timer"]')).toBeNull();
  const create = button("New timer");
  expect(create.textContent).toBe("");
  expect(create.getAttribute("aria-label")).toBe("New timer");
  await click(create);
  expect(document.querySelector("textarea")).not.toBeNull();
  expect(p.onStart).not.toHaveBeenCalled(); expect(p.onStop).not.toHaveBeenCalled();
});

it("distinguishes matching activities by tag and stages the selected tags until submitted", async () => {
  const p = props();
  p.tags.push({ id: 52, name: "Planning" });
  p.entries.push({ ...entry, id: 42, tags: ["Planning"], tag_ids: [52] });
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await setInput(document.querySelector("textarea")!, "Example");
  const choices = [...document.querySelectorAll<HTMLButtonElement>("#mobile-timer-suggestions button")];
  expect(choices).toHaveLength(2);
  expect(choices.some(choice => choice.textContent?.includes("Planning"))).toBe(true);
  await click(choices.find(choice => choice.textContent?.includes("Example tag"))!);
  expect(document.querySelector("textarea")?.value).toBe(entry.description);
  expect(p.onStart).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await React.act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(p.onStart).toHaveBeenCalledWith({description:entry.description, projectId:31, tagIds:[51], minutes:null});
});
it("retains an editable draft when a start is rejected", async () => {
  const p = { ...props(), onStart: vi.fn(() => false) };
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  await setInput(document.querySelector("textarea")!, "Keep this note");
  await React.act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(document.querySelector("textarea")?.value).toBe("Keep this note");
});

it("excludes unattributed history until a search is typed", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  expect(host.querySelector("details")).toBeNull();
  await click(button("Start timer"));
  expect(document.querySelector("#mobile-timer-suggestions button")).toBeNull();
  await setInput(document.querySelector("textarea")!, "Exam");
  expect(document.querySelector("#mobile-timer-suggestions")?.textContent).toContain(entry.description);
  await React.act(async () => root.render(<MobileTimeTracker {...p} searchOpen />));
  expect(host.textContent).not.toContain("Pick up again");
});
it("accepts human durations and reports invalid input without closing the form", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  await click(button("Past time"));
  const submit = async () => React.act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})); });
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="Duration"]')!, "oops"); await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("duration"); expect(p.onStart).not.toHaveBeenCalled();
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="Duration"]')!, "1h 15m"); await submit();
  expect(p.onStart).toHaveBeenCalledWith(expect.objectContaining({minutes:75}));
});

it("does not offer an active Start action before the current timer is known", async () => {
  const p = props(); await React.act(async () => root.render(<MobileTimeTracker {...p} checking />));
  expect(button("Checking timer…").disabled).toBe(true);
  expect(document.querySelector('[aria-label="Add past time"]')).toBeNull();
  expect(document.querySelector('[data-testid="mobile-timer-dock"]')!.querySelectorAll("button")).toHaveLength(1);
  expect(p.onStart).not.toHaveBeenCalled();
});

it("opens current timer details from the dock without stopping it", async () => {
  const p = {...props(), current: {...entry, stop: "", duration: -1}, onEditCurrent: vi.fn()};
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Edit running timer"));
  expect(p.onEditCurrent).toHaveBeenCalledOnce();
  expect(p.onStop).not.toHaveBeenCalled();
});

it("offers all projects and tags independently of description history", async () => {
  const p = {...props(), projects:[...props().projects, {id:32, name:"Untried project", color:"#456789"}]};
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  await setInput(document.querySelector("textarea")!, "A new activity");
  await click(button("Choose project"));
  expect(document.querySelector('[aria-label="Find projects"]')).not.toBeNull();
  await click(button("Untried project"));
  await click(button("Choose tags"));
  await click(document.querySelector('input[type="checkbox"]')!);
  await click(button("Done"));
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await React.act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})); });
  expect(p.onStart).toHaveBeenCalledWith(expect.objectContaining({description:"A new activity", projectId:32, tagIds:[51]}));
});
it("completes a description section for a new activity while preserving its chosen project", async () => {
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([{id:101, description:"Planning - Sample roadmap - Office", projectId:31, tagIds:[51], usageCount:10}]));
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  await click(button("Choose project")); await click(button("Example project"));
  await setInput(document.querySelector("textarea")!, "New activity - Sample");
  expect(document.querySelector("#mobile-timer-suggestions")?.textContent).toContain("Sample roadmap");
  await click(document.querySelector("#mobile-timer-suggestions button")!);
  expect(document.querySelector("textarea")?.value).toBe("New activity - Sample roadmap");
  await React.act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})); });
  expect(p.onStart).toHaveBeenCalledWith(expect.objectContaining({projectId:31, description:"New activity - Sample roadmap"}));
});
it("ranks only mobile starts, breaks ties by recency and searches all timers on input", async () => {
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([
    {id:101,description:"Desktop only",projectId:null,tagIds:[],usageCount:100},
  ]));
  const key = mobileHistoryKey(props().account);
  const frequent = {description:"Frequent work",projectId:31,tagIds:[51,52]};
  updateMobileStart(key, 102, frequent);
  updateMobileStart(key, 103, {...frequent,tagIds:[52,51]});
  updateMobileStart(key, 104, {...frequent,description:"Earlier"});
  updateMobileStart(key, 105, {...frequent,description:"Later"});
  updateMobileStart(key, 105, {...frequent,description:"Later"});
  updateMobileStart(mobileHistoryKey("other-account"), 106, {...frequent,description:"Elsewhere"});
  await React.act(async () => root.render(<MobileTimeTracker {...props()} />));
  await click(button("Start timer"));
  const labels = () => [...document.querySelectorAll("#mobile-timer-suggestions button")].map(b => b.textContent);
  expect(labels()).toEqual(["Frequent workExample projectExample tag","LaterExample projectExample tag","EarlierExample projectExample tag"]);
  await React.act(async () => updateMobileStart(key, 103));
  expect(labels()[0]).toContain("Later");
  await setInput(document.querySelector("textarea")!, "Frequent");
  expect(labels()[0]).toContain("Frequent work");
  await setInput(document.querySelector("textarea")!, "Desk");
  expect(labels()[0]).toContain("Desktop only");
  await setInput(document.querySelector("textarea")!, "");
  expect(labels()).toHaveLength(3);
});

it("learns a blank mobile start's later description without importing desktop rows", async () => {
  const key = mobileHistoryKey(props().account);
  updateMobileStart(key, entry.id, {description:"",projectId:null,tagIds:[]});
  refreshMobileStarts(key, [entry, {...entry,id:200,description:"Other activity"}]);
  await React.act(async () => root.render(<MobileTimeTracker {...props()} entries={[]} />));
  await click(button("Start timer"));
  expect(document.querySelectorAll("#mobile-timer-suggestions button")).toHaveLength(1);
  expect(document.querySelector("#mobile-timer-suggestions button")?.textContent).toContain(entry.description);
});


it("confirms a context project while retaining the draft tags", async () => {
  const { updateRecentTimersCache } = await import("./src/lib/recent-timers-cache");
  updateRecentTimersCache([{ id: 101, description: "Planning - Roadmap - Office", project_id: 31, tag_ids: [] }]);
  localStorage.setItem("deeplog.mobile-draft.v1:example-account", JSON.stringify({
    description: "Writing - Release notes - Off", projectId: null, tagIds: [51],
  }));
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  await click(button("Resume saved draft"));
  await setInput(document.querySelector<HTMLTextAreaElement>("textarea")!, "Writing - Release notes - Offi");
  const choices = document.querySelector("#mobile-timer-suggestions")!;
  expect(document.body.textContent).toContain("Contexts");
  expect(choices.textContent).toContain("Office");
  expect(choices.textContent).toContain("Example project");
  await click(choices.querySelector("button")!);
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Writing - Release notes - Office");
  await React.act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(p.onStart).toHaveBeenCalledWith(expect.objectContaining({
    description: "Writing - Release notes - Office", projectId: 31, tagIds: [51],
  }));
});

it("uses the same four swipe actions on the live timer and preserves tap editing", async () => {
  const p={...props(),current:{...entry,stop:"",duration:-1},onContinueCurrent:vi.fn(),onSplitCurrent:vi.fn(),onCombineCurrent:vi.fn(),onEditCurrent:vi.fn()};
  await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));
  const dock=document.querySelector('[data-testid="mobile-timer-dock"]')!;
  const edit=dock.querySelector<HTMLButtonElement>('[aria-label="Edit running timer"]')!;
  await click(edit);expect(p.onEditCurrent).toHaveBeenCalledTimes(1);
  const pointer=async(type:string,x:number)=>React.act(async()=>{const event=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:0,button:0});Object.defineProperties(event,{pointerId:{value:1},isPrimary:{value:true}});edit.dispatchEvent(event);});
  const reveal=async()=>{await pointer("pointerdown",10);await pointer("pointermove",160);await pointer("pointerup",160);};
  await reveal();expect(dock.querySelector('[data-open="true"]')).not.toBeNull();
  for(const label of ["Split","Combine"]){await click([...dock.querySelectorAll("button")].find(button=>button.textContent===label)!);await reveal();}
  expect(p.onSplitCurrent).toHaveBeenCalledTimes(1);expect(p.onCombineCurrent).toHaveBeenCalledTimes(1);expect(p.onContinueCurrent).not.toHaveBeenCalled();
  await click(dock.querySelector('[aria-label="Choose how many minutes ago to start"]')!);
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="Minutes ago"]')!,"8");
  await React.act(async()=>document.querySelector('[aria-label="Minutes ago"]')!.closest("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
  expect(p.onContinueCurrent).toHaveBeenCalledWith(8);
  await pointer("pointerdown",10);await pointer("pointermove",330);await pointer("pointerup",330);
  expect(p.onContinueCurrent).toHaveBeenLastCalledWith(0);expect(p.onStart).not.toHaveBeenCalled();
});

it("shows the live timer project and color and follows optimistic project changes", async () => {
 const p={...props(),current:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));
 const project=()=>document.querySelector<HTMLElement>('[data-testid="current-timer-project"]')!;
 expect(project().textContent).toBe("Example project");expect(project().style.color).toBe("rgb(18, 52, 86)");
 await React.act(async()=>root.render(<MobileTimeTracker {...p} current={{...p.current,project_id:32,project_name:"Another project",project_color:"#abcdef"}}/>));
 expect(project().textContent).toBe("Another project");expect(project().style.color).toBe("rgb(171, 205, 239)");
 await React.act(async()=>root.render(<MobileTimeTracker {...p} current={{...p.current,project_id:null,project_name:"No Project",project_color:"#6b7280"}}/>));
 expect(project().textContent).toBe("No Project");expect(project().style.color).toBe("rgb(107, 114, 128)");
});

it("lists projects alphabetically rather than pinning the selected project first",async()=>{
 const change=vi.fn();const projects=[{id:1,name:"Zulu",color:"#123456"},{id:2,name:"alpha",color:"#abcdef"},{id:3,name:"Beta",color:"#654321"},{id:4,name:"Project 10",color:"#123456"},{id:5,name:"Project 2",color:"#abcdef"}];
 await React.act(async()=>root.render(<MobileProjectChoices projects={projects} value="Zulu" onChange={change}/>));
 const names=()=>Array.from(host.querySelectorAll('[aria-label="Projects"] button')).map(button=>button.textContent);
 expect(names()).toEqual(["No Project","alpha","Beta","Project 2","Project 10","Zulu"]);
 await setInput(host.querySelector<HTMLInputElement>('[aria-label="Find projects"]')!,"project");
 expect(names()).toEqual(["No Project","Project 2","Project 10"]);expect(change).not.toHaveBeenCalled();
});

it("fills the visible screen for new and past timers and stays above the keyboard", async () => {
  const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerHeight", 844);
  await React.act(async () => root.render(<MobileTimeTracker {...props()} />));
  await click(button("Start timer"));
  const drawer = document.querySelector<HTMLElement>("[data-mobile-timer-drawer]")!;
  expect(drawer.style.height).toBe("844px");
  expect(drawer.style.bottom).toBe("0px");
  await React.act(async () => { viewport.height = 500; viewport.dispatchEvent(new Event("resize")); });
  expect(drawer.style.height).toBe("500px");
  expect(drawer.style.bottom).toBe("344px");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await click(button("Past time"));
  expect(drawer.style.height).toBe("500px");
  expect(document.querySelector('[aria-label="Duration"]')).not.toBeNull();
});


it("pages new-timer activities, items and contexts in tens and resets on search and reopen", async () => {
  const { updateRecentTimersCache } = await import("./src/lib/recent-timers-cache");
  for (let index = 0; index < 25; index++) {
    updateMobileStart(mobileHistoryKey(props().account), 100 + index, {
      description: `Task ${index} - Detail ${index} - Context ${index}`, projectId: 31, tagIds: [],
    });
  }
  updateRecentTimersCache(Array.from({ length: 25 }, (_, index) => ({
    id: 100 + index, description: `Task ${index} - Detail ${index} - Context ${index}`, project_id: 31, tag_ids: [],
  })));
  await React.act(async () => root.render(<MobileTimeTracker {...props()} entries={[]} />));
  await click(button("Start timer"));
  const count = () => document.querySelectorAll("#mobile-timer-suggestions button").length;
  const scrollMore = async () => React.act(async () => {
    document.querySelector("[data-mobile-timer-choices]")!.dispatchEvent(new Event("scroll"));
  });
  for (const query of ["", "Task", "Work - Detail", "Work - Detail - Context"]) {
    await setInput(document.querySelector<HTMLTextAreaElement>("textarea")!, query);
    expect(count()).toBe(10);
    await scrollMore(); expect(count()).toBe(20);
    await scrollMore(); expect(count()).toBe(25);
    await scrollMore(); expect(count()).toBe(25);
  }
  await click(button("Close"));
  await click(button("Start timer"));
  expect(count()).toBe(10);
});

const submitNewTimer=async()=>React.act(async()=>{
 document.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
});
it("opens a blank composer after an accepted switch while the previous save is unacknowledged",async()=>{
 const p={...props(),current:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("New timer"));
 await setInput(document.querySelector('textarea')!,"A different activity");await submitNewTimer();
 expect(p.onStart).toHaveBeenCalledOnce();
 await click(button("New timer"));expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("");
});
it("does not restore the last submitted description after remount before sync finishes",async()=>{
 const p={...props(),current:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("New timer"));
 await setInput(document.querySelector('textarea')!,"Submitted activity");await submitNewTimer();
 await React.act(async()=>root.render(null));await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));
 await click(button("New timer"));expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("");
});
it("accepts an intentional second switch immediately after opening a new composer",async()=>{
 const p={...props(),current:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("New timer"));
 await setInput(document.querySelector('textarea')!,"First activity");await submitNewTimer();
 await click(button("New timer"));await setInput(document.querySelector('textarea')!,"Second activity");await submitNewTimer();
 expect(p.onStart.mock.calls.map(call=>call[0].description)).toEqual(["First activity","Second activity"]);
});
it("keeps an unsubmitted note when dismissing and reopening the composer",async()=>{
 const p={...props(),current:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("New timer"));
 await setInput(document.querySelector('textarea')!,"Unfinished note");
 const close=document.querySelector<HTMLButtonElement>('[data-mobile-timer-drawer] [aria-label="Close"]')??button("Close");
 expect(close).toBeTruthy();await click(close);await click(button("New timer"));
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("Unfinished note");expect(p.onStart).not.toHaveBeenCalled();
});
it("retains the draft and releases the submission guard if local acceptance throws",async()=>{
 const p=props();p.onStart.mockImplementationOnce(()=>{throw Error("Local queue unavailable");});
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 await setInput(document.querySelector('textarea')!,"Recoverable note");await submitNewTimer();
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("Recoverable note");expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
 await submitNewTimer();expect(p.onStart).toHaveBeenCalledTimes(2);
});
it("never lets a background current-timer refresh replace a new draft",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 await setInput(document.querySelector('textarea')!,"New unsent activity");
 await React.act(async()=>root.render(<MobileTimeTracker {...p} current={{...entry,stop:"",duration:-1}}/>));
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("New unsent activity");
});
it("does not pass a save callback that could later clear an identical new draft",async()=>{
 const p={...props(),current:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("New timer"));
 await setInput(document.querySelector('textarea')!,"Repeated activity");await submitNewTimer();
 expect(p.onStart.mock.calls[0]).toHaveLength(1);
 await click(button("New timer"));await setInput(document.querySelector('textarea')!,"Repeated activity");
 expect(JSON.parse(localStorage.getItem('deeplog.mobile-draft.v2:toggl:example-account')!).description).toBe("Repeated activity");
});
it("isolates composer drafts across storage backends for the same account",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 await setInput(document.querySelector('textarea')!,"Unfinished provider draft");
 await React.act(async()=>root.render(null));localStorage.setItem('deeplog.tracking-backend','deeplog');
 await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("");
 expect(JSON.parse(localStorage.getItem('deeplog.mobile-draft.v2:toggl:example-account')!).description).toBe("Unfinished provider draft");
});
it("restores only a genuinely unsubmitted scoped draft after remount",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 await setInput(document.querySelector('textarea')!,"Unfinished scoped note");
 await React.act(async()=>root.render(null));await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("Unfinished scoped note");expect(p.onStart).not.toHaveBeenCalled();
});
it("does not overwrite an old unscoped draft just by opening the new composer",async()=>{
 const saved=JSON.stringify({description:"Older note",projectId:31,tagIds:[51]});localStorage.setItem('deeplog.mobile-draft.v1:example-account',saved);
 const p=props();await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("");expect(localStorage.getItem('deeplog.mobile-draft.v1:example-account')).toBe(saved);
 expect(button('Resume saved draft')).toBeTruthy();
});

it("separates drafts across accounts without overwriting the previous account's note",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileTimeTracker {...p}/>));await click(button("Start timer"));
 await setInput(document.querySelector('textarea')!,"First account note");
 await React.act(async()=>root.render(<MobileTimeTracker {...p} account="another-example-account"/>));
 expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe("");
 expect(JSON.parse(localStorage.getItem('deeplog.mobile-draft.v2:toggl:example-account')!).description).toBe("First account note");
});

it("opens keyboard timer drafts and submits explicitly with Control+Enter", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await React.act(async () => window.dispatchEvent(new CustomEvent("deeplog:mobile-create", { detail: { manual: false } })));
  expect(document.querySelector('[data-mobile-timer-drawer]')).not.toBeNull();
  expect(p.onStart).not.toHaveBeenCalled();
  await setInput(document.querySelector("textarea")!, "Keyboard activity");
  await React.act(async () => document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })));
  expect(p.onStart).toHaveBeenCalledWith(expect.objectContaining({ description: "Keyboard activity", minutes: null }));
});

it("opens the focused running timer with Enter without relying on browser default button activation", async () => {
  const onEditCurrent = vi.fn(); const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} current={{...entry, stop: "", duration: -1}} onEditCurrent={onEditCurrent}/>));
  const current = button("Edit running timer"); current.focus();
  expect(current.dataset.mobileCurrentEntryId).toBe(String(entry.id));
  expect(current.getAttribute("aria-keyshortcuts")).toContain("Alt+c");
  await React.act(async () => current.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(onEditCurrent).toHaveBeenCalledOnce(); expect(p.onStart).not.toHaveBeenCalled(); expect(p.onStop).not.toHaveBeenCalled();
});

it("counts a keyboard suggestion choice once without starting a timer", async () => {
  const timer = { id: 101, description: "Maple notes", projectId: 31, tagIds: [], usageCount: 0 };
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([timer]));
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  const input = document.querySelector("textarea")!;
  await setInput(input, "Map");
  await React.act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(input.value).toBe(timer.description);
  expect(JSON.parse(localStorage.getItem("deeplog_recent_timers")!)).toEqual([{ ...timer, usageCount: 1 }]);
  expect(p.onStart).not.toHaveBeenCalled();
});
