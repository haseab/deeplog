// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DurationEditor } from "./duration-editor";
import { TimeDraftProvider, TimelineDraftProvider } from "./time-draft";
import { TimeEditor } from "./time-editor";

it.each(["keyboard", "buttons"])("previews both snaps via %s until Escape or submit", async method => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSave = vi.fn();
  const times = { startTime: "2026-01-01T23:55:00Z", endTime: "2026-01-01T23:59:00Z" };
  const time = () => host.querySelector('[data-testid="time"]')?.textContent;
  const conflicts = () => Array.from(host.querySelectorAll("[data-boundary]"),
    marker => marker.closest("button")?.dataset.testid);
  const duration = () => host.querySelector('[data-testid="duration"]')?.textContent;
  const open = () => React.act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="time"]')!.click();
  });
  const key = (key: string, snap = false) => React.act(async () => {
    document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, metaKey: snap, shiftKey: snap,
    }));
  });
  const snap = (right: boolean) => method === "keyboard"
    ? key(right ? "ArrowRight" : "ArrowLeft", true)
    : React.act(async () => {
        const label = right ? "Snap →" : "← Snap";
        Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === label)!.click();
      });

  try {
    await React.act(async () => root.render(
      <TimelineDraftProvider>
        <TimeDraftProvider rowKey={3} previousKey={2}>
          <TimeEditor data-testid="next" timeZone="UTC" prevEntryEnd={times.endTime}
            startTime="2026-01-02T00:01:00Z" endTime="2026-01-02T00:10:00Z" />
        </TimeDraftProvider>
        <TimeDraftProvider rowKey={2} previousKey={1} nextKey={3}>
          <TimeEditor {...times} data-testid="time" timeZone="UTC" onSave={onSave}
            prevEntryEnd="2026-01-01T23:56:30Z" nextEntryStart="2026-01-02T00:01:00Z" />
          <DurationEditor {...times} data-testid="duration" duration={240} />
        </TimeDraftProvider>
        <TimeDraftProvider rowKey={1} nextKey={2}>
          <TimeEditor data-testid="previous" timeZone="UTC" nextEntryStart={times.startTime}
            startTime="2026-01-01T23:50:00Z" endTime="2026-01-01T23:56:30Z" />
        </TimeDraftProvider>
      </TimelineDraftProvider>
    ));
    await open();
    expect(conflicts()).toEqual(["next", "time", "time", "previous"]);
    await snap(true);
    expect(time()).toBe("23:55 - 00:01");
    expect(conflicts()).toEqual(["time", "previous"]);
    expect(duration()).toBe("00:06:00");
    await snap(false);
    expect(time()).toBe("23:56 - 00:01");
    expect(conflicts()).toEqual([]);
    expect(duration()).toBe("00:04:30");
    await key("Escape");
    expect(time()).toBe("23:55 - 23:59");
    expect(conflicts()).toEqual(["next", "time", "time", "previous"]);
    expect(duration()).toBe("00:04:00");
    await open();
    await snap(false);
    expect(time()).toBe("23:56 - 23:59");
    expect(conflicts()).toEqual(["next", "time"]);
    expect(duration()).toBe("00:02:30");
    expect(onSave).not.toHaveBeenCalled();
    await key("Enter");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("2026-01-01T23:56:30.000Z", "2026-01-01T23:59:00.000Z");
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
