// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import * as React from "react";
import { createRoot } from "react-dom/client";
import ts from "typescript";
import { expect, it, vi } from "vitest";

// Mount the production memoized cells, isolating unrelated editors and table fetching.
const source = readFileSync("src/components/time-tracker-table.tsx", "utf8");
const cells = source.slice(source.indexOf("const MemoizedProjectCell ="), source.indexOf("type DateSearchParams ="));
const compiled = ts.transpileModule(cells, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;
const names = ["Project", "Tag", "Description", "Checkbox", "Date", "Time", "Duration", "Actions"];
const context = {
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
