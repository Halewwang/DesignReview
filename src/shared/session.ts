import { isClientRole, type ClientRole } from "./reviewContracts.js";

export type { ClientRole } from "./reviewContracts.js";

export type StoredSession = {
  token: string;
  accountId: string;
  role: ClientRole;
  name: string;
  expiresAt: string;
};

export function normalizeStoredSession(value: unknown): StoredSession | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Partial<StoredSession>;
  if (!isClientRole(input.role)) return null;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const token = typeof input.token === "string" ? input.token.trim() : "";
  const accountId = typeof input.accountId === "string" ? input.accountId.trim().toLowerCase() : "";
  const expiresAt = typeof input.expiresAt === "string" ? input.expiresAt.trim() : "";
  if (!name || !token || !accountId || !expiresAt || !Number.isFinite(Date.parse(expiresAt))) return null;

  return { token, accountId, role: input.role, name, expiresAt };
}
