// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SyncStatusBadge } from "./sync-status-badge";
import { SyncActivityActionContext, SyncActivityContext, type SyncActivity } from "@/contexts/sync-activity-context";

it("retries failed entry writes and restores the regular sync status", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const retry = vi.fn(), refresh = vi.fn();
  const render = (activity: SyncActivity, compact = false) => root.render(
    <SyncActivityContext.Provider value={activity}>
      <SyncActivityActionContext.Provider value={activity === "failed" ? retry : null}>
        <SyncStatusBadge compact={compact} status="synced" onRetry={refresh} />
      </SyncActivityActionContext.Provider>
    </SyncActivityContext.Provider>
  );
  try {
    await React.act(async () => render("failed"));
    expect(host.textContent).toContain("Not saved");
    await React.act(async () => host.querySelector('[role="button"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(retry).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    await React.act(async () => render("pending"));
    expect(host.textContent).toContain("Pending changes");
    await React.act(async () => render("checking"));
    expect(host.textContent).toContain("Checking save");
    await React.act(async () => render("review"));
    expect(host.textContent).toContain("Needs review");
    await React.act(async () => render("pending", true));
    expect(host.textContent).toBe("Pending");
    await React.act(async () => render(null));
    expect(host.textContent).toContain("In Sync");
    await React.act(async () => host.querySelector<HTMLElement>('[role="button"]')!.click());
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
