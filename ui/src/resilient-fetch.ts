// resilientFetch: fetch that survives a Render free-tier cold start. No React, no SDK, no Node API: the Studio client, the
// dashboard page and the tests all import it.
//
//   - Each attempt is cut off after 45 s (ATTEMPT_TIMEOUT_MS).
//   - A failed attempt (network error, per-attempt timeout, HTTP 502/503/504) is retried up to 3 times, waiting 3 s, 6 s, then 10 s.
//   - Any other HTTP status (2xx, 4xx, 500) is returned at once. A 502/503/504 that survives the last retry is returned as it is,
//     so the caller reports the real status.
//   - The caller's AbortSignal wins: an abort is never retried and also interrupts a backoff wait.
//   - The timeout covers the wait for the response headers only. A streaming body (the resurrection SSE feed) is not cut off here.
//
// Retrying replays the same request, so use it for idempotent calls. Every Lazarus Studio call the dashboard makes is one.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const RETRY_DELAYS_MS: readonly number[] = [3_000, 6_000, 10_000];
export const ATTEMPT_TIMEOUT_MS = 45_000;
/** An attempt still waiting after this long is treated as a cold start and switches the wake banner on. */
export const SLOW_ATTEMPT_MS = 5_000;
/** Statuses a Render edge proxy returns while the service behind it is still starting. */
export const RETRYABLE_STATUSES: readonly number[] = [502, 503, 504];
export const WAKE_MESSAGE = "Waking up Kiro Crew Mission Control...";

export interface ResilientFetchOptions {
  /** Wait before each retry; its length is the retry count. Default `[3000, 6000, 10000]`. */
  readonly retryDelaysMs?: readonly number[];
  /** Cut-off per attempt. Default 45 000 ms. */
  readonly timeoutMs?: number;
  /** Delay after which a pending attempt counts as a cold start. Default 5 000 ms. */
  readonly slowAfterMs?: number;
  /** The fetch to call. Default: the global `fetch`. */
  readonly fetch?: FetchLike;
  /** The backoff wait. Default: a timer that rejects when `signal` aborts. Tests pass an instant one. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Thrown when every attempt hit the per-attempt timeout. Its `name` is `TimeoutError`. */
export class FetchTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    readonly attempts: number
  ) {
    super(`no answer within ${Math.round(timeoutMs / 1000)} s${attempts > 1 ? ` on each of ${attempts} attempts` : ""}`);
    this.name = "TimeoutError";
  }
}

// ---------------------------------------------------------------------------
// Wake state: true while any request is waiting out a cold start. The dashboard shows WAKE_MESSAGE while it is true.
// ---------------------------------------------------------------------------
const wakingRequests = new Set<object>();
const listeners = new Set<() => void>();

/** True while at least one request is retrying or has waited longer than SLOW_ATTEMPT_MS. */
export const isWaking = (): boolean => wakingRequests.size > 0;

/** Subscribes to changes of `isWaking()` (the shape `useSyncExternalStore` expects). Returns the unsubscribe function. */
export function subscribeWaking(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setWaking(request: object, on: boolean): void {
  const before = isWaking();
  if (on) wakingRequests.add(request);
  else wakingRequests.delete(request);
  if (before !== isWaking()) for (const listener of [...listeners]) listener();
}

// ---------------------------------------------------------------------------
const abortError = (): Error => new DOMException("The operation was aborted.", "AbortError");

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The longest a resilientFetch call can spend before it returns or throws: every attempt plus every backoff wait. */
export function resilientBudgetMs(options: Pick<ResilientFetchOptions, "retryDelaysMs" | "timeoutMs"> = {}): number {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  return (delays.length + 1) * (options.timeoutMs ?? ATTEMPT_TIMEOUT_MS) + delays.reduce((sum, d) => sum + d, 0);
}

export async function resilientFetch(input: string, init: RequestInit = {}, options: ResilientFetchOptions = {}): Promise<Response> {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const timeoutMs = options.timeoutMs ?? ATTEMPT_TIMEOUT_MS;
  const slowAfterMs = options.slowAfterMs ?? SLOW_ATTEMPT_MS;
  const doFetch: FetchLike = options.fetch ?? ((url, opts) => fetch(url, opts));
  const sleep = options.sleep ?? defaultSleep;
  const caller = init.signal ?? undefined;
  const me = {};
  try {
    for (let attempt = 0; ; attempt++) {
      if (caller?.aborted) throw abortError();
      const controller = new AbortController();
      let timedOut = false;
      const onCallerAbort = (): void => controller.abort();
      caller?.addEventListener("abort", onCallerAbort, { once: true });
      const cutoff = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const slow = setTimeout(() => setWaking(me, true), slowAfterMs);
      let response: Response | undefined;
      let failure: unknown;
      try {
        response = await doFetch(input, { ...init, signal: controller.signal });
      } catch (err: unknown) {
        if (caller?.aborted) throw err;
        failure = timedOut ? new FetchTimeoutError(timeoutMs, attempt + 1) : err;
      } finally {
        clearTimeout(cutoff);
        clearTimeout(slow);
      }
      const retryable = response === undefined || RETRYABLE_STATUSES.includes(response.status);
      // The caller's abort listener stays on a returned response, so aborting still cancels a body that is streaming.
      if (!retryable || attempt >= delays.length) {
        if (response !== undefined) return response;
        caller?.removeEventListener("abort", onCallerAbort);
        throw failure;
      }
      caller?.removeEventListener("abort", onCallerAbort);
      void response?.body?.cancel().catch(() => undefined);
      setWaking(me, true);
      await sleep(delays[attempt] ?? 0, caller);
    }
  } finally {
    setWaking(me, false);
  }
}
