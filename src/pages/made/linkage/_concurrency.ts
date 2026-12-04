/**
 * Checks whether an unknown thrown value represents an aborted operation.
 */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Throws an AbortError immediately if the provided AbortSignal is already aborted.
 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

/**
 * Waits for `ms` milliseconds while honoring an optional AbortSignal.
 */
export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type ConcurrencyLimiter = <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/**
 * Creates a semaphore-style limiter that bounds concurrent async operations.
 */
export function createConcurrencyLimiter(maxConcurrent: number): ConcurrencyLimiter {
  const limit = Math.max(1, maxConcurrent);
  let activeCount = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    if (activeCount >= limit) return;
    const start = queue.shift();
    if (start) {
      start();
    }
  };

  return <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (signal?.aborted) {
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }

    return new Promise<T>((resolve, reject) => {
      const execute = () => {
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          next();
          return;
        }

        activeCount++;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            activeCount--;
            next();
          });
      };

      if (activeCount < limit) {
        execute();
      } else {
        const onAbort = () => {
          const idx = queue.indexOf(runQueued);
          if (idx !== -1) {
            queue.splice(idx, 1);
            reject(new DOMException("Aborted", "AbortError"));
          }
        };
        const runQueued = () => {
          signal?.removeEventListener("abort", onAbort);
          execute();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        queue.push(runQueued);
      }
    });
  };
}
