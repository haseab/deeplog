import { expect, it } from "vitest";
import { entrySyncStatus } from "./entry-sync-status";
import type { SyncStatus } from "@/types";

const row = { id: 41, syncStatus: "syncing" as const };

it("stays quiet after an acknowledged create clears its success indicator", () => {
  const statuses = new Map<number, SyncStatus>([[row.id, "synced"]]);
  expect(entrySyncStatus(row, statuses)).toBe("synced");
  statuses.delete(row.id);
  expect(entrySyncStatus(row, statuses)).toBeUndefined();
});

it.each(["pending", "syncing", "error"] as const)("keeps a newer %s mutation visible", status => {
  expect(entrySyncStatus({ ...row, syncStatus: "synced" }, new Map([[row.id, status]]))).toBe(status);
});

it("preserves owned bulk and active recovery overlays", () => {
  expect(entrySyncStatus({ ...row, bulkLocked: true, syncStatus: "pending" }, new Map([[row.id, "synced"]]))).toBe("pending");
  expect(entrySyncStatus({ ...row, recoverySaving: true }, new Map())).toBe("syncing");
  expect(entrySyncStatus({ ...row, recoverySaving: true }, new Map([[row.id, "error"]]))).toBe("error");
  expect(entrySyncStatus({ ...row, recoverySaving: false }, new Map())).toBeUndefined();
});
