import type { ClientRole, ReviewStatus } from "../shared/reviewContracts";

export function canMutateEvidenceIssues(
  role: ClientRole,
  status: ReviewStatus,
  submissionRound: number,
  selectedRound: number
) {
  if (submissionRound !== selectedRound) return false;
  return (role === "部门负责人" && status === "department_review")
    || (role === "运营" && status === "operation_review");
}
