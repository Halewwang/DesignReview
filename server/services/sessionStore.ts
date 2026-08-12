import crypto from "node:crypto";
import { consumeStoreValue, deleteLegacySessionStore, listStoreKeys, mutateDirectStore, readStoreValue } from "../db.js";
import { isClientRole } from "../../src/shared/reviewContracts.js";
import type { TrustedReviewSession } from "../types.js";

type NewTrustedReviewSession = Omit<TrustedReviewSession, "tokenHash">;

type SessionAccountIndex = {
  accountId: string;
  tokenHash: string;
  expiresAt: string;
};

const tokenHashPattern = /^[a-f0-9]{64}$/;
const accountIdPattern = /^[a-z0-9][a-z0-9._-]{2,63}$/;
let sessionStoreObserver: ((operation: "create" | "read" | "consume" | "invalidate" | "legacy-purge") => void) | undefined;

export function setSessionStoreObserverForTest(observer: typeof sessionStoreObserver) {
  sessionStoreObserver = observer;
}

export function sessionKey(token: string) {
  return `session:${hashToken(token)}`;
}

export async function createSession(token: string, input: NewTrustedReviewSession): Promise<TrustedReviewSession> {
  const tokenHash = hashToken(token);
  const session = normalizeSession({ ...input, tokenHash });
  if (!session || session.tokenHash !== tokenHash) throw new Error("会话记录格式无效");
  const indexKey = sessionAccountIndexKey(session.accountId, tokenHash);
  await mutateDirectStore([sessionKey(token), indexKey], (transaction) => {
    transaction.write(sessionKey(token), session);
    transaction.write<SessionAccountIndex>(indexKey, {
      accountId: session.accountId,
      tokenHash,
      expiresAt: session.expiresAt
    });
  });
  sessionStoreObserver?.("create");
  return session;
}

export async function readSession(token: string): Promise<TrustedReviewSession | undefined> {
  sessionStoreObserver?.("read");
  const tokenHash = hashToken(token);
  const session = normalizeSession(await readStoreValue(sessionKey(token)));
  if (!session || session.tokenHash !== tokenHash || Date.parse(session.expiresAt) <= Date.now()) return undefined;
  return session;
}

export async function consumeSession(token: string): Promise<TrustedReviewSession | undefined> {
  sessionStoreObserver?.("consume");
  const tokenHash = hashToken(token);
  const consumed = await consumeStoreValue<unknown>(sessionKey(token), (value) => {
    const session = normalizeSession(value);
    return session && session.tokenHash === tokenHash ? [sessionAccountIndexKey(session.accountId, tokenHash)] : [];
  });
  const session = normalizeSession(consumed);
  if (!session || session.tokenHash !== tokenHash) return undefined;
  return session;
}

export async function invalidateAccountSessions(accountId: string): Promise<number> {
  sessionStoreObserver?.("invalidate");
  const normalizedAccountId = normalizeAccountId(accountId);
  const prefix = `session-account:${normalizedAccountId}:`;
  const indexKeys = (await listStoreKeys(prefix)).filter((key) => tokenHashPattern.test(key.slice(prefix.length)));
  for (const indexKey of indexKeys) {
    const tokenHash = indexKey.slice(prefix.length);
    await mutateDirectStore([indexKey, `session:${tokenHash}`], (transaction) => {
      transaction.delete(indexKey);
      transaction.delete(`session:${tokenHash}`);
    });
  }
  return indexKeys.length;
}

export async function purgeLegacySessionsIfInitialized(): Promise<boolean> {
  const initialized = await readStoreValue("trusted-accounts:initialized");
  if (!initialized) return false;
  sessionStoreObserver?.("legacy-purge");
  return deleteLegacySessionStore();
}

function hashToken(token: string) {
  if (typeof token !== "string" || token.length === 0) throw new Error("会话令牌格式无效");
  return crypto.createHash("sha256").update(token).digest("hex");
}

function normalizeAccountId(accountId: string) {
  const normalized = typeof accountId === "string" ? accountId.trim().toLowerCase() : "";
  if (!accountIdPattern.test(normalized)) throw new Error("账号 ID 格式无效");
  return normalized;
}

function sessionAccountIndexKey(accountId: string, tokenHash: string) {
  return `session-account:${normalizeAccountId(accountId)}:${tokenHash}`;
}

function normalizeSession(value: unknown): TrustedReviewSession | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const session = value as Partial<TrustedReviewSession>;
  if (
    typeof session.id !== "string" || !session.id
    || typeof session.tokenHash !== "string" || !tokenHashPattern.test(session.tokenHash)
    || typeof session.accountId !== "string" || !accountIdPattern.test(session.accountId)
    || !isClientRole(session.role)
    || typeof session.name !== "string" || !session.name.trim()
    || typeof session.bootstrap !== "boolean"
    || typeof session.createdAt !== "string" || !Number.isFinite(Date.parse(session.createdAt))
    || typeof session.expiresAt !== "string" || !Number.isFinite(Date.parse(session.expiresAt))
  ) return undefined;
  return session as TrustedReviewSession;
}
