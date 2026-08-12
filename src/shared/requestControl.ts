export type SingleFlightRunner = <T>(key: string, operation: () => Promise<T>) => Promise<T>;

export type AbortableSingleFlightRunner = {
  run<T>(key: string, subscriber: symbol, operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  release(key: string, subscriber: symbol): void;
};

type RequestIdentity = {
  token?: string;
  accountId?: string;
};

export function createRequestIdentityKey(url: string, identity: RequestIdentity) {
  return JSON.stringify([
    url,
    identity.accountId ?? "",
    identity.token ?? "",
  ]);
}

export function createSingleFlightByKey(): SingleFlightRunner {
  const activeByKey = new Map<string, Promise<unknown>>();

  return function run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const active = activeByKey.get(key);
    if (active) return active as Promise<T>;

    let promise: Promise<T>;
    try {
      promise = operation();
    } catch (error) {
      promise = Promise.reject(error);
    }
    activeByKey.set(key, promise);

    const clear = () => {
      if (activeByKey.get(key) === promise) activeByKey.delete(key);
    };
    void promise.then(clear, clear);

    return promise;
  };
}

export function createAbortableSingleFlightByKey(): AbortableSingleFlightRunner {
  const activeByKey = new Map<string, { controller: AbortController; subscribers: Set<symbol>; promise: Promise<unknown> }>();

  return {
    run<T>(key: string, subscriber: symbol, operation: (signal: AbortSignal) => Promise<T>) {
      const active = activeByKey.get(key);
      if (active) {
        active.subscribers.add(subscriber);
        return active.promise as Promise<T>;
      }
      const controller = new AbortController();
      const subscribers = new Set([subscriber]);
      let promise: Promise<T>;
      try {
        promise = operation(controller.signal);
      } catch (error) {
        promise = Promise.reject(error);
      }
      const entry = { controller, subscribers, promise };
      activeByKey.set(key, entry);
      const clear = () => {
        if (activeByKey.get(key) === entry) activeByKey.delete(key);
      };
      void promise.then(clear, clear);
      return promise;
    },
    release(key: string, subscriber: symbol) {
      const active = activeByKey.get(key);
      if (!active) return;
      active.subscribers.delete(subscriber);
      if (active.subscribers.size === 0) active.controller.abort();
    }
  };
}

type LatestRequestHandlers<T> = {
  onStart?: () => void;
  onSuccess?: (value: T) => void;
  onError?: (error: unknown) => void;
  onFinish?: () => void;
};

export function createLatestRequestController() {
  const runSingleFlight = createSingleFlightByKey();
  let latestRequestId = 0;

  return async function execute<T>(key: string, operation: () => Promise<T>, handlers: LatestRequestHandlers<T> = {}) {
    const requestId = ++latestRequestId;
    handlers.onStart?.();
    try {
      const value = await runSingleFlight(key, operation);
      if (requestId === latestRequestId) handlers.onSuccess?.(value);
    } catch (error) {
      if (requestId === latestRequestId) handlers.onError?.(error);
    } finally {
      if (requestId === latestRequestId) handlers.onFinish?.();
    }
  };
}
