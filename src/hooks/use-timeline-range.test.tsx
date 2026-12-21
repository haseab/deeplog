// @vitest-environment jsdom
import { Activity, act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { timelineRequest, useTimelineRange } from "./use-timeline-range";

it("refreshes every loaded page on reveal and starts over only for a new query", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const page = { current: 0 };
  const request = vi.fn();
  function Timeline({ scope }: { scope: string | null }) {
    useTimelineRange(scope, page, () => request(timelineRequest(page.current, true)));
    return null;
  }
  const render = (scope: string | null, hidden = false) => act(async () => {
    root.render(<Activity mode={hidden ? "hidden" : "visible"}><Timeline scope={scope} /></Activity>);
  });

  try {
    await render("week");
    expect(request).toHaveBeenCalledWith({ page: 0, limit: 100 });
    page.current = 4;
    await render("week");
    await render("week", true);
    expect(request).toHaveBeenCalledTimes(1);
    await render("week");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith({ page: 0, limit: 500 });
    expect(timelineRequest(page.current, false)).toEqual({ page: 5, limit: 100 });
    await render("month");
    expect(request).toHaveBeenLastCalledWith({ page: 0, limit: 100 });
    await render(null);
    page.current = 2;
    await render("month");
    expect(page.current).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
