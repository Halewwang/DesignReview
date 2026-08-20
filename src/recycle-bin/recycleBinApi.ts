import type { ClientRole, ReviewStatus } from "../shared/reviewContracts.js";

export type RecycleBinItem = {
  id: string;
  title: string;
  deletedAt: string;
  purgeAfter: string;
  deletedByName: string;
  deletedByRole: Extract<ClientRole, "设计师" | "部门负责人" | "管理员">;
  previousStatus: ReviewStatus;
  updatedAt: string;
};

export type RecycleProjectInput = {
  reason: string;
  expectedUpdatedAt: string;
};

export type RecycleProjectResponse = {
  projectId: string;
  deletedAt: string;
  purgeAfter: string;
  updatedAt: string;
  alreadyRecycled: boolean;
};

export type RestoreProjectResponse = {
  id: string;
  status: Exclude<ReviewStatus, "recycled">;
  updatedAt: string;
  requiresNewFinalShare: boolean;
};

export type RecycleBinRequest = <T>(path: string, options?: { method?: string; body?: unknown }) => Promise<T>;

export function createRecycleBinApi(request: RecycleBinRequest) {
  return {
    list: () => request<RecycleBinItem[]>("/api/recycle-bin"),
    recycle: (projectId: string, input: RecycleProjectInput) => request<RecycleProjectResponse>(`/api/reviews/${encodeURIComponent(projectId)}/recycle`, {
      method: "POST",
      body: input
    }),
    restore: (item: Pick<RecycleBinItem, "id" | "updatedAt">) => request<RestoreProjectResponse>(`/api/recycle-bin/${encodeURIComponent(item.id)}/restore`, {
      method: "POST",
      body: { expectedUpdatedAt: item.updatedAt }
    })
  };
}
