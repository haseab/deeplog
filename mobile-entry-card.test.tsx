// @vitest-environment jsdom
import { triggerToastSubmit, triggerUndo } from "./src/lib/toast";
import { setPair } from "./src/lib/together";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SyncQueueManager } from "./src/lib/sync-queue";
import { MobileEntryCard } from "./src/components/mobile-entry-card";
import * as suggestionsModule from "./src/lib/mobile-timer-suggestions";
import { parseHumanDuration } from "./src/lib/human-duration";
import type { TimeEntry, Tag } from "./src/types";
vi.mock("./src/contexts/description-drafts-context", () => ({ useDescriptionDrafts: () => null }));
const entry: TimeEntry = {
  id: 41,
  description: "Example activity",
  project_id: 31,
  project_name: "Example project",
  project_color: "#123456",
  start: "2026-01-01T10:00:00Z",
  stop: "2026-01-01T11:00:00Z",
  duration: 3600,
  tags: [],
  tag_ids: [],
};
const props = () => ({
  entry,
  projects: [{ id: 31, name: "Example project", color: "#123456" }],
  tags: [] as Tag[],
  timeZone: "America/Los_Angeles",
  selected: false,
  selectionMode: false,
  descriptionLocked: false,
  onSelect: vi.fn(),
  onDescription: vi.fn(),
  onTime: vi.fn(),
  onDuration: vi.fn(),
  onProject: vi.fn(),
  onTags: vi.fn(),
  onStart: vi.fn(),
  onStop: vi.fn(),
  onEditing: vi.fn(),
  actions: null,
  status: null,
});
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const click = async (label: string) => {
  const find = () => [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === label || b.textContent === label);
  let el = find();
  if (!el && !document.querySelector('[role="dialog"]')) {
    await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!.click());
    el = find();
  }
  expect(el).toBeTruthy();
  await React.act(async () => el!.click());
};
const change = async (label: string, value: string) => {
  if (label === "Start" || label === "End") {
    if (!document.querySelector(`[aria-label="${label} hours"]`)) await click("Entry options");
    const [date,time] = value.split("T");
    if (!value) return;
    await change(`${label} date`,date);
    const [h="0",m="0",sec="0"]=(time||"00:00:00").split(":");
    await change(`${label} hours`,String(Number(h)));await change(`${label} minutes`,String(Number(m)));await change(`${label} seconds`,String(Number(sec)));
    return;
  }
  if (label === "Duration") {
    if (!document.querySelector('[aria-label="Duration hours"]')) await click("Entry options");
    const seconds=parseHumanDuration(value);if(seconds===null)throw Error("Use numeric time controls in this test");
    await change("Duration hours",String(Math.floor(seconds/3600)));await change("Duration minutes",String(Math.floor(seconds/60)%60));await change("Duration seconds",String(seconds%60));return;
  }

  if (!document.querySelector(`[aria-label="${label}"]`)) {
    if (label === "Start date" || label === "End date") await click("Edit dates");
    if (label === "Duration") await click("Entry options");
    if (label === "Find projects") await click("Choose project");
  }
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
  const proto =
    el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const save = async () => {
  await React.act(async () => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
};
it("keeps list read-only and cancels description changes without saving", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  expect(host.querySelector("textarea, input, [contenteditable] ")).toBeNull();
  await click("Edit entry");
  expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await change("Activity description", "Changed");
  await click("Hide keyboard");
  expect(p.onDescription).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.activeElement).not.toBe(document.querySelector("textarea"));
  expect(document.querySelector('[aria-label="Time controls"]')).not.toBeNull();
});
it("saves complete multiline descriptions exactly through the existing draft handler", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  const text = "**Example**\n\n" + "Long description 🪴 ".repeat(300);
  await change("Activity description", text);
  await save();
  expect(p.onDescription).toHaveBeenCalledExactlyOnceWith(text, true, entry.description);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("converts edited wall times using the displayed timezone and rejects reversed times", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Entry options");
  expect(document.querySelector<HTMLInputElement>('[aria-label="Start hours"]')!.value).toBe(
    "02",
  );
  await change("Start", "2026-01-01T04:00:00");
  await save();
  expect(p.onTime).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("End time");
  await change("End", "2026-01-01T04:30:00");
  await save();
  expect(p.onTime).toHaveBeenCalledWith("2026-01-01T12:00:00.000Z", "2026-01-01T12:30:00.000Z");
});
it("keeps an empty end time running and does not invoke Stop", async () => {
  const p = props();
  p.entry = { ...entry, stop: "", duration: -1 };
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Entry options");
  await change("Start", "2026-01-01T01:30:00");
  await save();
  expect(p.onTime).toHaveBeenCalledWith("2026-01-01T09:30:00.000Z", null);
  expect(p.onStop).not.toHaveBeenCalled();
});
it("requires an explicit offset for a newly ambiguous daylight saving time", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Entry options");
  await change("Start", "2026-11-01T01:30:00");
  await change("End", "2026-11-01T02:30:00");
  await save();
  expect(p.onTime).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("occurs twice");
  const select = document.querySelector<HTMLSelectElement>('[aria-label="Start UTC offset"]')!;
  await React.act(async () => {
    select.value = select.options[2].value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await save();
  expect(p.onTime).toHaveBeenCalledWith("2026-11-01T09:30:00.000Z", "2026-11-01T10:30:00.000Z");
});
it("rejects nonexistent wall times and accepts zero duration explicitly", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Entry options");
  await change("Start", "2026-03-08T02:30:00");
  await save();
  expect(p.onTime).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("does not exist");
  await click("Close");
  await click("Entry options");
  await change("Duration", "0:00:00");
  await save();
  expect(p.onTime).toHaveBeenCalledExactlyOnceWith(entry.start,"2026-01-01T10:00:00.000Z");
});
it("keeps encrypted descriptions locked while allowing time corrections", async () => {
  const p = props(); p.descriptionLocked = true;
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.querySelector('[aria-label="Start hours"]')).not.toBeNull();
  expect(p.onDescription).not.toHaveBeenCalled();
});

it("edits four fields in one sheet and one Save, without touching times", async () => {
  const p = props(); p.projects.push({id: 32, name: "Second project", color: "#123123"}); p.tags = [{id: 51, name: "Example tag"}];
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  await change("Activity description", "Updated activity");
  await change("Duration", "1h 15m");
  await click("Choose project");
  await click("Second project");
  await click("Choose tags");
  const tag = document.querySelector<HTMLInputElement>('input[type="checkbox"][name="tags"]')!;
  await React.act(async () => tag.click());
  expect(p.onDescription).not.toHaveBeenCalled();
  await save();
  expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("Updated activity", true, entry.description);
  expect(p.onTime).toHaveBeenCalledExactlyOnceWith(entry.start,"2026-01-01T11:15:00.000Z");
  expect(p.onProject).toHaveBeenCalledExactlyOnceWith("Second project");
  expect(p.onTags).toHaveBeenCalledExactlyOnceWith(["Example tag"]);
  expect(p.onDuration).not.toHaveBeenCalled();
});
it("validates the combined form before applying any fields", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry"); await change("Activity description", "Keep draft"); await click("Hide keyboard"); await change("Start", "2026-01-01T04:00:00"); await save();
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  for (const fn of [p.onDescription,p.onDuration,p.onProject,p.onTags]) expect(fn).not.toHaveBeenCalled();
  await click("Cancel"); expect(p.onDescription).not.toHaveBeenCalled();
});
it("does not adjust a running timer when only its description changes", async () => {
  const p = props(); p.entry = {...entry, stop: "", duration: -1};
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry"); await change("Activity description", "Renamed"); await save();
  expect(p.onDescription).toHaveBeenCalled(); expect(p.onDuration).not.toHaveBeenCalled(); expect(p.onStop).not.toHaveBeenCalled();
});
it("stages a project in the entry drawer until Save", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry"); await change("Find projects", "No Project");
  await click("No Project");
  expect(p.onProject).not.toHaveBeenCalled();
  await save();
  expect(p.onProject).toHaveBeenCalledExactlyOnceWith("No Project");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows one row target without field controls or empty-tag placeholders", async () => {
  await React.act(async () => root.render(<MobileEntryCard {...props()} />));
  expect([...host.querySelectorAll("button")].filter(b => !b.closest("[inert]")).map(b => b.getAttribute("aria-label"))).toEqual(["Edit entry"]);
  expect(host.textContent).not.toContain("Add tags");
  expect(host.textContent).toContain(entry.description);
  expect(host.textContent).toContain("1:00:00");
});

it("puts fields first and keeps Save and Cancel outside their scroll area", async () => {
  await React.act(async () => root.render(<MobileEntryCard {...props()} />));
  await click("Edit entry");
  const fields = document.querySelector('[data-mobile-entry-fields]')!;
  const footer = document.querySelector('[data-mobile-entry-footer]')!;
  expect(fields.querySelector("[data-mobile-entry-composer]")?.firstElementChild?.querySelector("textarea")).not.toBeNull();
  expect(fields.contains(footer)).toBe(false);
  expect(footer.parentElement).toBe(fields.parentElement);
  expect(footer.textContent).toContain("Save");
  expect(footer.textContent).toContain("snap");
  expect(fields.querySelector('[aria-label="Entry options"]')).not.toBeNull();
  expect(fields.querySelector('[aria-label="Description suggestions"]')).not.toBeNull();
});
it("retains a description draft when moving to times and back", async () => {
  const p = props(); await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry"); await change("Activity description", "Unsaved description");
  await click("Entry options"); await React.act(async()=>document.querySelector<HTMLTextAreaElement>("textarea")!.focus());
  expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Unsaved description");
  await save(); expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("Unsaved description", true, entry.description);
});

it("autocompletes an existing description section without saving or replacing its project", async () => {
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([{id:101,description:"Planning - Example roadmap - Office",projectId:null,tagIds:[],usageCount:10}]));
  const p = props();await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await change("Activity description", "New activity - Example");
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
  const suggestions=document.querySelector('[aria-label="Description suggestions"]')!;
  expect(suggestions.textContent).toContain("Example roadmap");
  await React.act(async()=>suggestions.querySelector<HTMLButtonElement>("button")!.click());
  expect(document.querySelector("textarea")?.value).toBe("New activity - Example roadmap");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(p.onDescription).not.toHaveBeenCalled();expect(p.onProject).not.toHaveBeenCalled();
  await save();expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("New activity - Example roadmap",true,entry.description);expect(p.onProject).not.toHaveBeenCalled();
});
it("cancels autocomplete and project/tag draft changes together",async()=>{
  const p=props();p.tags=[{id:51,name:"Example tag"}];
  await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
  await change("Activity description","Temporary activity");await click("Choose project");await click("No Project");await click("Choose tags");
  await React.act(async()=>document.querySelector<HTMLInputElement>('input[type="checkbox"][name="tags"]')!.click());
  await click("Cancel");for(const callback of [p.onDescription,p.onProject,p.onTags])expect(callback).not.toHaveBeenCalled();
  await click("Edit entry");expect(document.querySelector("textarea")?.value).toBe(entry.description);
  expect(document.querySelector('[aria-label="Choose project"]')?.textContent).toContain(entry.project_name);
});


it("uses the project color in the picker and suggestions and keeps actions out of the header", async () => {
  const p = { ...props(), actions: <button aria-label="Extra entry actions">More</button> };
  await React.act(async () => root.render(<MobileEntryCard {...p}/>));
  await click("Edit entry");
  const drawer = document.querySelector<HTMLElement>("[data-mobile-entry-drawer]")!;
  expect(drawer.style.height).toBe(`${window.innerHeight}px`);
  expect(drawer.querySelector('[aria-label="Extra entry actions"]')).toBeNull();
  const project = drawer.querySelector('[aria-label="Choose project"]')!;
  expect(project.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.backgroundColor).toBe("rgb(18, 52, 86)");
  const suggestions = drawer.querySelector('[aria-label="Description suggestions"]')!;
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
  expect(suggestions.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.backgroundColor).toBe("rgb(18, 52, 86)");
  expect(drawer.querySelector<HTMLTextAreaElement>("textarea")!.rows).toBe(1);
  await click("Entry options");
  expect(drawer.querySelector('[aria-label="Extra entry actions"]')).toBeNull();
});

it("opens and edits offline before optional history work and cancels stale searches", async () => {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  const frame = async () => {
    const callbacks = [...frames.values()]; frames.clear();
    await React.act(async () => callbacks.forEach(callback => callback(0)));
  };
  const search = vi.spyOn(suggestionsModule, "mobileTimerSuggestions");
  const fetch = vi.fn(() => { throw Error("Offline"); });
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p}/>));
  await click("Edit entry");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(entry.description);
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(search).not.toHaveBeenCalled();
  await frame();
  expect(search).not.toHaveBeenCalled();
  await change("Activity description", "Latest draft");
  await frame(); await frame();
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(search).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenLastCalledWith("Latest draft", expect.any(Number), [entry], entry.project_id);
  await change("Activity description", "Cancelled draft");
  await click("Hide keyboard");
  await frame(); await frame();
  expect(search).toHaveBeenCalledTimes(1);
  await click("Edit entry");
  await change("Activity description", "Saved offline");
  await save();
  expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("Saved offline", true, entry.description);
  expect(fetch).not.toHaveBeenCalled();
});

it("focuses the description on open and preserves editing and cancellation", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p}/>));
  await click("Edit entry");
  const textarea = document.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(document.querySelector('[data-entry-open-timing]')).toBeNull();
  expect(textarea.value).toBe(entry.description);
  await React.act(async () => textarea.focus());
  expect(document.activeElement).toBe(textarea);
  await change("Activity description", "Explicitly edited draft");
  await click("Hide keyboard");
  expect(p.onDescription).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Explicitly edited draft");
  await click("Close");
  await click("Edit entry");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(entry.description);
});

const pointer = (node: Element, type: string, x = 40, y = 40) => {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, clientX: x, clientY: y });
  node.dispatchEvent(event);
};
it("acknowledges finger-down and focuses the description synchronously on a quick tap", async () => {
  const frames = new Map<number, FrameRequestCallback>(); let frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const p = props(); await React.act(async () => root.render(<MobileEntryCard {...p}/>));
  const button = host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!;
  await React.act(async () => pointer(button, "pointerdown"));
  expect(button.classList.contains("mobile-entry-trigger")).toBe(true);
  expect(button.getAttribute("data-press-feedback")).toBe("true");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await React.act(async () => {
    pointer(button, "pointerup");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(document.activeElement).toBe(document.querySelector("textarea"));
    expect(document.querySelector("textarea")?.getAttribute("inputmode")).not.toBe("none");
    const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(input.selectionStart).toBe(input.value.length);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(entry.description);
  expect(button.hasAttribute("data-press-feedback")).toBe(false);
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await click("Hide keyboard");
});

it("clears press feedback on scrolling or cancellation and suppresses a following pointer click", async () => {
  const p = props(); await React.act(async () => root.render(<MobileEntryCard {...p}/>));
  const button = host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!;
  await React.act(async () => pointer(button, "pointerdown"));
  expect(button.hasAttribute("data-press-feedback")).toBe(true);
  await React.act(async () => pointer(button, "pointermove", 40, 65));
  expect(button.hasAttribute("data-press-feedback")).toBe(false);
  expect(button.getAttribute("data-press-cancelled")).toBe("true");
  await React.act(async () => button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await React.act(async () => { pointer(button, "pointerdown"); pointer(button, "pointercancel"); });
  expect(button.hasAttribute("data-press-feedback")).toBe(false);
  expect(p.onStart).not.toHaveBeenCalled();
});

it("starts once by swiping the actual entry button without opening the editor", async () => {
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));
 const button=host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!;
 const surface=button.closest('[data-mobile-entry-swipe]')!.querySelector('[style]')!;
 await React.act(async()=>{pointer(button,"pointerdown",20,40);pointer(button,"pointermove",100,40);});
 expect(button.hasAttribute("data-press-feedback")).toBe(false);
 await React.act(async()=>pointer(surface,"lostpointercapture",100,40));
 await React.act(async()=>pointer(document.body,"pointermove",330,40));
 expect(host.querySelector('[data-full-swipe-ready="true"]')).not.toBeNull();
 await React.act(async()=>{pointer(document.body,"pointerup",330,40);button.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1}));});
 expect(p.onStart).toHaveBeenCalledExactlyOnceWith(0);
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 await React.act(async()=>{pointer(button,"pointerdown",40,40);pointer(button,"pointerup",40,40);button.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1}));});
 expect(document.querySelector('[role="dialog"]')).not.toBeNull();
 await click("Hide keyboard");
});

it("marks only the currently open toolbar panel as selected",async()=>{
 await React.act(async()=>root.render(<MobileEntryCard {...props()}/>));
 await click("Edit entry");
 const active=()=>["Choose project","Choose tags","Entry options"].filter(label=>document.querySelector(`[aria-label="${label}"]`)?.getAttribute("aria-pressed")==="true");
 expect(active()).toEqual([]);
 await click("Entry options");expect(active()).toEqual(["Entry options"]);
 await click("Choose project");expect(active()).toEqual(["Choose project"]);
 await click("Choose tags");expect(active()).toEqual(["Choose tags"]);
 await click("Choose tags");expect(active()).toEqual(["Entry options"]);
});

it("Hide keyboard unfocuses the description and reveals Details without closing or discarding",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
 await change("Activity description","Retained draft");await click("Hide keyboard");
 expect(document.querySelector('[aria-label="Description suggestions"]')).toBeNull();
 expect(document.querySelector('[aria-label="Time controls"]')).not.toBeNull();
 expect(document.querySelector('[aria-label="Entry options"]')!.getAttribute("aria-pressed")).toBe("true");
 const input=document.querySelector<HTMLTextAreaElement>("textarea")!;expect(input.value).toBe("Retained draft");expect(document.activeElement).not.toBe(input);
 await React.act(async()=>input.focus());expect(document.querySelector('[aria-label="Description suggestions"]')).not.toBeNull();
 expect(p.onDescription).not.toHaveBeenCalled();
});
const digitSwipe=async(label:string,pixels:number)=>{
 const input=document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
 const send=async(type:string,y:number)=>React.act(async()=>{const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientY:y});Object.defineProperties(event,{pointerId:{value:7},isPrimary:{value:true}});input.dispatchEvent(event);});
 await send("pointerdown",100);await send("pointermove",100-pixels);await send("pointerup",100-pixels);
};
it("swipes individual time digits locally and only writes the adjusted range on Save",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 await digitSwipe("Start minutes",24);
 expect(document.querySelector<HTMLInputElement>('[aria-label="Start minutes"]')!.value).toBe("02");expect(document.querySelector<HTMLInputElement>('[aria-label="Duration minutes"]')!.value).toBe("58");
 expect(p.onTime).not.toHaveBeenCalled();await save();expect(p.onTime).toHaveBeenCalledExactlyOnceWith("2026-01-01T10:02:00.000Z",entry.stop);
});
it("moves a whole block across midnight without changing its duration",async()=>{
 const p={...props(),entry:{...entry,start:"2026-01-02T08:00:00Z",stop:"2026-01-02T08:04:00Z",duration:240}};
 await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 await click("Move time block earlier by one minute");expect(document.querySelector<HTMLInputElement>('[aria-label="Start date"]')!.value).toBe("2026-01-01");
 expect(document.querySelector<HTMLInputElement>('[aria-label="Duration minutes"]')!.value).toBe("04");
 await save();expect(p.onTime).toHaveBeenCalledExactlyOnceWith("2026-01-02T07:59:00.000Z","2026-01-02T08:03:00.000Z");
});
it("extends duration with its own swipe controls while keeping the start",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");await digitSwipe("Duration minutes",12);
 await save();expect(p.onTime).toHaveBeenCalledExactlyOnceWith("2026-01-01T10:00:00Z","2026-01-01T11:01:00.000Z");
});
it("Save and snap uses the existing both-boundaries handler even for unchanged times",async()=>{
 const p={...props(),onTimeSnap:vi.fn()};await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 const form=document.querySelector("form")!,submitter=document.querySelector<HTMLButtonElement>('button[value="snap"]')!;
 await React.act(async()=>form.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true,submitter})));
 expect(p.onTimeSnap).toHaveBeenCalledExactlyOnceWith(entry.start,entry.stop,"both");expect(p.onTime).not.toHaveBeenCalled();
});
it("duration adjustments on a running timer move its start without stopping it",async()=>{
 vi.spyOn(Date,"now").mockReturnValue(Date.parse("2026-01-01T11:00:00Z"));
 const p={...props(),entry:{...entry,stop:"",duration:-1}};await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 expect(document.querySelector<HTMLButtonElement>('[aria-label="Move time block later by one minute"]')!.disabled).toBe(false);
 await digitSwipe("Duration minutes",12);await save();expect(p.onTime).toHaveBeenCalledExactlyOnceWith("2026-01-01T09:59:00.000Z",null);expect(p.onStop).not.toHaveBeenCalled();
});

it("has only Start, End and Duration rows and animates swiped digits",async()=>{
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 const controls=document.querySelector('[aria-label="Time controls"]')!;
 expect(Array.from(controls.querySelectorAll('[data-time-row]')).map(row=>row.getAttribute('data-time-row'))).toEqual(["start","end","duration"]);
 expect(document.querySelector('[data-mobile-entry-fields]')!.textContent).not.toMatch(/Exact times and duration|Edit times|More actions/);
 const input=document.querySelector('[aria-label="Start minutes"]')!,display=input.parentElement!.querySelector('[data-time-digit-display]')!;
 const animate=vi.fn(()=>({cancel:vi.fn()}));Object.defineProperty(display,"animate",{value:animate,configurable:true});
 await digitSwipe("Start minutes",12);expect(animate).toHaveBeenCalledTimes(1);expect(p.onTime).not.toHaveBeenCalled();
});
it("respects reduced motion while still adjusting digits",async()=>{
 vi.stubGlobal("matchMedia",(query:string)=>({matches:query.includes("prefers-reduced-motion"),addEventListener:vi.fn(),removeEventListener:vi.fn()}));
 await React.act(async()=>root.render(<MobileEntryCard {...props()}/>));await click("Edit entry");await click("Hide keyboard");
 const input=document.querySelector<HTMLInputElement>('[aria-label="Start minutes"]')!,display=input.parentElement!.querySelector('[data-time-digit-display]')!;
 const animate=vi.fn(()=>({cancel:vi.fn()}));Object.defineProperty(display,"animate",{value:animate,configurable:true});
 await digitSwipe("Start minutes",12);expect(input.value).toBe("01");expect(animate).not.toHaveBeenCalled();
});
it("Hide keyboard also dismisses a focused time digit without closing the editor",async()=>{
 await React.act(async()=>root.render(<MobileEntryCard {...props()}/>));await click("Edit entry");await click("Hide keyboard");
 const minutes=document.querySelector<HTMLInputElement>('[aria-label="Start minutes"]')!;
 await React.act(async()=>minutes.focus());expect(document.activeElement).toBe(minutes);
 await click("Hide keyboard");expect(document.activeElement).not.toBe(minutes);expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});


it("clears the description locally and keeps the field focused", async () => {
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
 const input=document.querySelector<HTMLTextAreaElement>("textarea")!;
 await React.act(async()=>input.focus());await click("Clear description");
 expect(input.value).toBe("");expect(document.activeElement).toBe(input);
 expect(p.onDescription).not.toHaveBeenCalled();expect(document.querySelector('[aria-label="Clear description"]')).toBeNull();
});
it("selects a word on double tap and a line on triple tap", async () => {
 await React.act(async()=>root.render(<MobileEntryCard {...props()}/>));await click("Edit entry");
 const input=document.querySelector<HTMLTextAreaElement>("textarea")!;
 await change("Activity description","First line\nSecond example line\nLast line");
 await React.act(async()=>{input.setSelectionRange(20,20);input.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:2}));});
 expect(input.value.slice(input.selectionStart,input.selectionEnd)).toBe("example");
 await React.act(async()=>input.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:3})));
 expect(input.value.slice(input.selectionStart,input.selectionEnd)).toBe("Second example line");
});


it("ticks the running editor with green digit animation without saving", async () => {
 let now=Date.parse("2026-01-01T10:01:13Z");vi.spyOn(Date,"now").mockImplementation(()=>now);
 const p={...props(),entry:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 const end=document.querySelector<HTMLInputElement>('[aria-label="End seconds"]')!;
 const duration=document.querySelector<HTMLInputElement>('[aria-label="Duration seconds"]')!;
 expect(end.value).toBe("13");expect(duration.value).toBe("13");
 const animate=vi.fn<(...args: unknown[]) => {cancel: () => void}>(()=>({cancel:vi.fn()}));Object.defineProperty(duration.parentElement!.querySelector('[data-time-digit-display]'),"animate",{value:animate,configurable:true});
 now+=1000;
 await React.act(async()=>{await new Promise(resolve=>setTimeout(resolve,1050));});
 expect(end.value).toBe("14");expect(duration.value).toBe("14");
 expect(document.querySelectorAll('[data-time-changed="true"]')).toHaveLength(0);expect(document.querySelector<HTMLButtonElement>('[aria-label="Reset times"]')!.disabled).toBe(true);
 expect((animate.mock.calls[0][0] as Keyframe[])[0].color).toBe("#10b981");expect(p.onTime).not.toHaveBeenCalled();expect(p.onDuration).not.toHaveBeenCalled();
});
it("shifts both boundaries of a running draft by one minute and preserves duration", async () => {
 vi.spyOn(Date,"now").mockReturnValue(Date.parse("2026-01-01T10:01:13Z"));
 const p={...props(),entry:{...entry,stop:"",duration:-1}};
 await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 await click("Move time block earlier by one minute");
 expect(document.querySelector<HTMLInputElement>('[aria-label="Duration minutes"]')!.value).toBe("01");
 expect(document.querySelector<HTMLInputElement>('[aria-label="Duration seconds"]')!.value).toBe("13");expect(p.onTime).not.toHaveBeenCalled();
 await save();expect(p.onTime).toHaveBeenCalledExactlyOnceWith("2026-01-01T09:59:00.000Z","2026-01-01T10:00:13.000Z");
});


it("shows only the nearest previous entry as a timeline row without changing the draft", async () => {
 const previous={...entry,id:40,description:"Earlier activity",start:"2026-01-01T07:45:00Z",stop:"2026-01-01T08:15:00Z"};
 const older={...previous,id:39,description:"Older activity",start:"2026-01-01T07:00:00Z",stop:"2026-01-01T07:30:00Z"};
 const p={...props(),previousEntries:[previous,older]};
 await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 const context=document.querySelector('[aria-label="Previous entry"]')!;
 expect(context.textContent).toContain("Earlier activity");expect(context.textContent).not.toContain("Older activity");
 expect(context.textContent).toContain("23:45:00");expect(context.textContent).toContain("00:15:00");expect(context.textContent).toContain("Dec 31 → Jan 1");
 expect(context.textContent).toContain("Example project");expect(context.textContent).toContain("0:30:00");
 expect(context.querySelectorAll("time").length).toBe(2);
 expect(context.compareDocumentPosition(document.querySelector('[data-time-row="start"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(p.onTime).not.toHaveBeenCalled();expect(document.querySelector<HTMLInputElement>('[aria-label="Start minutes"]')!.value).toBe("00");
});


it("scrolls the focused time row into the editor pane as the keyboard resizes it", async () => {
 const viewport=Object.assign(new EventTarget(),{height:900,offsetTop:0});vi.stubGlobal("visualViewport",viewport);
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");await click("Hide keyboard");
 const pane=document.querySelector<HTMLElement>('[data-mobile-entry-choices]')!;
 const input=document.querySelector<HTMLInputElement>('[aria-label="End minutes"]')!;
 const heading=input.closest('[data-time-row]')!.querySelector('[data-time-row-heading]')!;
 let height=400;
 Object.defineProperties(pane,{scrollHeight:{get:()=>1200},clientHeight:{get:()=>height}});
 const rect=(top:number,bottom:number)=>({top,bottom,left:0,right:300,width:300,height:bottom-top,x:0,y:top,toJSON:()=>({})});
 vi.spyOn(pane,"getBoundingClientRect").mockImplementation(()=>rect(200,200+height));
 vi.spyOn(input,"getBoundingClientRect").mockImplementation(()=>rect(700-pane.scrollTop,756-pane.scrollTop));
 vi.spyOn(heading,"getBoundingClientRect").mockImplementation(()=>rect(650-pane.scrollTop,686-pane.scrollTop));
 vi.spyOn(document.querySelector('[data-mobile-entry-footer]')!,"getBoundingClientRect").mockImplementation(()=>rect(200+height,260+height));
 const frame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
 await React.act(async()=>{input.focus();await frame();});
 const before=pane.scrollTop;expect(before).toBeGreaterThan(0);
 await React.act(async()=>{height=250;viewport.height=500;viewport.dispatchEvent(new Event("resize"));await frame();});
 expect(pane.scrollTop).toBeGreaterThan(before);expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(438);expect(heading.getBoundingClientRect().top).toBeGreaterThanOrEqual(212);
 const after=pane.scrollTop;
 await React.act(async()=>{input.blur();viewport.dispatchEvent(new Event("resize"));await frame();});
 expect(pane.scrollTop).toBe(after);expect(p.onTime).not.toHaveBeenCalled();
});


it("switches Hide keyboard to Cancel after dismissing input focus and discards only on Cancel", async () => {
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
 const input=document.querySelector<HTMLTextAreaElement>("textarea")!;
 await React.act(async()=>input.focus());await change("Activity description","Unsaved activity");
 await click("Hide keyboard");
 expect(document.activeElement).not.toBe(input);expect(input.value).toBe("Unsaved activity");expect(document.querySelector('[role="dialog"]')).not.toBeNull();
 expect(document.querySelector('[aria-label="Hide keyboard"]')).toBeNull();expect(document.querySelector('[aria-label="Cancel"]')).not.toBeNull();
 await React.act(async()=>input.focus());expect(document.querySelector('[aria-label="Hide keyboard"]')).not.toBeNull();
 await React.act(async()=>input.blur());expect(document.querySelector('[aria-label="Cancel"]')).not.toBeNull();
 await click("Cancel");expect(p.onDescription).not.toHaveBeenCalled();expect(p.onTime).not.toHaveBeenCalled();
 await click("Edit entry");expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(entry.description);
});


it("groups timeline boundaries under a shared editable date and keeps individual overnight dates", async () => {
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
 await React.act(async()=>document.querySelector<HTMLTextAreaElement>("textarea")!.blur());
 expect(document.querySelector('[data-time-design="timeline"]')).not.toBeNull();
 expect(document.querySelector('[data-time-timeline]')!.querySelectorAll('[data-time-row]').length).toBe(2);
 expect(document.querySelector('[aria-label="Start date"]')).toBeNull();
 await change("Entry date","2026-01-02");
 expect(document.querySelector<HTMLInputElement>('[aria-label="Entry date"]')!.value).toBe("2026-01-02");
 await click("Edit dates");
 expect(document.querySelector<HTMLInputElement>('[aria-label="Start date"]')!.value).toBe("2026-01-02");
 expect(document.querySelector<HTMLInputElement>('[aria-label="End date"]')!.value).toBe("2026-01-02");
 await change("End date","2026-01-03");
 await click("Edit dates");expect(document.querySelector('[aria-label="End date"]')).not.toBeNull();
 expect(p.onTime).not.toHaveBeenCalled();
});


it("opens Details at the bottom and preserves scrolling up through subsequent updates", async () => {
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
 const input=document.querySelector<HTMLTextAreaElement>("textarea")!;
 await React.act(async()=>input.focus());
 const pane=document.querySelector<HTMLElement>('[data-mobile-entry-choices]')!;
 Object.defineProperties(pane,{scrollHeight:{get:()=>1200},clientHeight:{get:()=>300}});
 await React.act(async()=>input.blur());
 await React.act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 expect(pane.scrollTop).toBe(900);
 pane.scrollTop=200;
 await React.act(async()=>{root.render(<MobileEntryCard {...p} entry={{...entry,duration:3601}}/>);});
 await React.act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 expect(pane.scrollTop).toBe(200);expect(p.onTime).not.toHaveBeenCalled();
});


it("lightly marks changed time digits and Reset restores only the times", async () => {
 const p=props();await React.act(async()=>root.render(<MobileEntryCard {...p}/>));await click("Edit entry");
 await change("Activity description","Keep this draft");await React.act(async()=>document.querySelector<HTMLTextAreaElement>("textarea")!.blur());
 expect(document.querySelector<HTMLButtonElement>('[aria-label="Reset times"]')!.disabled).toBe(true);
 await digitSwipe("Start minutes",24);
 const start=document.querySelector<HTMLInputElement>('[aria-label="Start minutes"]')!;
 expect(start.parentElement!.getAttribute("data-time-changed")).toBe("true");expect(start.getAttribute("aria-description")).toBe("Changed from 00");
 expect(document.querySelector('[aria-label="End minutes"]')!.parentElement!.hasAttribute("data-time-changed")).toBe(false);
 expect(document.querySelector('[aria-label="Duration minutes"]')!.parentElement!.getAttribute("data-time-changed")).toBe("true");
 await React.act(async () => start.focus());
 for (const label of ["Move time block earlier by one minute", "Move time block later by one minute", "Edit dates", "Reset times"]) {
   const button = document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
   expect(button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
 }
 await click("Reset times");
 expect(start.value).toBe("00");expect(document.querySelectorAll('[data-time-changed="true"]')).toHaveLength(0);
 expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Keep this draft");expect(document.querySelector<HTMLButtonElement>('[aria-label="Reset times"]')!.disabled).toBe(true);
 expect(p.onTime).not.toHaveBeenCalled();expect(p.onDescription).not.toHaveBeenCalled();
});

it("shows all cached descriptions for an empty entry's project and follows project changes", async () => {
  const timers = [
    ...Array.from({ length: 25 }, (_, index) => ({ id: 100 + index, description: `Other activity ${index}`, projectId: 32, tagIds: [], usageCount: 100 })),
    ...Array.from({ length: 25 }, (_, index) => ({ id: 200 + index, description: `Project activity ${index}`, projectId: 31, tagIds: [], usageCount: 1 })),
    { id: 300, description: "Unassigned activity", projectId: null, tagIds: [], usageCount: 100 },
  ];
  localStorage.setItem("deeplog_recent_timers", JSON.stringify(timers));
  const p = props();
  p.entry = { ...entry, description: "" };
  p.projects.push({ id: 32, name: "Other project", color: "#654321" });
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  const settle = async () => { await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); }); };
  await settle();
  const suggestions = () => document.querySelector('[aria-label="Description suggestions"]')!;
  const scrollMore = async () => React.act(async () => {
    document.querySelector("[data-mobile-entry-choices]")!.dispatchEvent(new Event("scroll"));
  });
  expect(suggestions().querySelectorAll("button")).toHaveLength(10);
  await scrollMore();
  expect(suggestions().querySelectorAll("button")).toHaveLength(20);
  await scrollMore();
  expect(suggestions().querySelectorAll("button")).toHaveLength(25);
  expect(suggestions().textContent).toContain("Project activity 24");
  expect(suggestions().textContent).not.toContain("Other activity");
  expect(suggestions().textContent).not.toContain("Unassigned activity");
  await click("Choose project"); await click("Other project");
  await React.act(async () => document.querySelector<HTMLTextAreaElement>("textarea")!.focus());
  await settle();
  expect(suggestions().querySelectorAll("button")).toHaveLength(10);
  await scrollMore(); await scrollMore();
  expect(suggestions().querySelectorAll("button")).toHaveLength(25);
  expect(suggestions().textContent).toContain("Other activity 24");
  expect(suggestions().textContent).not.toContain("Project activity");
  await click("Choose project"); await click("No Project");
  await React.act(async () => document.querySelector<HTMLTextAreaElement>("textarea")!.focus());
  await settle();
  expect(suggestions().querySelectorAll("button")).toHaveLength(1);
  expect(suggestions().textContent).toContain("Unassigned activity");
  await React.act(async () => suggestions().querySelector<HTMLButtonElement>("button")!.click());
  expect(document.querySelector("textarea")?.value).toBe("Unassigned activity");
  expect(p.onDescription).not.toHaveBeenCalled();
  await save();
  expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("Unassigned activity", true, "");
});

it("opens compact fields from the row and saves with Command+Enter without choosing a suggestion", async () => {
  const p = {...props(), onTimeSnap: vi.fn()};
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  const row = host.querySelector<HTMLButtonElement>("[data-mobile-entry-id]")!;
  row.focus();
  await React.act(async () => row.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", altKey: true, bubbles: true, cancelable: true })));
  await change("Activity description", "Changed via keyboard");
  await React.act(async () => document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true })));
  expect(p.onDescription).toHaveBeenCalledWith("Changed via keyboard", true, entry.description);
  expect(p.onTime).not.toHaveBeenCalled();
  expect(p.onTimeSnap).not.toHaveBeenCalled();
  expect(p.onDuration).not.toHaveBeenCalled();
  expect(p.onStart).not.toHaveBeenCalled();
});
it("opens the project picker with a physical-key shortcut", async () => {
  await React.act(async () => root.render(<MobileEntryCard {...props()} />));
  const row = host.querySelector<HTMLButtonElement>("[data-mobile-entry-id]")!;
  await React.act(async () => row.dispatchEvent(new KeyboardEvent("keydown", { key: "™", code: "Digit2", altKey: true, bubbles: true, cancelable: true })));
  expect(document.querySelector('[aria-label="Find projects"]')).not.toBeNull();
});

it("undoes description edits locally and leaves the saved entry untouched until Save", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  await change("Activity description", "Edited example notes");
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await React.act(async () => input.focus());
  expect(document.querySelector('[aria-label="Description edit history"]')).toBeNull();
  const clear = document.querySelector<HTMLButtonElement>('[aria-label="Clear description"]')!;
  expect(clear.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
  await click("Clear description");
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("");
  await React.act(async () => {
    input.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('[aria-label="Undo description edit"]')).toBeNull();
  expect(document.querySelector('[aria-label="Redo description edit"]')).toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Edited example notes");
  expect(p.onDescription).not.toHaveBeenCalled(); expect(p.onStart).not.toHaveBeenCalled(); expect(p.onTime).not.toHaveBeenCalled();
  await save();
  expect(p.onDescription).toHaveBeenCalledWith("Edited example notes", true, entry.description);
});

it("opens a current-timer editor without a history-row trigger and cancels back to the dock", async () => {
  const p = props();
  const ref = React.createRef<import("./src/components/mobile-entry-card").MobileEntryCardHandle>();
  const dock = document.createElement("button"); dock.textContent = "Current timer"; document.body.append(dock);
  await React.act(async () => root.render(<MobileEntryCard {...p} entry={{...entry, stop: "", duration: -1}} hideTrigger ref={ref}/>));
  expect(host.querySelector('[data-testid="mobile-entry-card"]')).toBeNull();
  dock.focus();
  await React.act(async () => ref.current!.open("entry"));
  expect(document.querySelector('[data-mobile-entry-drawer]')).not.toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(entry.description);
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(p.onDescription).not.toHaveBeenCalled(); expect(p.onTime).not.toHaveBeenCalled();
  await click("Close");
  await React.act(async () => new Promise(resolve => setTimeout(resolve, 0)));
  expect(document.activeElement).toBe(dock);
  dock.remove();
});

it.each(["click","Enter"])("opens the running timer from dock %s with description focus at the end and Details closed",async activation=>{
 const p=props();
 const running={...entry,stop:"",duration:-1};
 await React.act(async()=>root.render(<><button aria-label="Edit running timer" onClick={()=>host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!.click()}>Current timer</button><div style={{display:"none"}}><MobileEntryCard {...p} entry={running}/></div></>));
 const dock=host.querySelector<HTMLButtonElement>('[aria-label="Edit running timer"]')!;
 dock.focus();
 // Native button Enter activates the same click path as pointer activation.
 await React.act(async()=>dock.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:activation==="Enter"?0:1})));
 const input=document.querySelector<HTMLTextAreaElement>('[aria-label="Activity description"]')!;
 expect(document.activeElement).toBe(input);
 expect(input.value).toBe(entry.description);
 expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length);
 expect(document.querySelector('[aria-label="Entry options"]')?.getAttribute("aria-expanded")).toBe("false");
 expect(document.querySelector('[aria-label="Start hours"]')).toBeNull();
 await click("Entry options");
 expect(document.querySelector('[aria-label="Start hours"]')).not.toBeNull();
});

it.each(["click","Enter"])("opens the running timer from dock %s with description focus at the end and Details closed",async activation=>{
 const p=props();
 const running={...entry,stop:"",duration:-1};
 await React.act(async()=>root.render(<><button aria-label="Edit running timer" onClick={()=>host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!.click()}>Current timer</button><div style={{display:"none"}}><MobileEntryCard {...p} entry={running}/></div></>));
 const dock=host.querySelector<HTMLButtonElement>('[aria-label="Edit running timer"]')!;
 dock.focus();
 // Native button Enter activates the same click path as pointer activation.
 await React.act(async()=>dock.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:activation==="Enter"?0:1})));
 const input=document.querySelector<HTMLTextAreaElement>('[aria-label="Activity description"]')!;
 expect(document.activeElement).toBe(input);
 expect(input.value).toBe(entry.description);
 expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length);
 expect(document.querySelector('[aria-label="Entry options"]')?.getAttribute("aria-expanded")).toBe("false");
 expect(document.querySelector('[aria-label="Start hours"]')).toBeNull();
 await click("Entry options");
 expect(document.querySelector('[aria-label="Start hours"]')).not.toBeNull();
});

it.each(["entry", "project", "tags", "time", "duration"])("opens the mobile %s editor from keyboard navigation", async field => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await React.act(async () => host.querySelector('[data-testid="mobile-entry-card"]')!.dispatchEvent(new CustomEvent("deeplog-mobile-edit", { detail: field })));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(p.onEditing).toHaveBeenCalledWith(field, true, expect.any(String));
  expect(p.onDescription).not.toHaveBeenCalled();
  expect(p.onStart).not.toHaveBeenCalled();
});

it("keeps locked mobile entries closed when activated by the keyboard", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} entry={{ ...entry, bulkLocked: true }} />));
  await React.act(async () => host.querySelector('[data-testid="mobile-entry-card"]')!.dispatchEvent(new CustomEvent("deeplog-mobile-edit", { detail: "entry" })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows used and remaining characters below the first visual line and hides them when the caret returns", async () => {
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    // Model a narrow textarea: the mirror marker wraps after twelve characters.
    const top = this.tagName === "SPAN" && this.textContent === "\u200b"
      && (this.parentElement?.textContent?.length ?? 0) > 13 ? 40 : 0;
    return { top, left: 0, right: 160, bottom: top + 20, width: 160, height: 20, x: 0, y: top, toJSON() {} };
  });
  try {
    await React.act(async () => root.render(<MobileEntryCard {...props()} />));
    await click("Edit entry");
    await change("Activity description", "Short");
    const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Activity description"]')!;
    const select = async (position: number) => React.act(async () => {
      input.setSelectionRange(position, position);
      input.dispatchEvent(new Event("select", { bubbles: true }));
    });
    await select(5);
    expect(document.querySelector('[data-testid="description-character-counter"]')).toBeNull();
    await change("Activity description", "A longer wrapped description");
    await select(input.value.length);
    expect(document.querySelector('[data-testid="description-character-counter"]')?.textContent).toBe("28 used · 2972 left");
    await select(2);
    expect(document.querySelector('[data-testid="description-character-counter"]')).toBeNull();
    await change("Activity description", "a".repeat(3001));
    await select(3001);
    expect(document.querySelector('[data-testid="description-character-counter"]')?.textContent).toContain("1 over limit");
    expect(input.value).toHaveLength(3001);
  } finally { rect.mockRestore(); }
});

it("keeps a backdated timer edit open through confirmation and a fresh server row", async () => {
  const queue = new SyncQueueManager();
  const p = props();
  const running = { ...entry, start: new Date(Date.parse(entry.stop) - 120_000).toISOString(), stop: "", duration: -1 };
  const render = (row: TimeEntry) => React.act(async () => {
    root.render(<MobileEntryCard {...p} key={queue.entryKey(row)} entry={row} />);
  });
  await render({ ...running, id: -1, tempId: -1 });
  await click("Entry options");
  await change("Start minutes", "23");
  const minutes = () => document.querySelector<HTMLInputElement>('[aria-label="Start minutes"]');
  const input = minutes()!;
  expect(input.value).toBe("23");
  queue.registerIdMapping(-1, running.id);
  await render({ ...running, tempId: -1 });
  await render(running);
  expect(minutes()).toBe(input);
  expect(minutes()?.value).toBe("23");
  await render({ ...running, id: 42 });
  expect(minutes()).toBeNull();
});

it.each([false, true])("focuses an empty description once and retains the split undo baseline (running=%s)", async running => {
  const p = props();
  const segment = running ? { ...entry, stop: "", duration: -1 } : entry;
  const render = (prompt: boolean) => React.act(async () => {
    root.render(<MobileEntryCard {...p} hideTrigger={running} entry={segment} promptDescription={prompt} />);
  });
  await render(true);
  const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Activity description"]')!;
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  expect(p.onDescription).not.toHaveBeenCalled();
  await change("Activity description", "New activity");
  await render(false);
  expect(input.value).toBe("New activity");
  await save();
  expect(p.onDescription).toHaveBeenCalledWith("New activity", true, entry.description);
  expect(p.onTime).not.toHaveBeenCalled();
  await render(false);
  expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
});

it("ranks an exact activity first and learns from an explicit mobile choice", async () => {
  const timer = { projectId: 31, tagIds: [], usageCount: 0 };
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([
    { ...timer, id: 101, description: "Maple notes" },
    { ...timer, id: 102, description: "Maple call" },
    { ...timer, id: 103, description: "Maple" },
  ]));
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  await change("Activity description", "maple");
  const choices = () => document.querySelectorAll<HTMLButtonElement>('[aria-label="Description suggestions"] button');
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
  expect(choices()[0].textContent).toBe("MapleExample project");
  await React.act(async () => choices()[2].click());
  const search = (query: string) => suggestionsModule.mobileTimerSuggestions(query, query.length, []).suggestions;
  expect(search("map")[0]).toMatchObject({ description: "Maple call", usageCount: 1 });
  expect(search("maple")[0]).toMatchObject({ description: "Maple", usageCount: 0 });
  expect(p.onDescription).not.toHaveBeenCalled();
});

it("ranks an uncached exact match above popular prefixes, substrings and fuzzy matches", () => {
  const timer = { projectId: 31, tagIds: [], usageCount: 50 };
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([
    { ...timer, id: 101, description: "M a p" },
    { ...timer, id: 102, description: "A map" },
    { ...timer, id: 103, description: "Map notes" },
  ]));
  const search = () => suggestionsModule.mobileTimerSuggestions("map", 3, [{ ...entry, description: "Map" }]).suggestions;
  expect(search().map(row => row.description)).toEqual(["Map", "Map notes", "A map", "M a p"]);
  suggestionsModule.recordMobileSuggestion(search()[0], "activity");
  expect(search()[0].usageCount).toBe(1);
  expect(search()).toHaveLength(4);
});

it("summarizes tags in history and shows all tags in the editor suggestions", async () => {
  const tags = ["Research", "Planning", "Review"].map((name, id) => ({ id: id + 1, name }));
  const tagged = { ...entry, tags: tags.map(t => t.name), tag_ids: tags.map(t => t.id) };
  await React.act(async () => root.render(<MobileEntryCard {...props()} entry={tagged} tags={tags} />));
  const row = document.querySelector(".mobile-entry-trigger")!;
  expect(row.textContent).toContain("Research+2");
  expect(row.textContent).not.toContain("Planning");
  await click("Edit entry");
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
  const suggestion = document.querySelector('[aria-label="Description suggestions"] button')!;
  for (const tag of tags) expect(suggestion.textContent).toContain(tag.name);
});

it("offers shared saves beside snap only during a connection and submits the selected entry", async () => {
  const p = props();
  const onTimeSnap = vi.fn();
  const send = vi.fn<(url:string, init:RequestInit)=>Promise<Response>>().mockResolvedValue(Response.json(true));
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("ResizeObserver", class {observe(){} unobserve(){} disconnect(){}});
  await React.act(async () => root.render(<MobileEntryCard {...p} onTimeSnap={onTimeSnap}/>));
  await click("Edit entry");
  const more = () => document.querySelector<HTMLButtonElement>('[aria-label="More save options"]');
  expect(more()).toBeNull();
  const expires = new Date(Date.now()+60000).toISOString();
  try {
    await React.act(async () => setPair({pair:"example",connected:true,expires,until:expires,entries:[]}));
    expect(more()?.closest("[data-mobile-entry-footer]")?.textContent).toContain("Save & snap");
    await React.act(async () => {
      more()!.click();
    });
    const items = [...document.querySelectorAll<HTMLElement>('[aria-label="Save options"] button')];
    expect(items.map(item=>item.textContent)).toEqual(["Share it","Save & snap for both"]);
    await React.act(async () => items[1].click());
    expect(onTimeSnap).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    await React.act(async () => { expect(triggerToastSubmit()).toBe(true); });
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(String(send.mock.calls[0][1].body))).toMatchObject({action:"save",pair:"example",source:41,create:true});
  } finally {
    await React.act(async () => setPair(null));
  }
});

it("unlinks from the mobile editor without submitting or losing a private draft", async () => {
  vi.stubGlobal("ResizeObserver", class {observe(){} unobserve(){} disconnect(){}});
  const p = props();
  const expires = new Date(Date.now()+60000).toISOString();
  const send = vi.fn().mockResolvedValue(Response.json(true));
  vi.stubGlobal("fetch", send);
  try {
    setPair({ pair: "example", connected: true, expires, until: expires, entries: [entry.id] });
    await React.act(async () => root.render(<MobileEntryCard {...p} />));
    await click("Edit entry");
    await change("Activity description", "Private note");
    expect(document.querySelector("[data-mobile-entry-footer]")?.textContent).not.toContain("Unlink entry");
    await click("More save options");
    await click("Unlink entry");
    expect(document.querySelector("[data-mobile-entry-footer]")?.textContent).toContain("Reconnect");
    await React.act(async () => { expect(triggerUndo()).toBeTruthy(); });
    expect(document.querySelector("[data-mobile-entry-footer]")?.textContent).not.toContain("Unlink entry");
    await click("More save options");
    await click("Unlink entry");
    expect(send).not.toHaveBeenCalled();
    await React.act(async () => { expect(triggerToastSubmit()).toBe(true); });
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ action: "unlink", pair: "example", source: entry.id });
    expect(p.onDescription).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>('[aria-label="Activity description"]')?.value).toBe("Private note");
    expect(document.querySelector("[data-mobile-entry-footer]")?.textContent).not.toContain("Unlink entry");
  } finally {
    await React.act(async () => setPair(null));
  }
});

it("shares the edited draft through the menu without an extra footer row", async () => {
  vi.stubGlobal("ResizeObserver", class {observe(){} unobserve(){} disconnect(){}});
  const p = props();
  const expires = new Date(Date.now()+60000).toISOString();
  const send = vi.fn().mockResolvedValue(Response.json(true));
  vi.stubGlobal("fetch", send);
  try {
    setPair({ pair: "example", connected: true, expires, until: expires, entries: [] });
    await React.act(async () => root.render(<MobileEntryCard {...p} />));
    await click("Edit entry");
    await change("Activity description", "Shared draft");
    const more = document.querySelector<HTMLButtonElement>('[aria-label="More save options"]')!;
    expect(more.closest("[data-mobile-entry-footer]")!.textContent).not.toContain("Share it");
    await React.act(async () => {
      more.click();
    });
    const share = document.querySelector<HTMLElement>('[aria-label="Save options"] button')!;
    expect(share.textContent).toBe("Share it");
    await React.act(async () => share.click());
    expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("Shared draft", true, entry.description);
    expect(send).not.toHaveBeenCalled();
    await React.act(async () => { expect(triggerToastSubmit()).toBe(true); });
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
      action: "save", pair: "example", source: entry.id, create: true, expected: { description: "Shared draft" },
    });
  } finally { await React.act(async () => setPair(null)); }
});
