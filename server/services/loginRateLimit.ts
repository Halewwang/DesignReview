import crypto from "node:crypto";
import { deleteStoreValue, listStoreKeys, mutateDirectStore, readStoreValue } from "../db.js";

type LoginRateRecord = {
  count: number;
  windowStartedAt: number;
  expiresAt: number;
};

const windowMs = 15 * 60 * 1000;
const maximumFailures = 5;
const keyPrefix = "login-rate:";
let reservationCount = 0;

export class LoginRateLimitError extends Error {
  code = "LOGIN_RATE_LIMIT" as const;
  retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("登录尝试过多，请稍后重试");
    this.name = "LoginRateLimitError";
    this.retryAfterSeconds = Math.max(1, retryAfterSeconds);
  }
}

export async function reserveLoginAttempt(accountId: string, networkAddress: string, timestamp = Date.now()) {
  const key = loginRateKey(accountId, networkAddress);
  await mutateDirectStore([key], (transaction) => {
    const current = normalizeRecord(transaction.read(key));
    const active = current && current.expiresAt > timestamp
      ? current
      : { count: 0, windowStartedAt: timestamp, expiresAt: timestamp + windowMs };
    if (active.count >= maximumFailures) {
      throw new LoginRateLimitError(Math.ceil((active.expiresAt - timestamp) / 1000));
    }
    transaction.write<LoginRateRecord>(key, { ...active, count: active.count + 1 });
  });
  reservationCount += 1;
  if (reservationCount % 64 === 0) void purgeExpiredLoginRateLimits(timestamp, 100).catch(() => undefined);
}

export async function resetLoginAttempts(accountId: string, networkAddress: string) {
  await deleteStoreValue(loginRateKey(accountId, networkAddress));
}

export async function purgeExpiredLoginRateLimits(timestamp = Date.now(), limit = 100) {
  const keys = (await listStoreKeys(keyPrefix)).slice(0, Math.max(0, limit));
  let removed = 0;
  for (const key of keys) {
    const record = normalizeRecord(await readStoreValue(key));
    if (!record || record.expiresAt <= timestamp) {
      if (await deleteStoreValue(key) !== undefined) removed += 1;
    }
  }
  return removed;
}

export function loginRateKey(accountId: string, networkAddress: string) {
  const normalizedAccountId = typeof accountId === "string" ? accountId.trim().toLowerCase().slice(0, 256) : "";
  const networkPrefix = normalizeNetworkPrefix(networkAddress);
  const fingerprint = crypto.createHash("sha256").update(`${normalizedAccountId}|${networkPrefix}`).digest("hex");
  return `${keyPrefix}${fingerprint}`;
}

function normalizeNetworkPrefix(value: string) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "unknown";
  const ipv4 = normalized.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1];
  if (ipv4) return ipv4.split(".").slice(0, 3).join(".");
  if (normalized.includes(":")) return normalized.split(":").slice(0, 4).join(":");
  return "unknown";
}

function normalizeRecord(value: unknown): LoginRateRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Partial<LoginRateRecord>;
  if (!Number.isInteger(record.count) || (record.count ?? 0) < 0 || !Number.isFinite(record.windowStartedAt) || !Number.isFinite(record.expiresAt)) return undefined;
  return record as LoginRateRecord;
}
