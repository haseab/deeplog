/** One network boundary for every entry mutation, including callers without a UI queue. */
export class EntryWriteOrder {
  private tails = new Map<string, Promise<unknown>>();
  run<T>(account: string, execute: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.tails.get(account) ?? Promise.resolve();
    const run = async () => {
      signal?.throwIfAborted();
      const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
      // The device/account namespace is shared by tabs. The lock covers the
      // write AND its acknowledgement, not just dispatch. No lease timeout can
      // let an uncertain request be overtaken by a later write.
      if (locks) return locks.request(`deeplog-entry-writes:${account}`, { mode: "exclusive", ...(signal ? { signal } : {}) }, execute);
      return execute();
    };
    const result = previous.catch(() => {}).then(run);
    this.tails.set(account, result);
    void result.finally(() => { if (this.tails.get(account) === result) this.tails.delete(account); }).catch(() => {});
    return result;
  }
}
export const entryWriteOrder = new EntryWriteOrder();
let fallbackSequence=0;
/** Called under the account write lock, shared by every entry endpoint. */
export function nextEntryOperationSequence(namespace:string):number {
  if(typeof localStorage==="undefined")return ++fallbackSequence;
  const key=`deeplog.entry-operation-sequence.v1:${namespace}`;
  const sequence=Number(localStorage.getItem(key)??0)+1;
  if(!Number.isSafeInteger(sequence)||sequence<=0)throw new Error("The local operation sequence is invalid. Your draft is retained.");
  localStorage.setItem(key,String(sequence));return sequence;
}

export class EntryDependencyError extends Error {
  readonly code = "DEEPLOG_OPERATION_DEPENDENCY";
  constructor(readonly predecessor: unknown) {
    while (predecessor instanceof EntryDependencyError) predecessor = predecessor.predecessor;
    super(`The earlier entry change did not save. This dependent action was not sent.${predecessor instanceof Error ? " " + predecessor.message : ""}`, { cause: predecessor });
  }
}
export function isDefinitiveRejection(error: unknown): boolean {
  const value = error as { definitive?: boolean; cause?: unknown; predecessor?: unknown } | null;
  if (error instanceof EntryDependencyError) return isDefinitiveRejection(error.predecessor);
  return value?.definitive === true;
}
