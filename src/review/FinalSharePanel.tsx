import React, { useEffect, useMemo, useState } from "react";
import type { Language } from "../shared/i18n";
import type { ClientRole, ReviewStatus } from "../shared/reviewContracts";
import { buildFinalShareMessage, formatShareDate, resolveFinalShareUrl } from "./finalSharePresentation";
import type { InternalFinalShare, InternalFinalShareResponse, InternalReviewActions } from "./internalReviewApi";

type Translate = (key: string, values?: Record<string, string | number>) => string;

export type FinalSharePanelProps = {
  role: ClientRole;
  isOwner: boolean;
  taskStatus: ReviewStatus;
  submissionRound: number;
  selectedRound: number;
  taskTitle: string;
  designer: string;
  submittedAt: string;
  initialShare?: InternalFinalShare;
  actions: {
    getFinalShare: InternalReviewActions["getFinalShare"];
    regenerateFinalShare: () => Promise<unknown>;
    revokeFinalShare: (reason?: string) => Promise<unknown>;
    renewFinalShare: (reason: string) => Promise<unknown>;
  };
  language: Language;
  origin?: string;
  t: Translate;
  onChanged: () => void;
};

export function FinalSharePanel(props: FinalSharePanelProps) {
  const { initialShare, isOwner, role, selectedRound, taskStatus } = props;
  const shareRevision = [
    role,
    isOwner,
    taskStatus,
    selectedRound,
    initialShare?.id,
    initialShare?.status,
    initialShare?.expiresAt,
    initialShare?.firstOpenedAt,
    initialShare?.reviewerName,
    initialShare?.lastActionAt,
    initialShare?.completedAt,
    initialShare?.outcome
  ].join(":");
  return <FinalSharePanelState key={shareRevision} {...props} />;
}

function FinalSharePanelState({
  role,
  isOwner,
  taskStatus,
  submissionRound,
  selectedRound,
  taskTitle,
  designer,
  submittedAt,
  initialShare,
  actions,
  language,
  origin,
  t,
  onChanged
}: FinalSharePanelProps) {
  const [share, setShare] = useState(initialShare);
  const [relativeUrl, setRelativeUrl] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [manualCopy, setManualCopy] = useState("");
  const currentRound = selectedRound === submissionRound;
  const mayLoadCurrentShare = currentRound && (taskStatus === "final_review" || taskStatus === "operation_review") && (initialShare?.status === "active" || initialShare?.status === "paused");
  const getFinalShare = actions.getFinalShare;

  useEffect(() => {
    if (!mayLoadCurrentShare) return;
    let active = true;
    getFinalShare()
      .then((response) => {
        if (!active) return;
        setShare(response.share);
        setRelativeUrl(role === "设计师" && isOwner ? response.relativeUrl ?? "" : "");
      })
      .catch((caught) => {
        if (!active) return;
        if (isExpiredShareError(caught)) {
          setShare((current) => current ? { ...current, status: "expired" } : current);
          setRelativeUrl("");
          setManualCopy("");
          setError("");
          onChanged();
          return;
        }
        setError(caught instanceof Error ? caught.message : t("Unable to load final review share"));
      });
    return () => { active = false; };
  }, [getFinalShare, isOwner, mayLoadCurrentShare, onChanged, role, t]);

  const fullUrl = role === "设计师" && isOwner && share?.status === "active" && relativeUrl
    ? resolveFinalShareUrl(relativeUrl, origin)
    : "";
  const fullMessage = useMemo(() => fullUrl ? buildFinalShareMessage({
    language,
    sku: taskTitle,
    designer,
    submittedAt,
    version: `V${submissionRound}`,
    url: fullUrl
  }) : "", [designer, fullUrl, language, submissionRound, submittedAt, taskTitle]);

  async function copy(value: string) {
    setError("");
    setManualCopy("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error(t("Clipboard is unavailable"));
      await navigator.clipboard.writeText(value);
    } catch {
      setManualCopy(value);
    }
  }

  async function updateShare(
    action: "regenerate" | "renew" | "revoke",
    request: () => Promise<InternalFinalShareResponse | unknown>
  ) {
    setBusy(action);
    setError("");
    setManualCopy("");
    try {
      const response = await request();
      if (response && typeof response === "object" && "share" in response) {
        const payload = response as InternalFinalShareResponse;
        setShare(payload.share);
        setRelativeUrl(role === "设计师" && isOwner ? payload.relativeUrl ?? "" : "");
      } else if (action === "revoke" && share) {
        setShare({ ...share, status: "revoked" });
        setRelativeUrl("");
      }
      setReason("");
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Final review share action failed"));
    } finally {
      setBusy("");
    }
  }

  if (!share) return null;
  const ownerCanManage = currentRound && role === "设计师" && isOwner && taskStatus === "final_review";
  const operationsCanCancelPaused = currentRound && role === "运营" && taskStatus === "operation_review" && share.status === "paused";
  const copyAvailable = ownerCanManage && share.status === "active" && Boolean(fullUrl);

  return (
    <section className="panel final-share-panel" aria-label={t("Final review share")} aria-busy={Boolean(busy)}>
      <div className="panel-head">
        <div>
          <h3>{t("Final review share")}</h3>
          <p className="meta">{currentRound ? t("The final reviewer can open this link without an internal account") : t("Historical rounds are read-only")}</p>
        </div>
        <span className={`final-share-status final-share-status--${share.status}`}>{t(shareStatusKey(share.status))}</span>
      </div>

      <dl className="final-share-metadata">
        <div><dt>{t("Expires at")}</dt><dd>{formatShareDate(share.expiresAt, language)}</dd></div>
        <div><dt>{t("Opened at")}</dt><dd>{share.firstOpenedAt ? formatShareDate(share.firstOpenedAt, language) : t("Not opened")}</dd></div>
        <div><dt>{t("Final reviewer")}</dt><dd>{share.reviewerName || t("Not claimed")}</dd></div>
        <div><dt>{t("Last action")}</dt><dd>{share.lastActionAt ? formatShareDate(share.lastActionAt, language) : t("No action yet")}</dd></div>
      </dl>

      {copyAvailable ? (
        <div className="final-share-copy-actions">
          <button className="primary" data-action="copy-full" type="button" onClick={() => copy(fullMessage)}>{t("Copy full review information")}</button>
          <button data-action="copy-link" type="button" onClick={() => copy(fullUrl)}>{t("Copy link")}</button>
        </div>
      ) : null}

      {ownerCanManage && (share.status === "active" || share.status === "expired") ? (
        <label className="final-share-reason">
          {share.status === "expired" ? t("Renewal or regeneration reason") : t("Revoke reason")}
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t("Explain why the link lifecycle is changing")} />
        </label>
      ) : null}

      <div className="final-share-actions">
        {ownerCanManage && share.status === "active" ? (
          <>
            <button type="button" disabled={Boolean(busy)} onClick={() => updateShare("regenerate", actions.regenerateFinalShare)}>{t("Regenerate link")}</button>
            <button className="danger" type="button" disabled={Boolean(busy) || !reason.trim()} onClick={() => updateShare("revoke", () => actions.revokeFinalShare(reason.trim()))}>{t("Revoke link")}</button>
          </>
        ) : null}
        {ownerCanManage && share.status === "expired" ? (
          <>
            <button className="primary" type="button" disabled={Boolean(busy) || !reason.trim()} onClick={() => updateShare("renew", () => actions.renewFinalShare(reason.trim()))}>{t("Renew expired link")}</button>
            <button type="button" disabled={Boolean(busy)} onClick={() => updateShare("regenerate", actions.regenerateFinalShare)}>{t("Regenerate link")}</button>
          </>
        ) : null}
        {operationsCanCancelPaused ? (
          <button className="danger" type="button" disabled={Boolean(busy) || !reason.trim()} onClick={() => updateShare("revoke", () => actions.revokeFinalShare(reason.trim()))}>{t("Cancel operations supplement and revoke link")}</button>
        ) : null}
      </div>

      {operationsCanCancelPaused ? <label className="final-share-reason">{t("Cancellation reason")}<textarea required value={reason} onChange={(event) => setReason(event.target.value)} /></label> : null}

      {manualCopy ? (
        <label className="final-share-manual-copy-wrap">
          {t("Clipboard failed. Select and copy the text below.")}
          <textarea className="final-share-manual-copy" readOnly value={manualCopy} onFocus={(event) => event.currentTarget.select()} />
        </label>
      ) : null}
      {error ? <div className="error" role="alert">{error}</div> : null}
    </section>
  );
}

function shareStatusKey(status: InternalFinalShare["status"]) {
  return ({
    active: "Active link",
    paused: "Paused for operations supplement",
    approved: "Approved and archived",
    revision_requested: "Revision requested",
    revoked: "Revoked link",
    expired: "Expired link"
  } as const)[status];
}

function isExpiredShareError(value: unknown): value is Error & { status: 410; state: "expired" } {
  if (!(value instanceof Error)) return false;
  const requestError = value as Error & { status?: number; state?: string };
  return requestError.status === 410 && requestError.state === "expired";
}
