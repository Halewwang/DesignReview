import { mutateDirectStore, readStoreValue, StoreConflictError, writeStoreValue } from "../db.js";
import type { PublicTrustedAccount, Role, TrustedAccount } from "../types.js";
import { isClientRole } from "../../src/shared/reviewContracts.js";

const accountKeyPrefix = "account:";
const reservedAccountId = "admin";
const accountIdPattern = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const trustedAccountsInitializedKey = "trusted-accounts:initialized";

export type TrustedAccountsInitialization = {
  initializedAt: string;
  accountId: string;
};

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
  const account = newTrustedAccount(input);
  try {
    await writeStoreValue(trustedAccountKey(account.id), account, { expectedUpdatedAt: undefined });
  } catch (error) {
    if (isStoreConflict(error)) throw new TrustedAccountExistsError();
    throw error;
  }
  return account;
}

export async function hasActiveTrustedAdministrator() {
  return (await listTrustedAccounts()).some((account) => account.active && account.role === "管理员");
}

export async function trustedAccountsInitialized() {
  return Boolean(await readStoreValue<TrustedAccountsInitialization>(trustedAccountsInitializedKey));
}

export async function createFirstTrustedAdministrator(input: CreateTrustedAccountInput): Promise<TrustedAccount> {
  const account = newTrustedAccount({ ...input, role: "管理员", active: true });
  if (await hasActiveTrustedAdministrator()) throw new Error("已存在启用的可信管理员帐户");
  const marker: TrustedAccountsInitialization = { initializedAt: new Date().toISOString(), accountId: account.id };
  await mutateDirectStore([trustedAccountKey(account.id), trustedAccountsInitializedKey], (transaction) => {
    if (transaction.read<TrustedAccountsInitialization>(trustedAccountsInitializedKey)) {
      throw new Error("可信帐户已完成初始化");
    }
    if (transaction.read<TrustedAccount>(trustedAccountKey(account.id))) throw new TrustedAccountExistsError();
    transaction.write(trustedAccountKey(account.id), account);
    transaction.write(trustedAccountsInitializedKey, marker);
  });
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
  if (current.updatedAt !== expectedUpdatedAt) throw new StoreConflictError();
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

function newTrustedAccount(input: CreateTrustedAccountInput): TrustedAccount {
  const id = normalizeAccountId(input.id);
  if (id === reservedAccountId) throw new Error("admin 是保留的 bootstrap 帐户 ID");
  const timestamp = new Date().toISOString();
  return normalizeTrustedAccount({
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
