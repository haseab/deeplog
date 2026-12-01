// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileEntryCard } from "./src/components/mobile-entry-card";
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
const click = async (label: string) => {
  const find = () => [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === label || b.textContent === label);
  let el = find();
  if (!el && !document.querySelector('[role="dialog"]')) {
    await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!.click());
    el = find();
  }
  if (!el && ["Edit times", "Edit duration"].includes(label)) {
    const options = [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.getAttribute("aria-label") === "Entry options");
    if (options) await React.act(async () => options.click());
    el = find();
  }
  if (!el && ["Edit description", "Edit duration"].includes(label)) {
    expect(document.querySelector(label === "Edit description" ? "textarea" : '[aria-label="Duration"]')).not.toBeNull();
    return;
  }
  expect(el).toBeTruthy();
  await React.act(async () => el!.click());
};
const change = async (label: string, value: string) => {
  if (!document.querySelector(`[aria-label="${label}"]`)) {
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
  await click("Edit description");
  expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await change("Activity description", "Changed");
  await click("Cancel");
  expect(p.onDescription).not.toHaveBeenCalled();
  expect(p.onEditing).toHaveBeenLastCalledWith("entry", false, expect.any(String));
});
it("saves complete multiline descriptions exactly through the existing draft handler", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit description");
  const text = "**Example**\n\n" + "Long description 🪴 ".repeat(300);
  await change("Activity description", text);
  await save();
  expect(p.onDescription).toHaveBeenCalledExactlyOnceWith(text, true, entry.description);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("converts edited wall times using the displayed timezone and rejects reversed times", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit times");
  expect(document.querySelector<HTMLInputElement>('[aria-label="Start"]')!.value).toBe(
    "2026-01-01T02:00",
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
  await click("Edit times");
  await change("Start", "2026-01-01T01:30:00");
  await save();
  expect(p.onTime).toHaveBeenCalledWith("2026-01-01T09:30:00.000Z", null);
  expect(p.onStop).not.toHaveBeenCalled();
});
it("requires an explicit offset for a newly ambiguous daylight saving time", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit times");
  await change("Start", "2026-11-01T01:30:00");
  await change("End", "");
  await save();
  expect(p.onTime).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("occurs twice");
  const select = document.querySelector<HTMLSelectElement>('[aria-label="Start UTC offset"]')!;
  await React.act(async () => {
    select.value = select.options[2].value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await save();
  expect(p.onTime).toHaveBeenCalledWith("2026-11-01T09:30:00.000Z", null);
});
it("rejects nonexistent wall times and accepts zero duration explicitly", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit times");
  await change("Start", "2026-03-08T02:30:00");
  await save();
  expect(p.onTime).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("does not exist");
  await click("Cancel");
  await click("Edit duration");
  await change("Duration", "0:00:00");
  await save();
  expect(p.onDuration).toHaveBeenCalledExactlyOnceWith(0);
});
it("keeps encrypted descriptions locked while allowing time corrections", async () => {
  const p = props(); p.descriptionLocked = true;
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.querySelector('[aria-label="Start"]')).not.toBeNull();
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
  expect(p.onDuration).toHaveBeenCalledExactlyOnceWith(4500);
  expect(p.onProject).toHaveBeenCalledExactlyOnceWith("Second project");
  expect(p.onTags).toHaveBeenCalledExactlyOnceWith(["Example tag"]);
  expect(p.onTime).not.toHaveBeenCalled();
});
it("validates the combined form before applying any fields", async () => {
  const p = props();
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry"); await change("Activity description", "Keep draft"); await change("Duration", "bad duration"); await save();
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
  expect(fields.querySelector("[data-mobile-entry-composer]")?.firstElementChild?.tagName).toBe("TEXTAREA");
  expect(fields.contains(footer)).toBe(false);
  expect(footer.parentElement).toBe(fields.parentElement);
  expect(footer.textContent).toContain("Save changes");
  expect(fields.querySelector('[aria-label="Entry options"]')).not.toBeNull();
  expect(fields.querySelector('[aria-label="Description suggestions"]')).not.toBeNull();
});
it("retains a description draft when moving to times and back", async () => {
  const p = props(); await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry"); await change("Activity description", "Unsaved description");
  await click("Edit times"); await click("Entry details");
  expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Unsaved description");
  await save(); expect(p.onDescription).toHaveBeenCalledExactlyOnceWith("Unsaved description", true, entry.description);
});

it("autocompletes an existing description section without saving or replacing its project", async () => {
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([{id:101,description:"Planning - Example roadmap - Office",projectId:null,tagIds:[],usageCount:10}]));
  const p = props();await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit entry");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await change("Activity description", "New activity - Example");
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
  const p = props(); p.actions = <button aria-label="Extra entry actions">More</button> as any;
  await React.act(async () => root.render(<MobileEntryCard {...p}/>));
  await click("Edit entry");
  const drawer = document.querySelector<HTMLElement>("[data-mobile-entry-drawer]")!;
  expect(drawer.style.height).toBe(`${window.innerHeight}px`);
  expect(drawer.querySelector('[aria-label="Extra entry actions"]')).toBeNull();
  const project = drawer.querySelector('[aria-label="Choose project"]')!;
  expect(project.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.backgroundColor).toBe("rgb(18, 52, 86)");
  const suggestions = drawer.querySelector('[aria-label="Description suggestions"]')!;
  expect(suggestions.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.backgroundColor).toBe("rgb(18, 52, 86)");
  expect(drawer.querySelector<HTMLTextAreaElement>("textarea")!.rows).toBe(1);
  await click("Entry options");
  expect(drawer.querySelector('[aria-label="Extra entry actions"]')).not.toBeNull();
});
