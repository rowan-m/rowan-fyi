import type { FetchLike } from "./_types";

export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

/**
 * Checks whether an unknown thrown value represents an aborted operation.
 */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Executes a fetch with a bounded timeout combined with an optional caller AbortSignal.
 */
export function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  init: Omit<RequestInit, "signal"> = {},
): Promise<Response> {
  signal?.throwIfAborted();
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  return fetchFn(url, { ...init, signal: combinedSignal });
}

export type ConcurrencyLimiter = <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/**
 * Creates a semaphore-style limiter backed by an O(1) Set queue for FIFO dispatch and abort removal.
 */
export function createConcurrencyLimiter(maxConcurrent: number): ConcurrencyLimiter {
  const limit = Math.max(1, maxConcurrent);
  let activeCount = 0;
  const queue = new Set<() => void>();

  const next = () => {
    if (activeCount >= limit) return;
    const first = queue.values().next();
    if (!first.done) {
      queue.delete(first.value);
      first.value();
    }
  };

  return <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }

    return new Promise<T>((resolve, reject) => {
      const execute = () => {
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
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
          if (queue.delete(runQueued)) {
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          }
        };
        const runQueued = () => {
          signal?.removeEventListener("abort", onAbort);
          execute();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        queue.add(runQueued);
      }
    });
  };
}
