// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LimitlessTranscriptionTable } from "./src/components/limitless-transcription-table";

const { push, toastError } = vi.hoisted(() => ({ push: vi.fn(), toastError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), usePathname: () => "/pendant" }));
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));
vi.mock("@/components/extraction-preview-dialog", () => ({
  ExtractionPreviewDialog: ({ source }: { source: string }) => <button data-source={source}>Test extraction</button>,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
const log = (title = "Example discussion") => ({
  id: "recording-a", title, startTime: "2026-01-05T12:00:00Z", endTime: "2026-01-05T12:05:00Z",
  updatedAt: "2026-01-05T12:06:00Z", contents: [{ type: "blockquote", content: "Example sentence shown inline.", startOffsetMs: 2000, endOffsetMs: 4000 }],
});
const page = (title?: string) => ({ data: { lifelogs: [log(title)] }, meta: { lifelogs: { nextCursor: null } } });
const response = (data: unknown) => ({ ok: true, json: async () => data });
let root: Root, node: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear(); vi.clearAllMocks();
  node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => { await act(async () => root.unmount()); node.remove(); vi.unstubAllGlobals(); });
describe("restored history dashboard", () => {
  it("renders inline transcripts and original controls without a Limitless key", async () => {
    const fetcher = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<ReturnType<typeof response>>>().mockResolvedValue(response(page())); vi.stubGlobal("fetch", fetcher);
    await act(async () => root.render(<LimitlessTranscriptionTable initialQuery="January 5, 2026" source="archive" />));
    expect(node.textContent).toContain("Example sentence shown inline.");
    expect(node.textContent).toContain("Go to time");
    expect(node.querySelector('input[placeholder="today from 3 to 5pm"]')).not.toBeNull();
    expect(node.querySelector('[data-source="archive"]')).not.toBeNull();
    expect(fetcher.mock.calls[0][0]).toContain("/api/archive/history?");
    expect(fetcher.mock.calls[0][1]?.headers).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });
  it("keeps keyboard timestamp navigation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response(page())));
    await act(async () => root.render(<LimitlessTranscriptionTable initialQuery="January 5, 2026" source="archive" />));
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true })));
    expect(node.querySelector('input[aria-label="Time to jump to"]')).not.toBeNull();
  });
  it("does not replace a newer date query with an older response", async () => {
    let finish!: (value: unknown) => void;
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue(response(page("Newer date result")));
    vi.stubGlobal("fetch", fetcher);
    await act(async () => root.render(<LimitlessTranscriptionTable initialQuery="January 5, 2026" source="archive" />));
    await act(async () => root.render(<LimitlessTranscriptionTable initialQuery="January 6, 2026" source="archive" />));
    await act(async () => finish(response(page("Stale date result"))));
    expect(node.textContent).toContain("Newer date result"); expect(node.textContent).not.toContain("Stale date result");
  });
});
