"use client";
import * as React from "react";
import { deepLogFrontendHost } from "./frontend-runtime";

export const ENTRY_OPEN_REVISION = "entry-open-v1";
export const ENTRY_OPEN_MODE = "inputmode-handoff";
export type EntryOpenReport = {
  revision: typeof ENTRY_OPEN_REVISION; id: string; at: number;
  mode: typeof ENTRY_OPEN_MODE;
  pressFeedback: "v1";
  input: "touch" | "pen" | "mouse" | "keyboard";
  outcome: "visible" | "hidden" | "timeout" | "dismissed" | "no-click";
  online: boolean;
  ms: Partial<Record<"touchToFeedback" | "handlerToFeedback" | "inputDelivery" | "releaseDelivery" | "clickDelivery" | "touchHold" | "releaseToClick" | "handler" | "clickToMount" | "focus" | "clickToVisible" | "touchToVisible" | "releaseToVisible", number>>;
  longTasks: { supported: boolean; count: number; totalMs: number; maxMs: number };
  completedRequestsStartedDuringOpen: number;
};
type Trace = { id: string; at: number; input: EntryOpenReport["input"]; down: number; x?: number; y?: number; delivery: number; up?: number; upDelivered?: number; feedback?: number; clickEvent?: number; click?: number; ready?: number; mount?: number; focus?: number; ended?: boolean };
const tasks: { startTime: number; duration: number }[] = [];
let observing = false;
let supported = false;
function watchTasks() {
  if (observing) return;
  observing = true;
  try {
    if (!PerformanceObserver.supportedEntryTypes.includes("longtask")) return;
    const observer = new PerformanceObserver(list => {
      for (const task of list.getEntries()) tasks.push({ startTime: task.startTime, duration: task.duration });
      tasks.splice(0, Math.max(0, tasks.length - 128));
    });
    observer.observe({ type: "longtask", buffered: true });
    supported = true;
  } catch { /* Unsupported on some mobile browsers. */ }
}
function eventTime(stamp: number) {
  const now = performance.now();
  const value = stamp > 1e12 ? stamp - performance.timeOrigin : stamp;
  return Number.isFinite(value) && value >= 0 && value <= now ? value : now;
}
const elapsed = (to: number, from: number) => Math.max(0, Math.round((to - from) * 10) / 10);
export function editorIsVisible(node: HTMLElement | null) {
  if (!node || !node.isConnected || document.visibilityState !== "visible") return false;
  for (let parent: HTMLElement | null = node; parent; parent = parent.parentElement) {
    const css = getComputedStyle(parent);
    if (parent.hidden || parent.inert || css.display === "none" || css.visibility === "hidden" || Number(css.opacity || 1) === 0) return false;
  }
  const rect = node.getBoundingClientRect();
  const view = window.visualViewport;
  const left = Math.max(rect.left, view?.offsetLeft ?? 0), top = Math.max(rect.top, view?.offsetTop ?? 0);
  const right = Math.min(rect.right, (view?.offsetLeft ?? 0) + (view?.width ?? window.innerWidth));
  const bottom = Math.min(rect.bottom, (view?.offsetTop ?? 0) + (view?.height ?? window.innerHeight));
  if (right <= left || bottom <= top) return false;
  const hit = document.elementFromPoint?.((left + right) / 2, (top + bottom) / 2);
  return !!hit && node.contains(hit);
}
function persist(report: EntryOpenReport) {
  // Timing is never awaited by opening/editing. Keep a bounded local history,
  // including offline samples. Telemetry has no retries and carries no content.
  setTimeout(() => {
    try {
      const key = "deeplog_entry_open_timings_v1";
      const old = JSON.parse(localStorage.getItem(key) || "[]");
      localStorage.setItem(key, JSON.stringify([...(Array.isArray(old) ? old.slice(-29) : []), report]));
    } catch { /* Optional storage. */ }
    console.info("[deeplog-entry-open]", report);
    try { deepLogFrontendHost().reportEntryOpenTiming?.(report); } catch { /* Optional host. */ }
  }, 0);
}
export function useEntryOpenTiming() {
  const trace = React.useRef<Trace | null>(null);
  const frame = React.useRef(0);
  const deadline = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [report, setReport] = React.useState<EntryOpenReport | null>(null);
  const clear = () => { cancelAnimationFrame(frame.current); clearTimeout(deadline.current); };
  const finish = (outcome: EntryOpenReport["outcome"]) => {
    const value = trace.current;
    if (!value || value.ended || (value.click === undefined && outcome !== "no-click")) return;
    value.ended = true; clear();
    const end = performance.now();
    const long = tasks.filter(task => task.startTime < end && task.startTime + task.duration > value.down);
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const next: EntryOpenReport = {
      revision: ENTRY_OPEN_REVISION, mode: ENTRY_OPEN_MODE, pressFeedback: "v1", id: value.id, at: value.at, input: value.input, outcome,
      online: navigator.onLine,
      ms: {
        ...(value.feedback === undefined ? {} : { touchToFeedback: elapsed(value.feedback, value.down), handlerToFeedback: elapsed(value.feedback, value.delivery) }),
        inputDelivery: elapsed(value.delivery, value.down),
        ...(value.upDelivered === undefined || value.up === undefined ? {} : { releaseDelivery: elapsed(value.upDelivered, value.up) }),
        ...(value.clickEvent === undefined || value.click === undefined ? {} : { clickDelivery: elapsed(value.click, value.clickEvent) }),
        ...(value.up === undefined ? {} : { touchHold: elapsed(value.up, value.down), ...(value.click === undefined ? {} : { releaseToClick: elapsed(value.click, value.up) }) }),
        ...(value.ready === undefined || value.click === undefined ? {} : { handler: elapsed(value.ready, value.click) }),
        ...(value.mount === undefined || value.click === undefined ? {} : { clickToMount: elapsed(value.mount, value.click) }),
        ...(value.focus === undefined || value.mount === undefined || value.click === undefined ? {} : { focus: elapsed(value.focus, value.mount) }),
        ...(outcome !== "visible" || value.click === undefined ? {} : { clickToVisible: elapsed(end, value.click), touchToVisible: elapsed(end, value.down), ...(value.up === undefined ? {} : { releaseToVisible: elapsed(end, value.up) }) }),
      },
      longTasks: { supported, count: long.length, totalMs: Math.round(long.reduce((sum, task) => sum + task.duration, 0)), maxMs: Math.round(Math.max(0, ...long.map(task => task.duration))) },
      completedRequestsStartedDuringOpen: resources.filter(resource => ["fetch", "xmlhttprequest"].includes(resource.initiatorType) && resource.startTime >= value.down && resource.responseEnd <= end).length,
    };
    setReport(next); persist(next);
  };
  const pointerDown = (event: React.PointerEvent) => {
    if (event.isPrimary === false || event.button !== 0) return;
    watchTasks(); clear(); setReport(null);
    trace.current = { id: crypto.randomUUID(), at: Date.now(), input: event.pointerType === "touch" ? "touch" : event.pointerType === "pen" ? "pen" : "mouse", down: eventTime(event.timeStamp), x: event.clientX, y: event.clientY, delivery: performance.now() };
  };
  const pointerCancel = () => { if (trace.current?.click === undefined) { clear(); trace.current = null; } };
  const pointerMove = (event: React.PointerEvent) => {
    const value = trace.current;
    if (value && Math.max(Math.abs(event.clientX - (value.x ?? event.clientX)), Math.abs(event.clientY - (value.y ?? event.clientY))) >= 8) pointerCancel();
  };
  const pointerUp = (event: React.PointerEvent) => { if (trace.current && !trace.current.ended) { trace.current.up = eventTime(event.timeStamp); trace.current.upDelivered = performance.now(); deadline.current = setTimeout(() => finish("no-click"), 1200); } };
  const click = (event: React.MouseEvent) => {
    watchTasks();
    if (!trace.current || trace.current.ended || event.detail === 0 || performance.now() - trace.current.down > 30_000) {
      trace.current = { id: crypto.randomUUID(), at: Date.now(), input: event.detail === 0 ? "keyboard" : "mouse", down: eventTime(event.timeStamp), delivery: performance.now() };
    }
    clearTimeout(deadline.current);
    deadline.current = setTimeout(() => finish("timeout"), 5000);
    trace.current.clickEvent = eventTime(event.timeStamp);
    trace.current.click = performance.now(); setReport(null);
  };
  const feedback = (at: number) => { if (trace.current && !trace.current.ended) trace.current.feedback = at; };
  const ready = () => { if (trace.current) trace.current.ready = performance.now(); };
  const mounted = () => { if (trace.current && trace.current.mount === undefined) trace.current.mount = performance.now(); };
  const focused = (node: HTMLElement | null) => {
    if (!trace.current || trace.current.click === undefined || trace.current.ended) return;
    trace.current.focus = performance.now();
    const check = () => {
      if (document.visibilityState !== "visible") { finish("hidden"); return; }
      if (editorIsVisible(node)) { finish("visible"); return; }
      frame.current = requestAnimationFrame(check);
    };
    // A visible DOM check after two frames is a paint opportunity, not a GPU
    // timestamp. Include time spent waiting for styles/animation/occlusion.
    frame.current = requestAnimationFrame(() => { frame.current = requestAnimationFrame(check); });
  };
  const dismiss = () => finish("dismissed");
  const finishRef = React.useRef(dismiss); finishRef.current = dismiss;
  React.useEffect(() => () => { finishRef.current(); clear(); }, []);
  const id = React.useCallback(() => trace.current?.id, []);
  return { id, report, feedback, pointerDown, pointerUp, pointerMove, pointerCancel, click, ready, mounted, focused, dismiss };
}
