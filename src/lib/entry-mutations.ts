// Reserve at the time of an optimistic action, before its undo timer expires.
import { recordSyncDiagnostic } from "./sync-diagnostics";
import { traceSaveStage } from "./save-trace";
import { EntryDependencyError, isDefinitiveRejection } from "./entry-operation-order";
export type EntryOperationOptions = {
  kind?: "edit" | "start" | "stop" | "split" | "combine" | "delete" | "bulk" | "recover";
  rebaseAfterRejection?: boolean;
  creates?: number[];
  requires?: number[];
  onRejected?: (error: unknown, dependency: boolean) => void;
};
let mutationSequence = 0;
// Shared by actions which can change which entry is running, even before its ID exists.
export const CURRENT_TIMER_RESOURCE = Number.MIN_SAFE_INTEGER;
// A dependent action commits the predecessor and waits for its acknowledgement.
export type EntryMutation<T> = {
  completion: Promise<T>;
  run: () => Promise<T>;
  cancel: () => boolean;
};

export class EntryMutations {
  private tails = new Map<number, EntryMutation<unknown>>();
  private aliases = new Map<number, number>();
  private pending = new Set<EntryMutation<unknown>>();
  private failedIdentities = new Map<number, unknown>();
  private preparations = new Set<(ids:number[])=>void>();
  private preparing = false;
  prepareWith(prepare:(ids:number[])=>void) { this.preparations.add(prepare);return()=>{this.preparations.delete(prepare);}; }
  withoutPreparation<T>(run:()=>T):T {
    const previous=this.preparing;this.preparing=true;
    try{return run();}finally{this.preparing=previous;}
  }

  private key(id: number): number {
    const seen=new Set<number>();
    while(this.aliases.has(id)&&!seen.has(id)){seen.add(id);id=this.aliases.get(id)!;}
    return id;
  }

  identify(tempId: number, realId: number): void {
    recordSyncDiagnostic({ event: "mutation.identified", entryId: realId, fields: { tempId, realId } });
    // Keep queued and newly issued commands attached to the same identity.
    this.aliases.set(realId, this.key(tempId));
    this.failedIdentities.delete(tempId);
  }
  redirect(removedId: number, keptId: number): void {
    const from=this.key(removedId),to=this.key(keptId);
    if(from!==to)this.aliases.set(from,to);
    this.aliases.set(removedId,to);
  }

  reserve<T>(ids: number[], execute: () => Promise<T>, onStart?: () => void, options: EntryOperationOptions = {}): EntryMutation<T> {
    if(!this.preparing)this.withoutPreparation(()=>{for(const prepare of this.preparations)prepare(ids);});
    const keys = [...new Set(ids.map(id => this.key(id)))];
    const predecessors = new Map(keys.map(id => [id, this.tails.get(id)]));
    const previous = [...new Set(predecessors.values())].filter(Boolean) as EntryMutation<unknown>[];
    const operationId = `mutation-${++mutationSequence}`;
    const log = (event: string) => {
      for (const entryId of ids.filter(id => id !== CURRENT_TIMER_RESOURCE)) recordSyncDiagnostic({ event, entryId, fields: { operationId, kind: options.kind ?? "edit", predecessors: previous.length, queueKey: this.key(entryId) } });
    };
    log("mutation.reserved");
    let resolveCompletion!: (value: T | PromiseLike<T>) => void;
    let rejectCompletion!: (error: unknown) => void;
    const completion = new Promise<T>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    void completion.catch(() => {});
    let started = false;
    let cancelled = false;
    let promise: Promise<T> | undefined;
    const cleanup = () => {
      this.pending.delete(operation);
      for (const id of keys) if (this.tails.get(id) === operation) this.tails.delete(id);
    };
    const operation: EntryMutation<T> = {
      completion,
      run: () => {
        if (!promise) {
          started = true;
          onStart?.();
          const finishWait = traceSaveStage("mutation.dependencies", { entryId: ids[0], count: previous.length });
          promise = Promise.allSettled(previous.map(op => op.run())).then(results => {
            finishWait();
            if (cancelled) throw new Error("Earlier entry change was undone");
            // A successful rebased start does not make a failed split child
            // exist. Identity dependencies survive intervening soft barriers.
            const required=options.requires??ids.filter(id=>id!==CURRENT_TIMER_RESOURCE&&!options.creates?.includes(id));
            const missing=required.find(id=>this.failedIdentities.has(id));
            if(missing!==undefined)throw new EntryDependencyError(this.failedIdentities.get(missing));
            const rejected = results.find(result => result.status === "rejected");
            if (rejected?.status === "rejected") {
              // Explicit recovery checks the saved/request state itself. Still
              // wait for prior work, but let that check run after any failure.
              if (options.kind !== "recover" && (!options.rebaseAfterRejection || !isDefinitiveRejection(rejected.reason))) throw new EntryDependencyError(rejected.reason);
              log("mutation.rebased");
            }
            log("mutation.started");
            return execute();
          }).then(value => { for(const id of options.creates??[])this.failedIdentities.delete(id);log("mutation.succeeded"); return value; }, error => {
            for(const id of options.creates??[])this.failedIdentities.set(id,error);
            finishWait("failed"); log(error instanceof EntryDependencyError ? "mutation.blocked" : "mutation.failed");
            try { options.onRejected?.(error, error instanceof EntryDependencyError); }
            catch { log("mutation.rollback-failed"); }
            throw error;
          }).finally(cleanup);
          // Deferred operations can fail before their caller awaits them.
          void promise.then(resolveCompletion, rejectCompletion);
        }
        return promise;
      },
      cancel: () => {
        if (started || cancelled) return false;
        cancelled = true;
        for(const id of options.creates??[])this.failedIdentities.set(id,new Error("The creation was undone."));
        log("mutation.cancelled");
        this.pending.delete(operation);
        for (const id of keys) {
          if (this.tails.get(id) !== operation) continue;
          const predecessor = predecessors.get(id);
          if (predecessor && this.pending.has(predecessor)) this.tails.set(id, predecessor);
          else this.tails.delete(id);
        }
        return true;
      },
    };
    this.pending.add(operation);
    for (const id of keys) this.tails.set(id, operation);
    // Commit predecessors immediately so an earlier Undo cannot invalidate
    // the optimistic state used to construct this action.
    for (const predecessor of previous) void predecessor.run().catch(() => {});
    return operation;
  }

  commit(ids: number[]): void {
    for (const id of ids) void this.tails.get(this.key(id))?.run().catch(() => {});
  }

  run<T>(ids: number[], execute: () => Promise<T>, options: EntryOperationOptions = {}): Promise<T> {
    return this.reserve(ids, execute, undefined, options).run();
  }
}

// Shared by the timeline and the description draft worker in this browser.
export const entryMutations = new EntryMutations();
