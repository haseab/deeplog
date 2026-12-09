// A single app process may receive several start requests when multiple Undo
// toasts expire together. Keep each user's stop-then-create transaction in
// order so two requests cannot both observe the same current timer.
const shared=globalThis as typeof globalThis & {deeplogTimerStarts?:Map<number,Promise<void>>};
const startQueues=shared.deeplogTimerStarts??=new Map<number,Promise<void>>();

export async function serializeTimerStart<T>(
  userId: number,
  operation: () => Promise<T>
): Promise<T> {
  const previous = startQueues.get(userId) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const queuedGate = previous.catch(() => undefined).then(() => currentGate);
  startQueues.set(userId, queuedGate);

  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    releaseCurrent();
    if (startQueues.get(userId) === queuedGate) {
      startQueues.delete(userId);
    }
  }
}

