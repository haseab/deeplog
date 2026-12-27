/** Pure reconciliation rules shared by the browser and API. Never use wall clocks to pick a winner. */
export function compareDescription(base: string, local: string, remote: string) {
  if (remote === local) return "synced";
  if (remote === base) return "upload";
  return "conflict";
}

export interface DescriptionDraft {
  key: string;
  account: string;
  entryId: number;
  base: string;
  local: string;
  revision: number;
  updatedAt: number;
  status: "local" | "conflict" | "error" | "synced";
  remote?: string;
  deleted?: boolean;
  deletionConfirmed?: boolean;
  matchingEntry?: { entryId: number; start: string };
  // Original entry time allows timeline navigation after deletion in Toggl.
  start?: string;
  error?: string;
  connectionLost?: boolean;
  // Kept before sending, so an ambiguous timeout can be reconciled on the next attempt.
  sent?: string;
  // Retain uncertain attempts until an acknowledgement, including newer typing.
  uncertainUploads?: string[];
  owner?: string;
  attempts?: number;
  retryAt?: number;
}
/** Resolved comparisons wait for explicit review; only unsent changes need background work. */
export function needsDescriptionUpload(draft: DescriptionDraft, now = Date.now()): boolean {
  return (draft.status === "local" || draft.status === "error") && (draft.retryAt ?? 0) <= now;
}

export interface DescriptionCheck {
  remote?: string;
  deleted: boolean;
  deletionConfirmed?: boolean;
  matchingEntry?: { entryId: number; start: string };
  start?: string;
}

/** Refresh evidence without choosing between differing descriptions or discarding edits. */
export function refreshDescriptionConflict(current: DescriptionDraft, shown: DescriptionDraft, check: DescriptionCheck, decode?: (value: string, id: number) => string): DescriptionDraft {
  if (current.revision !== shown.revision || current.local !== shown.local || current.status !== "conflict") return current;
  if (!check.deleted && check.remote !== undefined && (current.local === check.remote || !!decode && sameDescription(current.local, check.remote, current.entryId, decode))) {
    return { ...acknowledgeDraft(current, shown, check.remote, decode), status: "synced", deleted: false, deletionConfirmed: false, matchingEntry: undefined, start: check.start ?? current.start };
  }
  return { ...current, remote: check.remote, deleted: check.deleted, deletionConfirmed: !!check.deletionConfirmed, matchingEntry: check.matchingEntry, start: check.start ?? current.start, error: undefined };
}
export interface DescriptionHistory {
  key: string;
  account: string;
  entryId: number;
  local: string;
  remote?: string;
  at: number;
}

/** A new edit supersedes the known conflict; the server still checks this base. */
export function resolveEditedDescription(draft: DescriptionDraft): DescriptionDraft {
  if (draft.status !== "conflict" || draft.deleted || draft.remote === undefined) return draft;
  return {
    ...draft,
    base: draft.remote,
    status: "local",
    remote: undefined,
    sent: undefined,
    uncertainUploads: undefined,
    error: undefined,
    attempts: 0,
    retryAt: undefined,
  };
}

export function acknowledgeDraft(current: DescriptionDraft, sent: DescriptionDraft, remote: string, decode?: (value: string, id: number) => string): DescriptionDraft {
  if (current.key !== sent.key) return current;
  // A conflict can appear in another tab while this request is in flight.
  // The returned value is evidence of success only for text it actually matches.
  // A space typed during an earlier save may be the start of another word.
  const sameEdit = current.revision === sent.revision && current.local === sent.local;
  const matched = current.local === remote ||
    !!decode && sameDescription(current.local, remote, current.entryId, decode, sameEdit);
  return {
    ...current,
    local: matched ? remote : current.local,
    base: remote,
    status: matched ? "synced" : current.status === "conflict" ? "conflict" : "local",
    attempts: 0,
    retryAt: undefined,
    sent: undefined,
    uncertainUploads: undefined,
    error: undefined,
    remote: !matched && current.status === "conflict" ? remote : undefined,
    matchingEntry: matched ? undefined : current.matchingEntry,
    deleted: matched ? false : current.deleted,
    deletionConfirmed: matched ? false : current.deletionConfirmed,
  };
}

/** Keep recovery evidence if a retry also loses its response. Oldest evidence
 * is bounded; dropping it can only yield a conflict, never an unsafe overwrite. */
export function prepareDescriptionUpload(draft: DescriptionDraft): DescriptionDraft {
  return {
    ...draft, sent: draft.local,
    uncertainUploads: [...new Set([...(draft.uncertainUploads ?? []), ...(draft.sent !== undefined ? [draft.sent] : []), draft.local])].slice(-16),
  };
}

// Compare only within this entry, after authenticated decryption. Ignore only
// ordinary spaces at the very end. Keep the server's write precondition exact.
export function sameDescription(local: string, remote: string | undefined, id: number,
  decode: (value: string, id: number) => string, ignoreTrailingSpaces = true) {
  if (remote === undefined) return false;
  if (remote === local) return true;
  try {
    const left = decode(local, id);
    const right = decode(remote, id);
    return left === right || (ignoreTrailingSpaces && left.replace(/ +$/, "") === right.replace(/ +$/, ""));
  } catch { return false; }
}
