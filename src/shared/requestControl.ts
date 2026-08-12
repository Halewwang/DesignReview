export type SingleFlightRunner = <T>(key: string, operation: () => Promise<T>) => Promise<T>;

type RequestIdentity = {
  token?: string;
  accessCode?: string;
  role?: string;
  userId?: string;
  name?: string;
};

export function createRequestIdentityKey(url: string, identity: RequestIdentity) {
  return JSON.stringify([
    url,
    identity.token ?? "",
    identity.accessCode ?? "",
    identity.role ?? "",
    identity.userId ?? "",
    identity.name ?? ""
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
