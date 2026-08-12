import { describe, expect, it } from "vitest";
import { createLatestRequestController, createRequestIdentityKey, createSingleFlightByKey } from "../src/shared/requestControl";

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
  it("separates legacy access-code sessions by role and identity", () => {
    const designer = createRequestIdentityKey("/api/reviews", {
      accessCode: "shared-code",
      role: "设计师",
      userId: "designer-1",
      name: "Hale"
    });
    const operator = createRequestIdentityKey("/api/reviews", {
      accessCode: "shared-code",
      role: "运营",
      userId: "operator-1",
      name: "Yman"
    });

    expect(operator).not.toBe(designer);
  });

  it("separates bearer sessions even when they request the same URL", () => {
    const first = createRequestIdentityKey("/api/reviews", {
      token: "token-a",
      role: "设计师",
      userId: "designer-1",
      name: "Hale"
    });
    const second = createRequestIdentityKey("/api/reviews", {
      token: "token-b",
      role: "设计师",
      userId: "designer-1",
      name: "Hale"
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
