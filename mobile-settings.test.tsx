// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AppSettings } from "./src/components/app-settings";

vi.mock("./src/contexts/encryption-context", () => ({ useEncryptionContext: () => ({ isE2EEEnabled: false, isLockedOut: () => false }) }));
vi.mock("./src/lib/automation-access", () => ({ verifyAutomationAccess: async () => false }));

it("opens the mobile section menu by touch and switches panels without closing Settings", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const tap = async (element: HTMLElement) => act(async () => {
    for (const type of ["pointerdown", "pointerup"]) {
      element.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType: "touch" }));
    }
    element.click();
  });
  try {
    await act(async () => root.render(<AppSettings />));
    await tap(host.querySelector('[aria-label="Settings"]')!);
    const picker = document.querySelector<HTMLElement>('[aria-label="Settings section"]')!;
    await tap(picker);
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map(option => option.textContent)).toContain("Shared tracking");
    expect(options.map(option => option.textContent)).not.toContain("History links");
    await tap(options.find(option => option.textContent === "API Keys")!);
    expect(document.querySelector('[role="dialog"] h3')?.textContent).toBe("API Keys");
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    await tap(picker);
    await tap(document.querySelector('[role="option"]')!);
    expect(document.querySelector('[role="dialog"] h3')?.textContent).toBe("General");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("separates tracked entries from read-only history in the owner sidebar and mobile picker", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetcher = vi.fn(async (path: string) => Response.json(path.endsWith("/shares") ? [] : null));
  vi.stubGlobal("fetch", fetcher);
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AppSettings />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Settings"]')!.click());
    const select = async (label: string) => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Settings sections"] button')];
      const button = buttons.find(item => item.textContent === label)!;
      await act(async () => button.click());
      expect(button.getAttribute("aria-current")).toBe("page");
      expect(document.querySelector('[aria-label="Settings section"]')?.textContent).toContain(label);
    };
    await select("Shared tracking");
    expect(document.body.textContent).toContain("Create invite link");
    expect(document.body.textContent).not.toContain("Create read-only link");
    expect(fetcher.mock.calls.some(([path]) => path.endsWith("/shares"))).toBe(false);
    await select("History links");
    expect(document.body.textContent).toContain("Create read-only link");
    expect(document.body.textContent).not.toContain("Create invite link");
    expect(document.body.textContent).toContain("Existing links");
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem("toggl_session_token");
    vi.unstubAllGlobals();
  }
});
