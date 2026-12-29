/**
 * Sync Queue Manager
 *
 * Handles queueing of operations on time entries with temporary IDs.
 * Ensures operations are executed in order after the real ID is received from the server.
 * Prevents race conditions where edits happen before entry creation completes.
 */

import type { EntryMutations } from "./entry-mutations";

export type OperationType =
  | 'UPDATE_DESCRIPTION'
  | 'UPDATE_PROJECT'
  | 'UPDATE_TAGS'
  | 'UPDATE_TIME'
  | 'UPDATE_DURATION'
  | 'UPDATE_BULK'
  | 'DELETE'
  | 'STOP'
  | 'COMBINE';

export type SyncStatus = 'pending' | 'syncing' | 'synced' | 'error';

export interface QueuedOperation {
  type: OperationType;
  tempId: number;
  payload: Record<string, unknown>;
  retryCount: number;
  timestamp: number;
  execute: (realId: number) => Promise<void>;
  onBlocked?: (error: unknown) => void;
}

export interface OperationResult {
  success: boolean;
  error?: string;
}

/**
 * Manager for queuing and executing operations on time entries
 */
export class SyncQueueManager {
  // Map of temp ID -> array of queued operations
  private queue: Map<number, QueuedOperation[]> = new Map();

  // Map of temp ID -> real ID (once known)
  private idMap: Map<number, number> = new Map();

  // Server snapshots omit tempId. Keep the original React key for this
  // queue's lifetime, independently of redirects from combined entries.
  private readonly createdKeys = new Map<number, number>();

  entryKey(entry: { id: number; tempId?: number }): number {
    return entry.tempId ?? this.createdKeys.get(entry.id) ?? entry.id;
  }

  // Map of entry ID -> sync status
  private syncStatusMap: Map<number, SyncStatus> = new Map();

  private readonly flushing = new Map<number, Promise<OperationResult[]>>();

  /**
   * Check if an ID is a temporary ID (negative number)
   */
  isTempId(id: number): boolean {
    return id < 0;
  }

  /**
   * Get the real ID for a temp ID, if known
   */
  getRealId(tempId: number): number | null {
    if(!this.idMap.has(tempId))return null;
    const seen=new Set<number>();let id=tempId;
    while(this.idMap.has(id)&&!seen.has(id)){seen.add(id);id=this.idMap.get(id)!;}
    return id;
  }

  /**
   * Register a mapping from temp ID to real ID
   * This also moves all queued operations from temp ID to real ID
   */
  registerIdMapping(tempId: number, realId: number): void {
    if (tempId === realId) return;
    this.idMap.set(tempId, realId);
    if (this.isTempId(tempId) && realId > 0) this.createdKeys.set(realId, tempId);

    // Move queued operations from temp ID to real ID key
    const queuedOps = this.queue.get(tempId);
    if (queuedOps && queuedOps.length > 0) {
      // Update the tempId field in each operation to reference the real ID
      queuedOps.forEach(op => {
        op.tempId = realId;
      });
      // Re-key the queue map to use real ID instead of temp ID
      const destination = this.queue.get(realId);
      if (destination && this.flushing.has(realId)) destination.push(...queuedOps);
      else this.queue.set(realId, [...queuedOps,...(destination??[])]);
      this.queue.delete(tempId);
    }

    // Move sync status from temp ID to real ID
    const tempStatus = this.syncStatusMap.get(tempId);
    if (tempStatus) {
      this.syncStatusMap.set(realId, tempStatus === 'pending' ? 'syncing' : tempStatus);
      this.syncStatusMap.delete(tempId);
    } else {
      this.setSyncStatus(realId, 'syncing');
    }
  }

  /**
   * Add an operation to the queue for a temp ID
   */
  queueOperation(operation: QueuedOperation): void {
    // Each callback owns its captured input. Merging payload objects without
    // merging callbacks silently lost fields and commit notifications.
    const id = this.getRealId(operation.tempId) ?? operation.tempId;
    const operations = this.queue.get(id) ?? [];
    operations.push(operation);
    this.queue.set(id, operations);
    this.setSyncStatus(id, "pending");
  }

  private readonly splitPreviews = new Set<number>();

  beginSplitPreview(id: number) {
    this.splitPreviews.add(id);
  }

  submitSplitPreview(id: number) {
    this.splitPreviews.delete(id);
  }

  // Called only after the reserved split was successfully cancelled.
  cancelSplitPreview(id: number): boolean {
    if (!this.splitPreviews.delete(id)) return false;
    this.clearSyncStatus(id);
    return this.queue.delete(id);
  }

  queueEdit(operation: QueuedOperation, mutations: EntryMutations): void {
    this.queueOperation(operation);
    // Typed names and recent-timer selections belong to the unsent segment.
    // Other commands still commit their prerequisite immediately.
    if (this.splitPreviews.has(operation.tempId) &&
        (operation.type === "UPDATE_DESCRIPTION" || operation.type === "UPDATE_BULK")) return;
    mutations.commit([operation.tempId]);
  }

  flushOperations(tempId: number, realId: number): Promise<OperationResult[]> {
    const running = this.flushing.get(realId);
    if (running) return running;
    const work = Promise.resolve().then(async () => {
      const results: OperationResult[] = [];
      const key = this.queue.has(realId) ? realId : tempId;
      const operations = this.queue.get(key);
      this.setSyncStatus(realId, "syncing");
      while (operations?.length && this.queue.get(key) === operations) {
        const operation = operations[0];
        try {
          await operation.execute(realId);
          operations.shift();
          results.push({ success: true });
        } catch (error) {
          // Transport owns retry policy and request identity. Never replay a
          // provider write here or let later changes overtake an unknown save.
          if (this.queue.get(key) !== operations) return [{ success: false }];
          this.setSyncStatus(realId, "error");
          results.push({ success: false, error: error instanceof Error ? error.message : "Save failed" });
          for (const blocked of operations.slice(1)) blocked.onBlocked?.(error);
          this.queue.set(key, operations.filter(item => !item.onBlocked));
          return results;
        }
      }
      if (this.queue.get(key) === operations) this.queue.delete(key);
      this.setSyncStatus(realId, "synced");
      return results;
    }).finally(() => this.flushing.delete(realId));
    this.flushing.set(realId, work);
    return work;
  }

  /**
   * Get sync status for an entry (works with both temp and real IDs)
   */
  getSyncStatus(id: number): SyncStatus {
    // If it's a temp ID, check if we have a real ID mapping
    if (this.isTempId(id)) {
      const realId = this.getRealId(id);
      if (realId) {
        return this.syncStatusMap.get(realId) ?? 'synced';
      }
      // Check if there are queued operations
      const hasQueuedOps = this.queue.has(id) && this.queue.get(id)!.length > 0;
      return hasQueuedOps ? 'pending' : 'synced';
    }

    return this.syncStatusMap.get(id) ?? 'synced';
  }

  /**
   * Set sync status for an entry
   */
  setSyncStatus(id: number, status: SyncStatus): void {
    this.syncStatusMap.set(id, status);
  }

  /**
   * Clear sync status for an entry
   */
  clearSyncStatus(id: number): void {
    this.syncStatusMap.delete(id);
  }

  /**
   * Check if an entry has pending operations
   */
  hasPendingOperations(id: number): boolean {
    // Check if there are operations queued under this ID (temp or real)
    if (this.queue.has(id) && this.queue.get(id)!.length > 0) {
      return true;
    }

    // If this is a real ID, check if it was mapped from a temp ID
    if (!this.isTempId(id)) {
      for (const [, realId] of this.idMap.entries()) {
        if (realId === id && this.queue.has(realId) && this.queue.get(realId)!.length > 0) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Retry failed operations for an entry
   */
  async retryFailedOperations(id: number): Promise<OperationResult[]> {
    // Operations are now stored under the real ID after registerIdMapping

    const operations = this.queue.get(id);
    if (!operations || operations.length === 0) {
      return [];
    }



    // Find the temp ID that maps to this real ID (for logging purposes)
    let tempId: number = id;
    for (const [tId, rId] of this.idMap.entries()) {
      if (rId === id) {
        tempId = tId;
        break;
      }
    }

    // Flush operations again
    return this.flushOperations(tempId, id);
  }

  /**
   * Clear all queued operations (useful for cleanup/reset)
   */
  clear(): void {
    this.splitPreviews.clear();
    this.queue.clear();
    this.idMap.clear();
    this.createdKeys.clear();
    this.syncStatusMap.clear();
  }

  /**
   * Get queue size for debugging
   */
  getQueueSize(): number {
    let total = 0;
    for (const ops of this.queue.values()) {
      total += ops.length;
    }
    return total;
  }

  /**
   * Get debug info
   */
  getDebugInfo(): {
    queueSize: number;
    idMappings: number;
    syncStatuses: number;
    queuedEntries: number[];
  } {
    return {
      queueSize: this.getQueueSize(),
      idMappings: this.idMap.size,
      syncStatuses: this.syncStatusMap.size,
      queuedEntries: Array.from(this.queue.keys()),
    };
  }
}

// Create a singleton instance for the app
export const syncQueue = new SyncQueueManager();
