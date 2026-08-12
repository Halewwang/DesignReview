import type { ReviewStatus } from "../shared/reviewContracts";
import { reviewTimeline, reviewTimelineLabelKeys, type ReviewTimelineStageState } from "../shared/reviewFlow";

type Translate = (key: string) => string;

const defaultStateLabels: Record<ReviewTimelineStageState, string> = {
  complete: "Complete",
  active: "Current",
  idle: "Pending",
  blocked: "Blocked"
};

export type ReviewFlowRailProps = {
  status: ReviewStatus;
  hasCurrentResult: boolean;
  job?: { status?: string; stage?: string };
  t: Translate;
};

export function aiReviewProgressStep(stage?: string) {
  if (stage === "preparing" || stage === "exporting") return 1;
  if (stage === "analyzing") return 2;
  if (stage === "reporting") return 3;
  return 0;
}

export function ReviewFlowRail({ status, hasCurrentResult, job, t }: ReviewFlowRailProps) {
  return (
    <nav className="review-flow-rail" aria-label={t("Primary workflow")}>
      {reviewTimeline(status, { hasCurrentResult, jobStatus: job?.status, jobStage: job?.stage }).map((stage, index) => (
        <div className={`review-flow-step ${stage.state}`} key={stage.key}>
          <span>{index + 1}</span>
          <strong>{t(reviewTimelineLabelKeys[stage.key])}</strong>
          <em>{t(stage.stateLabelKey ?? defaultStateLabels[stage.state])}</em>
        </div>
      ))}
    </nav>
  );
}
