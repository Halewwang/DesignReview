import type { ClientRole } from "../shared/reviewContracts.js";

export type PublicTrustedAccount = {
  id: string;
  displayName: string;
  role: ClientRole;
  active: boolean;
  legacyAliases: string[];
  createdAt: string;
  updatedAt: string;
  createdById: string;
};

export type OwnershipMigrationReport = {
  scannedTasks: number;
  mappedTasks: number;
  alreadyMappedTasks: number;
  unresolvedTasks: Array<{ taskId: string; legacyOwner: string; reason: "no_match" | "ambiguous" }>;
};

export type OwnershipMigrationPreview = {
  scanId: string;
  expiresAt: string;
  report: OwnershipMigrationReport;
};

export type AccountAdminApi = {
  listAccounts(): Promise<PublicTrustedAccount[]>;
  createAccount(input: { id: string; displayName: string; role: ClientRole; accessCode: string; legacyAliases: string[] }): Promise<PublicTrustedAccount>;
  updateAccount(id: string, input: { displayName?: string; role?: ClientRole; active?: boolean; legacyAliases?: string[]; expectedUpdatedAt: string }): Promise<PublicTrustedAccount>;
  resetAccessCode(id: string, input: { accessCode: string; expectedUpdatedAt: string }): Promise<PublicTrustedAccount>;
  previewOwnershipMigration(): Promise<OwnershipMigrationPreview>;
  applyOwnershipMigration(scanId: string): Promise<OwnershipMigrationReport>;
};

type AccountAdminRequest = <T>(path: string, options?: { method?: string; body?: unknown }) => Promise<T>;

export function createAccountAdminApi(request: AccountAdminRequest): AccountAdminApi {
  return {
    async listAccounts() {
      return (await request<{ accounts: PublicTrustedAccount[] }>("/api/accounts")).accounts;
    },
    async createAccount(input) {
      return (await request<{ account: PublicTrustedAccount }>("/api/accounts", { method: "POST", body: input })).account;
    },
    async updateAccount(id, input) {
      return (await request<{ account: PublicTrustedAccount }>(`/api/accounts/${encodeURIComponent(id)}`, { method: "PATCH", body: input })).account;
    },
    async resetAccessCode(id, input) {
      return (await request<{ account: PublicTrustedAccount }>(`/api/accounts/${encodeURIComponent(id)}/reset-access-code`, { method: "POST", body: input })).account;
    },
    async previewOwnershipMigration() {
      return request<OwnershipMigrationPreview>("/api/accounts/ownership-migration/dry-run", { method: "POST", body: {} });
    },
    async applyOwnershipMigration(scanId) {
      return (await request<{ report: OwnershipMigrationReport }>("/api/accounts/ownership-migration/apply", { method: "POST", body: { scanId } })).report;
    }
  };
}
