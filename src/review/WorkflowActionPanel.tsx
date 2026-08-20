import React, { FormEvent, useState } from "react";
import type { ClientRole, ReviewStatus } from "../shared/reviewContracts";
import type { InternalReviewActions } from "./internalReviewApi";

export type OpenReviewReturn = {
  id: string;
  kind: "design_revision" | "review_supplement";
  fromStage: ReviewStatus;
  targetStage: ReviewStatus | "designer";
  resumeStage?: ReviewStatus;
  reason: string;
  status: "open" | "resolved" | "cancelled";
};

type Translate = (key: string, values?: Record<string, string | number>) => string;

export function CurrentRoundBusinessActions({ children, selectedRound, submissionRound }: {
  submissionRound: number;
  selectedRound: number;
  children: React.ReactNode;
}) {
  return selectedRound === submissionRound ? <>{children}</> : null;
}

export type WorkflowActionPanelProps = {
  role: ClientRole;
  status: ReviewStatus;
  submissionRound: number;
  selectedRound: number;
  openReturn?: OpenReviewReturn;
  hasMustFix?: boolean;
  actions: Pick<InternalReviewActions, "appendOperationReview" | "workflowAction">;
  onChanged: () => void;
  t: Translate;
};

export function WorkflowActionPanel(props: WorkflowActionPanelProps) {
  const { role, status, submissionRound, selectedRound, openReturn } = props;
  const draftBoundary = JSON.stringify({
    role,
    status,
    submissionRound,
    selectedRound,
    openReturn: openReturn ? {
      id: openReturn.id,
      kind: openReturn.kind,
      fromStage: openReturn.fromStage,
      targetStage: openReturn.targetStage,
      resumeStage: openReturn.resumeStage ?? null,
      reason: openReturn.reason,
      status: openReturn.status
    } : null
  });
  return <WorkflowActionPanelState key={draftBoundary} {...props} />;
}

function WorkflowActionPanelState({
  role,
  status,
  submissionRound,
  selectedRound,
  openReturn,
  hasMustFix = false,
  actions,
  onChanged,
  t
}: WorkflowActionPanelProps) {
  const [reason, setReason] = useState("");
  const [operationDraft, setOperationDraft] = useState({ focus: "", comment: "" });
  const [busyAction, setBusyAction] = useState("");
  const [error, setError] = useState("");
  const currentRound = selectedRound === submissionRound;

  async function runAction(action: Parameters<InternalReviewActions["workflowAction"]>[0], actionReason?: string) {
    setError("");
    setBusyAction(action);
    try {
      await actions.workflowAction(action, actionReason);
      setReason("");
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Workflow action failed"));
    } finally {
      setBusyAction("");
    }
  }

  async function submitOperationReview(event: FormEvent) {
    event.preventDefault();
    const payload = {
      focus: operationDraft.focus.trim(),
      comment: operationDraft.comment.trim()
    };
    if (!payload.comment) {
      setError(t("Enter an operations supplemental review"));
      return;
    }
    setError("");
    setBusyAction("operation-review");
    try {
      await actions.appendOperationReview(payload);
      setOperationDraft({ focus: "", comment: "" });
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Operations review failed"));
    } finally {
      setBusyAction("");
    }
  }

  if (!currentRound) {
    return (
      <section className="panel workflow-action-panel workflow-action-panel--readonly" aria-label={t("Workflow actions")}>
        <h3>{t("Workflow actions")}</h3>
        <p className="meta">{t("Historical rounds are read-only")}</p>
      </section>
    );
  }

  if (role === "管理员") {
    return (
      <section className="panel workflow-action-panel workflow-action-panel--readonly" aria-label={t("Workflow actions")}>
        <h3>{t("Workflow actions")}</h3>
        <p className="meta">{t("Business actions are read-only for administrators")}</p>
      </section>
    );
  }

  const departmentSupplement = role === "部门负责人" && status === "department_review" && openReturn?.kind === "review_supplement" && openReturn.targetStage === "department_review";
  const operationsSupplement = role === "运营" && status === "operation_review" && openReturn?.kind === "review_supplement" && openReturn.targetStage === "operation_review";
  const normalDepartmentReview = role === "部门负责人" && status === "department_review" && !openReturn;
  const normalOperationsReview = role === "运营" && status === "operation_review" && !openReturn;

  if (!normalDepartmentReview && !departmentSupplement && !normalOperationsReview && !operationsSupplement) {
    return (
      <section className="panel workflow-action-panel workflow-action-panel--readonly" aria-label={t("Workflow actions")}>
        <h3>{t("Workflow actions")}</h3>
        <p className="meta">{t("No workflow action needed")}</p>
      </section>
    );
  }

  return (
    <section className="panel workflow-action-panel" aria-label={t("Workflow actions")} aria-busy={Boolean(busyAction)}>
      <div className="panel-head">
        <div>
          <h3>{t("Workflow actions")}</h3>
          {openReturn ? <p className="meta">{t("Supplement reason: {reason}", { reason: openReturn.reason })}</p> : null}
        </div>
        <span>V{submissionRound}</span>
      </div>

      {(normalOperationsReview || operationsSupplement) ? (
        <form className="workflow-operation-review-form" onSubmit={submitOperationReview}>
          <label>
            {t("Review focus")}
            <input name="operation-focus" value={operationDraft.focus} onChange={(event) => setOperationDraft((current) => ({ ...current, focus: event.target.value }))} />
          </label>
          <label>
            {t("Supplemental review")}
            <textarea name="operation-comment" required value={operationDraft.comment} onChange={(event) => setOperationDraft((current) => ({ ...current, comment: event.target.value }))} />
          </label>
          <button className="primary" type="submit" disabled={Boolean(busyAction)}>{busyAction === "operation-review" ? t("Submitting...") : t("Submit supplemental review")}</button>
        </form>
      ) : null}

      {normalDepartmentReview || normalOperationsReview ? (
        <label className="workflow-reason-field">
          {t("Return or supplement reason")}
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t("Enter a clear reason before returning the review")} />
        </label>
      ) : null}

      <div className="workflow-action-buttons">
        {normalDepartmentReview ? (
          <>
            <button className="primary" data-action="submit-department" type="button" disabled={Boolean(busyAction) || hasMustFix} onClick={() => runAction("submit_department")}>{t("Submit to operations")}</button>
            <button data-action="return-designer" type="button" disabled={Boolean(busyAction) || !reason.trim()} onClick={() => runAction("request_design_revision", reason.trim())}>{t("Return to designer")}</button>
          </>
        ) : null}
        {departmentSupplement ? <button className="primary" data-action="complete-department-supplement" type="button" disabled={Boolean(busyAction)} onClick={() => runAction("complete_review_supplement")}>{t("Complete department supplement")}</button> : null}
        {normalOperationsReview ? (
          <>
            <button className="primary" data-action="submit-operations" type="button" disabled={Boolean(busyAction) || hasMustFix} onClick={() => runAction("submit_operations")}>{t("Submit to final review")}</button>
            <button data-action="request-department" type="button" disabled={Boolean(busyAction) || !reason.trim()} onClick={() => runAction("request_review_supplement", reason.trim())}>{t("Request department supplement")}</button>
            <button data-action="return-designer" type="button" disabled={Boolean(busyAction) || !reason.trim()} onClick={() => runAction("request_design_revision", reason.trim())}>{t("Return to designer")}</button>
          </>
        ) : null}
        {operationsSupplement ? <button className="primary" data-action="complete-operations-supplement" type="button" disabled={Boolean(busyAction) || hasMustFix} onClick={() => runAction("complete_review_supplement")}>{t("Complete operations supplement")}</button> : null}
      </div>
      {hasMustFix && (normalDepartmentReview || normalOperationsReview || operationsSupplement) ? <p className="error-inline">{t("Resolve or return all must-fix issues before submitting")}</p> : null}
      {error ? <div className="error" role="alert">{error}</div> : null}
    </section>
  );
}
