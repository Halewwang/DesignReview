import crypto from "node:crypto";

export type RequestMetricName = "auth" | "reviewRead" | "reconcile" | "serialize";
export type RequestCounterName = "sessionReads" | "reviewReads";

export type RequestMetrics = {
  requestId: string;
  mark(name: RequestMetricName, milliseconds: number): void;
  increment(name: RequestCounterName): void;
  setResponseBytes(bytes: number): void;
  serverTiming(): string;
};

export type RequestMetricsSummary = {
  requestId: string;
  totalMs: number;
  authMs: number;
  reviewReadMs: number;
  reconcileMs: number;
  serializeMs: number;
  sessionReads: number;
  reviewReads: number;
  responseBytes: number;
};

const metricNames: RequestMetricName[] = ["auth", "reviewRead", "reconcile", "serialize"];

export function createRequestMetrics(requestId: string = crypto.randomUUID()): RequestMetrics & { summary(): RequestMetricsSummary } {
  const startedAt = performance.now();
  const durations = new Map<RequestMetricName, number>(metricNames.map((name) => [name, 0]));
  const counters = new Map<RequestCounterName, number>([["sessionReads", 0], ["reviewReads", 0]]);
  let responseBytes = 0;

  const totalMs = () => nonNegativeDuration(performance.now() - startedAt);
  return {
    requestId,
    mark(name, milliseconds) {
      durations.set(name, nonNegativeDuration((durations.get(name) ?? 0) + milliseconds));
    },
    increment(name) {
      counters.set(name, (counters.get(name) ?? 0) + 1);
    },
    setResponseBytes(bytes) {
      responseBytes = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
    },
    serverTiming() {
      return [
        ...metricNames.map((name) => `${name};dur=${formatDuration(durations.get(name) ?? 0)}`),
        `total;dur=${formatDuration(totalMs())}`
      ].join(", ");
    },
    summary() {
      return {
        requestId,
        totalMs: totalMs(),
        authMs: durations.get("auth") ?? 0,
        reviewReadMs: durations.get("reviewRead") ?? 0,
        reconcileMs: durations.get("reconcile") ?? 0,
        serializeMs: durations.get("serialize") ?? 0,
        sessionReads: counters.get("sessionReads") ?? 0,
        reviewReads: counters.get("reviewReads") ?? 0,
        responseBytes
      };
    }
  };
}

function nonNegativeDuration(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function formatDuration(value: number) {
  return nonNegativeDuration(value).toFixed(1);
}
