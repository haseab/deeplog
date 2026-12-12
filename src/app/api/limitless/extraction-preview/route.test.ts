import { test, expect, vi } from "vitest";
import { POST } from "./route";
import { GET as history } from "../route";
test("retired integration endpoints never access the network or accept vendor credentials", async () => {
 const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
 try {
  for (const handler of [POST, history]) {
   const response = handler();
   expect(response.status).toBe(410); expect(await response.text()).toContain("Sign in to DeepLog");
  }
  expect(fetcher).not.toHaveBeenCalled();
 } finally {vi.unstubAllGlobals();}
});
