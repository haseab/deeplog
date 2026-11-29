// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type MobileTimerInput, MobileTimeTracker } from "./src/components/mobile-time-tracker";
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
  onStart: vi.fn<(input: MobileTimerInput, onSaved?: () => void) => boolean>(() => true),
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
it("restores an account-scoped draft and submits its project and tags", async () => {
  localStorage.setItem(
    "deeplog.mobile-draft.v1:example-account",
    JSON.stringify({ description: "Unfinished example", projectId: 31, tagIds: [51] }),
  );
  const p = props();
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("Start timer"));
  expect(document.activeElement).toBe(document.querySelector("[role=dialog] h2"));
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
    expect.any(Function),
  );
  expect(
    JSON.parse(localStorage.getItem("deeplog.mobile-draft.v1:example-account")!).description,
  ).toBe("Unfinished example");
  await React.act(async () => p.onStart.mock.calls[0][1]!());
  expect(localStorage.getItem("deeplog.mobile-draft.v1:example-account")).not.toContain(
    "Unfinished example",
  );
});
it("adds past time without invoking Stop", async () => {
  const p = { ...props(), current: { ...entry, stop: "", duration: -1 } };
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(button("New"));
  await click(button("Past time"));
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="Minutes to add"]')!, "45");
  await React.act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(p.onStart).toHaveBeenCalledWith(
    expect.objectContaining({ minutes: 45 }),
    expect.any(Function),
  );
  expect(p.onStop).not.toHaveBeenCalled();
});
it("guards rapid stop taps while an acknowledgement is pending", async () => {
  let finish!: (value: boolean) => void;
  const p = {
    ...props(),
    current: { ...entry, stop: "", duration: -1 },
    onStop: vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    ),
  };
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await React.act(async () => {
    button("Stop timer").click();
    button("Stop timer").click();
  });
  expect(p.onStop).toHaveBeenCalledTimes(1);
  await React.act(async () => finish(true));
});
it("continuing recent work preserves a separate unfinished composer draft", async () => {
  const p = props();
  localStorage.setItem(
    "deeplog.mobile-draft.v1:example-account",
    JSON.stringify({ description: "Save for later", projectId: null, tagIds: [] }),
  );
  await React.act(async () => root.render(<MobileTimeTracker {...p} />));
  await click(document.querySelector("button .sr-only")!.closest("button")!);
  expect(p.onStart).toHaveBeenCalledWith({
    description: entry.description,
    projectId: 31,
    tagIds: [51],
    minutes: null,
  });
  expect(
    JSON.parse(localStorage.getItem("deeplog.mobile-draft.v1:example-account")!).description,
  ).toBe("Save for later");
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
