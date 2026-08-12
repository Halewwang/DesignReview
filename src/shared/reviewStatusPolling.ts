import { createAbortableSingleFlightByKey, createRequestIdentityKey } from "./requestControl";
import type { ReviewStatus } from "./reviewContracts";

export type ReviewStatusPayload = {
  id: string;
  status: ReviewStatus;
  submissionRound: number;
  job?: { stage: string; progress: number };
  updatedAt: string;
  changed: boolean;
};

export type ReviewStatusUnavailable = { id: string; state: "unavailable" | "missing"; changed: true };
export type ReviewStatusResponse = ReviewStatusPayload | ReviewStatusUnavailable;

export type ReviewStatusPollOutcome =
  | { changed: false }
  | { changed: true; changeId: string };

export type ReviewStatusPollingEnvironment = {
  isVisible(): boolean;
  subscribeVisibility(listener: () => void): () => void;
};

type ReviewStatusPollingOptions = {
  key: string;
  poll(signal: AbortSignal): Promise<ReviewStatusPollOutcome>;
  onChanged(): void | Promise<void>;
  onError?(error: unknown): void;
  intervalMs?: number;
  environment?: ReviewStatusPollingEnvironment;
};

const statusPollFlight = createAbortableSingleFlightByKey();
const pollingKeys = new Map<string, { subscribers: number; lastNotifiedChangeId?: string }>();

export function createReviewStatusPollingKey(scope: string, identity: { accountId?: string; token?: string }) {
  return createRequestIdentityKey(`/api/review-status/${scope}`, identity);
}

export function reviewStatusChangeId(statuses: readonly ReviewStatusResponse[]) {
  if (statuses.length === 0) return undefined;
  return statuses.map((status) => `${status.id}:${"updatedAt" in status ? status.updatedAt : status.state}`).sort().join("|");
}

export function reviewStatusTaskIds(...groups: ReadonlyArray<readonly { id: string }[]>) {
  const ids = new Set<string>();
  groups.forEach((group) => group.forEach((item) => ids.add(item.id)));
  return [...ids];
}

export async function pollVisibleReviewStatuses(input: {
  taskIds: readonly string[];
  knownUpdatedAt: Readonly<Record<string, string>>;
  signal: AbortSignal;
  request(items: Array<{ id: string; knownUpdatedAt: string }>, signal: AbortSignal): Promise<ReviewStatusResponse[]>;
}) {
  const statuses: ReviewStatusResponse[] = [];
  for (let offset = 0; offset < input.taskIds.length; offset += 200) {
    const items = input.taskIds.slice(offset, offset + 200).map((id) => ({ id, knownUpdatedAt: input.knownUpdatedAt[id] }));
    statuses.push(...await input.request(items, input.signal));
  }
  return statuses;
}

export async function pollReviewDetailStatus(input: {
  taskId: string;
  knownUpdatedAt: string;
  signal: AbortSignal;
  request(knownUpdatedAt: string, signal: AbortSignal): Promise<ReviewStatusPayload | undefined>;
}): Promise<ReviewStatusPollOutcome> {
  try {
    const status = await input.request(input.knownUpdatedAt, input.signal);
    return status ? { changed: true, changeId: `${status.id}:${status.updatedAt}` } : { changed: false };
  } catch (error) {
    const status = error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
    if (status === 404 || status === 410) return { changed: true, changeId: `${input.taskId}:unavailable:${status}` };
    throw error;
  }
}

export function startReviewStatusPolling(options: ReviewStatusPollingOptions) {
  const intervalMs = options.intervalMs ?? 10_000;
  const environment = options.environment ?? browserPollingEnvironment();
  const subscriberId = Symbol(options.key);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  const sharedKey = pollingKeys.get(options.key) ?? { subscribers: 0 };
  sharedKey.subscribers += 1;
  pollingKeys.set(options.key, sharedKey);

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = () => {
    clearTimer();
    if (stopped || !environment.isVisible()) return;
    timer = setTimeout(() => { void pollNow(); }, intervalMs);
  };

  const pollNow = async () => {
    clearTimer();
    if (stopped || running || !environment.isVisible()) return;
    running = true;
    try {
      const outcome = await statusPollFlight.run(options.key, subscriberId, options.poll);
      if (stopped || !environment.isVisible()) return;
      if (outcome.changed && outcome.changeId !== sharedKey.lastNotifiedChangeId) {
        sharedKey.lastNotifiedChangeId = outcome.changeId;
        await options.onChanged();
      }
    } catch (error) {
      if (!stopped && environment.isVisible() && !isAbortError(error)) options.onError?.(error);
    } finally {
      running = false;
      schedule();
    }
  };

  const unsubscribe = environment.subscribeVisibility(() => {
    if (!environment.isVisible()) {
      clearTimer();
      statusPollFlight.release(options.key, subscriberId);
      return;
    }
    clearTimer();
    void pollNow();
  });

  if (environment.isVisible()) void pollNow();

  return () => {
    if (stopped) return;
    stopped = true;
    clearTimer();
    statusPollFlight.release(options.key, subscriberId);
    unsubscribe();
    sharedKey.subscribers -= 1;
    if (sharedKey.subscribers === 0 && pollingKeys.get(options.key) === sharedKey) pollingKeys.delete(options.key);
  };
}

function browserPollingEnvironment(): ReviewStatusPollingEnvironment {
  if (typeof document === "undefined") {
    return { isVisible: () => true, subscribeVisibility: () => () => undefined };
  }
  return {
    isVisible: () => document.visibilityState !== "hidden",
    subscribeVisibility: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    }
  };
}

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}
