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
  const times = { startTime: "2026-01-01T23:55:00Z", endTime: "2026-01-01T23:59:00.250Z" };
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
            startTime="2026-01-02T00:01:00.125Z" endTime="2026-01-02T00:10:00Z" />
        </TimeDraftProvider>
        <TimeDraftProvider rowKey={2} previousKey={1} nextKey={3}>
          <TimeEditor {...times} data-testid="time" timeZone="UTC" onSave={onSave}
            prevEntryEnd="2026-01-01T23:56:30.125Z" nextEntryStart="2026-01-02T00:01:00.125Z" />
          <DurationEditor {...times} data-testid="duration" duration={240} />
        </TimeDraftProvider>
        <TimeDraftProvider rowKey={1} nextKey={2}>
          <TimeEditor data-testid="previous" timeZone="UTC" nextEntryStart={times.startTime}
            startTime="2026-01-01T23:50:00Z" endTime="2026-01-01T23:56:30.125Z" />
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
    expect(onSave).toHaveBeenCalledExactlyOnceWith("2026-01-01T23:56:30.125Z", "2026-01-01T23:59:00.250Z");
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([false, true])("previews duration edits and restores adjacent rows on Escape (running=%s)", async running => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T12:10:00Z"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSave = vi.fn();
  const previousStart = "2026-01-01T11:50:00Z";
  const previousStop = "2026-01-01T11:59:00Z";
  const times = { startTime: "2026-01-01T12:00:00Z", endTime: running ? null : "2026-01-01T12:10:00Z" };
  const nextStart = "2026-01-01T12:07:00Z";
  const nextStop = "2026-01-01T12:30:00Z";
  const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;
  const open = () => React.act(async () => host.querySelector<HTMLElement>('[data-testid="duration"]')!.click());
  const minutes = () => host.querySelectorAll("input")[1];
  const key = (key: string, modifiers: KeyboardEventInit = {}) => React.act(async () => {
    minutes().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
  });
  try {
    await React.act(async () => root.render(
      <TimelineDraftProvider>
        {!running && <TimeDraftProvider rowKey={3} previousKey={2}>
          <TimeEditor data-testid="next" startTime={nextStart} endTime={nextStop}
            prevEntryEnd={times.endTime} timeZone="UTC" />
          <DurationEditor data-testid="next-duration" startTime={nextStart} endTime={nextStop} duration={1380} />
        </TimeDraftProvider>}
        <TimeDraftProvider rowKey={2} previousKey={1} previousStart={previousStart}
          nextKey={running ? undefined : 3} nextStop={running ? undefined : nextStop}>
          <TimeEditor {...times} data-testid="time" timeZone="UTC" prevEntryEnd={previousStop}
            nextEntryStart={running ? null : nextStart} />
          <DurationEditor {...times} data-testid="duration" duration={running ? -1 : 600} onSave={onSave} />
        </TimeDraftProvider>
        <TimeDraftProvider rowKey={1} nextKey={2}>
          <TimeEditor data-testid="previous" startTime={previousStart} endTime={previousStop}
            nextEntryStart={times.startTime} timeZone="UTC" />
        </TimeDraftProvider>
      </TimelineDraftProvider>
    ));
    await open();
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(minutes(), "07");
      minutes().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(text("time")).toBe(running ? "12:03 - Now" : "12:00 - 12:07");
    expect(host.querySelectorAll("[data-boundary]")).toHaveLength(2);
    await key("ArrowUp");
    expect(text("time")).toBe(running ? "12:02 - Now" : "12:00 - 12:08");
    await key("Meta", { metaKey: true });
    expect(text("previous")).toBe(running ? "11:50 - 12:02" : "11:50 - 12:00");
    expect(host.querySelectorAll("[data-boundary]")).toHaveLength(0);
    if (!running) {
      expect(text("next")).toBe("12:08 - 12:30");
      expect(text("next-duration")).toBe("00:22:00");
      await key("Alt", { metaKey: true, altKey: true });
      expect(text("time")).toBe("12:02 - 12:10");
      expect(text("previous")).toBe("11:50 - 12:02");
      expect(text("next")).toBe("12:07 - 12:30");
      expect(text("next-duration")).toBe("00:23:00");
      await React.act(async () => {
        minutes().dispatchEvent(new KeyboardEvent("keyup", { key: "Meta", altKey: true, bubbles: true }));
      });
      expect(text("previous")).toBe("11:50 - 11:59");
      expect(text("time")).toBe("12:02 - 12:10");
      await React.act(async () => {
        minutes().dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", bubbles: true }));
      });
      expect(text("time")).toBe("12:00 - 12:08");
    }
    await key("Escape");
    expect(text("previous")).toBe("11:50 - 11:59");
    expect(text("time")).toBe(running ? "12:00 - Now" : "12:00 - 12:10");
    expect(host.querySelectorAll("[data-boundary]")).toHaveLength(running ? 2 : 4);
    expect(onSave).not.toHaveBeenCalled();
    await open();
    await key("ArrowDown");
    await key("Enter");
    expect(onSave).toHaveBeenCalledExactlyOnceWith(540);
  } finally {
    await React.act(async () => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
});
