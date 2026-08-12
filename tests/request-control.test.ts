import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLatestRequestController, createRequestIdentityKey, createSingleFlightByKey } from "../src/shared/requestControl";
import { createReviewStatusPollingKey, pollReviewDetailStatus, pollVisibleReviewStatuses, reviewStatusTaskIds, startReviewStatusPolling } from "../src/shared/reviewStatusPolling";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("createSingleFlightByKey", () => {
  it("coalesces repeated polling while the same request is still running", async () => {
    const run = createSingleFlightByKey();
    const pending = deferred<string>();
    let calls = 0;

    const first = run("review-1", () => {
      calls += 1;
      return pending.promise;
    });
    const second = run("review-1", () => {
      calls += 1;
      return Promise.resolve("unexpected");
    });

    expect(second).toBe(first);
    expect(calls).toBe(1);

    pending.resolve("done");
    await expect(first).resolves.toBe("done");
  });

  it("allows a fresh poll after completion or failure", async () => {
    const run = createSingleFlightByKey();
    let calls = 0;

    await expect(run("review-1", async () => {
      calls += 1;
      return "first";
    })).resolves.toBe("first");
    await expect(run("review-1", async () => {
      calls += 1;
      throw new Error("temporary");
    })).rejects.toThrow("temporary");
    await expect(run("review-1", async () => {
      calls += 1;
      return "recovered";
    })).resolves.toBe("recovered");

    expect(calls).toBe(3);
  });

  it("does not let an older request clear a newer request for another key", async () => {
    const run = createSingleFlightByKey();
    const oldRequest = deferred<string>();
    const currentRequest = deferred<string>();
    let currentCalls = 0;

    const oldPromise = run("review-1", () => oldRequest.promise);
    const currentPromise = run("review-2", () => {
      currentCalls += 1;
      return currentRequest.promise;
    });

    oldRequest.resolve("old");
    await expect(oldPromise).resolves.toBe("old");

    const duplicateCurrent = run("review-2", () => {
      currentCalls += 1;
      return Promise.resolve("unexpected");
    });
    expect(duplicateCurrent).toBe(currentPromise);
    expect(currentCalls).toBe(1);

    currentRequest.resolve("current");
    await expect(currentPromise).resolves.toBe("current");
  });

  it("keeps every request key single-flight while users switch away and back", async () => {
    const run = createSingleFlightByKey();
    const firstTask = deferred<string>();
    const secondTask = deferred<string>();
    let firstTaskCalls = 0;

    const firstPromise = run("review-1", () => {
      firstTaskCalls += 1;
      return firstTask.promise;
    });
    const secondPromise = run("review-2", () => secondTask.promise);
    const repeatedFirstPromise = run("review-1", () => {
      firstTaskCalls += 1;
      return Promise.resolve("unexpected");
    });

    expect(repeatedFirstPromise).toBe(firstPromise);
    expect(firstTaskCalls).toBe(1);

    firstTask.resolve("first");
    secondTask.resolve("second");
    await expect(firstPromise).resolves.toBe("first");
    await expect(secondPromise).resolves.toBe("second");
  });
});

describe("createRequestIdentityKey", () => {
  it("separates trusted accounts requesting the same URL", () => {
    const designer = createRequestIdentityKey("/api/reviews", {
      token: "token-a",
      accountId: "designer-1"
    });
    const operator = createRequestIdentityKey("/api/reviews", {
      token: "token-b",
      accountId: "operator-1"
    });

    expect(operator).not.toBe(designer);
  });

  it("separates bearer sessions even when they request the same URL", () => {
    const first = createRequestIdentityKey("/api/reviews", {
      token: "token-a",
      accountId: "designer-1"
    });
    const second = createRequestIdentityKey("/api/reviews", {
      token: "token-b",
      accountId: "designer-1"
    });

    expect(second).not.toBe(first);
  });
});

describe("createLatestRequestController", () => {
  it.each(["A-first", "B-first"])("keeps A current across an A to B to A switch when %s resolves", async (order) => {
    const execute = createLatestRequestController();
    const requestA = deferred<string>();
    const requestB = deferred<string>();
    const successes: string[] = [];
    const finishes: string[] = [];
    let aCalls = 0;

    const firstA = execute("A", () => {
      aCalls += 1;
      return requestA.promise;
    }, {
      onSuccess: (value) => successes.push(`old-${value}`),
      onFinish: () => finishes.push("old-A")
    });
    const middleB = execute("B", () => requestB.promise, {
      onSuccess: (value) => successes.push(value),
      onFinish: () => finishes.push("B")
    });
    const currentA = execute("A", () => {
      aCalls += 1;
      return Promise.resolve("unexpected");
    }, {
      onSuccess: (value) => successes.push(value),
      onFinish: () => finishes.push("current-A")
    });

    expect(aCalls).toBe(1);
    if (order === "A-first") {
      requestA.resolve("A");
      await Promise.resolve();
      requestB.resolve("B");
    } else {
      requestB.resolve("B");
      await Promise.resolve();
      requestA.resolve("A");
    }

    await Promise.all([firstA, middleB, currentA]);
    expect(successes).toEqual(["A"]);
    expect(finishes).toEqual(["current-A"]);
  });

  it("lets the latest request report a failure and finish exactly once", async () => {
    const execute = createLatestRequestController();
    const errors: string[] = [];
    let finishes = 0;

    await execute("A", async () => {
      throw new Error("temporary");
    }, {
      onError: (error) => errors.push(error instanceof Error ? error.message : "unknown"),
      onFinish: () => { finishes += 1; }
    });

    expect(errors).toEqual(["temporary"]);
    expect(finishes).toBe(1);
  });
});

describe("startReviewStatusPolling", () => {
  let visible = true;
  let visibilityListeners = new Set<() => void>();

  beforeEach(() => {
    vi.useFakeTimers();
    visible = true;
    visibilityListeners = new Set();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function environment() {
    return {
      isVisible: () => visible,
      subscribeVisibility: (listener: () => void) => {
        visibilityListeners.add(listener);
        return () => visibilityListeners.delete(listener);
      }
    };
  }

  function setVisible(next: boolean) {
    visible = next;
    visibilityListeners.forEach((listener) => listener());
  }

  it("pauses in a hidden tab and polls immediately when the tab becomes visible", async () => {
    visible = false;
    const poll = vi.fn(async () => ({ changed: false } as const));
    const stop = startReviewStatusPolling({ key: "hidden:account-a:task-a", poll, onChanged: vi.fn(), environment: environment() });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(poll).not.toHaveBeenCalled();

    setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(1);
    stop();
  });

  it("polls immediately when a visible dashboard or detail subscription starts", async () => {
    const poll = vi.fn(async () => ({ changed: false } as const));
    const stop = startReviewStatusPolling({ key: "initial:account-a:task-a", poll, onChanged: vi.fn(), environment: environment() });

    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(1);
    stop();
  });

  it("aborts an in-flight project poll on hide or unmount", async () => {
    const signals: AbortSignal[] = [];
    const stop = startReviewStatusPolling({
      key: "abort:account-a:task-a",
      poll: (signal) => {
        signals.push(signal);
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        }, { once: true }));
      },
      onChanged: vi.fn(),
      environment: environment()
    });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    setVisible(false);
    expect(signals[0].aborted).toBe(true);
    await Promise.resolve();

    setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    stop();
    expect(signals[1].aborted).toBe(true);
  });

  it("keeps a shared request alive until the last same-key subscriber is hidden or unmounted", async () => {
    const signals: AbortSignal[] = [];
    const poll = (signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<{ changed: false }>((_resolve, reject) => signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true }));
    };
    const firstStop = startReviewStatusPolling({ key: "shared-abort:account-a:task-a", poll, onChanged: vi.fn(), environment: environment() });
    const secondStop = startReviewStatusPolling({ key: "shared-abort:account-a:task-a", poll, onChanged: vi.fn(), environment: environment() });

    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);
    firstStop();
    expect(signals[0].aborted).toBe(false);
    secondStop();
    expect(signals[0].aborted).toBe(true);
  });

  it("never overlaps polls for one account and project", async () => {
    const first = deferred<{ changed: false }>();
    const poll = vi.fn(() => first.promise);
    const stop = startReviewStatusPolling({ key: "single:account-a:task-a", poll, onChanged: vi.fn(), environment: environment() });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(poll).toHaveBeenCalledTimes(1);

    first.resolve({ changed: false });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(poll).toHaveBeenCalledTimes(2);
    stop();
  });

  it("coalesces simultaneous pollers for the same account and project", async () => {
    const pending = deferred<{ changed: true; changeId: string }>();
    const poll = vi.fn(() => pending.promise);
    const onChanged = vi.fn();
    const firstStop = startReviewStatusPolling({ key: "shared:account-a:task-a", poll, onChanged, environment: environment() });
    const secondStop = startReviewStatusPolling({ key: "shared:account-a:task-a", poll, onChanged, environment: environment() });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(poll).toHaveBeenCalledTimes(1);

    pending.resolve({ changed: true, changeId: "task-a:revision-2" });
    await Promise.resolve();
    await Promise.resolve();
    expect(onChanged).toHaveBeenCalledTimes(1);
    firstStop();
    secondStop();
  });

  it("does not reload for unchanged status and reloads each changed revision exactly once", async () => {
    const outcomes: Array<{ changed: false } | { changed: true; changeId: string }> = [
      { changed: false },
      { changed: true, changeId: "task-a:revision-2" },
      { changed: true, changeId: "task-a:revision-2" },
      { changed: true, changeId: "task-a:revision-3" }
    ];
    const onChanged = vi.fn(async () => undefined);
    const stop = startReviewStatusPolling({
      key: "changes:account-a:task-a",
      poll: vi.fn(async () => outcomes.shift() ?? { changed: false as const }),
      onChanged,
      environment: environment()
    });

    await vi.advanceTimersByTimeAsync(40_000);
    expect(onChanged).toHaveBeenCalledTimes(2);
    stop();
  });

  it("isolates polling identities by account, session, task, and dashboard batch", () => {
    const taskA = createReviewStatusPollingKey("task:task-a", { accountId: "account-a", token: "token-a" });
    const taskB = createReviewStatusPollingKey("task:task-b", { accountId: "account-a", token: "token-a" });
    const otherAccount = createReviewStatusPollingKey("task:task-a", { accountId: "account-b", token: "token-b" });
    const dashboard = createReviewStatusPollingKey("dashboard:task-a,task-b", { accountId: "account-a", token: "token-a" });

    expect(new Set([taskA, taskB, otherAccount, dashboard]).size).toBe(4);
  });

  it("deduplicates only the task IDs actually rendered by dashboard groups and pagination", () => {
    expect(reviewStatusTaskIds(
      [{ id: "priority" }, { id: "shared" }],
      [{ id: "pipeline" }, { id: "shared" }],
      [{ id: "reference" }],
      [{ id: "ledger-page-one" }]
    )).toEqual(["priority", "shared", "pipeline", "reference", "ledger-page-one"]);
  });

  it("chunks more than 200 visible dashboard projects and merges changed items once", async () => {
    const ids = Array.from({ length: 401 }, (_, index) => `task-${index + 1}`);
    const requestSizes: number[] = [];

    const statuses = await pollVisibleReviewStatuses({
      taskIds: ids,
      knownUpdatedAt: Object.fromEntries(ids.map((id) => [id, "2099-08-12T00:00:00.000Z"])),
      signal: new AbortController().signal,
      request: async (items) => {
        requestSizes.push(items.length);
        return items.slice(0, 1).map(({ id }) => ({ id, status: "ai_reviewing" as const, submissionRound: 1, updatedAt: "2099-08-12T00:00:01.000Z", changed: true as const }));
      }
    });

    expect(requestSizes).toEqual([200, 200, 1]);
    expect(statuses.map((status) => status.id)).toEqual(["task-1", "task-201", "task-401"]);
  });

  it.each([404, 410])("turns detail status %s into one unavailable change instead of swallowing it", async (status) => {
    const outcome = await pollReviewDetailStatus({
      taskId: "task-a",
      knownUpdatedAt: "2099-08-12T00:00:00.000Z",
      signal: new AbortController().signal,
      request: async () => { throw Object.assign(new Error("unavailable"), { status }); }
    });

    expect(outcome).toEqual({ changed: true, changeId: `task-a:unavailable:${status}` });
  });
});
