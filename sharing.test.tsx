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
  expect(container.querySelector("table button")).toBeNull();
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
  expect(container.textContent).toContain("Live");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(container.querySelector("table")?.textContent).toContain("6s");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Previous period"]')!.click());
  expect(fetcher.mock.calls[1][0]).toBe("/api/viewer?from=2026-02-22&to=2026-02-28");
});
