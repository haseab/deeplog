// @vitest-environment jsdom
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FocusGuards, Root, useTrackerFocusGuards } from "./embedded-focus-guards";

let root: ReturnType<typeof createRoot>;
const guards = () => Array.from(document.querySelectorAll<HTMLElement>("[data-radix-focus-guard]"));
const order = () => guards().map(node => node.tabIndex);

function Tracker({ embedded }: { embedded: boolean }) {
  useTrackerFocusGuards(embedded);
  return null;
}

function render(trackers: number, overlays: number, embedded = true) {
  flushSync(() => root.render(
    <StrictMode>
      {Array.from({ length: trackers }, (_, i) => <Tracker key={i} embedded={embedded} />)}
      {overlays > 0 && <FocusGuards><button>First</button></FocusGuards>}
      {overlays > 1 && <Root><button>Second</button></Root>}
    </StrictMode>
  ));
}

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("main")));
});
afterEach(() => {
  root.unmount();
  document.body.replaceChildren();
});

it("reuses the same body edges without child mutations through nested popups", () => {
  render(1, 0);
  const [first, last] = guards();
  expect(order()).toEqual([-1, -1]);
  const changes = new MutationObserver(() => {});
  changes.observe(document.body, { childList: true });
  for (const depth of [1, 2, 1, 0, 1, 0]) {
    render(1, depth);
    expect(order()).toEqual(depth ? [0, 0] : [-1, -1]);
    expect(document.body.firstElementChild).toBe(first);
    expect(document.body.lastElementChild).toBe(last);
  }
  expect(changes.takeRecords()).toEqual([]);
  changes.disconnect();
  render(0, 0);
  expect(guards()).toHaveLength(0);
});

it("keeps active overlays protected until their final release", () => {
  render(2, 0);
  render(1, 0);
  expect(order()).toEqual([-1, -1]);
  render(1, 1);
  render(0, 1);
  expect(order()).toEqual([0, 0]);
  render(0, 0);
  expect(guards()).toHaveLength(0);
});

it("leaves standalone mounts alone and repositions only its own guards", () => {
  render(1, 0, false);
  expect(guards()).toHaveLength(0);
  render(1, 0);
  const [first, last] = guards();
  const other = document.createElement("span");
  other.setAttribute("data-radix-focus-guard", "");
  other.tabIndex = 0;
  document.body.prepend(other);
  document.body.append(document.createElement("footer"));
  render(1, 1);
  expect(document.body.firstElementChild).toBe(first);
  expect(document.body.lastElementChild).toBe(last);
  render(0, 0);
  expect(guards()).toEqual([other]);
  expect(other.tabIndex).toBe(0);
});
