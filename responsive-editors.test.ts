import { readFileSync } from "node:fs";
// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ExpandableDescription } from "./src/components/expandable-description";
import { DurationEditor } from "./src/components/duration-editor";
import { RecentTimersPopover } from "./src/components/recent-timers-popover";
import { createRowEditorState, updateRowEditorState } from "./src/lib/row-editor-state";
import * as descriptionDrafts from "./src/contexts/description-drafts-context";
import type { Editor } from "@tiptap/react";

vi.mock("./src/lib/toast-diagnostics", () => ({ recordToastDiagnostic: vi.fn() }));

// jsdom has no range layout; TipTap's focus command asks for these browser APIs.
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterAll(() => {
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

it("suggestions: removes a hovered context without selecting it and closes an empty popover", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const { rememberDescriptionItems } = await import("./src/lib/description-item-cache");
  const { descriptionCompletion } = await import("./src/lib/description-sections");
  rememberDescriptionItems(["Building - Task - sample"]);
  const text = "Building - Task - sam";
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSelect = vi.fn();
  const onOpenChange = vi.fn();
  const onTimersChange = vi.fn();
  const props = {
    open: true, completionContext: descriptionCompletion(text, text.length), searchQuery: "sam",
    onOpenChange, onSelect, onTimersChange, projects: [], availableTags: [],
    highlightedIndex: 0, onHighlightedIndexChange: vi.fn(), children: React.createElement("input"),
  };
  try {
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, props)));
    const remove = document.querySelector<HTMLButtonElement>('[aria-label="Remove suggestion: sample"]')!;
    expect(remove).not.toBeNull();
    expect(remove.closest('[role="dialog"]')?.className).toContain("w-[var(--radix-popover-trigger-width)]");
    await React.act(async () => { remove.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onTimersChange).toHaveBeenLastCalledWith([]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(document.querySelector('[aria-label="Remove suggestion: sample"]')).toBeNull();
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.unstubAllGlobals();
  }
});

it.each(["editor", "popover"])("description: Escape dismisses %s suggestions before unfocusing the editor", async (path) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const { rememberDescriptionItems } = await import("./src/lib/description-item-cache");
  rememberDescriptionItems(["Building - Review navigation"]);
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSave = vi.fn();
  try {
    await React.act(async () => root.render(React.createElement(ExpandableDescription, {
      description: "Building - Rev", "data-testid": "escape-editor", onSave,
    })));
    await React.act(async () => host.querySelector('[data-testid="escape-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await React.act(async () => { vi.advanceTimersByTime(200); });
    const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
    await React.act(async () => { editor.commands.insertContent("i"); });
    expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull();
    const editedText = editor.getText();
    await React.act(async () => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      if (path === "editor") editor.view.dispatchEvent(event);
      else editor.view.dom.dispatchEvent(event);
    });
    await React.act(async () => { vi.advanceTimersByTime(200); });
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    expect(host.querySelector(".tiptap")).toBe(editor.view.dom);
    expect(document.activeElement).toBe(editor.view.dom);
    expect(editor.getText()).toBe(editedText);
    expect(onSave).not.toHaveBeenCalled();
    await React.act(async () => {
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(host.querySelector(".tiptap")).toBeNull();
    expect(host.textContent).toContain("Building - Rev");
  } finally {
    await React.act(async () => root.unmount());
    await React.act(async () => { vi.runOnlyPendingTimers(); });
    host.remove();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("description: resumes the caret during its pending toast, then opens at the end after submission", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.useFakeTimers();
  let description = "An example description";
  let pending = false;
  const spy = vi.spyOn(descriptionDrafts, "useDescriptionDrafts").mockReturnValue({
    getDescription: () => description,
    hasPendingDescriptionToast: () => pending,
  } as unknown as NonNullable<ReturnType<typeof descriptionDrafts.useDescriptionDrafts>>);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = async () => {
    await React.act(async () => host.querySelector('[data-testid="description"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(document.activeElement).toBe(host.querySelector(".tiptap"));
    return (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
  };
  const close = async () => {
    await React.act(async () => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  };
  const render = () => root.render(React.createElement(ExpandableDescription, {
      entryId: 1,
      description,
      "data-testid": "description",
      onSave: (text, notify) => { description = text; if (notify) pending = true; },
    }));
  try {
    await React.act(async () => render());
    const editor = await open();
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    await React.act(async () => { editor.chain().setTextSelection(5).insertContent("X").run(); });
    await close();
    expect(pending).toBe(true);
    expect((await open()).state.selection.from).toBe(6);
    await close();
    pending = false;
    expect((await open()).state.selection.from).toBe(editor.state.doc.content.size - 1);
    await close();
    pending = true;
    description = "Externally replaced text";
    await React.act(async () => render());
    expect((await open()).state.selection.from).toBe(editor.state.doc.content.size - 1);
  } finally {
    await React.act(async () => root.unmount());
    await React.act(async () => { vi.runOnlyPendingTimers(); });
    spy.mockRestore();
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

for (const kind of ["description", "duration"] as const) {
  it(`${kind}: a mounted hidden sibling cannot restart the active editor's pending toast`, async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const editors = createRowEditorState();
    const resumed = vi.fn();
    const paused = vi.fn();
    const owners = new Set<string>();
    const render = (mobile = true) => root.render(
      React.createElement(React.Fragment, null, ...["desktop", ...(mobile ? ["mobile"] : [])].map(layout => {
        const onEditingChange = (open: boolean, instance: string) => {
          owners.add(instance);
          const transition = updateRowEditorState(editors, 1, kind, open, instance);
          if (!transition) return;
          if (open) paused();
          else if (!transition.entryHasOpenEditor) resumed();
        };
        const child = kind === "description"
          ? React.createElement(ExpandableDescription, { entryId: 1, description: "Example description", onEditingChange, "data-testid": layout })
          : React.createElement(DurationEditor, { duration: 60, startTime: "2026-01-01T12:00:00Z", endTime: "2026-01-01T12:01:00Z", onEditingChange, "data-testid": layout });
        return React.createElement("div", { key: layout, style: { display: layout === "mobile" ? "none" : "block" } }, child);
      })),
    );
    try {
      await React.act(async () => render());
      expect(owners.size).toBe(2);
      await React.act(async () => host.querySelector('[data-testid="desktop"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await React.act(async () => { vi.advanceTimersByTime(200); });
      expect(editors[kind].has(1)).toBe(true);
      expect(paused).toHaveBeenCalledTimes(1);
      // New inline callbacks make BOTH responsive instances report again.
      for (let renderNumber = 0; renderNumber < 10; renderNumber++) await React.act(async () => render());
      expect(resumed).not.toHaveBeenCalled();
      expect(editors[kind].has(1)).toBe(true);
      await React.act(async () => render(false));
      expect(resumed).not.toHaveBeenCalled();
      expect(editors[kind].has(1)).toBe(true);
    } finally {
      await React.act(async () => root.unmount());
      await React.act(async () => { vi.runOnlyPendingTimers(); });
      host.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    expect(resumed).toHaveBeenCalledTimes(1);
    expect(editors[kind].size).toBe(0);
  });
}

it("description: completes only the item at the caret and keeps editing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => key === "deeplog_description_items" ? JSON.stringify(["Review navigation", "Publish report"]) : null,
    setItem: vi.fn(),
  });
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSave = vi.fn();
  const onRecentTimerSelect = vi.fn();
  try {
    await React.act(async () => root.render(React.createElement(ExpandableDescription, {
      description: "**Building** - Planning, Rev nav, Publish report",
      "data-testid": "completion-editor", onSave, onRecentTimerSelect,
    })));
    await React.act(async () => host.querySelector('[data-testid="completion-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await React.act(async () => { vi.advanceTimersByTime(200); });
    const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
    await React.act(async () => { editor.commands.setTextSelection(editor.getText().indexOf("nav") + 3); });
    expect(document.body.textContent).toContain("Description items");
    expect(document.body.textContent).toContain("Review navigation");
    await React.act(async () => { editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(editor.getText()).toBe("Building - Planning, Review navigation, Publish report");
    expect(editor.getHTML()).toContain("<strong>Building</strong>");
    expect(host.querySelector(".tiptap")).not.toBeNull();
    expect(onRecentTimerSelect).not.toHaveBeenCalled();
    const savedItems = JSON.parse(vi.mocked(localStorage.setItem).mock.calls.find(([key]) => key === "deeplog_description_items")![1]);
    expect(savedItems).toContainEqual(expect.objectContaining({ description: "Review navigation", usageCount: 1 }));
    // A failed query should not prevent suggestions from reopening as typing continues.
    await React.act(async () => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); editor.commands.insertContent(", zzzzz"); });
    await React.act(async () => { editor.commands.deleteRange({ from: editor.state.selection.from - 5, to: editor.state.selection.from }); editor.commands.insertContent("Rev"); });
    const option = [...document.querySelectorAll(".font-medium.whitespace-nowrap")].find((element) => element.textContent === "Review navigation");
    expect(option).toBeDefined();
    await React.act(async () => { option!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(editor.getText()).toBe("Building - Planning, Review navigation, Publish report, Review navigation");
    expect(vi.mocked(localStorage.setItem).mock.calls.filter(([key]) => key === "deeplog_description_items")).toHaveLength(2);
    await React.act(async () => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(onSave).toHaveBeenCalledWith("**Building** - Planning, Review navigation, Publish report, Review navigation", true, "**Building** - Planning, Rev nav, Publish report");
  } finally {
    await React.act(async () => root.unmount());
    await React.act(async () => { vi.runOnlyPendingTimers(); });
    host.remove();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("description: keeps recent timers before the first hyphen and completes items and context", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
  });
  const { updateRecentTimersCache } = await import("./src/lib/recent-timers-cache");
  updateRecentTimersCache([{ id: 1, description: "Building - Review navigation - alpha-project", project_id: 7, tag_ids: [8] }]);
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onRecentTimerSelect = vi.fn();
  const onSave = vi.fn();
  try {
    await React.act(async () => root.render(React.createElement(ExpandableDescription, {
      description: "Build - Rev - alpha", "data-testid": "mode-editor", onRecentTimerSelect, onSave,
    })));
    await React.act(async () => host.querySelector('[data-testid="mode-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await React.act(async () => { vi.advanceTimersByTime(200); });
    const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
    expect(document.body.textContent).toContain("Contexts");
    await React.act(async () => { editor.commands.setTextSelection(6); });
    expect(document.body.textContent).toContain("Recent Timers");
    expect(document.body.textContent).toContain("Building - Review navigation - alpha-project");
    await React.act(async () => { editor.commands.setContent("<p>Building - Rev - alpha</p>", { emitUpdate: true }); });
    await React.act(async () => { editor.commands.setTextSelection(editor.getText().indexOf("Rev") + 4); });
    expect(document.body.textContent).toContain("Description items");
    await React.act(async () => { editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(editor.getText()).toBe("Building - Review navigation - alpha");
    await React.act(async () => { editor.commands.focus("end"); });
    const option = [...document.querySelectorAll(".font-medium.whitespace-nowrap")].find((element) => element.textContent === "alpha-project");
    expect(option).toBeDefined();
    await React.act(async () => { option!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(editor.getText()).toBe("Building - Review navigation - alpha-project");
    expect(onRecentTimerSelect).not.toHaveBeenCalled();
    expect(host.querySelector(".tiptap")).not.toBeNull();
    for (const key of ["items", "contexts"]) {
      expect(JSON.parse(storage.get(`deeplog_description_${key}`)!)).toContainEqual(expect.objectContaining({ usageCount: 1 }));
    }
    await React.act(async () => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(onSave).toHaveBeenCalledWith("Building - Review navigation - alpha-project", true, "Build - Rev - alpha");
  } finally {
    await React.act(async () => root.unmount());
    await React.act(async () => { vi.runOnlyPendingTimers(); });
    host.remove();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

for (const input of ["keyboard", "mouse"] as const) {
  it(`description: ${input} selects a whole historical timer in the first section`, async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
    });
    const { updateRecentTimersCache } = await import("./src/lib/recent-timers-cache");
    const description = "Building - Review navigation - alpha-project";
    updateRecentTimersCache([{ id: 1, description, project_id: 7, tag_ids: [8] }]);
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onRecentTimerSelect = vi.fn();
    try {
      await React.act(async () => root.render(React.createElement(ExpandableDescription, {
        description: "Build", "data-testid": "history-editor", onRecentTimerSelect,
        projects: [{ id: 7, name: "Example project", color: "#123456" }],
        availableTags: [{ id: 8, name: "Example tag" }],
      })));
      await React.act(async () => host.querySelector('[data-testid="history-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await React.act(async () => { vi.advanceTimersByTime(200); });
      expect(document.body.textContent).toContain("Recent Timers");
      expect(document.body.textContent).toContain(description);
      expect(document.body.textContent).toContain("Example project");
      expect(document.body.textContent).toContain("Example tag");
      expect(document.querySelector('[aria-label="Reset recent timer ranking"]')).not.toBeNull();
      if (input === "keyboard") {
        const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
        await React.act(async () => { editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      } else {
        const option = [...document.querySelectorAll(".font-medium.whitespace-nowrap")].find((element) => element.textContent === description)!;
        await React.act(async () => { option.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
      }
      expect(onRecentTimerSelect).toHaveBeenCalledWith(expect.objectContaining({ description, projectId: 7, tagIds: [8] }));
      expect(host.querySelector(".tiptap")).toBeNull();
      expect(JSON.parse(storage.get("deeplog_description_activities")!)).toContainEqual(expect.objectContaining({ description: "Building", usageCount: 1 }));
    } finally {
      await React.act(async () => root.unmount());
      await React.act(async () => { vi.runOnlyPendingTimers(); });
      host.remove();
      HTMLElement.prototype.scrollIntoView = scroll;
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
}

for (const input of ["keyboard", "mouse"] as const) {
  it(`description: ${input} confirms a context together with its displayed project`, async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
    });
    const { updateRecentTimersCache } = await import("./src/lib/recent-timers-cache");
    const description = "Building - Review navigation - alpha-project";
    updateRecentTimersCache([{ id: 1, description, project_id: 7, tag_ids: [8] }]);
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onRecentTimerSelect = vi.fn();
    try {
      await React.act(async () => root.render(React.createElement(ExpandableDescription, {
        description: "Building - Review navigation - alpha", "data-testid": "history-editor", onRecentTimerSelect,
        projects: [{ id: 7, name: "Example project", color: "#123456" }],
        availableTags: [{ id: 8, name: "Example tag" }],
      })));
      await React.act(async () => host.querySelector('[data-testid="history-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await React.act(async () => { vi.advanceTimersByTime(200); });
      expect(document.body.textContent).toContain("Contexts");
      expect(document.body.textContent).toContain("alpha-project");
      expect(document.body.textContent).toContain("Example project");
      expect(document.body.textContent).not.toContain("Example tag");
      expect(document.querySelector('[aria-label="Remove suggestion: alpha-project"]')).not.toBeNull();
      if (input === "keyboard") {
        const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
        await React.act(async () => { editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      } else {
        const option = [...document.querySelectorAll(".font-medium.whitespace-nowrap")].find((element) => element.textContent === "alpha-project")!;
        await React.act(async () => { option.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
      }
      expect(onRecentTimerSelect).toHaveBeenCalledWith(expect.objectContaining({ description, projectId: 7, tagIds: [], section: "context" }));
      expect(host.querySelector(".tiptap")).toBeNull();
      expect(JSON.parse(storage.get("deeplog_description_contexts")!)).toContainEqual(expect.objectContaining({ description: "alpha-project", usageCount: 1 }));
    } finally {
      await React.act(async () => root.unmount());
      await React.act(async () => { vi.runOnlyPendingTimers(); });
      host.remove();
      HTMLElement.prototype.scrollIntoView = scroll;
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
}


it.each(["recent", "activity", "item", "context"] as const)("suggestions: pages %s results beyond twenty and resets on search", async (section) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const { updateRecentTimersCache } = await import("./src/lib/recent-timers-cache");
  const { descriptionCompletion } = await import("./src/lib/description-sections");
  updateRecentTimersCache(Array.from({ length: 25 }, (_, index) => ({
    id: 100 + index, description: `Task ${index} - Detail ${index} - Context ${index}`, project_id: null, tag_ids: [],
  })));
  const text = section === "item" ? "Work - " : section === "context" ? "Work - Detail - " : "";
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const props = {
    open: true, completionContext: section === "recent" ? undefined : descriptionCompletion(text, text.length),
    searchQuery: "", onOpenChange: vi.fn(), onSelect: vi.fn(), projects: [], availableTags: [],
    highlightedIndex: 0, onHighlightedIndexChange: vi.fn(), children: React.createElement("input"),
  };
  const count = () => document.querySelectorAll("[data-suggestion-index]").length;
  const scrollMore = async () => React.act(async () => {
    document.querySelector('[data-slot="popover-content"]')!.dispatchEvent(new Event("scroll"));
  });
  try {
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, props)));
    expect(count()).toBe(10);
    const list = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 600 },
      clientHeight: { configurable: true, value: 300 },
    });
    await scrollMore(); expect(count()).toBe(10);
    list.scrollTop = 300;
    await scrollMore(); expect(count()).toBe(20);
    await scrollMore(); expect(count()).toBe(25);
    await scrollMore(); expect(count()).toBe(25);
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, { ...props, open: false })));
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, props)));
    expect(count()).toBe(10);
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, { ...props, highlightedIndex: 10 })));
    expect(count()).toBe(20);
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, { ...props, highlightedIndex: 9 })));
    expect(count()).toBe(20);
    const next = text + (section === "item" ? "Detail" : section === "context" ? "Context" : "Task");
    await React.act(async () => root.render(React.createElement(RecentTimersPopover, {
      ...props, searchQuery: section === "recent" ? next : "", completionContext: section === "recent" ? undefined : descriptionCompletion(next, next.length),
    })));
    expect(count()).toBe(10);
  } finally {
    await React.act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});

it("keeps the shared entry shortcut handler available on mobile", () => {
  const source = readFileSync("src/components/time-tracker-table.tsx", "utf8");
  const handler = source.slice(source.indexOf('    const handleKeyDown = (e: KeyboardEvent) => {'));
  const beforeActions = handler.slice(0, handler.indexOf('// Log ALL'));
  expect(beforeActions).not.toContain('e.isComposing || window.matchMedia');
  expect(beforeActions).toContain('e.defaultPrevented || e.isComposing');
  expect(source).toContain('onFocusCapture={() => onSelectCell(rowIndex,');
  expect(source).toContain('case "x":');
  expect(source).toContain('handleCombineReverse(entry)');
  expect(source).toContain('handleSplit(entry)');
});

it("description: repeated Enter adds paragraphs when long prose disables suggestions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await React.act(async () => root.render(React.createElement(ExpandableDescription, {
      description: "Review - " + "sample ".repeat(51).trim(),
      "data-testid": "prose-editor",
    })));
    await React.act(async () => {
      host.querySelector('[data-testid="prose-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
    await React.act(async () => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      editor.commands.insertContent(".");
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const initial = editor.state.doc.childCount;
    for (const added of [1, 2, 3]) {
      await React.act(async () => {
        editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      });
      expect(editor.state.doc.childCount).toBe(initial + added);
    }
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("description: splitting prose twice keeps both paragraphs despite cached suggestions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const { rememberDescriptionItems } = await import("./src/lib/description-item-cache");
  rememberDescriptionItems(["Review - Example suggestion"]);
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const before = "Review - First sentence.";
  const after = "Second sentence.";
  try {
    await React.act(async () => root.render(React.createElement(ExpandableDescription, {
      description: before + after, "data-testid": "split-editor",
    })));
    await React.act(async () => {
      host.querySelector('[data-testid="split-editor"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await React.act(async () => { vi.advanceTimersByTime(200); });
    const editor = (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
    await React.act(async () => { editor.commands.setTextSelection(before.length + 1); });
    for (const lines of [[before, after], [before, "", after]]) {
      await React.act(async () => {
        editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      });
      expect(editor.state.doc.content.content.map(node => node.textContent)).toEqual(lines);
      expect(document.body.textContent).not.toContain("Example suggestion");
    }
    await React.act(async () => { editor.commands.insertContent("Exa"); });
    expect(document.body.textContent).toContain("Example suggestion");
  } finally {
    await React.act(async () => root.unmount());
    await React.act(async () => { vi.runOnlyPendingTimers(); });
    host.remove();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("row editors commit and hand off focus without waiting for animation timers", async () => {
  const { ProjectSelector } = await import("./src/components/project-selector");
  const { TagSelector } = await import("./src/components/tag-selector");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const project = vi.fn();
  const tags = vi.fn();
  const prev = vi.fn();
  const next = vi.fn();
  const open = async (id: string, placeholder: string) => {
    await React.act(async () => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click());
    expect(document.activeElement?.getAttribute("placeholder")).toBe(placeholder);
    expect(document.activeElement?.closest("[data-row-editor-content]")?.className).not.toContain("animate-out");
  };
  const press = async (key: string, shiftKey = false) => {
    await React.act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
    });
  };
  try {
    await React.act(async () => root.render(React.createElement(React.Fragment, null,
      React.createElement(ProjectSelector, {
        "data-testid": "project", currentProject: "", onProjectChange: project,
        projects: [{ id: 1, name: "Alpha", color: "#123456" }, { id: 2, name: "Beta", color: "#234567" }],
      }),
      React.createElement(TagSelector, {
        "data-testid": "tags", currentTags: [], availableTags: [{ id: 3, name: "Review" }],
        onTagsChange: tags, onNavigatePrev: prev, onNavigateNext: next,
      }),
    )));
    await open("project", "Search projects...");
    await press("ArrowDown");
    await press("Enter");
    expect(project).toHaveBeenCalledWith("Beta");
    expect(document.querySelector("[data-row-editor-content]")).toBeNull();
    await open("tags", "Search tags...");
    await React.act(async () => { vi.advanceTimersByTime(200); });
    expect(document.activeElement?.getAttribute("placeholder")).toBe("Search tags...");
    await press("Enter", true);
    expect(tags).toHaveBeenCalledWith(["Review"]);
    await press("Tab", true);
    expect(prev).toHaveBeenCalledTimes(1);
    await open("tags", "Search tags...");
    await press("Tab");
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("duration Tab exits at either boundary and saves once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const prev = vi.fn();
  const next = vi.fn();
  const save = vi.fn();
  const tab = async (shiftKey = false) => {
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    await React.act(async () => { document.activeElement!.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
  };
  try {
    await React.act(async () => root.render(React.createElement(DurationEditor, {
      duration: 60, startTime: "2026-01-01T12:00:00Z", endTime: "2026-01-01T12:01:00Z",
      onNavigatePrev: prev, onNavigateNext: next, onSave: save, "data-testid": "duration",
    })));
    const open = () => React.act(async () => host.querySelector<HTMLElement>('[data-testid="duration"]')!.click());
    await open();
    await tab(true);
    expect(prev).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    await open();
    await tab();
    await tab();
    expect(document.activeElement).toBe(host.querySelectorAll("input")[2]);
    await React.act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    await tab();
    expect(next).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(61);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps the focused description editable across timer confirmation", async () => {
  const { SyncQueueManager } = await import("./src/lib/sync-queue");
  const queue = new SyncQueueManager();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (id: number) => root.render(React.createElement(ExpandableDescription, {
    key: queue.entryKey({ id }), entryId: id, description: "", "data-testid": "draft",
  }));
  try {
    await React.act(async () => render(-1));
    await React.act(async () => { host.querySelector<HTMLElement>('[data-testid="draft"]')!.click(); });
    const field = host.querySelector(".tiptap") as HTMLElement & { editor: Editor };
    await React.act(async () => { field.editor.commands.insertContent("A"); });
    expect(document.activeElement).toBe(field);
    queue.registerIdMapping(-1, 42);
    await React.act(async () => render(42));
    expect(document.activeElement).toBe(field);
    await React.act(async () => { field.editor.commands.insertContent("B"); });
    expect(field.textContent).toBe("AB");
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
