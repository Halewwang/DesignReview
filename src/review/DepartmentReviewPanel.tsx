import React, { FormEvent, useState } from "react";
import type { Language } from "../shared/i18n";
import type { ClientRole, ReviewStatus } from "../shared/reviewContracts";
import { issueAccessibleName, resolveIssueTitle } from "./issuePresentation";
import type { DepartmentIssueInput, InternalReviewActions, ManualAnnotationInput } from "./internalReviewApi";

type Translate = (key: string, values?: Record<string, string | number>) => string;

export type DepartmentPanelFrame = {
  id: string;
  frameName: string;
};

export type DepartmentPanelIssue = {
  id: string;
  submissionRound?: number;
  title: string;
  type: string;
  severity: string;
  frameId?: string;
  frameName?: string;
  description: string;
  suggestion: string;
  relatedStandardSection?: string;
  mustFix: boolean;
  resolutionStatus: string;
  origin?: "ai" | "department" | "final";
  excluded?: boolean;
  annotationSuggestion?: ManualAnnotationInput;
  createdAt?: string;
};

export type DepartmentPanelModeration = {
  id: string;
  issueId: string;
  submissionRound: number;
  action: "exclude" | "restore" | "update";
  reason: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  actorName: string;
  createdAt: string;
};

export type DepartmentReviewPanelProps = {
  role: ClientRole;
  status: ReviewStatus;
  submissionRound: number;
  selectedRound: number;
  frames: DepartmentPanelFrame[];
  baseIssues: DepartmentPanelIssue[];
  effectiveIssues: DepartmentPanelIssue[];
  issueModerations: DepartmentPanelModeration[];
  aiResult?: { rawAiResponse?: unknown };
  actions: Pick<InternalReviewActions, "addDepartmentIssue" | "moderateIssue">;
  onChanged: () => void;
  t: Translate;
  label?: (value: string) => string;
  language?: Language;
};

const issueTypes: DepartmentIssueInput["type"][] = ["品牌一致性", "排版规范", "电商表达", "交付规范", "设计系统纪律"];
const severities: DepartmentIssueInput["severity"][] = ["严重", "中等", "轻微", "建议"];

const emptyDraft = {
  title: "",
  type: "品牌一致性" as DepartmentIssueInput["type"],
  severity: "中等" as DepartmentIssueInput["severity"],
  description: "",
  suggestion: "",
  mustFix: false,
  reason: "",
  frameId: "",
  annotationType: "none" as "none" | "point" | "rect",
  xPercent: "50",
  yPercent: "50",
  widthPercent: "20",
  heightPercent: "20"
};

export function DepartmentReviewPanel(props: DepartmentReviewPanelProps) {
  const { role, selectedRound, status, submissionRound } = props;
  return <DepartmentReviewPanelState key={`${role}:${status}:${submissionRound}:${selectedRound}`} {...props} />;
}

function DepartmentReviewPanelState({
  role,
  status,
  submissionRound,
  selectedRound,
  frames,
  baseIssues,
  effectiveIssues,
  issueModerations,
  aiResult,
  actions,
  onChanged,
  t,
  label = (value) => value,
  language = "en"
}: DepartmentReviewPanelProps) {
  const [draft, setDraft] = useState(emptyDraft);
  const [editingIssueId, setEditingIssueId] = useState("");
  const [editDraft, setEditDraft] = useState(emptyDraft);
  const [moderationReasons, setModerationReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const currentRound = selectedRound === submissionRound;
  const canMutate = role === "部门负责人" && status === "department_review" && currentRound;
  const selectedIssues = effectiveIssues.filter((item) => (item.submissionRound ?? 1) === selectedRound);
  const selectedBaseIssues = baseIssues.filter((item) => (
    (item.submissionRound ?? 1) === selectedRound && (item.origin ?? "ai") === "ai"
  ));
  const selectedModerations = issueModerations.filter((item) => item.submissionRound === selectedRound);

  async function submitNewIssue(event: FormEvent) {
    event.preventDefault();
    setBusy("add");
    setError("");
    try {
      await actions.addDepartmentIssue({
        title: draft.title.trim(),
        type: draft.type,
        severity: draft.severity,
        description: draft.description.trim(),
        suggestion: draft.suggestion.trim(),
        mustFix: draft.mustFix,
        reason: draft.reason.trim(),
        frameId: draft.frameId || undefined,
        annotationSuggestion: annotationFromDraft(draft, t("Annotation coordinates must be valid"))
      });
      setDraft(emptyDraft);
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Department issue action failed"));
    } finally {
      setBusy("");
    }
  }

  async function moderate(issueId: string, action: "exclude" | "restore") {
    const reason = moderationReasons[issueId]?.trim() ?? "";
    if (!reason) return;
    setBusy(`${action}:${issueId}`);
    setError("");
    try {
      await actions.moderateIssue(issueId, { action, reason });
      setModerationReasons((current) => ({ ...current, [issueId]: "" }));
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Department issue action failed"));
    } finally {
      setBusy("");
    }
  }

  async function submitUpdate(event: FormEvent, issueId: string) {
    event.preventDefault();
    const reason = editDraft.reason.trim();
    if (!reason) return;
    setBusy(`update:${issueId}`);
    setError("");
    try {
      await actions.moderateIssue(issueId, {
        action: "update",
        reason,
        changes: {
          title: editDraft.title.trim(),
          severity: editDraft.severity,
          description: editDraft.description.trim(),
          suggestion: editDraft.suggestion.trim(),
          mustFix: editDraft.mustFix,
          annotationSuggestion: annotationFromDraft(editDraft, t("Annotation coordinates must be valid"))
        }
      });
      setEditingIssueId("");
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Department issue action failed"));
    } finally {
      setBusy("");
    }
  }

  function startEditing(issue: DepartmentPanelIssue) {
    const annotation = issue.annotationSuggestion;
    setEditingIssueId(issue.id);
    setEditDraft({
      ...emptyDraft,
      title: issue.title,
      type: issue.type as DepartmentIssueInput["type"],
      severity: issue.severity as DepartmentIssueInput["severity"],
      description: issue.description,
      suggestion: issue.suggestion,
      mustFix: issue.mustFix,
      frameId: issue.frameId ?? "",
      annotationType: annotation?.type ?? "none",
      xPercent: String(annotation?.xPercent ?? 50),
      yPercent: String(annotation?.yPercent ?? 50),
      widthPercent: String(annotation?.widthPercent ?? 20),
      heightPercent: String(annotation?.heightPercent ?? 20)
    });
  }

  return (
    <section className="panel department-review-panel" aria-label={t("Department issue review")} aria-busy={Boolean(busy)}>
      <div className="panel-head">
        <div>
          <h3>{t("Department issue review")}</h3>
          <p className="meta">{canMutate ? t("Department changes are recorded with a reason") : currentRound ? t("Department issue history is read-only for this role") : t("Historical rounds are read-only")}</p>
        </div>
        <span>{selectedIssues.length}</span>
      </div>

      <details className="raw-ai-evidence">
        <summary>{t("Raw AI evidence")}</summary>
        <div className="raw-ai-evidence-grid">
          <section>
            <h4>{t("Original AI issues")}</h4>
            {selectedBaseIssues.length ? selectedBaseIssues.map((item, index) => {
              const title = resolveIssueTitle(item, language);
              return (
              <article aria-label={title || issueAccessibleName(index + 1, language)} key={item.id}>
                {title ? <strong>{title}</strong> : null}
                <span>{label(item.severity)} · {label(item.type)}</span>
                <p>{item.description}</p>
              </article>
              );
            }) : <p className="meta">{t("No issue records yet.")}</p>}
          </section>
          <details>
            <summary>{t("Raw AI response")}</summary>
            <pre>{safeJson(aiResult?.rawAiResponse)}</pre>
          </details>
        </div>
      </details>

      <div className="department-effective-issues">
        {selectedIssues.map((item, index) => {
          const reason = moderationReasons[item.id] ?? "";
          const editing = editingIssueId === item.id;
          const title = resolveIssueTitle(item, language);
          return (
            <article aria-label={title || issueAccessibleName(index + 1, language)} className={`department-issue-row${item.excluded ? " excluded" : ""}`} key={item.id}>
              <div className="department-issue-summary">
                <div>
                  {title ? <strong>{title}</strong> : null}
                  <span>{item.origin === "department" ? t("Department issue") : t("AI issue")} · {label(item.severity)} · {item.mustFix ? t("Must fix") : t("Suggestion")}</span>
                </div>
                {item.excluded ? <em>{t("Excluded")}</em> : null}
              </div>
              <p>{item.description}</p>
              <p className="meta">{item.suggestion}</p>

              {canMutate ? (
                <>
                  <label>
                    {t("Moderation reason")}
                    <input value={reason} onChange={(event) => setModerationReasons((current) => ({ ...current, [item.id]: event.target.value }))} />
                  </label>
                  <div className="department-issue-actions">
                    <button type="button" onClick={() => startEditing(item)}>{t("Update issue")}</button>
                    {item.excluded
                      ? <button type="button" disabled={!reason.trim() || Boolean(busy)} onClick={() => moderate(item.id, "restore")}>{t("Restore issue")}</button>
                      : <button type="button" disabled={!reason.trim() || Boolean(busy)} onClick={() => moderate(item.id, "exclude")}>{t("Exclude issue")}</button>}
                  </div>
                </>
              ) : null}

              {editing && canMutate ? (
                <form className="department-issue-edit-form" onSubmit={(event) => submitUpdate(event, item.id)}>
                  <IssueFields draft={editDraft} setDraft={setEditDraft} frames={frames} includeType={false} allowFrame={false} allowNoAnnotation={false} t={t} label={label} />
                  <label>{t("Moderation reason")}<textarea required maxLength={500} value={editDraft.reason} onChange={(event) => setEditDraft((current) => ({ ...current, reason: event.target.value }))} /></label>
                  <div className="department-issue-actions">
                    <button className="primary" type="submit" disabled={Boolean(busy) || !editDraft.reason.trim()}>{t("Save issue update")}</button>
                    <button type="button" onClick={() => setEditingIssueId("")}>{t("Cancel")}</button>
                  </div>
                </form>
              ) : null}
            </article>
          );
        })}
      </div>

      {canMutate ? (
        <form className="department-add-issue-form" onSubmit={submitNewIssue}>
          <h4>{t("Add department issue")}</h4>
          <IssueFields draft={draft} setDraft={setDraft} frames={frames} includeType allowFrame allowNoAnnotation t={t} label={label} />
          <label>{t("Creation reason")}<textarea required maxLength={500} value={draft.reason} onChange={(event) => setDraft((current) => ({ ...current, reason: event.target.value }))} /></label>
          <button className="primary" type="submit" disabled={Boolean(busy) || !draft.title.trim() || !draft.reason.trim()}>{busy === "add" ? t("Submitting...") : t("Add department issue")}</button>
        </form>
      ) : null}

      {selectedModerations.length ? (
        <details className="department-moderation-history">
          <summary>{t("Moderation history")} ({selectedModerations.length})</summary>
          {selectedModerations.map((item) => (
            <article className="department-moderation-entry" key={item.id}>
              <p><strong>{item.actorName}</strong> · {t(item.action === "exclude" ? "Exclude issue" : item.action === "restore" ? "Restore issue" : "Update issue")} · {item.reason}</p>
              <div className="department-moderation-diff">
                {moderationDiff(item.before, item.after).map(({ field, before, after }) => (
                  <span key={field}><b>{moderationFieldLabel(field, t)}</b><del>{formatModerationValue(before, label)}</del><i aria-hidden="true">→</i><ins>{formatModerationValue(after, label)}</ins></span>
                ))}
              </div>
            </article>
          ))}
        </details>
      ) : null}
      {error ? <div className="error" role="alert">{error}</div> : null}
    </section>
  );
}

type Draft = typeof emptyDraft;

function IssueFields({
  draft,
  setDraft,
  frames,
  includeType,
  allowFrame,
  allowNoAnnotation,
  t,
  label
}: {
  draft: Draft;
  setDraft: React.Dispatch<React.SetStateAction<Draft>>;
  frames: DepartmentPanelFrame[];
  includeType: boolean;
  allowFrame: boolean;
  allowNoAnnotation: boolean;
  t: Translate;
  label: (value: string) => string;
}) {
  return (
    <div className="department-issue-fields">
      <label>{t("Issue title")}<input name="department-title" required maxLength={120} value={draft.title} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} /></label>
      {includeType ? <label>{t("Issue type")}<select value={draft.type} onChange={(event) => setDraft((current) => ({ ...current, type: event.target.value as Draft["type"] }))}>{issueTypes.map((value) => <option value={value} key={value}>{label(value)}</option>)}</select></label> : null}
      <label>{t("Severity")}<select value={draft.severity} onChange={(event) => setDraft((current) => ({ ...current, severity: event.target.value as Draft["severity"] }))}>{severities.map((value) => <option value={value} key={value}>{label(value)}</option>)}</select></label>
      <label className="checkbox-field"><input type="checkbox" checked={draft.mustFix} onChange={(event) => setDraft((current) => ({ ...current, mustFix: event.target.checked }))} />{t("Must fix")}</label>
      <label className="field-wide">{t("Judgment")}<textarea required maxLength={2000} value={draft.description} onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} /></label>
      <label className="field-wide">{t("Revision suggestion")}<textarea required maxLength={2000} value={draft.suggestion} onChange={(event) => setDraft((current) => ({ ...current, suggestion: event.target.value }))} /></label>
      {allowFrame ? <label>{t("Frame")}<select value={draft.frameId} onChange={(event) => setDraft((current) => ({ ...current, frameId: event.target.value }))}><option value="">{t("No canvas annotation")}</option>{frames.map((frame) => <option value={frame.id} key={frame.id}>{frame.frameName}</option>)}</select></label> : null}
      <label>{t("Annotation type")}<select value={draft.annotationType} disabled={!draft.frameId} onChange={(event) => setDraft((current) => ({ ...current, annotationType: event.target.value as Draft["annotationType"] }))}><option value="none" disabled={!allowNoAnnotation}>{t("No canvas annotation")}</option><option value="point">{t("Point annotation")}</option><option value="rect">{t("Area annotation")}</option></select></label>
      {draft.frameId && draft.annotationType !== "none" ? (
        <div className="department-annotation-fields field-wide">
          <label>X %<input required type="number" min="0" max="100" step="0.1" value={draft.xPercent} onChange={(event) => setDraft((current) => ({ ...current, xPercent: event.target.value }))} /></label>
          <label>Y %<input required type="number" min="0" max="100" step="0.1" value={draft.yPercent} onChange={(event) => setDraft((current) => ({ ...current, yPercent: event.target.value }))} /></label>
          {draft.annotationType === "rect" ? <><label>{t("Width")} %<input required type="number" min="0.1" max="100" step="0.1" value={draft.widthPercent} onChange={(event) => setDraft((current) => ({ ...current, widthPercent: event.target.value }))} /></label><label>{t("Height")} %<input required type="number" min="0.1" max="100" step="0.1" value={draft.heightPercent} onChange={(event) => setDraft((current) => ({ ...current, heightPercent: event.target.value }))} /></label></> : null}
        </div>
      ) : null}
    </div>
  );
}

function annotationFromDraft(draft: Draft, invalidMessage: string): ManualAnnotationInput | undefined {
  if (!draft.frameId || draft.annotationType === "none") return undefined;
  const xPercent = strictCoordinate(draft.xPercent, 0, 100, invalidMessage);
  const yPercent = strictCoordinate(draft.yPercent, 0, 100, invalidMessage);
  const point = {
    type: draft.annotationType,
    xPercent,
    yPercent
  };
  return draft.annotationType === "rect" ? {
    ...point,
    type: "rect",
    widthPercent: strictCoordinate(draft.widthPercent, 0.1, 100, invalidMessage),
    heightPercent: strictCoordinate(draft.heightPercent, 0.1, 100, invalidMessage)
  } : { ...point, type: "point" };
}

function strictCoordinate(value: string, minimum: number, maximum: number, invalidMessage: string) {
  if (!value.trim()) throw new Error(invalidMessage);
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) throw new Error(invalidMessage);
  return parsed;
}

function moderationDiff(before: Record<string, unknown> = {}, after: Record<string, unknown> = {}) {
  return Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).map((field) => ({
    field,
    before: before[field],
    after: after[field]
  }));
}

function moderationFieldLabel(field: string, t: Translate) {
  const labels: Record<string, string> = {
    title: "Issue title",
    severity: "Severity",
    mustFix: "Must fix",
    description: "Judgment",
    suggestion: "Revision suggestion",
    annotationSuggestion: "Annotation type",
    excluded: "Excluded"
  };
  return t(labels[field] ?? field);
}

function formatModerationValue(value: unknown, label: (value: string) => string) {
  if (value === undefined) return "--";
  if (typeof value === "string") return label(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "--";
  }
}

function safeJson(value: unknown) {
  if (value === undefined) return "--";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "--";
  }
}
