import { deepLogFrontendHost } from "./frontend-runtime";

/** Verify the owner session, or defer to the authenticated embedding host. */
export async function verifyAutomationAccess(): Promise<boolean> {
  try {
    const verify = deepLogFrontendHost().verifyAutomationAccess;
    if (verify) return await verify() === true;
    const response = await fetch("/api/auth/session", {
      credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return false;
    const session = await response.json();
    return session?.authenticated === true;
  } catch { return false; }
}
