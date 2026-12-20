// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranscriptHistory } from "./src/components/transcript-history";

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
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key), clear: () => values.clear(),
  });
  localStorage.clear(); vi.clearAllMocks();
  node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => { await act(async () => root.unmount()); node.remove(); vi.unstubAllGlobals(); });
describe("restored history dashboard", () => {
  it("loads every range page before displaying earlier context in descending order", async () => {
    const from = "2026-01-05T12:00:00.000Z";
    const to = "2026-01-05T13:00:00.000Z";
    const recording = (minute: number) => ({
      ...log(), id: String(minute),
      startTime: new Date(Date.parse(from) + minute * 60000).toISOString(),
      endTime: new Date(Date.parse(from) + (minute + 1) * 60000).toISOString(),
      contents: [{ ...log().contents[0], content: "Segment " + minute }],
    });
    const requests: URLSearchParams[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const params = new URL(url, "https://example.org").searchParams;
      requests.push(params);
      const context = !params.has("start");
      const more = params.has("cursor");
      const minutes = context ? [-1] : more ? [1, 0, -1] : [3, 2];
      return response({
        data: { lifelogs: minutes.map(recording) },
        meta: { lifelogs: { nextCursor: context || more ? null : "older" } },
      });
    }));
    await act(async () => root.render(
      <TranscriptHistory initialQuery="Selected range" initialFrom={from} initialTo={to} />
    ));
    expect(node.textContent?.match(/Segment -?\d+/g)).toEqual([
      "Segment 3", "Segment 2", "Segment 1", "Segment 0", "Segment -1",
    ]);
    expect(requests).toHaveLength(3);
    expect(Object.fromEntries(requests[2])).toMatchObject({ start: from, end: to, cursor: "older" });
    expect(node.textContent).not.toContain("Load More Transcriptions");
  });
  it("renders inline transcripts and original controls using only the signed-in archive", async () => {
    const fetcher = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<ReturnType<typeof response>>>().mockResolvedValue(response(page())); vi.stubGlobal("fetch", fetcher);
    await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
    expect(node.textContent).toContain("Example sentence shown inline.");
    expect(node.textContent).toContain("Go to time");
    expect(node.querySelector('input[placeholder="today from 3 to 5pm"]')).not.toBeNull();
    expect(node.textContent).toContain("Test extraction");
    expect(fetcher.mock.calls[0][0]).toContain("/api/archive/history?");
    expect(fetcher.mock.calls[0][1]?.headers).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });
  it("keeps keyboard timestamp navigation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response(page())));
    await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true })));
    expect(node.querySelector('input[aria-label="Time to jump to"]')).not.toBeNull();
  });
  it("does not replace a newer date query with an older response", async () => {
    let finish!: (value: unknown) => void;
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue(response(page("Newer date result")));
    vi.stubGlobal("fetch", fetcher);
    await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
    await act(async () => root.render(<TranscriptHistory initialQuery="January 6, 2026" />));
    await act(async () => finish(response(page("Stale date result"))));
    expect(node.textContent).toContain("Newer date result"); expect(node.textContent).not.toContain("Stale date result");
  });
});

it("shows continuous windows as flat newest-first transcript rows with review state",async()=>{
 const record={...log(),id:"window:example-window",title:"Transcript",contents:[
  {type:"blockquote",content:"Earlier invented sentence.",startOffsetMs:1000,endOffsetMs:2000},
  {type:"blockquote",content:"Later invented sentence.",startOffsetMs:80000,endOffsetMs:90000,provisional:true,needsReview:true,timingPrecision:"window"},
 ]};
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue(response({data:{lifelogs:[record]},meta:{lifelogs:{nextCursor:null}}})));
 await act(async()=>root.render(<TranscriptHistory initialQuery="January 5, 2026"/>));
 expect(node.querySelector("h3")).toBeNull();
 expect(node.textContent!.indexOf("Later invented")).toBeLessThan(node.textContent!.indexOf("Earlier invented"));
 expect(node.textContent).toContain("Provisional");expect(node.textContent).toContain("Needs review");
 expect(node.querySelector('[title="Recording window. Exact word times are unavailable."]')).not.toBeNull();
});

it("plays the selected line's source audio and stops at its end", async () => {
  const instances: FakeAudio[] = [];
  class FakeAudio {
    currentTime = 0;
    onloadedmetadata: (() => void) | null = null;
    ontimeupdate: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    play = vi.fn(async () => {});
    pause = vi.fn();
    load() { this.onloadedmetadata?.(); }
    constructor() { instances.push(this); }
  }
  vi.stubGlobal("Audio", FakeAudio);
  const create = vi.fn(() => "blob:example-audio"), revoke = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
  const recording = { ...log(), id: "window:" + "a".repeat(64) };
  const fetcher = vi.fn(async (url: string | URL | Request) => String(url).includes("/audio?")
    ? { ok: true, headers: new Headers({ "X-Audio-Next-Offset-Ms": "5000" }), blob: async () => new Blob(["example-audio"]) }
    : response({ data: { lifelogs: [recording] }, meta: { lifelogs: { nextCursor: null } } }));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
  const button = node.querySelector<HTMLButtonElement>('button[aria-label="Play audio for this line"]');
  expect(button).not.toBeNull();
  await act(async () => button!.closest("[data-content-time]")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(instances).toHaveLength(0);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/audio?"))).toHaveLength(1);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })));
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/audio?"))).toHaveLength(1);
  expect(fetcher.mock.calls.some(([url]) => String(url).includes(encodeURIComponent(recording.id) + "/audio?offsetMs=2000"))).toBe(true);
  expect(instances[0].currentTime).toBe(0);
  expect(instances[0].play).toHaveBeenCalledOnce();
  expect(node.querySelector('button[aria-label="Stop audio"]')).not.toBeNull();
  await act(async () => { instances[0].currentTime = 2.2; instances[0].ontimeupdate?.(); });
  expect(instances[0].pause).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith("blob:example-audio");
});

it("loads the next upload only when a line reaches the current file's end", async () => {
  const instances: FakeAudio[] = [];
  class FakeAudio {
    currentTime = 0;
    onloadedmetadata: (() => void) | null = null;
    ontimeupdate: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    play = vi.fn(async () => {});
    pause = vi.fn();
    load() { this.onloadedmetadata?.(); }
    constructor() { instances.push(this); }
  }
  vi.stubGlobal("Audio", FakeAudio);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:example-audio") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  const audioRequests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes("/audio?")) {
      audioRequests.push(String(url));
      return { ok: true, headers: new Headers({ "X-Audio-Next-Offset-Ms": audioRequests.length === 1 ? "3000" : "5000" }), blob: async () => new Blob(["example-audio"]) };
    }
    return response({ data: { lifelogs: [{ ...log(), id: "window:" + "c".repeat(64) }] }, meta: { lifelogs: { nextCursor: null } } });
  }));
  await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Play audio for this line"]')!.click());
  expect(audioRequests).toHaveLength(1);
  expect(audioRequests[0]).toContain("offsetMs=2000");
  await act(async () => instances[0].onended?.());
  expect(audioRequests).toHaveLength(2);
  expect(audioRequests[1]).toContain("offsetMs=3000");
  expect(instances[1].play).toHaveBeenCalledOnce();
  await act(async () => { instances[1].currentTime = 1.1; instances[1].ontimeupdate?.(); });
  expect(instances[1].pause).toHaveBeenCalledOnce();
  await act(async () => instances[1].onended?.());
  expect(audioRequests).toHaveLength(2);
});

it("cancels speculative audio when the pointer leaves without playing", async () => {
  let signal: AbortSignal | undefined;
  const Audio = vi.fn();
  vi.stubGlobal("Audio", Audio);
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    if (String(url).includes("/audio?")) {
      signal = options?.signal as AbortSignal;
      return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new Error("Canceled"))));
    }
    return response({ data: { lifelogs: [{ ...log(), id: "window:" + "d".repeat(64) }] }, meta: { lifelogs: { nextCursor: null } } });
  }));
  await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
  const row = node.querySelector('[data-content-time]')!;
  await act(async () => row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(signal?.aborted).toBe(false);
  expect(Audio).not.toHaveBeenCalled();
  await act(async () => row.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
  expect(signal?.aborted).toBe(true);
  expect(toastError).not.toHaveBeenCalled();
});

it("moves the line selector across recordings without stealing editing keys", async () => {
  const a = { ...log(), contents: [
    { type: "blockquote", content: "Earlier line", ordinal: 0, startOffsetMs: 1000, endOffsetMs: 2000 },
    { type: "blockquote", content: "Later line", ordinal: 1, startOffsetMs: 3000, endOffsetMs: 4000 },
  ] };
  const b = { ...log(), id: "recording-b" };
  const fetcher = vi.fn(async () => response({ data: { lifelogs: [a, b] }, meta: { lifelogs: { nextCursor: null } } }));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<TranscriptHistory initialQuery="January 5, 2026" />));
  const rows = Array.from(node.querySelectorAll<HTMLElement>("[data-transcript-line]"));
  expect(rows).toHaveLength(3);
  expect(rows[0].getAttribute("aria-current")).toBe("true");
  const key = async (value: string) => act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true })));
  await key("ArrowDown");
  expect(document.activeElement).toBe(rows[1]);
  expect(rows[1].getAttribute("aria-current")).toBe("true");
  expect(rows[1].scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  await key("ArrowDown"); expect(document.activeElement).toBe(rows[2]);
  await key("ArrowUp"); expect(document.activeElement).toBe(rows[1]);
  await key("End"); expect(document.activeElement).toBe(rows[2]);
  await key("Home"); expect(document.activeElement).toBe(rows[0]);
  const input = node.querySelector("input")!;
  await act(async () => input.focus());
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  expect(document.activeElement).toBe(input);
  expect(rows[0].getAttribute("aria-current")).toBe("true");
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })));
  expect(fetcher).toHaveBeenCalledOnce();
});
