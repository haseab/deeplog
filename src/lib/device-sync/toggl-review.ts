import { pendingOperations, retireOperation, type Operation } from "./operation-store";

// Use the write journal as the durable source. Short-lived hints also cover
// successful neighbors of a failed alignment.
const recent = new Map<string, Map<number, number>>();
const limit = 6;
export function reviewTogglRows(account: string, ids: number[]) {
  if (!account.startsWith("toggl:")) return;
  const rows = recent.get(account) ?? new Map<number, number>();
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    rows.delete(id);
    rows.set(id, Date.now() + 120_000);
  }
  while (rows.size > limit) rows.delete(rows.keys().next().value!);
  recent.set(account, rows);
}

export function reviewable(op: Operation) {
  return op.account.startsWith("toggl:") && op.phase !== "queued" &&
    (op.kind === "combine" || op.kind === "delete") &&
    op.targets.length === (op.kind === "combine" ? 2 : 1);
}

export async function timelineReview(account: string) {
  const operations = (await pendingOperations(account).catch(() => []))
    .filter(op => reviewable(op) && op.phase === "checking");
  const rows = recent.get(account);
  const ids = new Set<number>();
  for (const op of operations) {
    if (new Set([...ids, ...op.targets]).size > limit) break;
    for (const id of op.targets) ids.add(id);
  }
  for (const [id, until] of rows ?? []) {
    if (until <= Date.now()) rows?.delete(id);
    else if (ids.size < limit) ids.add(id);
  }

  return {
    ids: [...ids].join(","),
    async complete(response: Response) {
      // Resolve the read-back task only. Never accept or delete a draft,
      // replay a mutation, or infer success from a missing Analytics row.
      const checked = new Set((response.headers.get("x-deeplog-checked") ?? "").split(",").map(Number));
      const matched = new Set((response.headers.get("x-deeplog-matched") ?? "").split(",").map(Number));
      for (const id of ids) {
        if (matched.has(id)) rows?.delete(id);
        else if (checked.has(id) && !rows?.has(id)) reviewTogglRows(account, [id]);
      }
      for (const op of operations) {
        if (op.targets.every(id => ids.has(id) && checked.has(id))) await retireOperation(op).catch(() => undefined);
      }
    },
  };
}
