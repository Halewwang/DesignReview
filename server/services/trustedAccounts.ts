import { readStoreValue, writeStoreValue } from "../db.js";
import type { PublicTrustedAccount, Role, TrustedAccount } from "../types.js";
import { isClientRole } from "../../src/shared/reviewContracts.js";

const accountKeyPrefix = "account:";
const reservedAccountId = "admin";
const accountIdPattern = /^[a-z0-9][a-z0-9._-]{2,63}$/;

export type CreateTrustedAccountInput = {
  id: string;
  displayName: string;
  role: Role;
  active?: boolean;
  accessCodeHash: string;
  legacyAliases?: string[];
  createdById: string;
};

export type UpdateTrustedAccountInput = Partial<Pick<TrustedAccount, "displayName" | "role" | "active" | "accessCodeHash" | "legacyAliases">>;

export class TrustedAccountExistsError extends Error {
  code = "ACCOUNT_EXISTS" as const;

  constructor() {
    super("可信帐户 ID 已存在");
    this.name = "TrustedAccountExistsError";
  }
}

export class TrustedAccountNotFoundError extends Error {
  code = "ACCOUNT_NOT_FOUND" as const;

  constructor() {
    super("可信帐户不存在");
    this.name = "TrustedAccountNotFoundError";
  }
}

export function trustedAccountKey(accountId: string) {
  return `${accountKeyPrefix}${normalizeAccountId(accountId)}`;
}

export function normalizeAccountId(value: string) {
  const normalized = value.trim().toLowerCase();
  if (!accountIdPattern.test(normalized)) throw new Error("帐户 ID 格式无效");
  return normalized;
}

export function publicTrustedAccount(account: TrustedAccount): PublicTrustedAccount {
  const { accessCodeHash: _accessCodeHash, ...publicAccount } = account;
  return publicAccount;
}

export async function createTrustedAccount(input: CreateTrustedAccountInput): Promise<TrustedAccount> {
  const id = normalizeAccountId(input.id);
  if (id === reservedAccountId) throw new Error("admin 是保留的 bootstrap 帐户 ID");
  const timestamp = new Date().toISOString();
  const account = normalizeTrustedAccount({
    id,
    displayName: input.displayName,
    role: input.role,
    active: input.active ?? true,
    accessCodeHash: input.accessCodeHash,
    legacyAliases: input.legacyAliases ?? [],
    createdAt: timestamp,
    updatedAt: timestamp,
    createdById: input.createdById
  });
  try {
    await writeStoreValue(trustedAccountKey(id), account, { expectedUpdatedAt: undefined });
  } catch (error) {
    if (isStoreConflict(error)) throw new TrustedAccountExistsError();
    throw error;
  }
  return account;
}

export async function readTrustedAccount(accountId: string): Promise<TrustedAccount | undefined> {
  return readStoreValue<TrustedAccount>(trustedAccountKey(accountId));
}

export async function listTrustedAccounts(): Promise<TrustedAccount[]> {
  const { listStoreKeys } = await import("../db.js");
  const keys = await listStoreKeys(accountKeyPrefix);
  const accounts = (await Promise.all(keys.map((key) => readStoreValue<TrustedAccount>(key)))).filter((account): account is TrustedAccount => Boolean(account));
  return accounts.sort((left, right) => (
    left.displayName.localeCompare(right.displayName, "en", { sensitivity: "base" }) || left.id.localeCompare(right.id)
  ));
}

export async function updateTrustedAccount(
  accountId: string,
  updates: UpdateTrustedAccountInput,
  expectedUpdatedAt: string
): Promise<TrustedAccount> {
  const id = normalizeAccountId(accountId);
  const current = await readStoreValue<TrustedAccount>(trustedAccountKey(id));
  if (!current) throw new TrustedAccountNotFoundError();
  if (current.updatedAt !== expectedUpdatedAt) {
    const error = new Error("存储记录已被其他操作更新，请刷新后重试");
    Object.assign(error, { code: "STORE_CONFLICT" });
    throw error;
  }
  const next = normalizeTrustedAccount({
    ...current,
    ...updates,
    id,
    createdAt: current.createdAt,
    updatedAt: nextUpdatedAt(current.updatedAt),
    createdById: current.createdById
  });
  await writeStoreValue(trustedAccountKey(id), next, { expectedUpdatedAt });
  return next;
}

function normalizeTrustedAccount(account: TrustedAccount): TrustedAccount {
  const displayName = normalizeDisplayName(account.displayName);
  if (!isClientRole(account.role)) throw new Error("帐户角色无效");
  if (typeof account.active !== "boolean") throw new Error("帐户状态无效");
  if (typeof account.accessCodeHash !== "string" || !account.accessCodeHash.trim()) throw new Error("帐户访问码摘要无效");
  if (typeof account.createdById !== "string" || !account.createdById.trim()) throw new Error("创建者 ID 无效");
  const legacyAliases = normalizeAliases(account.legacyAliases);
  return { ...account, id: normalizeAccountId(account.id), displayName, legacyAliases };
}

function normalizeDisplayName(value: string) {
  if (typeof value !== "string") throw new Error("帐户名称无效");
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > 120) throw new Error("帐户名称无效");
  return normalized;
}

function normalizeAliases(value: string[]) {
  if (!Array.isArray(value)) throw new Error("帐户别名无效");
  const aliases = value.map((alias) => {
    if (typeof alias !== "string") throw new Error("帐户别名无效");
    const normalized = alias.trim().replace(/\s+/g, " ").toLowerCase();
    if (!normalized || normalized.length > 160) throw new Error("帐户别名无效");
    return normalized;
  });
  if (new Set(aliases).size !== aliases.length) throw new Error("帐户别名重复");
  return aliases;
}

function nextUpdatedAt(previous: string) {
  const candidate = Date.now();
  const previousTime = Date.parse(previous);
  return new Date(Number.isFinite(previousTime) && candidate <= previousTime ? previousTime + 1 : candidate).toISOString();
}

function isStoreConflict(error: unknown) {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "STORE_CONFLICT");
}
