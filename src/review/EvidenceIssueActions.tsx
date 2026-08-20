import React, { FormEvent, useEffect, useRef, useState } from "react";
import type { ClientRole, ReviewStatus } from "../shared/reviewContracts";
import type { DepartmentIssueInput, InternalReviewActions, ManualAnnotationInput } from "./internalReviewApi";
import { canMutateEvidenceIssues } from "./evidenceIssuePermissions";

type Translate = (key: string, values?: Record<string, string | number>) => string;
type IssueActions = Pick<InternalReviewActions, "addDepartmentIssue" | "moderateIssue">;

export type EvidenceIssueFrame = {
  id: string;
  frameName: string;
};

export type EvidenceIssue = {
  id: string;
  submissionRound?: number;
  title: string;
  type: string;
  severity: string;
  frameId?: string;
  frameName?: string;
  description: string;
  suggestion: string;
  mustFix: boolean;
  resolutionStatus: string;
  origin?: "ai" | "department" | "operation" | "final";
  excluded?: boolean;
  annotationSuggestion?: ManualAnnotationInput;
};

export type EvidenceIssueModeration = {
  id: string;
  issueId: string;
  submissionRound: number;
  action: "exclude" | "restore" | "update";
  reason: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  actorName: string;
  actorRole?: ClientRole;
  createdAt: string;
};

export function EvidenceIssueControls({
  role,
  status,
  submissionRound,
  selectedRound,
  issue,
  actions,
  onChanged,
  t,
  label
}: {
  role: ClientRole;
  status: ReviewStatus;
  submissionRound: number;
  selectedRound: number;
  issue: EvidenceIssue;
  actions: IssueActions;
  onChanged: () => void;
  t: Translate;
  label: (value: string) => string;
}) {
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState(false);
  const [pendingAction, setPendingAction] = useState<"exclude" | "restore">();
  const [editDraft, setEditDraft] = useState(() => issueEditDraft(issue));
  const editBaselineRef = useRef<ReturnType<typeof issueEditDraft> | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const canMutate = canMutateEvidenceIssues(role, status, submissionRound, selectedRound);
  if (!canMutate) return null;

  async function moderate(action: "exclude" | "restore") {
    const trimmedReason = reason.trim();
    if (!trimmedReason) return;
    setBusy(action);
    setError("");
    try {
      await actions.moderateIssue(issue.id, { action, reason: trimmedReason });
      setReason("");
      setPendingAction(undefined);
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Issue action failed"));
    } finally {
      setBusy("");
    }
  }

  async function submitUpdate(event: FormEvent) {
    event.preventDefault();
    const trimmedReason = editDraft.reason.trim();
    if (!trimmedReason) return;
    setBusy("update");
    setError("");
    try {
      const changes = changedIssueFields(editBaselineRef.current ?? issueEditDraft(issue), editDraft, t("Annotation coordinates must be valid"));
      if (Object.keys(changes).length === 0) {
        setError(t("Change at least one issue field"));
        return;
      }
      await actions.moderateIssue(issue.id, {
        action: "update",
        reason: trimmedReason,
        changes
      });
      setEditing(false);
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Issue action failed"));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="evidence-issue-controls" aria-busy={Boolean(busy)}>
      <div className="evidence-issue-action-buttons">
        <button type="button" onClick={() => { const next = issueEditDraft(issue); setEditDraft(next); editBaselineRef.current = next; setEditing(true); }}>{t("Update issue")}</button>
        {issue.excluded ? (
          <button type="button" disabled={Boolean(busy)} onClick={() => setPendingAction("restore")}>{t("Restore issue")}</button>
        ) : (
          <button type="button" disabled={Boolean(busy)} onClick={() => setPendingAction("exclude")}>{t("Exclude issue")}</button>
        )}
      </div>
      {pendingAction ? (
        <EvidenceModal className="evidence-issue-reason-dialog" label={t(pendingAction === "exclude" ? "Exclude issue" : "Restore issue")} onClose={() => { setPendingAction(undefined); setReason(""); }}>
            <div className="evidence-issue-dialog-head"><h3>{t(pendingAction === "exclude" ? "Exclude issue" : "Restore issue")}</h3><button type="button" onClick={() => { setPendingAction(undefined); setReason(""); }}>{t("Close")}</button></div>
            <label><span>{t("Moderation reason")}</span><textarea name="issue-moderation-reason" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            {error ? <div className="error" role="alert">{error}</div> : null}
            <div className="evidence-issue-dialog-actions">
              <button className="primary" type="button" disabled={!reason.trim() || Boolean(busy)} onClick={() => moderate(pendingAction)}>{busy ? t("Submitting...") : t(pendingAction === "exclude" ? "Exclude issue" : "Restore issue")}</button>
              <button type="button" onClick={() => { setPendingAction(undefined); setReason(""); }}>{t("Cancel")}</button>
            </div>
        </EvidenceModal>
      ) : null}
      {editing ? (
        <EvidenceModal className="evidence-issue-edit-dialog" label={t("Update issue")} onClose={() => setEditing(false)}>
            <div className="evidence-issue-dialog-head"><h3>{t("Update issue")}</h3><button type="button" onClick={() => setEditing(false)}>{t("Close")}</button></div>
            <form onSubmit={submitUpdate}>
              <label>{t("Issue title")}<input required maxLength={120} value={editDraft.title} onChange={(event) => setEditDraft((current) => ({ ...current, title: event.target.value }))} /></label>
              <label>{t("Severity")}<select value={editDraft.severity} onChange={(event) => setEditDraft((current) => ({ ...current, severity: event.target.value as DepartmentIssueInput["severity"] }))}>{severities.map((value) => <option value={value} key={value}>{label(value)}</option>)}</select></label>
              <label className="checkbox-field"><input type="checkbox" checked={editDraft.mustFix} onChange={(event) => setEditDraft((current) => ({ ...current, mustFix: event.target.checked }))} />{t("Must fix")}</label>
              <label className="field-wide">{t("Judgment")}<textarea required maxLength={2000} value={editDraft.description} onChange={(event) => setEditDraft((current) => ({ ...current, description: event.target.value }))} /></label>
              <label className="field-wide">{t("Revision suggestion")}<textarea required maxLength={2000} value={editDraft.suggestion} onChange={(event) => setEditDraft((current) => ({ ...current, suggestion: event.target.value }))} /></label>
              {editDraft.annotationType !== "none" ? (
                <div className="evidence-issue-coordinate-grid field-wide">
                  <label>{t("Annotation type")}<select value={editDraft.annotationType} onChange={(event) => setEditDraft((current) => ({ ...current, annotationType: event.target.value as "point" | "rect" }))}><option value="point">{t("Point annotation")}</option><option value="rect">{t("Area annotation")}</option></select></label>
                  <span />
                  <label>X %<input required type="number" min="0" max="100" step="0.01" value={editDraft.xPercent} onChange={(event) => setEditDraft((current) => ({ ...current, xPercent: event.target.value }))} /></label>
                  <label>Y %<input required type="number" min="0" max="100" step="0.01" value={editDraft.yPercent} onChange={(event) => setEditDraft((current) => ({ ...current, yPercent: event.target.value }))} /></label>
                  {editDraft.annotationType === "rect" ? <><label>{t("Width")} %<input required type="number" min="0.1" max="100" step="0.01" value={editDraft.widthPercent} onChange={(event) => setEditDraft((current) => ({ ...current, widthPercent: event.target.value }))} /></label><label>{t("Height")} %<input required type="number" min="0.1" max="100" step="0.01" value={editDraft.heightPercent} onChange={(event) => setEditDraft((current) => ({ ...current, heightPercent: event.target.value }))} /></label></> : null}
                </div>
              ) : null}
              <label className="field-wide">{t("Moderation reason")}<textarea required maxLength={500} value={editDraft.reason} onChange={(event) => setEditDraft((current) => ({ ...current, reason: event.target.value }))} /></label>
              {error ? <div className="error field-wide" role="alert">{error}</div> : null}
              <div className="evidence-issue-dialog-actions field-wide">
                <button className="primary" type="submit" disabled={Boolean(busy) || !editDraft.reason.trim()}>{busy === "update" ? t("Submitting...") : t("Save issue update")}</button>
                <button type="button" onClick={() => setEditing(false)}>{t("Cancel")}</button>
              </div>
            </form>
        </EvidenceModal>
      ) : null}
      {!editing && !pendingAction && error ? <div className="error" role="alert">{error}</div> : null}
    </div>
  );
}

export function EvidenceIssueComposer({
  open,
  frames,
  initialFrameId,
  initialAnnotation,
  actions,
  onChanged,
  onClose,
  t,
  label
}: {
  open: boolean;
  frames: EvidenceIssueFrame[];
  initialFrameId?: string;
  initialAnnotation?: ManualAnnotationInput;
  actions: IssueActions;
  onChanged: () => void;
  onClose: () => void;
  t: Translate;
  label: (value: string) => string;
}) {
  const [draft, setDraft] = useState(() => createDraft(initialFrameId, initialAnnotation));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!open) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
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
        annotationSuggestion: draftAnnotation(draft, t("Annotation coordinates must be valid"))
      });
      onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Issue action failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <EvidenceModal label={t("Add issue")} onClose={onClose}>
        <div className="evidence-issue-dialog-head">
          <div><h3>{t("Add issue")}</h3><p>{initialAnnotation ? t("Point selected on the image") : t("Add an issue with or without a canvas annotation")}</p></div>
          <button type="button" onClick={onClose}>{t("Close")}</button>
        </div>
        <form onSubmit={submit}>
          <label>{t("Issue title")}<input name="evidence-issue-title" required maxLength={120} value={draft.title} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} /></label>
          <label>{t("Issue type")}<select value={draft.type} onChange={(event) => setDraft((current) => ({ ...current, type: event.target.value as DepartmentIssueInput["type"] }))}>{issueTypes.map((value) => <option value={value} key={value}>{label(value)}</option>)}</select></label>
          <label>{t("Severity")}<select value={draft.severity} onChange={(event) => setDraft((current) => ({ ...current, severity: event.target.value as DepartmentIssueInput["severity"] }))}>{severities.map((value) => <option value={value} key={value}>{label(value)}</option>)}</select></label>
          <label className="checkbox-field"><input type="checkbox" checked={draft.mustFix} onChange={(event) => setDraft((current) => ({ ...current, mustFix: event.target.checked }))} />{t("Must fix")}</label>
          <label className="field-wide">{t("Judgment")}<textarea required maxLength={2000} value={draft.description} onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} /></label>
          <label className="field-wide">{t("Revision suggestion")}<textarea required maxLength={2000} value={draft.suggestion} onChange={(event) => setDraft((current) => ({ ...current, suggestion: event.target.value }))} /></label>
          <label>{t("Frame")}<select value={draft.frameId} onChange={(event) => setDraft((current) => ({ ...current, frameId: event.target.value, annotationType: event.target.value ? current.annotationType : "none" }))}><option value="">{t("No canvas annotation")}</option>{frames.map((item) => <option value={item.id} key={item.id}>{item.frameName}</option>)}</select></label>
          <label>{t("Annotation type")}<select value={draft.annotationType} disabled={!draft.frameId} onChange={(event) => setDraft((current) => ({ ...current, annotationType: event.target.value as Draft["annotationType"] }))}><option value="none">{t("No canvas annotation")}</option><option value="point">{t("Point annotation")}</option><option value="rect">{t("Area annotation")}</option></select></label>
          {draft.frameId && draft.annotationType !== "none" ? (
            <div className="evidence-issue-coordinate-grid field-wide">
              <label>X %<input name="evidence-issue-x" required type="number" min="0" max="100" step="0.01" value={draft.xPercent} onChange={(event) => setDraft((current) => ({ ...current, xPercent: event.target.value }))} /></label>
              <label>Y %<input name="evidence-issue-y" required type="number" min="0" max="100" step="0.01" value={draft.yPercent} onChange={(event) => setDraft((current) => ({ ...current, yPercent: event.target.value }))} /></label>
              {draft.annotationType === "rect" ? <><label>{t("Width")} %<input required type="number" min="0.1" max="100" step="0.01" value={draft.widthPercent} onChange={(event) => setDraft((current) => ({ ...current, widthPercent: event.target.value }))} /></label><label>{t("Height")} %<input required type="number" min="0.1" max="100" step="0.01" value={draft.heightPercent} onChange={(event) => setDraft((current) => ({ ...current, heightPercent: event.target.value }))} /></label></> : null}
            </div>
          ) : null}
          <label className="field-wide">{t("Creation reason")}<textarea required maxLength={500} value={draft.reason} onChange={(event) => setDraft((current) => ({ ...current, reason: event.target.value }))} /></label>
          {error ? <div className="error field-wide" role="alert">{error}</div> : null}
          <div className="evidence-issue-dialog-actions field-wide">
            <button className="primary" type="submit" disabled={busy || !draft.title.trim() || !draft.reason.trim()}>{busy ? t("Submitting...") : t("Add issue")}</button>
            <button type="button" onClick={onClose}>{t("Cancel")}</button>
          </div>
        </form>
    </EvidenceModal>
  );
}

export function IssueModerationHistory({
  moderations,
  selectedRound,
  t,
  label
}: {
  submissionRound: number;
  selectedRound: number;
  moderations: EvidenceIssueModeration[];
  t: Translate;
  label: (value: string) => string;
}) {
  const selected = moderations.filter((item) => item.submissionRound === selectedRound);
  if (!selected.length) return <p className="meta">{t("No moderation history")}</p>;
  return (
    <div className="issue-moderation-history">
      {selected.map((item) => (
        <article className="department-moderation-entry" key={item.id}>
          <p><strong>{item.actorName}</strong>{item.actorRole ? ` · ${label(item.actorRole)}` : ""} · {t(item.action === "exclude" ? "Exclude issue" : item.action === "restore" ? "Restore issue" : "Update issue")} · {item.reason}</p>
          <time>{new Date(item.createdAt).toLocaleString()}</time>
          <div className="department-moderation-diff">
            {moderationDiff(item.before, item.after).map(({ field, before, after }) => (
              <span key={field}><b>{t(moderationFieldLabel(field))}</b><del>{formatModerationValue(before, label)}</del><i aria-hidden="true">→</i><ins>{formatModerationValue(after, label)}</ins></span>
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}

const issueTypes: DepartmentIssueInput["type"][] = ["品牌一致性", "排版规范", "电商表达", "交付规范", "设计系统纪律"];
const severities: DepartmentIssueInput["severity"][] = ["严重", "中等", "轻微", "建议"];

function issueEditDraft(issue: EvidenceIssue) {
  return {
    title: issue.title,
    severity: issue.severity as DepartmentIssueInput["severity"],
    description: issue.description,
    suggestion: issue.suggestion,
    mustFix: issue.mustFix,
    reason: "",
    annotationType: issue.annotationSuggestion?.type ?? "none" as "none" | "point" | "rect",
    xPercent: String(issue.annotationSuggestion?.xPercent ?? 50),
    yPercent: String(issue.annotationSuggestion?.yPercent ?? 50),
    widthPercent: String(issue.annotationSuggestion?.widthPercent ?? 20),
    heightPercent: String(issue.annotationSuggestion?.heightPercent ?? 20)
  };
}

function editDraftAnnotation(draft: ReturnType<typeof issueEditDraft>, invalidMessage: string) {
  if (draft.annotationType === "none") return undefined;
  const xPercent = strictCoordinate(draft.xPercent, 0, 100, invalidMessage);
  const yPercent = strictCoordinate(draft.yPercent, 0, 100, invalidMessage);
  if (draft.annotationType === "point") return { type: "point" as const, xPercent, yPercent };
  return {
    type: "rect" as const,
    xPercent,
    yPercent,
    widthPercent: strictCoordinate(draft.widthPercent, 0.1, 100, invalidMessage),
    heightPercent: strictCoordinate(draft.heightPercent, 0.1, 100, invalidMessage)
  };
}

function changedIssueFields(baseline: ReturnType<typeof issueEditDraft>, draft: ReturnType<typeof issueEditDraft>, invalidMessage: string) {
  const changes: NonNullable<Parameters<InternalReviewActions["moderateIssue"]>[1]["changes"]> = {};
  const title = draft.title.trim();
  const description = draft.description.trim();
  const suggestion = draft.suggestion.trim();
  if (title !== baseline.title.trim()) changes.title = title;
  if (draft.severity !== baseline.severity) changes.severity = draft.severity;
  if (description !== baseline.description.trim()) changes.description = description;
  if (suggestion !== baseline.suggestion.trim()) changes.suggestion = suggestion;
  if (draft.mustFix !== baseline.mustFix) changes.mustFix = draft.mustFix;
  if (!sameAnnotationDraft(baseline, draft)) {
    changes.annotationSuggestion = editDraftAnnotation(draft, invalidMessage);
  }
  return changes;
}

function sameAnnotationDraft(left: ReturnType<typeof issueEditDraft>, right: ReturnType<typeof issueEditDraft>) {
  if (left.annotationType !== right.annotationType) return false;
  if (left.annotationType === "none") return true;
  if (Number(left.xPercent) !== Number(right.xPercent) || Number(left.yPercent) !== Number(right.yPercent)) return false;
  if (left.annotationType === "point") return true;
  return Number(left.widthPercent) === Number(right.widthPercent) && Number(left.heightPercent) === Number(right.heightPercent);
}

function EvidenceModal({ className = "", label, onClose, children }: {
  className?: string;
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    focusableElements(dialog)[0]?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      returnFocusRef.current?.focus();
    };
  }, []);

  function trapFocus(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = focusableElements(event.currentTarget);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={`evidence-issue-dialog ${className}`.trim()}
      aria-modal="true"
      aria-label={label}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={trapFocus}
    >
      {children}
    </dialog>
  );
}

function focusableElements(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.hasAttribute("hidden"));
}

function createDraft(initialFrameId?: string, initialAnnotation?: ManualAnnotationInput) {
  return {
    title: "",
    type: "品牌一致性" as DepartmentIssueInput["type"],
    severity: "中等" as DepartmentIssueInput["severity"],
    description: "",
    suggestion: "",
    mustFix: false,
    reason: "",
    frameId: initialFrameId ?? "",
    annotationType: initialAnnotation?.type ?? "none" as "none" | "point" | "rect",
    xPercent: String(initialAnnotation?.xPercent ?? 50),
    yPercent: String(initialAnnotation?.yPercent ?? 50),
    widthPercent: String(initialAnnotation?.widthPercent ?? 20),
    heightPercent: String(initialAnnotation?.heightPercent ?? 20)
  };
}

type Draft = ReturnType<typeof createDraft>;

function draftAnnotation(draft: Draft, invalidMessage: string): ManualAnnotationInput | undefined {
  if (!draft.frameId || draft.annotationType === "none") return undefined;
  const xPercent = strictCoordinate(draft.xPercent, 0, 100, invalidMessage);
  const yPercent = strictCoordinate(draft.yPercent, 0, 100, invalidMessage);
  if (draft.annotationType === "point") return { type: "point", xPercent, yPercent };
  return {
    type: "rect",
    xPercent,
    yPercent,
    widthPercent: strictCoordinate(draft.widthPercent, 0.1, 100, invalidMessage),
    heightPercent: strictCoordinate(draft.heightPercent, 0.1, 100, invalidMessage)
  };
}

function strictCoordinate(value: string, minimum: number, maximum: number, message: string) {
  const parsed = Number(value);
  if (!value.trim() || !Number.isFinite(parsed) || parsed < minimum || parsed > maximum) throw new Error(message);
  return parsed;
}

function moderationDiff(before: Record<string, unknown> = {}, after: Record<string, unknown> = {}) {
  return Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).map((field) => ({
    field,
    before: before[field],
    after: after[field]
  }));
}

function moderationFieldLabel(field: string) {
  return ({
    title: "Issue title",
    severity: "Severity",
    mustFix: "Must fix",
    description: "Judgment",
    suggestion: "Revision suggestion",
    annotationSuggestion: "Annotation type",
    excluded: "Excluded"
  } as Record<string, string>)[field] ?? field;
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
