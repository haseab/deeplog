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
    expect(options.map(option => option.textContent)).toContain("Sharing");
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
