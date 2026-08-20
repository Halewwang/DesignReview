import React, { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, useMemo, useRef } from "react";
import { ReviewAuditDisclosure, ReviewCanvas } from "../review/ReviewCanvas";
import {
  buildIssueAnnotationIndex,
  issueAccessibleName,
  issueLocationLabel,
  resolveIssueTitle,
  visibleAnnotatedIssuesForFrame
} from "../review/issuePresentation";
import type { Language } from "../shared/i18n";
import type { FinalReviewCopyKey } from "./FinalReviewPage";
import {
  numberValue,
  text,
  type AnnotationDraft,
  type FinalReviewEndStateKey
} from "./finalReviewViewState";
import type {
  FinalReviewAnnotation,
  FinalReviewAnnotationShape,
  FinalReviewIssue,
  FinalReviewPayload
} from "./finalReviewApi";

type Translate = (key: FinalReviewCopyKey) => string;

type CanvasMarker = {
  id: string;
  severity: string;
  title?: string;
  suggestion: string;
  annotationSuggestion?: FinalReviewAnnotationShape;
};

const dimensionLabels: Record<string, { zh: string; en: string }> = {
  brand_consistency: { zh: "品牌一致性", en: "Brand consistency" },
  layout_standard: { zh: "排版规范", en: "Layout standard" },
  ecommerce_expression: { zh: "电商表达", en: "E-commerce expression" },
  delivery_standard: { zh: "交付规范", en: "Delivery standard" },
  design_system_discipline: { zh: "设计系统纪律", en: "Design-system discipline" }
};

const endStateContent: Record<FinalReviewEndStateKey, [FinalReviewCopyKey, FinalReviewCopyKey]> = {
  invalid: ["invalidTitle", "invalidBody"],
  approved: ["approvedTitle", "approvedBody"],
  revision_requested: ["revisionTitle", "revisionBody"],
  revoked: ["revokedTitle", "revokedBody"],
  expired: ["expiredTitle", "expiredBody"],
  version_mismatch: ["versionTitle", "versionBody"],
  paused: ["pausedTitle", "pausedBody"],
  completed: ["completedTitle", "completedBody"],
  unavailable: ["unavailableTitle", "unavailableBody"]
};

function localized(value: { zh?: string; en?: string } | undefined, language: Language, fallback?: string) {
  return text(value?.[language]) || text(fallback);
}

function formatDate(value: unknown, language: Language) {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return "--";
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(parsed));
}

export function ProjectSummary({ payload, language, tr }: { payload: FinalReviewPayload; language: Language; tr: Translate }) {
  const entries = [
    [tr("brand"), text(payload.project.brand) || "EMKE"],
    [tr("sku"), text(payload.project.sku) || "--"],
    [tr("designer"), text(payload.project.designer) || "--"],
    [tr("submittedAt"), formatDate(payload.project.submittedAt, language)],
    [tr("version"), text(payload.project.version) || `V${numberValue(payload.project.submissionRound, 1)}`],
    [tr("contentType"), text(payload.project.contentType) || "--"],
    [tr("expiresAt"), formatDate(payload.share.expiresAt, language)]
  ];
  return (
    <section className="panel final-review-project-summary">
      <h2>{tr("projectSummary")}</h2>
      <dl>{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </section>
  );
}

export function ReviewWorkspace({
  payload,
  selectedFrameId,
  setSelectedFrameId,
  frameSelectionLocked,
  draft,
  setDraft,
  language,
  tr
}: {
  payload: FinalReviewPayload;
  selectedFrameId: string;
  setSelectedFrameId: (frameId: string) => void;
  frameSelectionLocked?: boolean;
  draft: AnnotationDraft;
  setDraft: React.Dispatch<React.SetStateAction<AnnotationDraft>>;
  language: Language;
  tr: Translate;
}) {
  const selectedFrame = payload.frames.find((frame) => frame.id === selectedFrameId) ?? payload.frames[0];
  const currentIssues = visibleAnnotatedIssuesForFrame(payload.effectiveIssues.filter((issue) => !issue.excluded), selectedFrame);
  const currentFinalAnnotations = payload.finalAnnotations.filter((annotation) => annotation.status !== "cancelled" && annotation.frameId === selectedFrame?.id && annotation.annotation);
  const markers = useMemo<CanvasMarker[]>(() => [
    ...currentIssues.flatMap((issue) => issue.annotationSuggestion ? [{
        id: issue.id,
        severity: text(issue.severity) || "中等",
        title: resolveIssueTitle({ title: localized(issue.i18n?.title, language, issue.title), description: localized(issue.i18n?.description, language, issue.description) }, language),
        suggestion: localized(issue.i18n?.suggestion, language, issue.suggestion),
        annotationSuggestion: issue.annotationSuggestion
      }] : []),
    ...currentFinalAnnotations.map((annotation) => ({
      id: annotation.id,
      severity: annotation.kind === "must_fix" ? "严重" : "建议",
      title: annotation.kind === "must_fix" ? tr("mustFix") : tr("supplemental"),
      suggestion: text(annotation.comment),
      annotationSuggestion: annotation.annotation
    }))
  ], [currentFinalAnnotations, currentIssues, language, tr]);

  return (
    <section className="panel final-review-workspace">
      <div className="panel-section-head">
        <div><h2>{tr("frames")}</h2><p>{tr("canvasInstruction")}</p></div>
        <span>{selectedFrame ? `${payload.frames.findIndex((frame) => frame.id === selectedFrame.id) + 1}/${payload.frames.length}` : "0/0"}</span>
      </div>
      <div className="final-review-frame-tabs" role="tablist" aria-label={tr("frames")}>
        {payload.frames.map((frame) => <button role="tab" aria-selected={frame.id === selectedFrame?.id} className={frame.id === selectedFrame?.id ? "active" : ""} type="button" key={frame.id} disabled={frameSelectionLocked} onClick={() => setSelectedFrameId(frame.id)}>{text(frame.frameName) || frame.id}</button>)}
      </div>
      <ReviewCanvas
        frame={selectedFrame ? { id: selectedFrame.id, frameName: text(selectedFrame.frameName) || tr("frames"), thumbnailUrl: selectedFrame.thumbnailUrl, exportedImageUrl: selectedFrame.exportedImageUrl } : undefined}
        issues={markers}
        zoom={100}
        getIssueTitle={(item) => item.title}
        getIssueSuggestion={(item) => item.suggestion}
        getIssueAccessibleName={(_item, index) => issueAccessibleName(index, language)}
        getIssueNumber={(_item, index) => index}
        emptyImageLabel={tr("noImage")}
        annotationNoteMode="static"
        interactiveOverlay={selectedFrame ? <DrawingLayer draft={draft} onDraftChange={setDraft} instruction={tr("canvasInstruction")} /> : undefined}
      />
    </section>
  );
}

function DrawingLayer({ draft, onDraftChange, instruction }: { draft: AnnotationDraft; onDraftChange: React.Dispatch<React.SetStateAction<AnnotationDraft>>; instruction: string }) {
  const dragStartRef = useRef<{ x: number; y: number; pointerId: number } | undefined>(undefined);

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const point = locationForPointer(event);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragStartRef.current = { ...point, pointerId: event.pointerId };
    onDraftChange((current) => ({ ...current, type: "point", xPercent: round(point.x), yPercent: round(point.y) }));
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const dragStart = dragStartRef.current;
    if (!dragStart || dragStart.pointerId !== event.pointerId) return;
    event.preventDefault();
    const point = locationForPointer(event);
    const x = Math.min(dragStart.x, point.x);
    const y = Math.min(dragStart.y, point.y);
    const width = Math.abs(point.x - dragStart.x);
    const height = Math.abs(point.y - dragStart.y);
    if (width < 1 && height < 1) return;
    onDraftChange((current) => ({
      ...current,
      type: "rect",
      xPercent: round(x),
      yPercent: round(y),
      widthPercent: round(Math.max(0.1, width)),
      heightPercent: round(Math.max(0.1, height))
    }));
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const dragStart = dragStartRef.current;
    if (!dragStart || dragStart.pointerId !== event.pointerId) return;
    pointerMove(event);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    dragStartRef.current = undefined;
  }

  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 5 : 1;
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step]
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onDraftChange((current) => ({ ...current, type: "point" }));
      return;
    }
    const delta = deltas[event.key];
    if (!delta) return;
    event.preventDefault();
    onDraftChange((current) => ({
      ...current,
      xPercent: round(Math.min(100, Math.max(0, current.xPercent + delta[0]))),
      yPercent: round(Math.min(100, Math.max(0, current.yPercent + delta[1])))
    }));
  }

  const style = draft.type === "rect"
    ? { left: `${draft.xPercent}%`, top: `${draft.yPercent}%`, width: `${draft.widthPercent}%`, height: `${draft.heightPercent}%` }
    : { left: `${draft.xPercent}%`, top: `${draft.yPercent}%` };
  return (
    <div
      className="final-review-draw-layer"
      role="application"
      tabIndex={0}
      aria-label={instruction}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={() => { dragStartRef.current = undefined; }}
      onKeyDown={keyDown}
    >
      <span aria-hidden="true" className={`final-review-draw-preview ${draft.type}`} style={style} />
    </div>
  );
}

function locationForPointer(event: Pick<ReactPointerEvent<HTMLElement>, "clientX" | "clientY" | "currentTarget">) {
  const rect = event.currentTarget.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 50, y: 50 };
  return {
    x: Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100)),
    y: Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100))
  };
}

function round(value: number) {
  return Math.round(value * 10) / 10;
}

export function FinalAnnotations({
  annotations,
  language,
  tr,
  reviewerClaimed,
  busy,
  reclassificationReasons,
  setReclassificationReasons,
  onEdit,
  onReclassify
}: {
  annotations: FinalReviewAnnotation[];
  language: Language;
  tr: Translate;
  reviewerClaimed: boolean;
  busy: boolean;
  reclassificationReasons: Record<string, string>;
  setReclassificationReasons: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onEdit: (annotation: FinalReviewAnnotation) => void;
  onReclassify: (annotation: FinalReviewAnnotation, kind: "must_fix" | "supplemental") => void;
}) {
  return (
    <section className="panel final-review-annotations">
      <div className="panel-section-head"><h2>{tr("currentAnnotations")}</h2><span>{annotations.length}</span></div>
      {annotations.length === 0 ? <p className="empty">{tr("noAnnotations")}</p> : (
        <div className="final-review-annotation-list">
          {annotations.map((annotation, index) => (
            <article className={`final-review-annotation-card ${annotation.kind === "must_fix" ? "must-fix" : "supplemental"}`} key={annotation.id}>
              <header><strong>{index + 1}. {annotation.kind === "must_fix" ? tr("mustFix") : tr("supplemental")}</strong><span>{annotation.draft ? tr("draft") : tr("submitted")}</span></header>
              <p>{text(annotation.comment)}</p>
              {annotation.suggestion ? <p className="meta">{text(annotation.suggestion)}</p> : null}
              <small>{text(annotation.reviewerName)} · {formatDate(annotation.submittedAt ?? annotation.createdAt, language)}</small>
              {annotation.reclassificationReason ? <p className="final-review-reclassification-note"><strong>{tr("reclassificationReason")}</strong>{text(annotation.reclassificationReason)}</p> : null}
              {reviewerClaimed && annotation.draft ? (
                <div className="final-review-draft-actions">
                  <button className="ghost" type="button" disabled={busy} onClick={() => onEdit(annotation)}>{tr("editDraft")}</button>
                  {annotation.kind === "must_fix" ? (
                    <>
                      <label>{tr("reclassificationReason")}<textarea name="reclassification-reason" value={reclassificationReasons[annotation.id] ?? ""} onChange={(event) => setReclassificationReasons((current) => ({ ...current, [annotation.id]: event.target.value }))} placeholder={tr("reclassificationPlaceholder")} maxLength={500} /></label>
                      <button className="subtle" type="button" disabled={busy} onClick={() => onReclassify(annotation, "supplemental")}>{tr("changeToSupplemental")}</button>
                    </>
                  ) : annotation.status === "reclassified" ? <button className="subtle" type="button" disabled={busy} onClick={() => onReclassify(annotation, "must_fix")}>{tr("changeToMustFix")}</button> : null}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function EvidenceSections({ payload, language, tr }: { payload: FinalReviewPayload; language: Language; tr: Translate }) {
  const effectiveIssues = payload.effectiveIssues.filter((issue) => !issue.excluded);
  const annotationIndexes = buildIssueAnnotationIndex(effectiveIssues);
  return (
    <section className="panel final-review-evidence">
      <ReviewAuditDisclosure title={tr("aiEvidence")} defaultOpen>
        {payload.aiEvidence ? <div className="final-review-ai-evidence">
          <div className="final-review-score"><span>{tr("aiScore")}</span><strong>{numberValue(payload.aiEvidence.totalScore, 0)}</strong><p>{text(payload.aiEvidence.conclusion)}</p></div>
          <div>
            <h3>{tr("dimensionEvidence")}</h3>
            <div className="final-review-dimension-list">{Object.entries(payload.aiEvidence.dimensionScores ?? {}).map(([key, dimension]) => <article key={key}><header><strong>{dimensionLabels[key]?.[language] ?? key}</strong><span>{numberValue(dimension.score, 0)}/{numberValue(dimension.max_score, 0)}</span></header><p>{localized(dimension.comment_i18n, language, dimension.comment)}</p></article>)}</div>
          </div>
        </div> : <p className="empty">--</p>}
      </ReviewAuditDisclosure>

      <ReviewAuditDisclosure title={tr("effectiveIssues")} count={effectiveIssues.length} defaultOpen>
        <div className="final-review-issue-list">{effectiveIssues.map((issue, index) => <IssueSummary issue={issue} index={index} annotationIndex={annotationIndexes.get(issue.id)} language={language} tr={tr} key={issue.id} />)}{effectiveIssues.length === 0 ? <p className="empty">{tr("noIssues")}</p> : null}</div>
      </ReviewAuditDisclosure>

      <ReviewAuditDisclosure title={tr("departmentHistory")} count={payload.issueModerations.length}>
        <div className="final-review-history-list">{payload.issueModerations.map((item) => <article key={item.id}><header><strong>{text(item.action)}</strong><span>{formatDate(item.createdAt, language)}</span></header><p>{text(item.reason)}</p><small>{text(item.actorName)}</small></article>)}{payload.issueModerations.length === 0 ? <p className="empty">{tr("noModerations")}</p> : null}</div>
      </ReviewAuditDisclosure>

      <ReviewAuditDisclosure title={tr("operationsReviews")} count={payload.operationReviews.length} defaultOpen>
        <div className="final-review-history-list">{payload.operationReviews.map((item) => <article key={item.id}><header><strong>{text(item.focus)}</strong><span>{formatDate(item.createdAt, language)}</span></header><p>{text(item.comment)}</p><small>{text(item.reviewerName)}</small></article>)}{payload.operationReviews.length === 0 ? <p className="empty">{tr("noOperationsReviews")}</p> : null}</div>
      </ReviewAuditDisclosure>

      <ReviewAuditDisclosure title={tr("versionHistory")} count={payload.history.length}>
        <div className="final-review-history-list">{payload.history.map((item, index) => <article key={`${item.version ?? "round"}-${item.submissionRound ?? "unknown"}-${item.submittedAt ?? "unknown"}`}><header><strong>{text(item.version) || `V${numberValue(item.submissionRound, index + 1)}`}</strong><span>{typeof item.totalScore === "number" ? `${item.totalScore}/100` : "--"}</span></header><p>{text(item.conclusion)}</p>{item.outcome ? <p><strong>{tr("outcome")}: </strong>{text(item.outcome)}</p> : null}{item.outcomeReason ? <p><strong>{tr("reason")}: </strong>{text(item.outcomeReason)}</p> : null}</article>)}{payload.history.length === 0 ? <p className="empty">{tr("noHistory")}</p> : null}</div>
      </ReviewAuditDisclosure>
    </section>
  );
}

function IssueSummary({ issue, index, annotationIndex, language, tr }: { issue: FinalReviewIssue; index: number; annotationIndex?: number; language: Language; tr: Translate }) {
  const title = resolveIssueTitle({
    title: localized(issue.i18n?.title, language, issue.title),
    description: localized(issue.i18n?.description, language, issue.description)
  }, language);
  return (
    <article className={`final-review-issue-card ${issue.mustFix ? "must-fix" : ""}`} aria-label={title || issueAccessibleName(index + 1, language)}>
      <header>{title ? <strong>{title}</strong> : null}<span>{text(issue.severity)}</span></header>
      <p>{localized(issue.i18n?.description, language, issue.description)}</p>
      <p className="meta">{localized(issue.i18n?.suggestion, language, issue.suggestion)}</p>
      <small>{tr("location")}: {issueLocationLabel({
        annotationIndex,
        language,
        frameName: issue.frameName,
        locationDescription: localized(issue.i18n?.locationDescription, language, issue.locationDescription)
      })}</small>
    </article>
  );
}

export function FinalReviewEndState({ state, message, tr, onRetry }: { state: FinalReviewEndStateKey; message?: string; tr: Translate; onRetry?: () => void }) {
  const [titleKey, bodyKey] = endStateContent[state];
  return (
    <section className={`panel final-review-state final-review-state--${state}`} aria-live="polite">
      <span className="final-review-state-icon" aria-hidden="true">{state === "approved" ? "✓" : state === "paused" ? "…" : "!"}</span>
      <h2>{tr(titleKey)}</h2>
      <p>{message || tr(bodyKey)}</p>
      {onRetry ? <button className="primary" type="button" onClick={onRetry}>{tr("retry")}</button> : null}
    </section>
  );
}
