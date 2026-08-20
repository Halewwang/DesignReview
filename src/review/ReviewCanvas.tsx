import type { ReactNode } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.mjs";
import Maximize2 from "lucide-react/dist/esm/icons/maximize-2.mjs";
import { resolveIssueMarker, type ReviewAnnotation } from "./issuePresentation";

export type ReviewCanvasFrame = {
  id: string;
  frameName: string;
  thumbnailUrl?: string;
  exportedImageUrl?: string;
};

export type ReviewCanvasIssue = {
  id: string;
  severity: string;
  annotationSuggestion?: ReviewAnnotation;
};

export type ReviewCanvasProps<IssueType extends ReviewCanvasIssue = ReviewCanvasIssue> = {
  frame?: ReviewCanvasFrame;
  issues: IssueType[];
  activeIssueId?: string;
  zoom: number;
  getIssueTitle: (issue: IssueType) => string | undefined;
  getIssueSuggestion: (issue: IssueType) => string;
  getIssueAccessibleName: (issue: IssueType, index: number) => string;
  getIssueNumber: (issue: IssueType, fallbackIndex: number) => number;
  onIssueFocus?: (issue: IssueType) => void;
  emptyImageLabel: string;
  interactiveOverlay?: ReactNode;
  annotationNoteMode?: "hover" | "static";
};

export function ReviewCanvas<IssueType extends ReviewCanvasIssue>({
  frame,
  issues,
  activeIssueId,
  zoom,
  getIssueTitle,
  getIssueSuggestion,
  getIssueAccessibleName,
  getIssueNumber,
  onIssueFocus,
  emptyImageLabel,
  interactiveOverlay,
  annotationNoteMode = "hover"
}: ReviewCanvasProps<IssueType>) {
  const imageUrl = frame?.exportedImageUrl || frame?.thumbnailUrl;
  return (
    <div className="image-stage">
      <div className="zoom-canvas" style={{ transform: `scale(${zoom / 100})` }}>
        {imageUrl && frame ? (
          <div className="image-frame">
            <img src={imageUrl} alt={frame.frameName} />
            <div className="annotation-layer">
              {issues.map((issue, index) => {
                const annotation = issue.annotationSuggestion;
                if (!annotation) return null;
                const marker = resolveIssueMarker(annotation);
                const number = getIssueNumber(issue, index + 1);
                const active = issue.id === activeIssueId;
                const title = getIssueTitle(issue);
                const suggestion = getIssueSuggestion(issue);
                const accessibleName = title || getIssueAccessibleName(issue, number);
                const noteId = title || suggestion ? `issue-annotation-note-${issue.id}` : undefined;
                return (
                  <span className="annotation-item" key={issue.id}>
                    {marker.type === "rect" ? (
                      <button
                        data-issue-id={issue.id}
                        aria-label={accessibleName}
                        aria-describedby={noteId}
                        title={accessibleName}
                        className={`annotation-region ${issue.severity} ${active ? "active" : ""} ${marker.broad ? "broad" : ""}`}
                        type="button"
                        onClick={() => onIssueFocus?.(issue)}
                        onMouseEnter={() => onIssueFocus?.(issue)}
                        onFocus={() => onIssueFocus?.(issue)}
                        style={{ left: `${marker.left}%`, top: `${marker.top}%`, width: `${marker.width}%`, height: `${marker.height}%` }}
                      />
                    ) : null}
                    <button
                      data-issue-id={issue.id}
                      aria-label={accessibleName}
                      aria-describedby={noteId}
                      title={accessibleName}
                      className={`annotation-pin ${issue.severity} ${active ? "active" : ""}`}
                      type="button"
                      onClick={() => onIssueFocus?.(issue)}
                      onMouseEnter={() => onIssueFocus?.(issue)}
                      onFocus={() => onIssueFocus?.(issue)}
                      style={{ left: `${marker.pinX}%`, top: `${marker.pinY}%` }}
                    >{number}</button>
                    {(title || suggestion) ? (
                      <span
                        id={noteId}
                        data-issue-id={issue.id}
                        className={`annotation-note ${issue.severity} ${annotationNoteMode === "static" ? "static" : ""}`}
                        role="tooltip"
                        style={{ left: `${marker.noteX}%`, top: `${marker.noteY}%` }}
                      >
                        {title ? <strong>{title}</strong> : null}
                        {suggestion ? <em>{suggestion}</em> : null}
                      </span>
                    ) : null}
                  </span>
                );
              })}
            </div>
            {interactiveOverlay}
          </div>
        ) : <div className="empty">{emptyImageLabel}</div>}
      </div>
    </div>
  );
}

type ReviewIssueCardIssue = {
  id: string;
  severity: string;
  type: string;
  mustFix: boolean;
};

export type ReviewIssueCardProps = {
  issue: ReviewIssueCardIssue;
  index: number;
  annotationIndex?: number;
  title?: string;
  accessibleName: string;
  location: string;
  description: string;
  suggestion: string;
  standard: string;
  active?: boolean;
  onFocus?: () => void;
  onLocate: () => void;
  t: (key: string, values?: Record<string, string | number>) => string;
  label: (value: string) => string;
};

export function ReviewIssueCard({
  issue,
  index,
  annotationIndex,
  title,
  accessibleName,
  location,
  description,
  suggestion,
  standard,
  active,
  onFocus,
  onLocate,
  t,
  label
}: ReviewIssueCardProps) {
  return (
    <article className={`issue ${issue.mustFix ? "must" : ""} ${active ? "active" : ""}`} onMouseEnter={onFocus}>
      <button className="issue-select" type="button" aria-label={accessibleName} aria-pressed={Boolean(active)} onClick={onLocate}>
        <span className={`issue-top ${title ? "" : "no-title"}`}>
          <span className="issue-index">{index}</span>
          {title ? <strong>{title}</strong> : null}
          <span className={`severity ${issue.severity}`}>{label(issue.severity)}</span>
        </span>
        <span className="issue-tags"><span>{label(issue.type)}</span>{issue.mustFix ? <span>{t("AI marks must fix")}</span> : <span>{t("AI suggests optimization")}</span>}{annotationIndex ? <span className="annotation-link">{t("Canvas annotation #{index}", { index: annotationIndex })}</span> : <span>{t("No canvas annotation")}</span>}</span>
        <span className="issue-details">
          <span className="issue-detail"><span>{t("Location")}</span><span>{location}</span></span>
          <span className="issue-detail"><span>{t("Judgment")}</span><span>{description}</span></span>
          <span className="issue-detail"><span>{t("Revision suggestion")}</span><span>{suggestion}</span></span>
          <span className="issue-detail"><span>{t("Basis")}</span><span>{standard}</span></span>
        </span>
      </button>
      <button className="issue-locate" type="button" onClick={onLocate}><Maximize2 size={14} />{t("Locate on canvas")}</button>
    </article>
  );
}

export function ReviewAuditDisclosure({ title, count, defaultOpen = false, children }: { title: string; count?: number; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <details className="audit-disclosure" open={defaultOpen}>
      <summary><span>{title}</span>{typeof count === "number" ? <strong>{count}</strong> : null}<ChevronDown size={16} /></summary>
      <div className="audit-disclosure-body">{children}</div>
    </details>
  );
}
