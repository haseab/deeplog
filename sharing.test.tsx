// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Viewer from "./src/app/share/page";
import { SharingSettings } from "./src/components/sharing-settings";

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const fetcher = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetcher);
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fetcher.mockReset();
});

it("requires an explicit activation, removes the invitation and clears expired data", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/share#invite");
  await act(async () => root.render(<Viewer />));
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json(null)).mockResolvedValueOnce(Response.json({
    expires: new Date(Date.now() + 5000), from: "2026-01-01", to: "2026-01-07", zone: "UTC",
    rows: [{ project: "Example project", seconds: 7200, start: "2026-01-04T01:00Z", stop: "2026-01-04T03:00Z", description: "Review", tags: ["Focus"] }],
  })).mockResolvedValueOnce(Response.json(null, { status: 401 }));
  await act(async () => container.querySelector("button")!.click());
  expect(fetcher.mock.calls[0][1].body).toBe(JSON.stringify({ invite: "invite" }));
  expect(location.hash).toBe("");
  expect(container.querySelector("table")?.textContent).toContain("Example project");
  expect(container.querySelector("table")?.textContent).toContain("Focus");
  expect(container.querySelector("table")?.textContent).toContain("Review");
  expect(container.querySelector("[data-deeplog-timeline] [data-deeplog-toolbar] #date")).toBeTruthy();
  expect(container.querySelector("[data-deeplog-toolbar]")?.textContent).toContain("Read only");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "f" })); });
  expect(container.querySelector(".fullscreen-mode [data-deeplog-toolbar]")?.textContent).toContain("Read only");
  expect(container.querySelector('[aria-label="Settings"], [data-testid="actions-menu"], [role="checkbox"], [aria-label^="Remove "]')).toBeNull();
  const row = container.querySelector("tr[data-entry-id]")!;
  expect(row.querySelectorAll("button:disabled")).toHaveLength(3);
  await act(async () => {
    row.querySelectorAll<HTMLElement>("button, [data-testid=duration-editor], .description-cell > div").forEach(el => el.click());
  });
  expect(document.querySelector('[role="dialog"], [contenteditable=true], td input')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Search time entries"]')!.click());
  expect(container.querySelector('[aria-label="Search descriptions"]')).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(5001); });
  expect(container.textContent).not.toContain("Example project");
});

it("submits the chosen expiry and removes the link on revocation", async () => {
  const expiry = new Date(Date.now() + 86400000);
  expiry.setSeconds(0, 0);
  const share = { id: "test", label: "Review", viewer_count: 1, expires_at: expiry.toISOString() };
  fetcher.mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ share, link: "/share#invite" }))
    .mockResolvedValueOnce(Response.json(null));
  await act(async () => root.render(<SharingSettings />));
  const [label, date] = container.querySelectorAll("input");
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(label, share.label);
    label.dispatchEvent(new Event("input", { bubbles: true }));
    set.call(date, new Date(+expiry - expiry.getTimezoneOffset() * 60000).toISOString().slice(0,16));
    date.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => container.querySelector("button")!.click());
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ label: "Review", access: "tracker", expires: share.expires_at });
  expect(container.querySelector("input[readonly]")).toBeTruthy();
  await act(async () => Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Revoke")!.click());
  expect(fetcher.mock.calls[2][1].method).toBe("DELETE");
  expect(container.querySelector("input[readonly]")).toBeNull();
});

it("shows a live timer and requests earlier weeks without owner routes", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/share");
  const data = {
    expires: new Date(Date.now() + 60000), from: "2026-03-01", to: "2026-03-07", zone: "UTC",
    rows: [{ description: "In progress", start: new Date(Date.now() - 5000), stop: null, tags: [] }],
  };
  fetcher.mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json(data));
  await act(async () => root.render(<Viewer />));
  expect(container.textContent).toContain(" - Now");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(container.querySelector("table")?.textContent).toContain("00:00:06");
  await act(async () => Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Load more entries")!.click());
  expect(fetcher.mock.calls[1][0]).toBe("/api/viewer?from=2026-02-22&to=2026-02-28");
});

it("uses mobile cards and the current timer dock without settings, swipe actions or editors", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  history.replaceState(null, "", "/share");
  fetcher.mockResolvedValueOnce(Response.json({
    expires: new Date(Date.now() + 60000), from: "2026-03-01", to: "2026-03-07", zone: "UTC",
    rows: [
      { description: "Running", start: new Date(), stop: null, tags: [] },
      { description: "Finished", start: "2026-03-01T01:00Z", stop: "2026-03-01T02:00Z", seconds: 3600, tags: [] },
    ],
  }));
  await act(async () => root.render(<Viewer />));
  expect(container.querySelector('[data-testid="mobile-entry-card"]')?.textContent).toContain("Finished");
  expect(document.querySelector('[data-testid="mobile-timer-dock"]')?.textContent).toContain("Running");
  expect(container.querySelector("[data-deeplog-toolbar]")?.textContent).toContain("Read only");
  expect(document.querySelector('[aria-label="Settings"], [aria-label="New timer"], [aria-label="Edit running timer"]')).toBeNull();
  const card = container.querySelector<HTMLButtonElement>("[data-mobile-entry-id]")!;
  expect(card.getAttribute("aria-expanded")).toBe("false");
  await act(async () => {
    card.click();
    card.dispatchEvent(new CustomEvent("deeplog-mobile-edit", { detail: "description", bubbles: true }));
  });
  expect(card.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
