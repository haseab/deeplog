// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileEntryCard } from "./src/components/mobile-entry-card";
import type { TimeEntry } from "./src/types";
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
  tags: [],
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
  const el = [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent === label,
  )!;
  expect(el).toBeTruthy();
  await React.act(async () => el.click());
};
const change = async (label: string, value: string) => {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  )!;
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
  expect(document.activeElement?.textContent).toBe("Edit description");
  await change("Activity description", "Changed");
  await click("Cancel");
  expect(p.onDescription).not.toHaveBeenCalled();
  expect(p.onEditing).toHaveBeenLastCalledWith("description", false, expect.any(String));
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
it("prevents description editing when encryption is locked", async () => {
  const p = props();
  p.descriptionLocked = true;
  await React.act(async () => root.render(<MobileEntryCard {...p} />));
  await click("Edit description");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(p.onDescription).not.toHaveBeenCalled();
  await click("Edit times");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});
