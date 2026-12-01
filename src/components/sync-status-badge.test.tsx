// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SyncStatusBadge } from "./sync-status-badge";
import { SyncActivityActionContext, SyncActivityContext, type SyncActivity } from "@/contexts/sync-activity-context";

it("distinguishes conflicts from save failures and lets the badge resolve either", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const review = vi.fn(), refresh = vi.fn();
  const render = (activity: SyncActivity) => root.render(
    <SyncActivityContext.Provider value={activity}>
      <SyncActivityActionContext.Provider value={review}>
        <SyncStatusBadge status="synced" onRetry={refresh} />
      </SyncActivityActionContext.Provider>
    </SyncActivityContext.Provider>
  );
  try {
    await React.act(async () => render("conflict"));
    expect(host.textContent).toContain("Review conflict");
    expect(host.textContent).not.toContain("Not saved");
    await React.act(async () => host.querySelector<HTMLElement>('[role="button"]')!.click());
    expect(review).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    await React.act(async () => render("failed"));
    expect(host.textContent).toContain("Not saved");
    await React.act(async () => host.querySelector('[role="button"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(review).toHaveBeenCalledTimes(2);
    await React.act(async () => render("pending"));
    expect(host.textContent).toContain("Pending changes");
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
