// @vitest-environment jsdom
import { TimeDraftProvider } from "./src/components/time-draft";
import { readFileSync } from "node:fs";
import * as React from "react";
import { createRoot } from "react-dom/client";
import ts from "typescript";
import { useSharedEntry } from "./src/components/together";
import { setPair } from "./src/lib/together";
import { expect, it, vi } from "vitest";

// Mount the production memoized cells, isolating unrelated editors and table fetching.
const source = readFileSync("src/components/time-tracker-table.tsx", "utf8");
const cells = source.slice(source.indexOf("const MemoizedProjectCell ="), source.indexOf("type DateSearchParams ="));
const compiled = ts.transpileModule(cells, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;
const names = ["Project", "Tag", "Description", "Checkbox", "Date", "Time", "Duration", "Actions"];
const context = {
  TimeDraftProvider,
  React,
  TableCell: ({ children, ...props }: React.ComponentProps<"td">) => <td {...props}>{children}</td>,
  cn: (...parts: unknown[]) => parts.filter(Boolean).join(" "),
  MemoizedProjectSelector: () => null,
  MemoizedTagSelector: () => null,
  MemoizedExpandableDescription: () => null,
  MemoizedTimeEditor: () => null,
  MemoizedDurationEditor: () => null,
  MemoizedActionsMenu: () => null,
  formatDateInTimeZone: () => "2026-01-01",
  isRunningTimeEntry: () => false,
};
const components = new Function(...Object.keys(context), `${compiled}\nreturn [${names.map(name => `Memoized${name}Cell`).join(",")}];`)(...Object.values(context)) as React.ComponentType<Record<string, unknown>>[];

it.each(names.map((name, index) => ({ name, index })))("$name cell selects its current row after entries move", async ({ index }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSelectCell = vi.fn();
  const props = {
    entry: { id: 2, tags: [], description: "Example entry", start: "2026-01-01T12:00:00Z", stop: "2026-01-01T12:01:00Z", duration: 60 },
    selectedCell: null, selectedRows: new Set(), projects: [], availableTags: [],
    onSelectCell, shouldShowCheckbox: true, onCheckboxToggle: vi.fn(), isFullscreen: false,
  };
  const render = (rowIndex: number, selectedCell: unknown = null) => root.render(
    <table><tbody><tr>{React.createElement(components[index], { ...props, rowIndex, selectedCell })}</tr></tbody></table>,
  );
  try {
    await React.act(async () => render(0));
    // A new entry is prepended while this entry's content remains unchanged.
    await React.act(async () => render(1));
    await React.act(async () => host.querySelector("td")!.click());
    expect(onSelectCell).toHaveBeenLastCalledWith(1, expect.any(Number));
    const cellIndex = onSelectCell.mock.lastCall![1];
    await React.act(async () => render(1, { rowIndex: 1, cellIndex }));
    expect(host.querySelector("td")!.className).toContain("ring-1");
    await React.act(async () => render(1, { rowIndex: 0, cellIndex }));
    expect(host.querySelector("td")!.className).not.toContain("ring-1");
    if (index === 3) {
      await React.act(async () => host.querySelector("input")!.click());
      expect(props.onCheckboxToggle).toHaveBeenLastCalledWith(1, false);
    }
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("skips moved rows but resolves their events against the committed entry order", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const renders = vi.fn();
  const mocks = {
    ...context,
    useSharedEntry, useTrackerRender: renders, useTrackerEditing: () => true,
    TableRow: (props: React.ComponentProps<"tr">) => <tr {...props} />,
    MobileEntryCard: ({ onSelect, onStart }: { onSelect: () => void; onStart: (minutes: number) => void }) =>
      <><button onClick={onSelect} /><button data-start="" onClick={() => onStart(5)} /></>,
    DescriptionDraftIcon: () => null,
    MemoizedExpandableDescription: ({ onNavigateNext }: { onNavigateNext: () => void }) =>
      <button data-tab="" onClick={onNavigateNext} />,
  };
  const rows = source.slice(source.indexOf("type RowLocation ="), source.indexOf("function TimelineViewport("));
  const body = ts.transpileModule(rows, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const { Row, useRowLocation, useRowStart } = new Function(...Object.keys(mocks),
    compiled + body + "\nreturn { Row: MemoizedTableRow, useRowLocation, useRowStart };")(...Object.values(mocks));
  const queue = { entryKey: ({ id }: { id: number }) => id === 42 ? -1 : id };
  const noop = () => undefined;
  const props = {
    selectedCell: null, selectedRows: new Set(), projects: [], availableTags: [],
    onSelectCell: vi.fn(), onCheckboxToggle: vi.fn(), onRowMouseEnter: vi.fn(),
    navigateFromDescription: vi.fn(), registerProjectSelector: noop,
    onDescriptionSave: noop, onTimeChangeWithForcePush: noop, onTimeChange: noop,
    onDurationChange: noop, onProjectChange: noop, onTagsChange: noop,
  };
  const start = vi.fn();
  function Table({ ids, hover, mobile = true }: { ids: number[]; hover?: number; mobile?: boolean }) {
    const entries = ids.map(id => ({ id, tags: [], duration: 60, description: "Example" }));
    const locateRow = useRowLocation(entries, queue);
    const onStartEntry = useRowStart((entry: { id: number }, minutes: number) =>
      start(ids.length, entry.id, minutes));
    const index = ids.findIndex(id => id === -1 || id === 42);
    return <table><tbody><Row {...props} mobileLayout={mobile} rowKey={-1} onStartEntry={onStartEntry} entry={entries[index]} rowIndex={index}
      hoveredRowIndex={hover} locateRow={locateRow} /></tbody></table>;
  }
  try {
    await React.act(async () => root.render(<Table ids={[-1, 3]} />));
    await React.act(async () => root.render(<Table ids={[1, 2, -1, 3]} />));
    expect(renders).toHaveBeenCalledTimes(1);
    const [mobile, desktop] = host.querySelectorAll("tr");
    desktop.cells[2].click();
    expect(props.onSelectCell).toHaveBeenLastCalledWith(2, 0);
    desktop.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(props.onRowMouseEnter).toHaveBeenLastCalledWith(2);
    mobile.querySelector<HTMLElement>("[data-start]")!.click();
    expect(start).toHaveBeenCalledWith(4, -1, 5);
    mobile.querySelector("button")!.click();
    expect(props.onCheckboxToggle).toHaveBeenLastCalledWith(2, false);
    desktop.querySelector<HTMLElement>("[data-tab]")!.click();
    expect(props.navigateFromDescription).toHaveBeenLastCalledWith(-1, 2);
    await React.act(async () => root.render(<Table ids={[1, 42, 3]} hover={1} />));
    expect(desktop.querySelector("input")?.getAttribute("aria-label")).toBe("Select row 2");
    await React.act(async () => root.render(<Table ids={[42, 3]} hover={0} />));
    const checkbox = desktop.querySelector("input")!;
    expect(checkbox.getAttribute("aria-label")).toBe("Select row 1");
    checkbox.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    expect(props.onCheckboxToggle).toHaveBeenLastCalledWith(0, true);
    desktop.querySelector<HTMLElement>("[data-tab]")!.click();
    expect(props.navigateFromDescription).toHaveBeenLastCalledWith(42, 0);
    await React.act(async () => root.render(<Table ids={[42, 3]} hover={0} mobile={false} />));
    expect(host.querySelectorAll("tr")).toHaveLength(1);
    expect(host.querySelector("tr")).toBe(desktop);
    await React.act(async () => root.render(<Table ids={[42, 3]} hover={0} />));
    expect(host.querySelectorAll("tr")).toHaveLength(2);
    expect(host.querySelectorAll("tr")[1]).toBe(desktop);

    // Both layouts follow the confirmed entry ID, even without a table refresh.
    const pair = { pair: "test", connected: true, entries: [42], expires: new Date(Date.now() + 60000).toISOString(), until: "" };
    const shared = () => host.querySelectorAll("tr[data-shared-entry]");
    expect(shared()).toHaveLength(0);
    React.act(() => setPair(pair));
    expect(shared()).toHaveLength(2);
    expect(desktop.getAttribute("aria-description")).toBe("Shared in DeepLog Together");
    React.act(() => setPair({ ...pair, entries: [3] }));
    expect(shared()).toHaveLength(0);
    React.act(() => setPair({ ...pair, connected: false }));
    expect(shared()).toHaveLength(0);
    React.act(() => setPair(pair));
    React.act(() => setPair(null));
    expect(shared()).toHaveLength(0);
  } finally {
    await React.act(async () => root.unmount());
    setPair(null);
    host.remove();
    vi.unstubAllGlobals();
  }
});
