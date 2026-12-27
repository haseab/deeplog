// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { entryMutations } from "./src/lib/entry-mutations";
import type { DescriptionDraft, DescriptionHistory } from "./src/lib/description-sync";
import { toast } from "./src/lib/toast";

const memory = vi.hoisted(() => ({
  drafts: new Map<string, DescriptionDraft>(),
  history: [] as DescriptionHistory[],
  beforeChange: undefined as undefined | (() => Promise<void>),
}));
vi.mock("@/lib/description-draft-store", () => ({
  listDrafts: async (account: string) =>
    [...memory.drafts.values()].filter((d) => d.account === account),
  listHistory: async () => memory.history,
  changeDraft: async (
    key: string,
    change: (old?: DescriptionDraft) => DescriptionDraft | undefined,
    history?: DescriptionHistory,
  ) => {
    await memory.beforeChange?.();
    const next = change(memory.drafts.get(key));
    if (history) memory.history.push(history);
    if (next) memory.drafts.set(key, next);
    else memory.drafts.delete(key);
    return next;
  },
}));
vi.mock("./src/contexts/encryption-context", () => ({
  useEncryptionContext: () => ({ isE2EEEnabled: false, isUnlocked: false }),
}));
vi.mock("@/lib/api-fetch", () => ({
  apiFetch: (...args: Parameters<typeof fetch>) => fetch(...args),
  togglRetryAt: () => 0,
}));
vi.mock("@/lib/sync-diagnostics", () => ({
  recordSyncDiagnostic: vi.fn(),
  setSyncDiagnosticAccount: vi.fn(),
  downloadSyncDiagnostics: vi.fn(),
  draftDiagnostic: () => ({ fields: {}, texts: {} }),
}));
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
import {
  DescriptionDraftIcon,
  DescriptionDraftsProvider,
  useDescriptionDrafts,
} from "./src/contexts/description-drafts-context";

let root: Root;
let host: HTMLDivElement;
let remote: string;
let inFlightConflict: boolean;
let reads: number;
let writes: number;
// Flush each provider update before polling UI; an outer act batch can hold
// the very render the assertion is waiting for.
const waitForUI = async (check: () => unknown, options?: { timeout?: number; interval?: number }) => {
  await vi.waitFor(async () => { await React.act(async () => {}); await check(); }, options);
};
const key = "1:2:3";
const draft = (): DescriptionDraft => ({
  key,
  account: "1:2",
  entryId: 3,
  base: "original",
  local: "my saved edit",
  status: "conflict",
  revision: 1,
  updatedAt: 1,
  remote: "outdated copy",
});
const mount = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await React.act(async () => {
    root.render(
      React.createElement(
        DescriptionDraftsProvider,
        null,
        React.createElement(
          "div",
          { "data-testid": "entry-row" },
          React.createElement(DescriptionDraftIcon, { entryId: 3 }),
        ),
      ),
    );
  });
  window.dispatchEvent(new Event("deeplog-timeline-ready"));
};
beforeEach(() => {
  const storage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    };
  };
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  memory.drafts.clear();
  memory.history = [];
  memory.beforeChange = undefined;
  localStorage.setItem("toggl_session_token", "test-session");
  remote = "my saved edit";
  reads = 0;
  writes = 0;
  inFlightConflict = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("BroadcastChannel", undefined);
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (...args: unknown[]) => (args.at(-1) as (lock: object) => unknown)({}),
    },
  });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (String(_url).endsWith("validate-session-token"))
        return Response.json({ user: { id: 1 }, workspace: { id: 2 } });
      if (body.reviewOnly) reads++;
      else {
        writes++;
        remote = body.local;
        if (inFlightConflict)
          memory.drafts.set(key, {
            ...memory.drafts.get(key)!,
            status: "conflict",
            remote: "outdated copy",
          });
      }
      return Response.json({ description: remote });
    }),
  );
});
afterEach(async () => {
  if (root) await React.act(async () => root.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

it("clears a persisted false conflict automatically without opening review or writing to Toggl", async () => {
  memory.drafts.set(key, { ...draft(), deleted: true });
  await mount();
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), {
      timeout: 4000,
    });
  expect(reads).toBe(1);
  expect(writes).toBe(0);
  expect(memory.drafts.get(key)?.deleted).toBe(false);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it("clears trailing spaces on a persisted conflict after a fresh read without writing", async () => {
  memory.drafts.set(key, { ...draft(), local: remote + "  " });
  await mount();
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), { timeout: 4000 });
  expect(memory.drafts.get(key)).toMatchObject({ local: remote, base: remote });
  expect(reads).toBe(1);
  expect(writes).toBe(0);
});

it("preserves a real conflict, then clears it read-only after reconnect when Toggl matches", async () => {
  remote = "different remote edit";
  memory.drafts.set(key, draft());
  await mount();
  await waitForUI(() => expect(reads).toBe(1), { timeout: 4000 });
  expect(memory.drafts.get(key)?.status).toBe("conflict");
  expect(memory.drafts.get(key)?.local).toBe("my saved edit");
  remote = "my saved edit";
  await React.act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), {
      timeout: 4000,
    });
  expect(reads).toBe(2);
  expect(writes).toBe(0);
});

it("acknowledges a successful save even if a conflict appeared while the upload was in flight", async () => {
  memory.drafts.set(key, { ...draft(), status: "local", remote: undefined });
  inFlightConflict = true;
  await mount();
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), {
      timeout: 4000,
    });
  expect(writes).toBe(1);
  expect(memory.drafts.get(key)?.local).toBe("my saved edit");
  expect(host.querySelector('[aria-label="Description conflict — click to resolve"]')).toBeNull();
});

it("resolving a current draft and reviewing an older missing entry preserves the timeline until Go is clicked", async () => {
  remote = "different remote edit";
  memory.drafts.set(key, { ...draft(), start: "2026-11-16T14:00:00Z", updatedAt: 2 });
  memory.drafts.set("1:2:4", {
    ...draft(),
    key: "1:2:4",
    entryId: 4,
    start: "2026-11-13T20:00:00Z",
    updatedAt: 1,
    deleted: true,
    remote: undefined,
  });
  const normalFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (String(url).includes("/4/description"))
        return Response.json({ deleted: true }, { status: 409 });
      return normalFetch(url, init);
    }),
  );
  window.history.replaceState({}, "", "/?from=2026-11-09&to=2026-11-16");
  const originalUrl = window.location.href;
  const navigate = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    // Simulate the timeline: current entry is loaded; an old missing ID needs
    // its original time before the timeline can change the date range.
    if (detail.id === 3) event.preventDefault();
    if (detail.start) {
      event.preventDefault();
      const day = detail.start.slice(0, 10);
      window.history.replaceState({}, "", `/?from=${day}&to=${day}`);
    }
  };
  window.addEventListener("deeplog-description-navigate", navigate);
  try {
    await mount();
    await vi.waitFor(async () => {
      await React.act(async () => {});
      expect(document.querySelector('[aria-label="Local changes and recovery"]')?.textContent).toContain("Review 2 descriptions");
    });
    await React.act(async () => {
      (
        document.querySelector(
          '[aria-label="Local changes and recovery"] button',
        ) as HTMLButtonElement
      ).click();
    });
    expect(window.location.href).toBe(originalUrl);
    await React.act(async () => {
      (host.querySelector('[aria-label="Save my description to Toggl"]') as HTMLButtonElement).click();
    });
    await waitForUI(() =>
        expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Entry 4"),
      );
    expect(window.location.href).toBe(originalUrl);
    expect(memory.drafts.get(key)?.local).toBe("my saved edit");
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
    await React.act(async () => {
      button("Previous").click();
    });
    await React.act(async () => {
      button("Skip for now").click();
    });
    expect(window.location.href).toBe(originalUrl);
    await React.act(async () => {
      button("Look in timeline").click();
    });
    await waitForUI(() => expect(window.location.search).toBe("?from=2026-11-13&to=2026-11-13"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    window.removeEventListener("deeplog-description-navigate", navigate);
  }
});

it.each(["mine", "toggl", "complete"])(
  "row review resolves %s and closes without opening another pending draft",
  async (choice) => {
    remote = "different remote edit";
    memory.drafts.set(key, {
      ...draft(),
      deleted: choice === "complete",
      remote: choice === "complete" ? undefined : remote,
    });
    memory.drafts.set("1:2:4", {
      ...draft(),
      key: "1:2:4",
      entryId: 4,
      local: "another entry's draft",
      start: "2026-11-13T20:00:00Z",
      deleted: true,
      remote: undefined,
    });
    const normalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (
          String(url).includes("/4/description") ||
          (choice === "complete" && String(url).includes("/3/description"))
        )
          return Response.json({ deleted: true }, { status: 409 });
        return normalFetch(url, init);
      }),
    );
    const navigated: number[] = [];
    const navigate = (event: Event) => {
      navigated.push((event as CustomEvent).detail.id);
      event.preventDefault();
    };
    window.addEventListener("deeplog-description-navigate", navigate);
    try {
      await mount();
      await vi.waitFor(async () => {
        await React.act(async () => {});
        expect(host.querySelector('[data-testid="entry-row"] button')).not.toBeNull();
      });
      await React.act(async () => {
        (host.querySelector('[data-testid="entry-row"] button') as HTMLButtonElement).click();
      });
      const dialog = host.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain("Entry 3");
      expect(
        [...dialog.querySelectorAll("button")].some(
          (b) => b.textContent === "Skip for now" || b.textContent === "Previous",
        ),
      ).toBe(false);
      expect(dialog.textContent).not.toContain("pending");
      if (choice === "complete") {
        expect(dialog.textContent).toContain("Time entry not found");
        expect(dialog.textContent).toContain("there is no Toggl description to compare");
        expect(dialog.querySelector('[aria-label="Use Toggl’s description"]')).toBeNull();
        const copy = vi.fn(async () => {});
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
        await React.act(async () => {
          [...dialog.querySelectorAll("button")].find(b => b.textContent === "Copy saved description")!.click();
        });
        expect(copy).toHaveBeenCalledWith("my saved edit");
        expect(memory.drafts.has(key)).toBe(true);
      }
      await React.act(async () => {
        (
          choice === "complete" ? [...dialog.querySelectorAll("button")].find(b => b.textContent === "Dismiss mismatch")! : dialog.querySelector(
            `[aria-label="${choice === "mine" ? "Save my description to Toggl" : "Use Toggl’s description"}"]`,
          ) as HTMLButtonElement
        ).click();
      });
      await waitForUI(() => expect(host.querySelector('[role="dialog"]')).toBeNull());
      if (choice === "complete") {
        expect(memory.history).toEqual([expect.objectContaining({ entryId: 3, local: "my saved edit" })]);
        expect(writes).toBe(0);
      }
      expect(navigated).toEqual([3]);
      expect(memory.drafts.get("1:2:4")?.status).toBe("conflict");
      expect(memory.drafts.get("1:2:4")?.local).toBe("another entry's draft");
      // Queue review is available only after explicitly opening the drawer.
      await React.act(async () => {
        (
          document.querySelector(
            '[aria-label="Local changes and recovery"] button',
          ) as HTMLButtonElement
        ).click();
      });
      expect(host.querySelector('[role="dialog"]')?.textContent).toContain("to review");
      expect(
        [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].some((b) => b.textContent === "Skip for now"),
      ).toBe(true);
    } finally {
      window.removeEventListener("deeplog-description-navigate", navigate);
    }
  },
);

it("uses an empty optimistic description before local persistence or server acknowledgement", async () => {
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() {
    context = useDescriptionDrafts();
    return null;
  }
  await mount();
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  let release!: () => void;
  memory.beforeChange = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  let saving!: Promise<void>;
  await React.act(async () => {
    saving = context!.save(3, "original", "");
    // A start or split invoked in this same event must copy the empty text.
    expect(context!.getDescription(3, "original")).toBe("");
    release();
    await saving;
  });
  expect(context!.getDescription(3, "original")).toBe("");
  expect(writes).toBe(0);
});

it("tracks each description toast from before persistence until submission, expiry, dismissal or undo", async () => {
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() {
    context = useDescriptionDrafts();
    return null;
  }
  await mount();
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  const save = async (text: string) => {
    await React.act(async () => {
      const saving = context!.save(3, "original", text, true);
      expect(context!.hasPendingDescriptionToast(3)).toBe(true);
      expect(context!.hasPendingDescriptionToast(4)).toBe(false);
      await saving;
    });
    return vi.mocked(toast).mock.calls.at(-1)![1]!;
  };
  const old = await save("first edit");
  const current = await save("second edit");
  old.onAutoClose?.({} as never);
  expect(context!.hasPendingDescriptionToast(3)).toBe(true);
  current.submitAction?.();
  expect(context!.hasPendingDescriptionToast(3)).toBe(false);
  const expired = await save("third edit");
  expired.onAutoClose?.({} as never);
  expect(context!.hasPendingDescriptionToast(3)).toBe(false);
  const dismissed = await save("fourth edit");
  dismissed.onDismiss?.({} as never);
  expect(context!.hasPendingDescriptionToast(3)).toBe(false);
  const undone = await save("fifth edit");
  await React.act(async () => {
    if (undone.action && typeof undone.action === "object" && "onClick" in undone.action) {
      undone.action.onClick({} as never);
    }
  });
  expect(context!.hasPendingDescriptionToast(3)).toBe(false);
});

it("keeps the newest description when an older local save completes", async () => {
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() {
    context = useDescriptionDrafts();
    return null;
  }
  await mount();
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  const releases: Array<() => void> = [];
  memory.beforeChange = () => new Promise<void>((resolve) => releases.push(resolve));
  await React.act(async () => {
    const first = context!.save(3, "original", "older edit");
    const second = context!.save(3, "original", "");
    expect(context!.getDescription(3, "original")).toBe("");
    releases[0]();
    await first;
    expect(context!.getDescription(3, "original")).toBe("");
    releases[1]();
    await second;
  });
  expect(context!.getDescription(3, "original")).toBe("");
});

it("saves the latest description before a dependent server split or combine", async () => {
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() {
    context = useDescriptionDrafts();
    return null;
  }
  await mount();
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  let release!: () => void;
  memory.beforeChange = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  const split = vi.fn(async () => {
    expect(remote).toBe("");
  });
  await React.act(async () => {
    const saving = context!.save(3, "original", "");
    context!.commit(3);
    const dependent = entryMutations.run([3], split);
    expect(split).not.toHaveBeenCalled();
    memory.beforeChange = undefined;
    release();
    await saving;
    await dependent;
  });
  expect(writes).toBe(1);
  expect(split).toHaveBeenCalledTimes(1);
  expect(memory.drafts.get(key)?.status).toBe("synced");
});

it("stops dependent server changes when a description has a conflict", async () => {
  memory.drafts.set(key, draft());
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() {
    context = useDescriptionDrafts();
    return null;
  }
  remote = "conflicting remote";
  await mount();
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  const split = vi.fn(async () => {});
  await React.act(async () => {
    context!.commit(3);
    await expect(entryMutations.run([3], split)).rejects.toThrow(
      "Resolve the description conflict",
    );
  });
  expect(split).not.toHaveBeenCalled();
  expect(writes).toBe(0);
});

it("refreshes the comparison instead of dismissing an entry that reappears in Toggl", async () => {
  memory.drafts.set(key, { ...draft(), deleted: true, remote: undefined });
  let missing = true;
  const normalFetch = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).includes("/3/description") && missing)
      return Response.json({ deleted: true }, { status: 409 });
    return normalFetch(url, init);
  }));
  remote = "restored entry description";
  await mount();
  await waitForUI(() => expect(host.querySelector('[data-testid="entry-row"] button')).not.toBeNull());
  await React.act(async () => {
    (host.querySelector('[data-testid="entry-row"] button') as HTMLButtonElement).click();
  });
  missing = false;
  await React.act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === "Dismiss mismatch")!.click();
  });
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Which description should Toggl keep?");
  expect(memory.drafts.get(key)?.local).toBe("my saved edit");
  expect(memory.drafts.get(key)?.deleted).toBe(false);
  expect(memory.history).toHaveLength(0);
  expect(writes).toBe(0);
});

it("shows a matching entry separately and opens its actual ID without moving the draft", async () => {
  const matchingEntry = { entryId: 4, start: "2026-01-15T10:00:00Z" };
  memory.drafts.set(key, { ...draft(), deleted: true, remote: undefined, start: matchingEntry.start });
  const normalFetch = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).includes("/3/description")) {
      const body = JSON.parse(String(init.body));
      expect(body.start).toBe(matchingEntry.start);
      return Response.json({ deleted: true, matchingEntry }, { status: 409 });
    }
    return normalFetch(url, init);
  }));
  const navigated: number[] = [];
  const navigate = (event: Event) => { navigated.push((event as CustomEvent).detail.id); event.preventDefault(); };
  window.addEventListener("deeplog-description-navigate", navigate);
  try {
    await mount();
    await waitForUI(() => expect(host.querySelector('[data-testid="entry-row"] button')).not.toBeNull());
    await React.act(async () => { (host.querySelector('[data-testid="entry-row"] button') as HTMLButtonElement).click(); });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Found a matching entry");
    expect(dialog.textContent).toContain("exact same start time");
    expect(dialog.textContent).not.toContain("there is no Toggl description to compare");
    await React.act(async () => {
      [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === "View matching entry")!.click();
    });
    expect(navigated).toEqual([3, 4]);
    expect(memory.drafts.get(key)?.local).toBe("my saved edit");
    expect(memory.drafts.has("1:2:4")).toBe(false);
    expect(writes).toBe(0);
  } finally { window.removeEventListener("deeplog-description-navigate", navigate); }
});

it("retains a rejected description as retryable rather than inventing a text conflict",async()=>{
 memory.drafts.set(key,{...draft(),status:"local",remote:undefined});
 const original=globalThis.fetch;
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>String(url).endsWith("validate-session-token")?original(url,init):Response.json({error:"A pending version blocks this update.",code:"DEEPLOG_PENDING_VERSION"},{status:409})));
 await mount();
 await waitForUI(()=>expect(memory.drafts.get(key)?.status).toBe("error"),{timeout:4000});
 expect(memory.drafts.get(key)?.remote).toBeUndefined();expect(memory.drafts.get(key)?.local).toBe("my saved edit");
});

it("rebases a description already waiting in the queue after an acknowledged recovery",async()=>{
 let context:ReturnType<typeof useDescriptionDrafts>;
 function Probe(){context=useDescriptionDrafts();return null;}
 memory.drafts.set(key,{...draft(),status:"local",remote:undefined,local:"Typed during recovery"});
 let release!:()=>void;
 const predecessor=entryMutations.run([3],async()=>{await new Promise<void>(resolve=>{release=resolve;});});
 const originalFetch=globalThis.fetch;
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
  if(url.endsWith("/3/description")){
   const body=JSON.parse(String(init.body));
   if(!body.reviewOnly&&body.base!==remote)return Response.json({description:remote},{status:409});
  }
  return originalFetch(url,init);
 }));
 try{
  await mount();
  await React.act(async()=>root.render(React.createElement(DescriptionDraftsProvider,null,React.createElement(Probe))));
  await waitForUI(()=>expect(context?.ready).toBe(true));
  window.dispatchEvent(new Event("deeplog-timeline-ready"));
  await waitForUI(()=>expect(memory.drafts.get(key)?.sent).toBe("Typed during recovery"),{timeout:4000});
  expect(writes).toBe(0);
  remote="Recovered description";
  await React.act(async()=>{await context!.acknowledgeEntryDescription!(3,"original",remote);});
  expect(memory.drafts.get(key)).toMatchObject({base:remote,local:"Typed during recovery",status:"local"});
  await React.act(async()=>{release();await predecessor;});
  await waitForUI(()=>expect(memory.drafts.get(key)?.status).toBe("synced"),{timeout:4000});
  expect(remote).toBe("Typed during recovery");expect(writes).toBe(1);
 }finally{release?.();await predecessor;}
});

it("keeps a genuine description conflict when a recovery acknowledges another baseline",async()=>{
 let context:ReturnType<typeof useDescriptionDrafts>;
 function Probe(){context=useDescriptionDrafts();return null;}
 memory.drafts.set(key,draft());
 await mount();
 await React.act(async()=>root.render(React.createElement(DescriptionDraftsProvider,null,React.createElement(Probe))));
 await waitForUI(()=>expect(context?.ready).toBe(true));
 await React.act(async()=>{await context!.acknowledgeEntryDescription!(3,"original","Recovered description");});
 expect(memory.drafts.get(key)).toMatchObject({status:"conflict",base:"original",local:draft().local});
});

it("keeps a draft eligible for upload when its notification channel closes during save", async () => {
  let closed = false;
  const postMessage = vi.fn(() => {
    if (closed) throw new DOMException("Channel is closed", "InvalidStateError");
  });
  vi.stubGlobal("BroadcastChannel", class {
    postMessage = postMessage;
    close() { closed = true; }
  });
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() {
    context = useDescriptionDrafts();
    return null;
  }
  await mount();
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  await React.act(async () => {
    const saving = context!.save(3, "original", "edited");
    closed = true;
    await saving;
  });
  expect(postMessage).toHaveBeenCalledWith("changed");
  expect(document.body.textContent).not.toContain("Not saved");
  expect(memory.drafts.get(key)?.status).toBe("local");
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), { timeout: 4000 });
  expect(writes).toBe(1);
  expect(remote).toBe("edited");
  expect(document.body.textContent).not.toContain("Not saved");
});

it.each(["saved", "changed", "lost", "newer edit"])(
  "submits the reviewed description once without a preliminary read or debounce (%s)",
  async outcome => {
    const shown = { ...draft(), remote: "", uncertainUploads: ["older upload"] };
    memory.drafts.set(key, shown);
    let context: ReturnType<typeof useDescriptionDrafts>;
    function Probe() { context = useDescriptionDrafts(); return null; }
    host = document.createElement("div");
    root = createRoot(host);
    await React.act(async () => {
      root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
    });
    await waitForUI(() => expect(context?.ready).toBe(true));
    const send = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ base: "", local: shown.local, reviewOnly: false });
      expect(body).not.toHaveProperty("uncertainUploads");
      if (outcome === "lost") throw new Error("Lost acknowledgement");
      if (outcome === "changed") return Response.json({ description: "other edit" }, { status: 409 });
      if (outcome === "newer edit")
        memory.drafts.set(key, { ...shown, local: "later", revision: 2 });
      return Response.json({ description: shown.local });
    });
    vi.stubGlobal("fetch", send);
    await React.act(async () => {
      const choice = context!.resolveInline!(3, "mine");
      if (outcome === "saved") await choice;
      else await expect(choice).rejects.toThrow(/description changed|Lost acknowledgement|Draft changed/);
    });
    expect(send).toHaveBeenCalledTimes(1);
    const saved = memory.drafts.get(key)!;
    expect(saved.status).toBe(outcome === "saved" ? "synced" : "conflict");
    expect(saved.local).toBe(outcome === "newer edit" ? "later" : shown.local);
    if (outcome === "changed") expect(saved.remote).toBe("other edit");
    expect(memory.history).toHaveLength(outcome === "saved" ? 1 : 0);
  },
);

it("yields the description lock to a manual choice before scanning more conflicts", async () => {
  let context: ReturnType<typeof useDescriptionDrafts>;
  function Probe() { context = useDescriptionDrafts(); return null; }
  for (const entryId of [4, 5, 3]) {
    const id = "1:2:" + entryId;
    memory.drafts.set(id, { ...draft(), key: id, entryId });
  }
  host = document.createElement("div");
  root = createRoot(host);
  await React.act(async () => {
    root.render(React.createElement(DescriptionDraftsProvider, null, React.createElement(Probe)));
  });
  await waitForUI(() => expect(context?.ready).toBe(true));
  let held: Promise<void> | undefined;
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: async (_name: string, options: LockOptions, run: (lock: object | null) => Promise<void>) => {
      if (held && options.ifAvailable) return run(null);
      await held;
      held = run({}).finally(() => { held = undefined; });
      await held;
    },
  } });
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push(url);
    if (sent.length === 1) await blocked;
    return Response.json({ description: JSON.parse(String(init.body)).reviewOnly ? draft().remote : draft().local });
  });
  window.dispatchEvent(new Event("deeplog-timeline-ready"));
  await waitForUI(() => expect(sent).toHaveLength(1), { timeout: 3500 });
  await React.act(async () => {
    const manual = context!.resolveInline!(3, "mine");
    resume();
    await manual;
  });
  expect(sent.slice(0, 2)).toEqual(["/api/time-entries/4/description", "/api/time-entries/3/description"]);
  expect(memory.drafts.get(key)?.status).toBe("synced");
});

const reviewButton = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === text)!;

async function openLocalReview() {
  memory.drafts.set(key, { ...draft(), status: "local", remote: undefined, updatedAt: 2 });
  memory.drafts.set("1:2:4", { ...draft(), key: "1:2:4", entryId: 4, status: "local", remote: undefined });
  await mount();
  await waitForUI(() => expect(reviewButton("Review 2 descriptions")).toBeTruthy());
  await React.act(async () => reviewButton("Review 2 descriptions").click());
  expect(host.textContent).toContain("Not fetched yet");
}

it("retries only the selected local draft and advances after confirmation", async () => {
  await openLocalReview();
  const lock = vi.spyOn(navigator.locks, "request");
  await React.act(async () => reviewButton("Retry sync").click());
  expect(lock).toHaveBeenCalledWith(expect.any(String), { ifAvailable: false }, expect.any(Function));
  expect(writes).toBe(1);
  expect(memory.drafts.get(key)?.status).toBe("synced");
  expect(memory.drafts.get("1:2:4")?.status).toBe("local");
  expect(host.textContent).toContain("Entry 4");
});

it("offers both choices when retry finds a different description", async () => {
  await openLocalReview();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ description: "changed" }, { status: 409 })));
  await React.act(async () => reviewButton("Retry sync").click());
  expect(memory.drafts.get(key)).toMatchObject({ status: "conflict", remote: "changed", local: draft().local });
  expect(host.querySelectorAll("[data-description-choice]")).toHaveLength(2);
});

it("explains offline retry and lets the user archive the draft without writing", async () => {
  await openLocalReview();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  await React.act(async () => reviewButton("Retry sync").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("offline");
  expect(memory.drafts.has(key)).toBe(true);
  await React.act(async () => reviewButton("Move to recovery history").click());
  expect(memory.history).toMatchObject([{ entryId: 3, local: draft().local }]);
  expect(memory.drafts.has(key)).toBe(false);
  expect(host.textContent).toContain("Entry 4");
  expect(writes).toBe(0);
});

it("never retries a replacement revision that was not shown", async () => {
  await openLocalReview();
  memory.drafts.set(key, { ...memory.drafts.get(key)!, revision: 2, local: "later" });
  await React.act(async () => reviewButton("Retry sync").click());
  expect(writes).toBe(0);
  expect(memory.drafts.get(key)).toMatchObject({ local: "later", status: "local" });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("changed");
});

it("retains the draft and displays the server failure inside review", async () => {
  await openLocalReview();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Reconnect to sync" }, { status: 401 })));
  await React.act(async () => reviewButton("Retry sync").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Reconnect to sync");
  expect(memory.drafts.get(key)).toMatchObject({ status: "error", local: draft().local });
  expect(reviewButton("Retry sync").disabled).toBe(false);
});

it.each(["matches", "differs", "unavailable", "deleted"])(
  "verifies a mismatched save once without repeating the write when the read %s",
  async outcome => {
    await openLocalReview();
    const calls: boolean[] = [];
    const synced = vi.fn();
    window.addEventListener("deeplog-description-synced", synced);
    try {
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
        const { reviewOnly } = JSON.parse(String(init.body));
        calls.push(reviewOnly);
        if (!reviewOnly) return Response.json({ description: "stale response" });
        if (outcome === "unavailable") return Response.json({ error: "Check unavailable" }, { status: 503 });
        if (outcome === "deleted") return Response.json({ deleted: true }, { status: 409 });
        return Response.json({ description: outcome === "matches" ? draft().local : "verified text" });
      }));
      await React.act(async () => reviewButton("Retry sync").click());
      expect(host.textContent).not.toContain("A newer edit");
      expect(calls).toEqual([false, true]);
      expect(synced).toHaveBeenCalledTimes(outcome === "matches" ? 1 : 0);
      const row = memory.drafts.get(key)!;
      expect(row.local).toBe(draft().local);
      if (outcome === "matches") {
        expect(row.status).toBe("synced");
        expect(host.textContent).toContain("Entry 4");
      } else if (outcome === "differs") {
        expect(row).toMatchObject({ status: "conflict", remote: "verified text", base: "original" });
        expect(host.querySelectorAll("[data-description-choice]")).toHaveLength(2);
        expect(host.textContent).toContain("verified text");
        await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Use Toggl’s description"]')!.click());
        expect(calls).toEqual([false, true, true]);
        expect(memory.drafts.get(key)).toMatchObject({ status: "synced", local: "verified text" });
        expect(memory.history).toMatchObject([{ local: draft().local, remote: "verified text" }]);
      } else if (outcome === "deleted") {
        expect(row).toMatchObject({ status: "conflict", deleted: true });
        expect(host.textContent).toContain("Time entry not found");
      } else {
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("Check unavailable");
        expect(row.status).toBe("conflict");
        expect(row.remote).toBeUndefined();
        await React.act(async () => reviewButton("Retry sync").click());
        expect(calls).toEqual([false, true, true]);
      }
    } finally {
      window.removeEventListener("deeplog-description-synced", synced);
    }
  },
);

it("preserves typing during verification and identifies the changed revision", async () => {
  await openLocalReview();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    if (!JSON.parse(String(init.body)).reviewOnly) return Response.json({ description: "" });
    memory.drafts.set(key, { ...memory.drafts.get(key)!, revision: 2, local: "later text" });
    return Response.json({ description: draft().local });
  }));
  await React.act(async () => reviewButton("Retry sync").click());
  expect(memory.drafts.get(key)).toMatchObject({ status: "local", local: "later text", base: draft().local });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("changed during sync");
});

it.each(["html", "json"])("keeps a %s gateway failure pending and reconciles the same draft after recovery", async format => {
  memory.drafts.set(key, { ...draft(), status: "local", remote: undefined });
  const original = globalThis.fetch;
  const attempts: Array<{ base: string; local: string; uncertainUploads: string[] }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("validate-session-token")) return original(url, init);
    attempts.push(JSON.parse(String(init.body)));
    if (attempts.length === 1) return format === "json"
      ? Response.json({ code: 502, message: "Gateway unavailable" }, { status: 502 })
      : new Response("<html>Bad gateway</html>", { status: 502 });
    return original(url, init);
  }));
  await mount();
  await waitForUI(() => expect(memory.drafts.get(key)?.attempts).toBe(1), { timeout: 4000 });
  const pending = memory.drafts.get(key)!;
  expect(pending).toMatchObject({ status: "local", local: draft().local, sent: draft().local });
  expect(pending.retryAt).toBeGreaterThan(Date.now());
  expect(pending.error).toBeUndefined();
  expect(attempts).toHaveLength(1);
  memory.drafts.set(key, { ...pending, retryAt: Date.now() - 1 });
  document.dispatchEvent(new Event("visibilitychange"));
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), { timeout: 4000 });
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toMatchObject({ base: draft().base, local: draft().local, uncertainUploads: [draft().local] });
});

it("reports a prolonged outage without exposing the gateway response", async () => {
  memory.drafts.set(key, { ...draft(), attempts: 1, status: "local", remote: undefined });
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) =>
    url.endsWith("validate-session-token") ? original(url, init) : new Response("internal details", { status: 503 })));
  await mount();
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("error"), { timeout: 4000 });
  expect(memory.drafts.get(key)?.error).toMatch(/HTTP 503.*saved locally/);
  expect(memory.drafts.get(key)?.error).not.toContain("internal details");
});

it("checks an empty success with a read before acknowledging the description", async () => {
  memory.drafts.set(key, { ...draft(), status: "local", remote: undefined });
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("validate-session-token") || JSON.parse(String(init.body)).reviewOnly)
      return original(url, init);
    writes++;
    return new Response(null, { status: 204 });
  }));
  await mount();
  await waitForUI(() => expect(memory.drafts.get(key)?.status).toBe("synced"), { timeout: 4000 });
  expect(writes).toBe(1);
  expect(reads).toBe(1);
});
